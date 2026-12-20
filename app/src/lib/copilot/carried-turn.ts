import { EventType, type Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import { equalJitter } from "@openbot/shared/retry-wait";
import { type ChannelWork, conversationWorkNow } from "@/lib/channels/queries";
import { client } from "@/lib/client";
import {
  currentOrganizationId,
  organizationHeaders,
} from "@/lib/organizations/current";
import { withoutWaitingPlaceholders } from "./approval-context";
import { joinWithin } from "./join-thread";
import {
  askRunGoing,
  askRunLiveness,
  type RunLiveness,
  SILENT_AFTER_ASKS,
  watchQuietRun,
} from "./quiet-run";
import { realtimeTrouble } from "./realtime-trouble";
import { followLastRun } from "./stopped-turn";

/**
 * A turn the server carries on by itself.
 *
 * The server runs a Bot's computer steps in the run, as it does for routines and tasks, and it can
 * carry a person's turn on in a run of its own: past the most steps one run takes, past a run's
 * deadline, or on another server after the one running it stopped. That run is the server's, started
 * with nobody's browser asking, so the stream of the run this browser started ends before it, and the
 * conversation used to stop where that stream did: no working dot, no steps after it, and on a page
 * that slept through the end, "The Bot stopped before it finished" under a turn that went on to its
 * answer. A browser that hears its run end before the Bot has answered asks the server whether a run
 * is still going in the conversation, and when one is, joins the thread and follows it to its end, as
 * opening the conversation mid-turn does.
 */

/**
 * Whether the Bot has answered the person's latest message: the last thing it said since is words,
 * with no step after them. A turn that ends on a step's answer, or on a step, has not.
 */
export function turnAnswered(messages: readonly Message[]): boolean {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at];
    if (!message) continue;
    if (message.role === "user" || message.role === "tool") return false;
    if (message.role !== "assistant") continue;
    if (message.toolCalls?.length) return false;
    const content = message.content;
    return typeof content === "string" ? content.trim().length > 0 : !!content;
  }
  return false;
}

/**
 * Stop the person's turn in a thread wherever it is: in a run, or carried on by the server between
 * one run and the next, where no run is going for a Stop to reach. The runtime's own stop route,
 * which the server answers before the runtime does by taking the person's carried turn off its
 * queue, and which reaches a run going too. Only the person's own turn is stopped. A Stop the server
 * did not take is said as a failure (`ClientError`), never taken as done.
 */
export async function stopCarriedTurn(
  agentId: string,
  threadId: string,
): Promise<void> {
  await client(
    `/api/copilotkit/agent/${encodeURIComponent(agentId)}/stop/${encodeURIComponent(threadId)}`,
    {
      method: "POST",
      // Stopped in the organization this tab works in, as its runs are (copilot/provider.tsx).
      headers: organizationHeaders(currentOrganizationId()),
      fallback: "Couldn't stop the Bot. Try again.",
    },
  );
}

/**
 * Let go of a run here without stopping it on the server: the steps this browser would take for it
 * are not taken, and no run of this browser's follows it, while the run itself goes on.
 *
 * A RUN LET GO OF IS NOT A RUN THAT ENDED. Letting go of a run's stream ends the browser's copy of
 * the run, and the SDK then takes every step the run asked of this browser that has no result yet,
 * and starts the turn's next run with them. For a run the server is still running, that is a step
 * the server is taking itself (a computer step), taken a second time here from arguments half
 * heard, and a second run started beside the server's own. The SDK's Stop would prevent it but also
 * stops the run on the server, so only its half that belongs to this browser is used: the run's
 * signal here, which the SDK checks before it takes any step.
 */
export function letGoHere(
  copilotkit: object,
  agent: Pick<AbstractAgent, "detachActiveRun">,
): void {
  const handler = (
    copilotkit as {
      runHandler?: { abortAgentRuns?: (agent: unknown) => void };
    }
  ).runHandler;
  try {
    handler?.abortAgentRuns?.(agent);
  } catch {
    // A run already over here has nothing to let go of.
  }
}

/**
 * Whether a conversation's work names the person's own turn, which the server is carrying on with no
 * page open (`turn`), between one run and the next too. Sent only to an app that says it understands
 * it (`conversation-work-turn`, `lib/client.ts`).
 */
export function isTurnWork(entry: { kind: string }): boolean {
  return entry.kind === "turn";
}

/** Whether a conversation's work says the server is carrying the person's turn on. */
export function serverCarriesTurn(
  work: readonly { kind: string }[] | undefined,
): boolean {
  return work?.some(isTurnWork) ?? false;
}

/**
 * Whether the server is running a turn in this conversation's own thread that nobody typed here: the
 * person's turn it carries on, a check-in (a Chief of Staff's first look among them), or a routine
 * firing into the conversation. Each is a run this page can join and stream, as a person's own turn
 * streams. A Bot asked by this one (`handoff`) runs in a thread of its own, so it is not one.
 */
export function serverRunsHere(
  work: readonly { kind: string }[] | undefined,
): boolean {
  return (
    work?.some((entry) => isTurnWork(entry) || entry.kind === "routine") ??
    false
  );
}

/**
 * Whether a turn's messages end on a step's answer. A run the server ends to carry the turn on ends
 * on one, past the last step it answered.
 */
export function endsOnStep(messages: readonly Message[]): boolean {
  return messages.at(-1)?.role === "tool";
}

/**
 * Whether the turn is waiting on the person: a run that ended to ask them something, or a step held
 * for their approval here. Its next run starts when they answer, not before.
 */
export function waitsOnPerson(agent: {
  messages: readonly Message[];
  pendingInterrupts?: readonly unknown[];
}): boolean {
  if ((agent.pendingInterrupts?.length ?? 0) > 0) return true;
  const since = agent.messages.slice(
    agent.messages.findLastIndex((message) => message.role === "user") + 1,
  );
  return withoutWaitingPlaceholders(since).length !== since.length;
}

/**
 * The run the server is carrying this conversation's turn on in: the run going there now, when it is
 * not `heard`, the run this browser is already hearing. Null when no run is going, or when the server
 * can't say.
 */
export async function carriedRun(
  conversationId: string,
  heard: string | null,
  ask: typeof askRunGoing = askRunGoing,
): Promise<string | null> {
  const going = await ask(conversationId);
  if (going.liveness !== "live" || !going.runId) return null;
  return going.runId === heard ? null : going.runId;
}

/**
 * The conversation's work with the person's turn the page knows the server holds (`awaitHeldTurn`)
 * in it, when the work the page was told of does not list one.
 */
export function withHeldTurn<Work extends { kind: string }>(
  work: Work[] | undefined,
  held: Work | null,
): Work[] | undefined {
  if (held === null || serverCarriesTurn(work)) return work;
  return [...(work ?? []), held];
}

/** How soon a page waiting on a turn the server holds first asks again, and the longest it waits. */
export const HELD_FIRST_LOOK_MS = 400;
export const HELD_LOOK_CAP_MS = 5_000;
/** Reads of the conversation in a row that may go unanswered before the page stops waiting. */
export const HELD_UNANSWERED_READS = 12;

/**
 * What came of waiting on a turn the server holds: a run is `going` in the conversation, to follow;
 * the server `carried` the turn on in a run that started and ended between two looks (`runId`, to
 * ask how it ended and read back); or `none`, when the server no longer holds the turn, never did,
 * or `stopped` says the turn is no longer this page's to wait for.
 */
export type HeldTurn =
  | { state: "going" }
  | { state: "carried"; runId: string }
  | { state: "none" };

/**
 * Wait, for as long as the server holds the person's turn, for the run that carries it on.
 *
 * A RUN CUT OFF WITH ITS SERVER IS NOT A TURN OVER. The server holds a person's turn on its queue
 * from the turn's first model call, and when the server running it dies, another takes the turn up
 * once it sees the first is gone: within half a minute, or up to a few minutes when only the lease
 * says so. Meanwhile no run is going, and the server that died says nothing more, so the page that
 * asked once whether a run was going heard none and said the turn was interrupted, with Continue,
 * over a turn the server went on to answer. The conversation's own read says the server holds the
 * turn (`turn` work), so while it does the page waits, asking again soon and less often the longer
 * none comes, as the leaders' clients re-attach to a run by its id and stream what they missed.
 *
 * AND A RUN THAT CAME AND WENT BETWEEN TWO LOOKS STILL CARRIED THE TURN. Found in the two-server kill
 * test: the server killed mid-step, the step's answer was read from the step ledger, and the run that
 * carried the turn to its answer took 0.6 s, between two of the page's asks five seconds apart. The
 * page heard the turn let go with no run going and said it was interrupted, under the answer. So when
 * the server lets the turn go, the last run it names is asked about: one newer than the run the page
 * was waiting after is the run that carried the turn on. In the same test the carrying run had come
 * and gone before the page looked at all, while it was still asking how the run cut off here ended;
 * so the run the turn was cut off in (`cut`), not whatever ran last when the page started waiting,
 * is what a newer run is told from.
 */
export async function awaitHeldTurn({
  conversationId,
  stopped,
  onHeld,
  ask = askRunGoing,
  work = conversationWorkNow,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  cut = null,
}: {
  conversationId: string;
  stopped: () => boolean;
  /** Told the turn the server holds, once, when the page starts waiting on it. */
  onHeld?: (turn: ChannelWork) => void;
  ask?: typeof askRunGoing;
  work?: (conversationId: string) => Promise<readonly ChannelWork[] | null>;
  wait?: (ms: number) => Promise<void>;
  /**
   * The run this page's turn was cut off in, when the page heard it start. Any other run the server
   * names as the thread's last since is one that carried the turn on, however soon it ended.
   */
  cut?: string | null;
}): Promise<HeldTurn> {
  const NONE = { state: "none" } as const;
  let held = false;
  let unanswered = 0;
  /*
   * The run a newer one is told from: the one the turn was cut off in, or, when the page never heard
   * it start, the last run the server named when the page started waiting.
   */
  let before: string | null | undefined = cut ?? undefined;
  for (let waitMs = HELD_FIRST_LOOK_MS; ; ) {
    if (stopped()) return NONE;
    const going = await ask(conversationId);
    if (going.liveness === "live") return { state: "going" };
    if (before === undefined && going.lastRun !== undefined)
      before = going.lastRun?.id ?? null;
    const now = await work(conversationId);
    if (now === null) {
      // A server that can't say: asked again while the turn was held, for a while.
      if (!held || ++unanswered >= HELD_UNANSWERED_READS) return NONE;
    } else {
      unanswered = 0;
      const turn = now.find(isTurnWork);
      if (!turn) {
        /*
         * Not held (any more): asked once more, as the run that carried it may have ended since the
         * last look, or before the page looked at all, while it was still asking about the run cut
         * off here. Only against the run it was cut off in when the page never saw it held: a run
         * named when the page started waiting may itself be the one that carried it.
         */
        if (stopped() || (!held && !cut)) return NONE;
        const after = await ask(conversationId);
        if (after.liveness === "live") return { state: "going" };
        const last = after.lastRun?.id;
        return last && before !== undefined && last !== before
          ? { state: "carried", runId: last }
          : NONE;
      }
      if (!held) {
        held = true;
        onHeld?.(turn);
      }
    }
    // Spread at random under the doubling wait: every tab the dead server cut off asks, not at once.
    await wait(equalJitter(waitMs));
    waitMs = Math.min(waitMs * 2, HELD_LOOK_CAP_MS);
  }
}

/**
 * Join the thread and follow the run going in it to its end, as a page that comes back mid-turn
 * does: what ran while this browser was not hearing it is replayed, and the rest streams in.
 *
 * Watched as a run this browser started is (`watchQuietRun`): gone quiet, the server is asked whether
 * the conversation still has a run, and a run that is over, or a server that can't say, ends the
 * join. Says which run it last heard start, to ask how it ended, and how the join ended: `joined`
 * when the run's end came down the join.
 */
export async function followCarriedRun({
  agent,
  join,
  conversationId,
  quietMs,
  ask = (id, asked) => askRunLiveness(id, asked),
}: {
  agent: Pick<AbstractAgent, "subscribe" | "detachActiveRun">;
  /** The join itself: the SDK's connect for this agent. */
  join: () => Promise<unknown>;
  conversationId: string;
  quietMs: number;
  ask?: (
    conversationId: string,
    asked?: { answerMs?: number },
  ) => Promise<RunLiveness>;
}): Promise<{
  runId: string | null;
  ended: "joined" | "over" | "unreachable";
}> {
  const last = followLastRun(agent);
  let ended: "joined" | "over" | "unreachable" = "joined";
  let stopKept = () => {};
  try {
    /*
     * A join that goes silent while the run goes on is joined again (`SILENT_AFTER_ASKS`): the
     * service that carries the run's events can stop sending them to this browser without closing
     * the join, and the run is then followed by a join that brings nothing.
     */
    for (let silent = true; silent; ) {
      silent = false;
      await joinWithin({
        connect: join(),
        // Kept from the start: there is a run to follow, which is why this was asked for.
        deadline: Promise.resolve(),
        detach: () => agent.detachActiveRun(),
        answering: () => true,
        keptUntil: () => {
          const quiet = watchQuietRun({
            ask: (asked) => ask(conversationId, asked),
            quietMs,
            silentAfter: SILENT_AFTER_ASKS,
            // Its socket gone, which can't come back on its spent token: joined again at once.
            realtime: realtimeTrouble(agent),
            // What the server says of the run elsewhere reaches this watch too (`run-truth.ts`).
            conversationId,
          });
          const hearing = agent.subscribe({
            onEvent: ({ event }) => {
              if (
                event.type === EventType.RUN_FINISHED ||
                event.type === EventType.RUN_ERROR
              )
                quiet.rest();
              else quiet.heard();
            },
          });
          stopKept = () => {
            quiet.stop();
            hearing.unsubscribe();
          };
          return quiet.over.then((outcome) => {
            if (outcome === "silent") silent = true;
            else ended = outcome;
            hearing.unsubscribe();
          });
        },
      });
      stopKept();
    }
  } catch {
    // A join that throws is a join that is over; the thread is read back by the caller either way.
  } finally {
    stopKept();
    last.stop();
  }
  return { runId: last.runId(), ended };
}

/**
 * Follow the turn for as long as the server carries it on in runs of its own, one after another, and
 * say which run it was last in: null when the server carried nothing on. Stops at the Bot's answer, at
 * a join that ended without hearing its run end, or when `stopped` says the turn is no longer this
 * browser's to follow.
 */
export async function followServerTurn({
  agent,
  conversationId,
  heard,
  join,
  quietMs,
  stopped,
  ask = askRunGoing,
}: {
  agent: Pick<AbstractAgent, "subscribe" | "detachActiveRun" | "messages">;
  conversationId: string;
  /** The run this browser is already hearing, or last heard, which is not the server's next one. */
  heard: string | null;
  join: () => Promise<unknown>;
  quietMs: number;
  stopped: () => boolean;
  ask?: typeof askRunGoing;
}): Promise<string | null> {
  let last: string | null = null;
  let known = heard;
  for (;;) {
    if (stopped()) return last;
    const next = await carriedRun(conversationId, known, ask);
    if (next === null) return last;
    const followed = await followCarriedRun({
      agent,
      join,
      conversationId,
      quietMs,
    });
    last = followed.runId ?? next;
    known = last;
    if (followed.ended !== "joined" || turnAnswered(agent.messages))
      return last;
  }
}
