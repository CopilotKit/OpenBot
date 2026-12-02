import { EventType } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";

/**
 * A Bot's words that a caught-up stream would have drawn out of order are left out, and the turn is
 * read back from the thread once it is over.
 *
 * FOUND ON OPENBOT CLOUD (1.2.7), in Safari on a phone on a mobile network, with the page in front of
 * the person all along: a reply drew as pieces of the right words, out of order and with gaps ("**
 * helps build AWS'sInventaws/6ki 's briefiro session the us, Quick be with I own ** can app its"),
 * and stayed that way until a reload, which read it whole.
 *
 * WHAT HAPPENS. The socket a run's events come down drops part way through the reply and connects
 * again: on its own, or by a join of the page's own when nothing reaches it (`SILENT_AFTER_ASKS`).
 * The gateway answers a join while the run goes on with what it has stored of the reply so far, in
 * one block: the pieces of a batch are stored out of order, so the block holds some of the reply's
 * pieces scattered through it, and every later piece numbered below the highest one in it is dropped
 * as already sent (`broken-stream.ts`). A join that starts the run from its beginning also sends
 * pieces this page already drew. Each was added onto the reply already on screen, and the run then
 * ended as any other, with nothing to put the reply right.
 *
 * WHAT IS DONE HERE. Every event the gateway sends carries its number in the run
 * (`metadata.cpki_event_seq`), one after another. A piece of a Bot's words is drawn only when it is
 * the next number after the last event heard: one numbered at or below a piece of the same words
 * already drawn is drawn already, and one that skips ahead is the gateway's block. Either says the stream was caught up (`caughtUp`), and is left out. What
 * is drawn is then always some of the stored reply, in its order, so the read-back that puts a broken
 * stream right (`readBack` in `mergeStoredMessages`) puts this one right too: the store's copy is the
 * longer, and wins. A stream with no numbers (a self-hosted runtime's own) is left exactly as it is.
 */

/** The number the gateway gives an event in its run, when it gives one. */
export function eventSeq(event: unknown): number | null {
  const metadata = (event as { metadata?: unknown } | null)?.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  const seq = (metadata as { cpki_event_seq?: unknown }).cpki_event_seq;
  return typeof seq === "number" && Number.isFinite(seq) ? seq : null;
}

/**
 * The rule, on its own: told each numbered event in the order it arrives, says whether a piece of a
 * Bot's words is to be drawn. Exported for its tests.
 */
export function caughtUpText(): {
  /** Whether this event is to be drawn: false only for a piece of words a catch-up sent. */
  take: (event: { type: string; messageId?: string }, seq: number) => boolean;
  /** Whether any piece was left out: the turn is to be read back once it is over. */
  caughtUp: () => boolean;
} {
  // The number of the last event heard, and of the last piece drawn of each message.
  let last: number | null = null;
  const drawn = new Map<string, number>();
  let caughtUp = false;
  return {
    take: (event, seq) => {
      const previous = last;
      last = seq;
      // A run's start is numbered from nothing again: the next run of the turn, or a join's replay.
      if (event.type === EventType.RUN_STARTED) return true;
      if (event.type !== EventType.TEXT_MESSAGE_CONTENT || !event.messageId)
        return true;
      const before = drawn.get(event.messageId);
      if (before !== undefined && seq <= before) {
        // Drawn already: a join replaying the run from its start.
        caughtUp = true;
        return false;
      }
      if (previous !== null && seq > previous + 1) {
        // Skipped ahead: the block of what the gateway had stored, scattered and with gaps.
        caughtUp = true;
        return false;
      }
      drawn.set(event.messageId, seq);
      return true;
    },
    caughtUp: () => caughtUp,
  };
}

/**
 * Watch an agent's streams for a catch-up, from now until `stop`, leaving out the pieces of words it
 * would draw out of order. Subscribed after the turn's other listeners, it still lets them hear every
 * event: only the drawing of a left-out piece is stopped.
 */
export function guardCaughtUpText(agent: Pick<AbstractAgent, "subscribe">): {
  caughtUp: () => boolean;
  stop: () => void;
} {
  const rule = caughtUpText();
  // The events heard and found to be left out, until their words would be drawn.
  const leftOut = new WeakSet<object>();
  const subscription = agent.subscribe({
    onEvent: ({ event }) => {
      const seq = eventSeq(event);
      if (seq === null) return;
      if (!rule.take(event as { type: string; messageId?: string }, seq))
        leftOut.add(event);
    },
    onTextMessageContentEvent: ({ event }) =>
      leftOut.has(event) ? { stopPropagation: true } : undefined,
  });
  return {
    caughtUp: rule.caughtUp,
    stop: () => subscription.unsubscribe(),
  };
}
