import type { MCPAppsActivityContent } from "@copilotkit/mcp-apps-renderer/activity";
import {
  type AbstractAgent,
  useCopilotChatConfiguration,
} from "@copilotkit/react-core/v2";
import { appToolName, connectorName } from "@openbot/shared/tool-name";
import { useEffect, useRef, useState } from "react";
import { useDarkMode } from "@/components/artifacts/kinds/theme";
import { StepIcon, useAppName } from "@/components/channels/tool-activity";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { sendMcpAppRequest } from "@/lib/apps/mutations";
import { documentTheme, openLinkInNewTab } from "@/lib/artifacts/bridge";
import { prefillComposer } from "@/lib/composer-prefill";
import { useConversationId } from "@/lib/copilot/conversation";
import { desktopShell } from "@/lib/desktop/shell";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { mcpAppAgent, NO_FOLLOW_UP } from "@/lib/mcp-apps/agent";
import { mcpAppHostContext } from "@/lib/mcp-apps/host-context";
import { cn } from "@/lib/utils";

/**
 * An MCP Apps widget, drawn in the conversation where the app's action ran.
 *
 * An app's tool can declare a widget (`_meta.ui.resourceUri`, MCP Apps 2026-01-26). The Bot reads
 * the tool's text answer; the person sees the widget, here, in OpenBot's card: the app's mark and
 * the action in a quiet row on top, then the widget at the height it asks for. CopilotKit's MCP
 * Apps session (`bindMcpApp`) speaks the protocol and owns the sandbox; this owns the frame and
 * where every request goes (`mcpAppAgent`):
 *
 * - its page and its own app's actions go through the Bot that drew it (sendMcpAppRequest), under
 *   the Bot's grant, the action rules and the audit trail;
 * - a message it asks for is put in the message box for the person to send;
 * - a link it asks to open is asked about first, then opened the way OpenBot opens any outside link
 *   (a new tab; OpenBot Desktop hands it to the person's own browser).
 *
 * Drawn again after a reload from the stored activity, which carries the call's input and result,
 * and drawn again when light and dark change, so the widget gets OpenBot's look in the new mode.
 */

/** The fields OpenBot's server adds to CopilotKit's MCP Apps activity. */
type OpenBotFields = {
  botId?: unknown;
  toolName?: unknown;
};

/** A refusal from OpenBot, whose sentence is for the person; any other failure is not. */
class Refused extends Error {}

/** Why the widget isn't shown, when nothing better can be said. */
const DIDNT_LOAD = "The app's view didn't load. Try again in a moment.";

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export function McpAppCard({
  content,
  message,
  agent,
}: {
  content: MCPAppsActivityContent;
  message: { id: string };
  agent: AbstractAgent | undefined;
}) {
  const chat = useCopilotChatConfiguration();
  const conversationId = useConversationId();
  const appName = useAppName();
  const dark = useDarkMode();

  const extra = content as MCPAppsActivityContent & OpenBotFields;
  const botId = text(extra.botId);
  const appId = text(content.serverId) ?? content.serverHash;
  const toolName = text(extra.toolName);
  // An OpenBot app is named as it was added here; an agent's own server by its id in words.
  const title = botId
    ? appName(appId)
    : connectorName(text(content.serverId) ?? "app");
  const action = toolName ? appToolName(appId, toolName).label : undefined;
  const threadId = chat?.threadId ?? agent?.threadId;

  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const [failure, setFailure] = useState<Failure>({ message: DIDNT_LOAD });
  const [height, setHeight] = useState<number | undefined>(undefined);
  const [prefersBorder, setPrefersBorder] = useState<boolean | undefined>();
  const [link, setLink] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const frameRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<{
    syncContent(content: MCPAppsActivityContent): void;
    teardown(): void;
  } | null>(null);
  const contentRef = useRef(content);
  contentRef.current = content;
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const titleRef = useRef(title);
  titleRef.current = title;

  // biome-ignore lint/correctness/useExhaustiveDependencies: bound once per widget, mode and try; the latest content and agent are read through refs.
  useEffect(() => {
    const holder = frameRef.current;
    if (!holder) return;
    let live = true;
    setStatus("loading");
    setHeight(undefined);
    const iframe = document.createElement("iframe");
    iframe.className = "block w-full border-0 bg-transparent";
    iframe.style.height = "0px";
    holder.appendChild(iframe);

    const fail = (error: Error) => {
      if (!live) return;
      setFailure(error instanceof Refused ? error : { message: DIDNT_LOAD });
      setStatus("failed");
    };

    void (async () => {
      let renderer: typeof import("@copilotkit/mcp-apps-renderer");
      try {
        renderer = await import("@copilotkit/mcp-apps-renderer");
      } catch (error) {
        console.error("[mcp-app] the renderer didn't load", error);
        fail(new Error(DIDNT_LOAD));
        return;
      }
      if (!live) return;
      const theme = documentTheme();
      const facade = mcpAppAgent({
        real: () => agentRef.current,
        target: botId ? { botId, appId, conversationId } : null,
        threadId,
        send: async (ask) => {
          const answer = await sendMcpAppRequest(ask);
          // A page OpenBot refused to read is the widget's failure, told in OpenBot's words.
          if (answer.outcome === "refused" && ask.method === "resources/read")
            throw new Refused(answer.refusal);
          return answer;
        },
        prefill: (words) => {
          if (threadId) prefillComposer(threadId, words);
        },
        decode: renderer.ɵdecodeBase64,
        backdrops: {
          card: theme.tokens.card,
          panel: theme.tokens.background,
        },
      });
      const style = getComputedStyle(document.documentElement);
      const session = renderer.bindMcpApp({
        iframe,
        getContent: () => contentRef.current,
        getAgent: () => facade,
        host: NO_FOLLOW_UP as never,
        messageId: message.id,
        options: {
          hostInfo: { name: "OpenBot", version: "1" },
          hostContext: mcpAppHostContext(theme, {
            desktop: desktopShell() !== null,
            fonts: {
              sans: text(style.getPropertyValue("--font-sans")),
              mono: text(style.getPropertyValue("--font-mono")),
            },
          }),
        },
        openLinkPolicy: (url) => {
          const safe = renderer.denyDangerousSchemes(url);
          if (!safe) return undefined;
          let parsed: URL;
          try {
            parsed = new URL(safe);
          } catch {
            return undefined;
          }
          // Only a web address opens outside OpenBot, and only once the person says so.
          if (parsed.protocol === "http:" || parsed.protocol === "https:")
            setLink(parsed.href);
          return undefined;
        },
        hooks: {
          onResource: (resource) => {
            if (live) setPrefersBorder(resource._meta?.ui?.prefersBorder);
          },
          onSandboxReady: () => {
            iframe.title = `${titleRef.current}'s view`;
          },
          onInitialized: () => {
            if (!live) return;
            setStatus("ready");
            setHeight((current) => current ?? 160);
          },
          onSizeChanged: ({ height: asked }) => {
            if (live && asked !== undefined) setHeight(Math.ceil(asked));
          },
          onError: (error) => {
            console.error("[mcp-app] the widget didn't load", error);
            fail(error);
          },
        },
      });
      sessionRef.current = session;
      session.syncContent(contentRef.current);
    })();

    return () => {
      live = false;
      sessionRef.current?.teardown();
      sessionRef.current = null;
      iframe.remove();
    };
  }, [
    message.id,
    content.resourceUri,
    content.serverHash,
    content.serverId,
    botId,
    dark,
    attempt,
  ]);

  // The call's input and result, as they arrive or change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the trigger is the content changing; the session reads it through the ref.
  useEffect(() => {
    sessionRef.current?.syncContent(contentRef.current);
  }, [content.toolInput, content.result]);

  // The frame's height, as the widget asks for it.
  useEffect(() => {
    const iframe = frameRef.current?.querySelector("iframe");
    if (iframe)
      iframe.style.height = status === "ready" ? `${height ?? 0}px` : "0px";
  }, [height, status]);

  const bordered = prefersBorder !== false;
  const host = link ? new URL(link).host : "";

  return (
    <Card
      // Named as its row reads: the app, and the action that drew it.
      aria-label={action ? `${title}: ${action}` : title}
      className={cn(
        "my-2 w-full min-w-0 overflow-hidden rounded-xl",
        !bordered && "border-transparent bg-transparent",
      )}
      data-slot="mcp-app-card"
      data-state={status}
      role="figure"
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-2 py-2.5",
          bordered ? "border-b border-border px-4" : "px-1",
        )}
      >
        {botId ? (
          <StepIcon appId={appId} kind="connector" />
        ) : (
          <StepIcon kind="tool" />
        )}
        <span className="min-w-0 truncate font-medium text-sm">{title}</span>
        {action ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs">
            {action}
          </span>
        ) : null}
      </div>
      {status === "loading" ? (
        <div
          aria-label={`Loading ${title}'s view`}
          className="flex flex-col gap-2 px-4 py-4"
          role="status"
        >
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : null}
      {status === "failed" ? (
        <div
          className="flex flex-col items-start gap-3 px-4 py-4"
          data-testid="mcp-app-failed"
          role="alert"
        >
          <div>
            <p className="font-medium text-sm">Couldn't show {title}'s view.</p>
            <p className="mt-1 text-muted-foreground text-sm">
              {failureSaid(failure)}
            </p>
          </div>
          <Button
            onClick={() => setAttempt((count) => count + 1)}
            size="sm"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      ) : null}
      <div
        className={cn(status === "failed" && "hidden")}
        data-slot="mcp-app-frame"
        ref={frameRef}
      />
      <Dialog
        onOpenChange={(open) => {
          if (!open) setLink(null);
        }}
        open={link !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Open {host}?</DialogTitle>
            <DialogDescription>
              {title} wants to open a page on {host} in a new tab.
            </DialogDescription>
          </DialogHeader>
          <p className="break-all text-muted-foreground text-sm">{link}</p>
          <DialogFooter>
            <Button onClick={() => setLink(null)} size="sm" variant="ghost">
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (link) openLinkInNewTab(link);
                setLink(null);
              }}
              size="sm"
            >
              Open
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
