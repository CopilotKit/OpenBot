import {
  IconBug,
  IconChevronDown,
  IconChevronUp,
  IconCircleCheck,
  IconTool,
} from "@tabler/icons-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  type ArtifactRuntimeError,
  type TryFixingSend,
  tryFixingMessage,
  useTryFixing,
} from "./try-fixing";

type Phase = "idle" | "sending" | "sent" | "failed";

export const SENT = "Sent to the Bot. Its answer appears in the conversation.";
export const SEND_FAILED = "Couldn't send the error to the Bot. Try again.";
export const NO_CONVERSATION =
  "Open the conversation this artifact came from to ask the Bot to fix it.";

/**
 * An artifact's page threw an error while it ran: what it said, its stack behind Show details, and
 * Try fixing, which sends both to the Bot as a new message in the artifact's conversation.
 *
 * Try fixing goes through `onTryFixing` when the viewer passes one, and otherwise through the
 * conversation the notice is drawn in (`useTryFixing`). Drawn outside any conversation with
 * neither, it says where to ask instead. A new error starts the notice over.
 */
export function ArtifactErrorNotice({
  artifactId,
  conversationId,
  version,
  title,
  error,
  onTryFixing,
}: {
  artifactId: string;
  /** The conversation the artifact came from, where Try fixing's message belongs. */
  conversationId: string;
  version: number | null;
  /** The artifact's title, to name it. */
  title?: string;
  error: ArtifactRuntimeError;
  onTryFixing?: TryFixingSend;
}) {
  const inConversation = useTryFixing();
  const send = onTryFixing ?? inConversation;
  const signature = `${error.message}\u0000${error.stack ?? ""}`;
  const [state, setState] = useState<{ signature: string; phase: Phase }>({
    signature,
    phase: "idle",
  });
  const phase = state.signature === signature ? state.phase : "idle";
  const [open, setOpen] = useState(false);
  const busy = useRef(false);
  const stack = error.stack?.trim();

  async function tryFixing() {
    if (!send || busy.current) return;
    busy.current = true;
    setState({ signature, phase: "sending" });
    try {
      await send(tryFixingMessage({ artifactId, title, version, error }));
      setState({ signature, phase: "sent" });
    } catch {
      setState({ signature, phase: "failed" });
    } finally {
      busy.current = false;
    }
  }

  const named = title?.trim();
  const about =
    named && version !== null
      ? `${named}, version ${version}`
      : (named ?? (version !== null ? `Version ${version}` : ""));

  return (
    <Card
      // Rounded and as wide as every card in a conversation is (the gallery's frame, a help request).
      className="w-full min-w-0 max-w-2xl overflow-hidden rounded-xl"
      data-artifact-error={artifactId}
      data-conversation={conversationId}
      data-phase={phase}
    >
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconBug className="text-destructive" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-none">
            This artifact ran into an error
          </ItemTitle>
          {about ? (
            <ItemDescription className="line-clamp-1 break-all">
              {about}
            </ItemDescription>
          ) : null}
        </ItemContent>
      </Item>
      <div className="flex min-w-0 flex-col gap-3 px-4 pb-4">
        <div className="min-w-0 overflow-hidden rounded-md border border-border bg-background">
          <section aria-label="Error">
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-destructive text-xs leading-5">
              {error.message.trim() || "The page stopped with an error."}
            </pre>
          </section>
          {stack ? (
            <>
              {open ? (
                <section aria-label="Stack">
                  <pre className="max-h-64 overflow-auto whitespace-pre border-border border-t px-3 py-2 font-mono text-muted-foreground text-xs leading-5">
                    {stack}
                  </pre>
                </section>
              ) : null}
              <Button
                aria-expanded={open}
                className="mx-1.5 mb-1.5 text-muted-foreground"
                onClick={() => setOpen((was) => !was)}
                size="xs"
                variant="ghost"
              >
                {open ? <IconChevronUp /> : <IconChevronDown />}
                {open ? "Hide details" : "Show details"}
              </Button>
            </>
          ) : null}
        </div>
        {send === null ? (
          <p className="text-muted-foreground text-xs">{NO_CONVERSATION}</p>
        ) : phase === "sent" ? (
          <p
            className="flex items-center gap-1.5 text-muted-foreground text-xs"
            role="status"
          >
            <IconCircleCheck
              aria-hidden
              className="size-4 shrink-0 text-success"
            />
            {SENT}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              disabled={phase === "sending"}
              onClick={() => void tryFixing()}
              size="sm"
            >
              <IconTool data-icon="inline-start" />
              {phase === "sending" ? "Sending…" : "Try fixing"}
            </Button>
            {phase === "failed" ? (
              <p className="text-destructive text-xs" role="alert">
                {SEND_FAILED}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </Card>
  );
}
