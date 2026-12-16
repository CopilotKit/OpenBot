/**
 * One Bot run's reply in a shared conversation, as the gateway streams it: the words so far, the steps it has taken,
 * and whether it has ended. The web app's fold (app/src/lib/live/run-reply.ts), event for event.
 *
 * A member watches a run nobody on this phone started (./run-follow.ts), so these few AG-UI events are folded into
 * what the line shows until the run ends and the saved line replaces it. An event that arrives twice on one connection
 * is dropped by its `cpki_event_id`. A join again replays the run from its start, so each connection folds its own.
 */

/** An AG-UI event as the gateway's `ag_ui_event` carries it. */
export type RunEvent = {
  type: string;
  [key: string]: unknown;
  metadata?: { cpki_event_id?: string };
};

export type RunStep = { id: string; name: string; done: boolean };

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
