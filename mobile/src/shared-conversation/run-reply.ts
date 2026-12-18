/**
 * One Bot run's reply in a shared conversation, as the gateway streams it: the words so far, the steps it has taken,
 * and whether it has ended. The web app's fold (app/src/lib/live/run-reply.ts), event for event.
 *
 * A member watches a run nobody on this phone started (./run-follow.ts), so these few AG-UI events are folded into
 * what the line shows until the run ends and the saved line replaces it. An event that arrives twice on one connection
 * is dropped by its `cpki_event_id`. A join again replays the run from its start, so each connection folds its own.
 */
import { withoutOpenBotNotes } from "../shared-copy/tool-name";

/** An AG-UI event as the gateway's `ag_ui_event` carries it. */
export type RunEvent = {
  type: string;
  [key: string]: unknown;
  metadata?: { cpki_event_id?: string };
};

/**
 * One tool call of the run, as far as it has come: its arguments as they stream (TOOL_CALL_ARGS deltas, joined), and
 * what it answered once TOOL_CALL_RESULT says. `done` is its arguments in (TOOL_CALL_END) or its answer. A shared line
 * draws each step as a conversation of one draws that call (./line-draws.ts), so a chart is drawn while its arguments
 * arrive and the saved line takes its place after.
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
  seen: ReadonlySet<string>;
};

export const EMPTY_REPLY: RunReply = {
  text: "",
  steps: [],
  ended: null,
  seen: new Set(),
};

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * A tool's answer as a saved step reads one: its text without OpenBot's notes to the model (../shared-copy/tool-name),
 * or a connected Bot's parts as JSON.
 */
const resultOf = (value: unknown) =>
  typeof value === "string"
    ? withoutOpenBotNotes(value)
    : value === undefined || value === null
      ? ""
      : JSON.stringify(value);

function withStep(
  reply: RunReply,
  event: RunEvent,
  change: (step: RunStep) => RunStep,
): RunReply {
  const id = textOf(event.toolCallId);
  if (!reply.steps.some((step) => step.id === id)) return reply;
  return {
    ...reply,
    steps: reply.steps.map((step) => (step.id === id ? change(step) : step)),
  };
}

function drawn(reply: RunReply, event: RunEvent): RunReply {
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
      const delta = textOf(event.delta);
      if (!delta) return reply;
      return withStep(reply, event, (step) => ({
        ...step,
        arguments: step.arguments + delta,
      }));
    }
    case "TOOL_CALL_END":
      return withStep(reply, event, (step) => ({ ...step, done: true }));
    case "TOOL_CALL_RESULT": {
      const result = resultOf(event.content);
      return withStep(reply, event, (step) => ({
        ...step,
        done: true,
        result,
      }));
    }
    case "RUN_FINISHED":
      return { ...reply, ended: "finished" };
    case "RUN_ERROR":
      return { ...reply, ended: "failed" };
    default:
      return reply;
  }
}

export function applyRunEvent(reply: RunReply, event: RunEvent): RunReply {
  const id = event.metadata?.cpki_event_id;
  if (id === undefined) return drawn(reply, event);
  if (reply.seen.has(id)) return reply;
  return { ...drawn(reply, event), seen: new Set(reply.seen).add(id) };
}

/**
 * The words a running line shows: the stream's, once they have caught up with the saved ones (it replays from the
 * run's start, so it outgrows them); the saved ones otherwise, as a read while the stream was down may bring more.
 */
export function shownText(saved: string, live: RunReply | undefined): string {
  const streamed = live?.text ?? "";
  return streamed && streamed.length >= saved.length ? streamed : saved;
}
