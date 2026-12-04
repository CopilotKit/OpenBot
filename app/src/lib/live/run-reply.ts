/**
 * One Bot run's reply, as the gateway streams it: the words so far, the steps it has taken, and
 * whether it has ended.
 *
 * Shared conversations watch a run nobody in this browser started (followRun, run-stream.ts), so
 * there is no CopilotKit agent here to draw it: these few AG-UI events are folded into what the line
 * shows until the run ends and the saved line replaces it.
 *
 * An event can arrive twice on one connection: one already drawn is dropped by its `cpki_event_id`.
 * A join again replays the run from its start, compacted, so each connection folds its own reply
 * (useSharedTurnStreams).
 */

/** An AG-UI event as the gateway's `ag_ui_event` carries it. */
export type AgUiFrameEvent = {
  type: string;
  [key: string]: unknown;
  metadata?: { cpki_event_id?: string };
};

export type RunStep = { id: string; name: string; done: boolean };

export type RunReply = {
  text: string;
  steps: RunStep[];
  ended: "finished" | "failed" | null;
  /** The last event drawn, to join again from. */
  lastEventId: string | null;
  seen: ReadonlySet<string>;
};

export const EMPTY_REPLY: RunReply = {
  text: "",
  steps: [],
  ended: null,
  lastEventId: null,
  seen: new Set(),
};

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

function drawn(reply: RunReply, event: AgUiFrameEvent): RunReply {
  switch (event.type) {
    case "TEXT_MESSAGE_CONTENT":
      return { ...reply, text: reply.text + textOf(event.delta) };
    case "TOOL_CALL_START": {
      const id = textOf(event.toolCallId);
      if (reply.steps.some((step) => step.id === id)) return reply;
      return {
        ...reply,
        steps: [
          ...reply.steps,
          { id, name: textOf(event.toolCallName), done: false },
        ],
      };
    }
    case "TOOL_CALL_END":
    case "TOOL_CALL_RESULT": {
      const id = textOf(event.toolCallId);
      return {
        ...reply,
        steps: reply.steps.map((step) =>
          step.id === id ? { ...step, done: true } : step,
        ),
      };
    }
    case "RUN_FINISHED":
      return { ...reply, ended: "finished" };
    case "RUN_ERROR":
      return { ...reply, ended: "failed" };
    default:
      return reply;
  }
}

export function applyRunEvent(
  reply: RunReply,
  event: AgUiFrameEvent,
): RunReply {
  const id = event.metadata?.cpki_event_id;
  if (id === undefined) return drawn(reply, event);
  if (reply.seen.has(id)) return reply;
  return {
    ...drawn(reply, event),
    lastEventId: id,
    seen: new Set(reply.seen).add(id),
  };
}
