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

/**
 * One tool call of the run, as far as it has come: its arguments as they stream (TOOL_CALL_ARGS
 * deltas, joined), and what it answered once TOOL_CALL_RESULT says. `done` is its arguments in
 * (TOOL_CALL_END) or its answer. A shared line draws each step as the conversation of one draws that
 * call, so a chart is drawn while its arguments arrive and the saved line takes its place after.
 */
export type RunStep = {
  id: string;
  name: string;
  done: boolean;
  arguments: string;
  result?: string;
};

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

/** A tool's answer as the transcript reads one: its text, or a connected Bot's parts as JSON. */
const resultOf = (value: unknown) =>
  typeof value === "string"
    ? value
    : value === undefined || value === null
      ? ""
      : JSON.stringify(value);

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
          {
            id,
            name: textOf(event.toolCallName),
            done: false,
            arguments: "",
          },
        ],
      };
    }
    case "TOOL_CALL_ARGS": {
      const id = textOf(event.toolCallId);
      const delta = textOf(event.delta);
      if (!delta) return reply;
      return {
        ...reply,
        steps: reply.steps.map((step) =>
          step.id === id
            ? { ...step, arguments: step.arguments + delta }
            : step,
        ),
      };
    }
    case "TOOL_CALL_END": {
      const id = textOf(event.toolCallId);
      return {
        ...reply,
        steps: reply.steps.map((step) =>
          step.id === id ? { ...step, done: true } : step,
        ),
      };
    }
    case "TOOL_CALL_RESULT": {
      const id = textOf(event.toolCallId);
      const result = resultOf(event.content);
      return {
        ...reply,
        steps: reply.steps.map((step) =>
          step.id === id ? { ...step, done: true, result } : step,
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
