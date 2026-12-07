import type { ActivityMessage, Message } from "@ag-ui/core";
import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import {
  GenerativeUISurface,
  useGenerativeUIRuntime,
} from "@copilotkit/react-core/v2/generative-ui";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { IconAlertTriangle, IconLayoutDashboard } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { readPartsApart } from "@/lib/copilot/surface-lifecycle";
import { cn } from "@/lib/utils";
import { surfaceTitle } from "./drawn-answers";

/**
 * THE CANVAS: A BOT'S RICH ANSWER, BESIDE THE CONVERSATION.
 *
 * An analysis with several views (a headline figure, a chart, the table under it, where the numbers
 * came from) squeezed into the transcript is a wall the person scrolls past. The leaders put such an
 * answer in a panel beside the chat: Claude's artifacts ("opens in its own window beside your
 * conversation", support.claude.com/en/articles/9487310), Gemini's canvas ("in the Canvas editor on
 * the right", docs.cloud.google.com/gemini/enterprise/docs/assistant-canvas), Copilot Pages
 * ("side-by-side with Copilot Chat"), Amazon Quick's artifact panel. The model decides, by a written
 * rule; the panel opens by itself when there is something in it; the chat keeps a compact entry that
 * opens it again; a follow-up updates it in place; on a phone it is full screen. This is that, for
 * an A2UI surface.
 *
 * EVERY BOT, OVER PLAIN AG-UI. Nothing here asks which Bot drew. The canvas is a named target of
 * CopilotKit's generative UI, which travels in the open protocol: mounted here, the run's
 * `forwardedProps.copilotkit.ui` lists it, `render_ui`'s `target` offers it, and the generative UI
 * guide in the run's context describes it in the words below. A Bot puts an answer in it by calling
 * `render_ui` with `"target": "canvas"`, and a stock agent that writes its own activities sets
 * `target: "canvas"` on the surface. Built-in or connected, the same.
 *
 * THE NEWEST CANVAS SURFACE OF THE CONVERSATION. CopilotKit draws a named target's newest surface
 * (`GenerativeUISurface`), and a follow-up updates that surface by its id, so the canvas is the
 * answer being worked on. An earlier canvas answer's card says a newer one replaced it.
 */

/** The target's id, as the run names it to the model. */
export const CANVAS_TARGET = "canvas";

/**
 * What the model is told the canvas is, and when to use it, as the target's description in the
 * generative UI guide. Sam's rule for business answers: a quick answer in the chat, an analysis in
 * the canvas, a document to keep or share as an artifact.
 *
 * This is a prompt, written for a model, not copy a person reads.
 */
export const CANVAS_DESCRIPTION =
  'A canvas that opens beside the conversation, for an answer the person will study and follow up on: an analysis or dashboard with several views together (headline figures, a chart, the table of exact values, where the figures came from), or anything too wide for a chat message. Every data analysis goes here. A quick answer taken in at a glance goes in "chat" instead, and a document, page or anything to keep or share is an artifact. One surface per question, with a descriptive surfaceId. Start its root Column with a Title (size "xl") that names the answer; put no Card around the whole surface, the canvas is its frame. For a follow-up that changes the period, grouping or a filter, update the same surface with updateComponents or updateDataModel and target "canvas": never send createSurface again for an id that exists, and never draw the answer twice. If a part was rejected, send the corrected part to the same surface. Keep your reply in the chat to two or three sentences; the figures live in the canvas.';

/** What the rest of the conversation can do with its canvas. */
type CanvasControls = {
  /** Bring the canvas into view, beside the conversation or over it. */
  open: () => void;
};

/** The canvas of the conversation on screen. Absent where there is none to open (a read-only copy). */
export const CanvasContext = createContext<CanvasControls | null>(null);

type Runtime = NonNullable<ReturnType<typeof useGenerativeUIRuntime>>;
type Surface = NonNullable<ReturnType<Runtime["manager"]["getSurface"]>>;

/** Redraw on every change of the surfaces, as CopilotKit's own surfaces do. */
function useSurfacesVersion(runtime: Runtime | null): number {
  return useSyncExternalStore(
    runtime ? runtime.manager.subscribe : noSubscription,
    runtime ? runtime.manager.getVersion : zero,
  );
}
const noSubscription = () => () => undefined;
const zero = () => 0;

/** A surface activity's content, when the message is one. */
function surfaceContent(
  message: Message,
): { surfaceId: string; target?: unknown; status?: unknown } | undefined {
  if (message.role !== "activity") return undefined;
  const activity = message as ActivityMessage;
  if (activity.activityType !== "generative-ui-surface") return undefined;
  const content = activity.content as Record<string, unknown> | undefined;
  return typeof content?.surfaceId === "string"
    ? (content as { surfaceId: string })
    : undefined;
}

/** Whether an activity is a surface drawn in the canvas. */
export function isCanvasActivity(message: Message): boolean {
  return surfaceContent(message)?.target === CANVAS_TARGET;
}

/** The newest canvas surface of a conversation, if it has one. */
function newestCanvasSurface(
  runtime: Runtime | null,
  threadId: string | undefined,
): Surface | undefined {
  if (!runtime || !threadId) return undefined;
  return runtime.manager.getSurfaceForTarget(CANVAS_TARGET, threadId);
}

/** Every part of a surface that couldn't be shown: the runtime's and the browser's. */
function rejectedParts(surface: Surface | undefined) {
  return surface ? [...surface.serverRejected, ...surface.clientRejected] : [];
}

/**
 * The canvas of one conversation, kept ready while the conversation is on screen. Renders nothing.
 *
 * - Offers the canvas to every run: the target is mounted for as long as the conversation is,
 *   whether or not the canvas is open, so the Bot can always draw there.
 * - Makes this conversation the one whose canvas is drawn. CopilotKit draws a target from its
 *   "active" thread, which it only sets when a run starts: on a reload nothing has started, and a
 *   turn still running in another conversation would take the canvas over.
 * - Reads every canvas surface the conversation holds, so a reloaded conversation's canvas is its
 *   newest answer whichever page of the history drew it.
 * - Opens the canvas when a surface starts streaming into it while the Bot works, the first time and
 *   for every follow-up that updates it, even after the person closed it.
 */
export function CanvasHost({
  threadId,
  agentId,
  messages,
  live,
  onOpen,
}: {
  threadId: string;
  agentId: string | undefined;
  messages: readonly Message[];
  /** The Bot is working on a turn now, not replaying one that is over. */
  live: boolean;
  onOpen: () => void;
}): null {
  const runtime = useGenerativeUIRuntime();
  if (runtime) readPartsApart(runtime.manager);

  useLayoutEffect(() => {
    if (!runtime) return;
    return runtime.manager.registerTarget(CANVAS_TARGET, {
      description: CANVAS_DESCRIPTION,
    });
  }, [runtime]);

  useLayoutEffect(() => {
    if (!runtime) return;
    const { manager } = runtime;
    const hold = () => {
      if (manager.getActiveThread() !== threadId)
        manager.setActiveThread(threadId);
    };
    hold();
    return manager.subscribe(hold);
  }, [runtime, threadId]);

  // Every render, as the transcript reads its messages: the agent changes its list in place.
  useLayoutEffect(() => {
    if (!runtime) return;
    for (const message of messages) {
      const content = surfaceContent(message);
      if (content?.target === CANVAS_TARGET)
        runtime.manager.ingest(threadId, agentId, content as never);
    }
  });

  const liveRef = useRef(live);
  liveRef.current = live;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  useEffect(() => {
    if (!runtime) return;
    const { manager } = runtime;
    /** Each canvas surface's status when last seen, so a new round of streaming is told apart. */
    const seen = new Map<string, unknown>();
    const watch = () => {
      const surface = manager.getSurfaceForTarget(CANVAS_TARGET, threadId);
      if (!surface) return;
      const before = seen.get(surface.key);
      seen.set(surface.key, surface.status);
      if (
        surface.status === "streaming" &&
        before !== "streaming" &&
        liveRef.current
      )
        openRef.current();
    };
    watch();
    return manager.subscribe(watch);
  }, [runtime, threadId]);

  return null;
}

/** The canvas's name in its header: the newest answer's heading, or "Canvas". */
export function CanvasTitle({ threadId }: { threadId: string }) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const surface = newestCanvasSurface(runtime, threadId);
  const title = surface
    ? surfaceTitle({ operations: surface.operations })
    : undefined;
  return (
    <span className="min-w-0 truncate px-2 font-medium text-sm" title={title}>
      {title ?? "Canvas"}
    </span>
  );
}

/**
 * What the canvas holds: the conversation's newest canvas answer, drawn as it streams, and what of it
 * couldn't be shown. No frame of its own: the panel is the frame.
 */
export function CanvasPanel({ threadId }: { threadId: string }) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const surface = newestCanvasSurface(runtime, threadId);
  const rejected = rejectedParts(surface);
  return (
    <div
      className="flex min-h-full flex-col gap-4 bg-background p-4 sm:p-5"
      data-slot="canvas"
      data-state={surface?.status === "streaming" ? "streaming" : "ready"}
    >
      <GenerativeUISurface
        autoScroll={false}
        className="flex min-w-0 flex-col"
        fallback={
          <p className="py-8 text-center text-muted-foreground text-sm">
            Nothing in the canvas yet. When a Bot draws an analysis, it opens
            here.
          </p>
        }
        id={CANVAS_TARGET}
      />
      {rejected.length > 0 ? <CouldNotShow reasons={rejected} /> : null}
    </div>
  );
}

/** One line that part of the answer is missing, with the reasons one press away. */
function CouldNotShow({ reasons }: { reasons: readonly { reason: string }[] }) {
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-border border-dashed p-3 text-muted-foreground text-sm"
      data-slot="canvas-rejected"
      role="note"
    >
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p>
          {reasons.length === 1
            ? "One part of this answer couldn't be shown. The Bot is told what went wrong and can fix it."
            : `${reasons.length} parts of this answer couldn't be shown. The Bot is told what went wrong and can fix them.`}
        </p>
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer select-none">Details</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 break-words">
            {reasons.map((each, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt whole, in order.
              <li key={index}>{each.reason}</li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}

/**
 * An answer drawn in the canvas, as it sits in the conversation: its heading, what state it is in,
 * and Open. In the chat's narrow column, as an artifact's card is.
 */
export function CanvasCard({ message }: { message: ActivityMessage }) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const canvas = useContext(CanvasContext);
  const chat = useCopilotChatConfiguration();
  const threadId = chat?.threadId;
  const agentId = chat?.agentId;
  const content = message.content as {
    surfaceId: string;
    status?: string;
    operations?: unknown[];
  };
  // Read here too, as CopilotKit's chat renderer reads its own: a conversation drawn before any run
  // of it started has had its surfaces read by nothing else.
  useLayoutEffect(() => {
    if (!runtime || !threadId) return;
    readPartsApart(runtime.manager);
    runtime.manager.ingest(threadId, agentId, message.content as never);
  }, [runtime, threadId, agentId, message.content]);

  const surface =
    runtime && threadId
      ? runtime.manager.getSurface(threadId, content.surfaceId)
      : undefined;
  const newest = newestCanvasSurface(runtime, threadId);
  const replaced =
    newest !== undefined && newest.surfaceId !== content.surfaceId;
  const streaming = content.status === "streaming";
  const rejected = rejectedParts(surface).length;
  const title = surfaceTitle(content) ?? "Analysis";

  const state: ReactNode = streaming ? (
    <span className="tool-line-running">Drawing in the canvas…</span>
  ) : replaced ? (
    "Replaced by a newer answer in the canvas"
  ) : rejected > 0 ? (
    "Canvas · Part of it couldn't be shown"
  ) : (
    "Canvas"
  );

  return (
    <Card
      className={cn(
        "my-2 flex w-full max-w-md items-center gap-3 rounded-xl p-3",
        canvas && !replaced && "transition-colors hover:bg-muted",
      )}
      data-slot="canvas-card"
      data-state={streaming ? "streaming" : replaced ? "replaced" : "ready"}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
        <IconLayoutDashboard aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-sm" title={title}>
          {title}
        </p>
        <p className="truncate text-muted-foreground text-xs">{state}</p>
      </div>
      {canvas && !replaced ? (
        <Button
          aria-label={`Open ${title}`}
          onClick={canvas.open}
          size="sm"
          variant="outline"
        >
          Open
        </Button>
      ) : null}
    </Card>
  );
}
