import type { ActivityMessage, Message } from "@ag-ui/core";
import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
/*
 * The `native` entry, not `generative-ui`: the transcript imports this file, and the full entry
 * brings CopilotKit's DOM catalog with it (its Map loads maplibre-gl, which OpenBot does not ship).
 * What draws the surface is canvas-panel.tsx.
 */
import { useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui/native";
import { CANVAS_DESCRIPTION } from "@openbot/shared/native-ui-guidance";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { IconLayoutDashboard } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { readPartsApart } from "@/lib/copilot/surface-lifecycle";
import { cn } from "@/lib/utils";
import { CANVAS_TARGET, surfaceHasRoot, surfaceTitle } from "./drawn-answers";

/**
 * THE CANVAS: A BOT'S RICH ANSWER, BESIDE THE CONVERSATION.
 *
 * An analysis with several views (a headline figure, a chart, the table under it, where the numbers
 * came from) squeezed into the transcript is a wall the person scrolls past. The leaders put such an
 * answer in a panel beside the chat: Claude's artifacts ("opens in its own window beside your
 * conversation", support.claude.com/en/articles/9487310), Gemini's canvas ("in the Canvas editor on
 * the right", docs.cloud.google.com/gemini/enterprise/docs/assistant-canvas), Copilot Pages
 * ("side-by-side with Copilot Chat"), Amazon Quick's artifact panel. The model draws here when the
 * person asks for the answer on the side or its own instructions say to (`CANVAS_DESCRIPTION`); an
 * answer otherwise stays in the chat, as Claude's does. The panel opens by itself when there is
 * something in it; the chat keeps a compact entry that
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
 * THE NEWEST CANVAS SURFACE OF THE CONVERSATION. The canvas draws the target's newest surface, by
 * where its drawing sits in the conversation (`newestDrawing`), and a follow-up updates that surface
 * by its id, so the canvas is the answer being worked on. An earlier canvas answer's card says a
 * newer one replaced it.
 */

/**
 * What the model is told the canvas is, and when to use it, as the target's description in the
 * generative UI guide: only when the person asks for the answer on the side, or the Bot's own
 * instructions say to (decision D-3, Claude's rule). It lives beside the guidance every run carries
 * (`@openbot/shared/native-ui-guidance`), so the two say the same thing.
 */
export { CANVAS_DESCRIPTION, CANVAS_TARGET };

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
export function useSurfacesVersion(runtime: Runtime | null): number {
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

/**
 * The newest canvas surface of a conversation that has something to show (its root), if it has one.
 * A surface created with no components draws nothing, so it is not the canvas's answer yet.
 */
export function newestCanvasSurface(
  runtime: Runtime | null,
  threadId: string | undefined,
): Surface | undefined {
  if (!runtime || !threadId) return undefined;
  const surface = newestDrawing(runtime, threadId);
  return surface && hasRoot(surface) ? surface : undefined;
}

/** Each conversation's transcript as its canvas host last drew it: the order its drawings come in. */
const transcripts = new Map<string, readonly Message[]>();

/**
 * THE CONVERSATION'S NEWEST CANVAS DRAWING, BY WHERE IT SITS IN THE CONVERSATION, NOT WHEN IT WAS READ.
 * CopilotKit's `getSurfaceForTarget` takes the surface read into the page last, and an older page of
 * the history, read as the person scrolls back, is read last: its drawing took the canvas over. So:
 *
 * - a drawing not in the transcript yet is the one arriving now, the newest;
 * - otherwise the last canvas drawing in the transcript.
 *
 * With no transcript to go by (no canvas host mounted), CopilotKit's own choice.
 */
function newestDrawing(
  runtime: Runtime,
  threadId: string,
): Surface | undefined {
  const { manager } = runtime;
  const arriving = manager.getSurfaceForTarget(CANVAS_TARGET, threadId);
  const messages = transcripts.get(threadId);
  if (!messages) return arriving;
  let last: Surface | undefined;
  let arrivingHeld = false;
  for (const message of messages) {
    const content = surfaceContent(message);
    if (content?.target !== CANVAS_TARGET) continue;
    if (content.surfaceId === arriving?.surfaceId) arrivingHeld = true;
    last = manager.getSurface(threadId, content.surfaceId) ?? last;
  }
  return arriving && !arrivingHeld ? arriving : last;
}

function hasRoot(surface: Surface): boolean {
  return surfaceHasRoot({ operations: surface.operations });
}

/** Every part of a surface that couldn't be shown: the runtime's and the browser's. */
export function rejectedParts(surface: Surface | undefined) {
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
 * - Opens the canvas once for each drawing in answer to a message sent from this screen, the first
 *   time and for every follow-up that updates it, even after the person closed it (`canvasOpening`,
 *   which says when). Never for what the conversation held when opened, nor for a run it didn't send.
 *
 * Looked at on every change of the surfaces, as CopilotKit reads them off the agent before React
 * renders, and again on every render, with the transcript as drawn.
 */
export function CanvasHost({
  threadId,
  agentId,
  messages,
  sent,
  onOpen,
}: {
  threadId: string;
  agentId: string | undefined;
  messages: readonly Message[];
  /**
   * The ids of the person's messages sent from this screen since it was opened, each taken as it is
   * sent: what makes a drawing this visit's, so the canvas opens for it (`canvasOpening`).
   */
  sent: () => ReadonlySet<string>;
  onOpen: () => void;
}): null {
  const runtime = useGenerativeUIRuntime();
  if (runtime) readPartsApart(runtime.manager);
  // As drawn, before anything under it reads the newest drawing (`newestDrawing`).
  transcripts.set(threadId, messages);
  useEffect(
    () => () => {
      transcripts.delete(threadId);
    },
    [threadId],
  );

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

  const sentRef = useRef(sent);
  sentRef.current = sent;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  // The transcript as last drawn, to place a surface in it when the surfaces change between renders.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // One judge for the life of the conversation on screen: what it has seen outlives a re-subscribe.
  const judge = useRef<CanvasOpening | null>(null);
  judge.current ??= canvasOpening();
  const look = useCallback(() => {
    if (!runtime) return;
    const surface = newestDrawing(runtime, threadId);
    const sentHere = sentRef.current();
    const seen = surface
      ? {
          key: surface.key,
          drawn: `${surface.createdAt}:${surface.operations.length}`,
          shows: hasRoot(surface),
          afterSend: afterASend(
            messagesRef.current,
            surface.surfaceId,
            sentHere,
          ),
        }
      : undefined;
    if (judge.current?.(seen, sentHere.size)) openRef.current();
  }, [runtime, threadId]);
  // On every change of the surfaces, as it happens.
  useEffect(() => {
    if (!runtime) return;
    look();
    return runtime.manager.subscribe(look);
  }, [runtime, look]);
  // And on every render, with the transcript as drawn: how a turn's end, and a drawing that only
  // reached the transcript with it, are looked at when the surfaces change no more.
  useEffect(() => {
    look();
  });

  return null;
}

/**
 * Whether a surface's drawing sits after a message the person sent from this screen: true, false
 * (history, or a turn sent elsewhere or on an earlier visit), or undefined (not in the transcript yet).
 */
function afterASend(
  messages: readonly Message[],
  surfaceId: string,
  sent: ReadonlySet<string>,
): boolean | undefined {
  let firstSent = -1;
  let drawing = -1;
  messages.forEach((message, index) => {
    if (firstSent === -1 && message.role === "user" && sent.has(message.id))
      firstSent = index;
    if (surfaceContent(message)?.surfaceId === surfaceId) drawing = index;
  });
  if (drawing === -1) return undefined;
  return firstSent !== -1 && drawing > firstSent;
}

/** What the canvas's opener knows of the newest canvas surface when it looks. */
type SeenSurface = {
  key: string;
  /** What is drawn so far: a new part, or the surface made again, changes it. */
  drawn: string;
  /** It has something to show (its root). */
  shows: boolean;
  /** It sits after a message sent from this screen (`afterASend`). */
  afterSend: boolean | undefined;
};

/**
 * Whether the canvas opens now, asked on every look at the surfaces:
 * `(surface, sends) => open`, `sends` being how many messages this screen has sent.
 */
export type CanvasOpening = (
  surface: SeenSurface | undefined,
  sends: number,
) => boolean;

/**
 * WHEN THE CANVAS OPENS BY ITSELF: once for each drawing that is new in a turn, as soon as it has
 * something to show, whatever order and pace its parts reach the page in.
 *
 * It follows what is drawn, not the moment it is drawn in. Opening used to wait for one moment, the
 * surface streaming with its root in, while the run was live, and a real page often never sees that
 * moment: a drawing can arrive whole and finished (a stored turn read back when its stream went
 * quiet, the history read when a turn ends, a stock agent that writes its surface once), or finished
 * before its root, or after the run is over. On staging (build 258) the canvas opened by itself in
 * one run in three.
 *
 * WHOSE DRAWING IT IS COMES FROM THE PERSON'S SEND, NOT FROM A RUN SEEMING TO GO. Whether the screen
 * counts a run going is a guess a revisit gets wrong: an open question, or a turn left running on an
 * earlier visit, made an hours-old drawing read on opening the conversation count as this turn's, and
 * the canvas opened over it (build 282, a laptop and a phone). Now:
 *
 * - A drawing opens the canvas when it sits after a message the person sent from this screen since
 *   it opened (`sent`, each id taken as it is sent) and differs from what was seen: new, a part more,
 *   or made again. Whatever order and pace its parts arrive in, during the run or after it.
 * - What the conversation held when the screen opened, and anything read later that sits before the
 *   person's first send here (its history, a reload, a revisit, an older page), never opens it.
 * - Nothing else opens it, however live it looks: a turn sent elsewhere that a join finds still
 *   drawing, a routine's run, another person's turn. Those keep their card and its Open, and the
 *   canvas's button in the header; popping the canvas over a screen someone just arrived on (the
 *   whole screen, on a phone) is the same fault.
 * - Once a send: closed by the person, more of the same turn leaves it closed; a follow-up sent from
 *   here that draws into it opens it again.
 * - One not in the transcript yet is looked at again once it is.
 *
 * Claude's artifacts and ChatGPT's canvas open beside the chat as the answer is made, in answer to
 * what the person just asked (support.claude.com/en/articles/9487310,
 * help.openai.com/en/articles/9930697); an old conversation reopens with its panel shut.
 */
export function canvasOpening(): CanvasOpening {
  /** What each canvas surface showed when last looked at. */
  const seen = new Map<string, string>();
  /** What has opened the canvas: a surface, for the send it answered (`<sends>|<key>`). */
  const opened = new Set<string>();
  return (surface, sends) => {
    if (!surface?.shows || surface.afterSend === undefined) return false;
    const before = seen.get(surface.key);
    seen.set(surface.key, surface.drawn);
    if (before === surface.drawn || !surface.afterSend) return false;
    const mark = `${sends}|${surface.key}`;
    if (opened.has(mark)) return false;
    opened.add(mark);
    return true;
  };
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
 * The canvas's button in the conversation header, beside the Computer's and built as it is: there
 * from the moment the conversation has a canvas answer, so the canvas is one press away however far
 * the card that opened it has scrolled up. Nothing when it has none.
 *
 * The leaders keep the way back to a side panel outside the transcript: ChatGPT's canvas had an
 * "Open canvas" icon at the top of the chat, Claude Code keeps a pill below the prompt naming the
 * session's artifact (and Ctrl+] reopens it), and Cursor toggles its side panels from the header.
 */
/** Whether the conversation has a canvas to open: an answer the Bot drew in it. */
export function useHasCanvas(threadId: string | undefined): boolean {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  return Boolean(newestCanvasSurface(runtime, threadId));
}

export function CanvasButton({
  threadId,
  open,
  onOpenChange,
}: {
  threadId: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  if (!newestCanvasSurface(runtime, threadId)) return null;
  return (
    <Button
      aria-expanded={open}
      aria-label={open ? "Close canvas" : "Open canvas"}
      className={open ? "bg-foreground/5" : undefined}
      onClick={() => onOpenChange(!open)}
      size="icon"
      variant="ghost"
    >
      <IconLayoutDashboard className="size-4.5" />
    </Button>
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
      // Where the canvas's Show in conversation lands (`ChatPlace.surfaceId`).
      data-surface-id={content.surfaceId}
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
