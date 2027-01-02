import {
  createConversationJoinToken,
  getConversationRun,
  getConversationRunStatus,
} from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { FAILURE_WORDS } from "./failure-words";
import type { RealtimeTrouble } from "./realtime-trouble";
import { onServerSaysNoRun, runUnheard } from "./run-truth";
import type { TurnEnding } from "./stopped-turn";

/**
 * A run that has gone quiet, and whether it is still a run.
 *
 * FOUND IN TESTING, with the service that carries a conversation's events stalled mid-run. The Bot's
 * reply stopped half written and the step under it said "Running", with Stop up, for as long as
 * anybody watched. The server had given the run up after a minute. Nothing told this browser,
 * because a run's events reach it by that same service, and a run that ends without its last event
 * looks exactly like one that is thinking.
 *
 * SILENCE IS NOT THE SIGNAL. A Bot can think, or wait on an app, for minutes. After
 * {@link QUIET_RUN_MS} with nothing arriving, the server is ASKED whether the conversation still
 * has a run going, and asked again every {@link QUIET_RUN_MS} while it says yes. Only its answer
 * ends the turn: no run going, or no answer at all.
 */

/** How long nothing may arrive from a run before the server is asked about it. */
export const QUIET_RUN_MS = 45_000;

/**
 * The quiet period the conversation screen watches with. Always {@link QUIET_RUN_MS}; a test of the
 * whole screen shortens it, since nothing else can wait out three quarters of a minute.
 */
export const quietRunPeriod = { ms: QUIET_RUN_MS };

/**
 * How long the server is given to answer. Past this it has not answered.
 *
 * A SLOW ANSWER IS STILL AN ANSWER. Found on OpenBot Cloud: a Bot handed its work to five subagents
 * at once, and while they worked the server running the run took 10 to 30 seconds to answer anything.
 * The page gave each ask 15 seconds, so the server's answers that the run was going came too late to
 * count, three in a row ended the turn, and a run that went on to succeed was shown as stopped. A
 * minute is twice the 30 seconds after which the page itself calls a request slow
 * (`lib/desktop/problems.ts`), and a server that has not answered in that time is not answering.
 * A server that is down answers at once with a failure, so it is told sooner than that.
 */
export const LIVENESS_ANSWER_MS = 60_000;

/**
 * ONE ASK THE SERVER COULD NOT ANSWER IS NOT THE END OF THE RUN. Found on OpenBot Cloud: a long
 * answer across four apps went quiet on a slow app, the one ask about it never reached a server,
 * and the turn ended "lost touch" while the run went on, unharmed, on a server that was up all along.
 * Opened again, the conversation showed the run as it was and the notice and its Continue were gone.
 * So an ask that is not answered is asked again {@link UNANSWERED_RETRY_MS} later, and only
 * {@link UNANSWERED_TRIES} in a row end the turn: twenty seconds of a server that refuses every
 * ask, longer than a dropped connection or a server being replaced, and over three minutes of one
 * that leaves every ask unanswered.
 */
export const UNANSWERED_RETRY_MS = 10_000;
export const UNANSWERED_TRIES = 3;

/**
 * What the server said: the conversation has a run going, it has none, or it could not say (it
 * refused, failed, or did not answer in time).
 */
export type RunLiveness = "live" | "over" | "unreachable";

/**
 * How a quiet watch ends: the run is over, the server can't be asked, or (for a watch told to look
 * for it, `silentAfter`) the run is going on the server while nothing of it reaches this browser.
 */
export type QuietEnding = Exclude<RunLiveness, "live"> | "silent";

/**
 * A RUN GOING THAT THIS BROWSER CANNOT HEAR IS JOINED AGAIN. Found on OpenBot Cloud, in a phone's
 * browser: a long answer with a subagent for each row of a table stopped reaching the page about a
 * minute in, on a step still marked "In progress", with Stop up. The run went on for thirteen more
 * minutes on the server, ran its subagents and answered, and every 45 seconds the page asked the
 * server, heard "a run is going", and went on waiting on a stream that brought nothing. The run's
 * events reach this browser by a service that can stop sending them without closing anything, so
 * waiting is no remedy. So when a quiet run is going on the server, the page joins the thread again:
 * what it missed is replayed and the rest streams in. Joining again is harmless when the run was only
 * thinking or waiting on an app: nothing is replayed, and the join goes on carrying the run.
 */
export const SILENT_AFTER_ASKS = 1;

/**
 * Said under a turn that was stopped before the Bot finished: by the person's Stop, or on the
 * server. A stop is not a failure, so it is said quietly, as AI Studio says "You stopped this
 * response" and Claude Code "Interrupted by user". Its work stands, and the person carries on by
 * typing.
 */
export const TURN_STOPPED =
  "The Bot was stopped before it finished. What it saved is shown here.";

/** Said under a turn whose run ended without telling this browser. */
export const RUN_ENDED_UNHEARD = FAILURE_WORDS.endedUnheard.words;

/**
 * Said under a turn whose run could not be asked about. It does not say the message was sent: a
 * run that never started goes quiet the same way, and nothing here can tell the two apart.
 */
export const RUN_UNREACHABLE = FAILURE_WORDS.unreachable.words;

/**
 * What a join token says about the conversation it is for: the run in progress, or none, and the
 * thread's last run and how it ended, from a server that says it (`lastRun`).
 */
type Joined = {
  runId: string | null;
  lastRun?: {
    id: string;
    outcome: string | null;
    endedAt: string | null;
  } | null;
};

/**
 * The thread's last run as the server keeps it: its id, how it ended (null while it is going, or
 * when it ended without saying how) and when. Null when the server keeps no run of the thread.
 * Undefined when the server did not say, as one from before `lastRun` does not, or when it was not
 * reached.
 */
export type LastRun =
  | { id: string; outcome: string | null; endedAt: string | null }
  | null
  | undefined;

/**
 * Ask whether this conversation has a run going (the API's getConversationRunStatus): its answer
 * names the run in progress, or none, and the thread's last run. A conversation no Bot has run in
 * yet has no run going either.
 *
 * A READ, NOT A WRITE THAT REFUSES. Found on staging, 1 Jan 2027: this asked by making a join token
 * (createConversationJoinToken) and throwing it away. For a conversation nobody had run in yet, as
 * every new chat is when its first message goes out, the token was refused with a 409, and the
 * browser logged the refusal as an error on every first message. Nothing to join is right for a
 * join, but "no run yet" is an ordinary answer to this question, and the read gives it as one (a
 * 200 with no run), as a chat client asked whether a reply is streaming says "none" (the AI SDK's
 * resume answers 204). A server that refuses anyway (a test's own `join`) still counts as no run.
 */
/**
 * The read, or, from a server before it that doesn't know the read's address (404 or 405), the join
 * token asked as it was before, so an app newer than its server still tells a run going.
 */
async function readRunStatus(id: string, signal: AbortSignal): Promise<Joined> {
  try {
    return await getConversationRunStatus(organizationId(), id, undefined, {
      signal,
    });
  } catch (error) {
    if (
      !(error instanceof ClientError) ||
      (error.status !== 404 && error.status !== 405) ||
      error.code === "CONVERSATION_NOT_FOUND"
    )
      throw error;
    return createConversationJoinToken(
      organizationId(),
      id,
      // Each ask is its own: the answer is about now.
      { "Idempotency-Key": idempotencyKey() },
      undefined,
      { signal },
    );
  }
}

export async function askRunLiveness(
  conversationId: string,
  options: {
    /** The API's join-token operation; a test gives its own. */
    join?: (conversationId: string, signal: AbortSignal) => Promise<Joined>;
    answerMs?: number;
  } = {},
): Promise<RunLiveness> {
  return (await askRunGoing(conversationId, options)).liveness;
}

/**
 * The same ask, with the run it names: the run going in the conversation, when there is one. A run
 * the server carries a turn on in is a run of its own, started on the server, so a browser that
 * knows which run it last heard can tell the server's next run from its own (`carried-turn.ts`).
 */
export async function askRunGoing(
  conversationId: string,
  options: {
    /** The API's join-token operation; a test gives its own. */
    join?: (conversationId: string, signal: AbortSignal) => Promise<Joined>;
    answerMs?: number;
  } = {},
): Promise<{ liveness: RunLiveness; runId: string | null; lastRun?: LastRun }> {
  const join = options.join ?? readRunStatus;
  const answerMs = options.answerMs ?? askTimes.answerMs;
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), answerMs);
  try {
    const joined = await Promise.race([
      join(conversationId, giveUp.signal),
      // A request that ignores its signal has still not answered.
      new Promise<null>((resolve) => {
        giveUp.signal.addEventListener("abort", () => resolve(null), {
          once: true,
        });
      }),
    ]);
    if (joined === null) return { liveness: "unreachable", runId: null };
    // Read only in the shape it is written: anything else is a server that didn't say.
    const said = joined.lastRun;
    const lastRun: LastRun =
      said === null
        ? null
        : said &&
            typeof said.id === "string" &&
            said.id &&
            (typeof said.outcome === "string" || said.outcome === null)
          ? {
              id: said.id,
              outcome: said.outcome,
              endedAt: typeof said.endedAt === "string" ? said.endedAt : null,
            }
          : undefined;
    return typeof joined.runId === "string"
      ? { liveness: "live", runId: joined.runId || null, lastRun }
      : { liveness: "over", runId: null, lastRun };
  } catch (error) {
    return {
      liveness:
        error instanceof ClientError &&
        error.code === "CONVERSATION_NOT_STARTED"
          ? "over"
          : "unreachable",
      runId: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How a run this browser stopped hearing turned out, as the server keeps it: it finished, it waits on
 * the person (it ended to ask them: an approval, a question), it stopped part way (failed, or was
 * stopped), it has no ending yet (`going`: still running, or ended without saying how), or the server
 * can't say.
 *
 * WAITING IS NOT STOPPED. Found in the side by side with Claude (OpenBot Cloud, 2026-12-04): a Bot
 * asked to set a highlight on a sheet, the card asked the person, and while it waited the conversation
 * said "The Bot stopped before it finished" with Continue. The server keeps a run that ended to ask a
 * person as `interrupted` (getConversationRun), and this page read that as a run that stopped. The
 * card on the screen is the turn's state then; when the person answers, the server carries it on.
 *
 * NOR IS A RUN THAT WAS STOPPED A RUN THAT FAILED. Found in the ChatGPT parity run on staging
 * (2026-12-12, NX-23 and NX-14): the person pressed Stop on two turns. One was the page's own run and
 * said nothing; the other was a run the page followed, which the server then kept as `cancelled`, and
 * the page read that as a run cut off and said "The Bot stopped before it finished", with Continue. A
 * run the server keeps as `cancelled` is `cancelled` here, said as a stop, quietly, as every other
 * stop is (`TURN_STOPPED`).
 */
export type RunEnding =
  | "finished"
  | "waiting"
  | "stopped"
  | "cancelled"
  | "going"
  | "unknown";

/**
 * Whether a run ended without stopping part way: it answered, or it waits on the person. Neither is
 * said to have stopped, and neither gets Continue.
 */
export function endedWhole(ending: RunEnding): boolean {
  return ending === "finished" || ending === "waiting";
}

/**
 * NO RUN GOING IS NOT THE SAME AS A RUN THAT STOPPED. Found on OpenBot Cloud in a phone's web view:
 * a long answer at the highest reasoning level finished, and its last events never reached the
 * phone, which had slept through them. When it woke, the quiet watch's time was long up, the server
 * said the conversation had no run going, and the turn ended "The Bot stopped before it finished"
 * with Continue, under the whole answer read back from the thread.
 *
 * So once the server says no run is going, it is asked how the run this browser last heard start
 * ended (the API's getConversationRun), and only a run that finished is shown as finished. One the
 * server keeps no ending for yet is asked again {@link RUN_ENDING_RETRY_MS} later: the server
 * writes a run's ending as the run ends, which can be a moment after it stops counting it as going.
 *
 * AND A MOMENT CAN BE LONG. Found on OpenBot Cloud, with the server slow to answer anything while a
 * Bot's subagents worked: the server writes a run's ending without waiting for it, so a server that
 * is slow writes it late, and the page that heard the run finish and asked twice, two seconds apart,
 * was told nothing both times and said the Bot had stopped. So a run with no ending yet is asked
 * about {@link UNANSWERED_TRIES} times more, the last {@link UNANSWERED_RETRY_MS} apart, and an ask
 * the server does not answer (no answer in time, a failure of its own) is asked again the same way,
 * as a quiet run's is. A run whose server stopped under it keeps no ending at all, and is said to
 * have stopped about twenty seconds later than it was.
 */
export const RUN_ENDING_RETRY_MS = 2_000;

/**
 * A PAGE SHOWN AGAIN ASKS SOON, NOT A WHOLE QUIET PERIOD LATER. Found on OpenBot Cloud, in Safari on a
 * phone: a person sent a message and went to another app for a few seconds while the run went on. The
 * run finished on the server in 39 seconds, but its socket had dropped while the page was hidden and
 * nothing more of it reached the page. Shown again, the page waited out a whole quiet period from the
 * moment it was shown, and threw away an answer that was already on its way because the page was
 * shown while it was asked. So the conversation sat on "Thinking" with two of its five steps and Stop
 * up for most of a minute after it was in front of the person, then everything appeared at once.
 *
 * Shown again, the page waits this long for its socket to connect again and bring what it missed,
 * then asks the server. Anything that arrives meanwhile is heard as usual and starts the full quiet
 * over. A run that finished is then read back whole and shown as finished. Five seconds covers the
 * socket's own reconnect, with a fresh join token, several times over.
 *
 * A RUN STILL GOING IS NOT JOINED AGAIN ON THAT ASK. A "going" answer to it used to end the watch as
 * silent (`SILENT_AFTER_ASKS`), so a phone whose socket was still coming back on a mobile network
 * joined the thread again in the middle of the reply, beside the socket's own rejoin, for nothing it
 * needed (found by Tyler against 1.2.7). Five seconds says nothing of a run that nothing reaches: it
 * is asked about again a whole quiet period later, as any quiet run is, and joined again only then.
 */
export const WAKE_ASK_MS = 5_000;

/**
 * A SOCKET THAT IS GONE IS JOINED AGAIN AT ONCE, WITH A FRESH TOKEN. The socket a run's events come
 * down can't come back by itself on the join token it opened with: the gateway takes a token once
 * (`realtime-trouble.ts`). So when the socket is found gone (`watchQuietRun`'s `realtime`), the
 * server is asked about the run this long after, and a run going that nothing has been heard of
 * since is joined again (`silent`), which asks for a fresh token; a run that ended meanwhile is read
 * back (`over`). Unlike a page shown again (`WAKE_ASK_MS`), this is not a socket that may still be
 * coming back: it is one that can't, unless it already has, and then it is heard and nothing is
 * joined. An ask the server doesn't answer changes nothing here: the quiet watch goes on as before.
 */
export const TROUBLE_ASK_MS = 1_000;

/**
 * How long the server is given to answer that ask. NOT THE QUIET WATCH'S MINUTE
 * ({@link LIVENESS_ANSWER_MS}): an ask on trouble that goes unanswered changes nothing. The quiet
 * watch goes on, and a socket still gone is trouble again a few seconds later
 * (`realtime-trouble.ts`) and asked about again, so this ask waits only as long as a server that is
 * up takes to answer, and the next ask is the one that hears it. Found through a wedged port
 * forward: one ask held for its whole minute was a minute with "Thinking" up and nothing else asked.
 */
export const TROUBLE_ANSWER_MS = 10_000;

/**
 * The times the asks here wait, read as each is asked. Always the values above in the app; a test of
 * the whole screen shortens them with the quiet period (`quietRunPeriod`), at the same scale.
 */
export const askTimes = {
  answerMs: LIVENESS_ANSWER_MS,
  retryMs: UNANSWERED_RETRY_MS,
  endingRetryMs: RUN_ENDING_RETRY_MS,
  wakeMs: WAKE_ASK_MS,
  troubleMs: TROUBLE_ASK_MS,
  troubleAnswerMs: TROUBLE_ANSWER_MS,
};

/**
 * The run a RUN_STARTED names: its `runId`, which is the id the server keeps its ending under. Null
 * for a subagent's start, which is part of a run and not a run of its own.
 */
export function startedRunId(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const { runId, subagentRunId } = event as {
    runId?: unknown;
    subagentRunId?: unknown;
  };
  if (subagentRunId) return null;
  return typeof runId === "string" && runId ? runId : null;
}

/** The run a RUN_FINISHED ends, by the same id. Null for a subagent's end, as for its start. */
export const finishedRunId = startedRunId;

export async function askRunEnding(
  conversationId: string,
  runId: string,
  options: {
    /** The API's getConversationRun; a test gives its own. */
    read?: (
      conversationId: string,
      runId: string,
      signal: AbortSignal,
    ) => Promise<{ run: { outcome: string | null } }>;
    answerMs?: number;
    /** How soon it is asked the second time. */
    retryMs?: number;
    /** How soon it is asked each time after that. */
    laterMs?: number;
    /** How many times it is asked again, at most. */
    tries?: number;
  } = {},
): Promise<RunEnding> {
  const read =
    options.read ??
    ((id: string, run: string, signal: AbortSignal) =>
      getConversationRun(organizationId(), id, run, { signal }));
  const answerMs = options.answerMs ?? askTimes.answerMs;
  const tries = options.tries ?? UNANSWERED_TRIES;
  /*
   * What one ask comes to: an ending, or why there is none yet. No ending kept (`none`), no row for
   * the run (`not kept`: not written yet, or a server from before it kept endings), or no answer.
   */
  const once = async (): Promise<
    RunEnding | "none" | "not kept" | "no answer"
  > => {
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), answerMs);
    try {
      const answered = await Promise.race([
        read(conversationId, runId, giveUp.signal),
        new Promise<null>((resolve) => {
          giveUp.signal.addEventListener("abort", () => resolve(null), {
            once: true,
          });
        }),
      ]);
      if (answered === null) return "no answer";
      const outcome = answered.run.outcome;
      if (outcome === "succeeded") return "finished";
      // It stopped to ask a person (an approval, a missing value): the turn waits on them.
      if (outcome === "interrupted") return "waiting";
      if (outcome === "failed") return "stopped";
      // Stopped, by the person or on the server: no failure (`RunEnding`).
      if (outcome === "cancelled") return "cancelled";
      // Going still, or ended without saying how; any other word is one this app doesn't know.
      return outcome === null ? "none" : "unknown";
    } catch (error) {
      if (!(error instanceof ClientError)) return "no answer";
      if (error.status === 404) return "not kept";
      // The server failing, or too busy: not an answer about the run. Any other refusal is.
      return error.status === 0 ||
        error.status === 408 ||
        error.status === 429 ||
        error.status >= 500
        ? "no answer"
        : "unknown";
    } finally {
      clearTimeout(timer);
    }
  };
  for (let asked = 0; ; asked += 1) {
    const answer = await once();
    if (answer !== "none" && answer !== "not kept" && answer !== "no answer")
      return answer;
    if (asked >= tries) return answer === "none" ? "going" : "unknown";
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        asked === 0
          ? (options.retryMs ?? askTimes.endingRetryMs)
          : (options.laterMs ?? askTimes.retryMs),
      ),
    );
  }
}

/**
 * How long apart a refused turn's record and its run's end may be and still be the same turn. The
 * server keeps the refused turn as its run starts, and the run ends at once.
 */
const REFUSED_WITH_RUN_MS = 120_000;

/**
 * WHETHER A CONVERSATION JUST OPENED ASKS THE SERVER HOW ITS LAST RUN ENDED (`lastRunFailure`), so
 * the note under the last turn comes from what the server keeps, never from the page's memory of a
 * live run. Asked whenever the join isn't the record of that ending:
 * - the join didn't connect, or broke part way (a reload the browser turned away);
 * - it heard the last run start and never end (the events' carrier stalled, and the end was never
 *   written);
 * - IT BROUGHT NO RUN AT ALL. Found by dogfooding: a conversation said "The Bot was stopped" while
 *   open, and opened again it said nothing. Its agent was kept from before, so the join was sent
 *   only what was new, which was nothing, and the stop had been said from the live run's memory.
 * Not where the join's replay, or the kept agent's own end, already said how it ended.
 */
export function asksHowLastRunEnded({
  joined,
  broke,
  running,
  heardRun,
  saidFromReplay,
  saidFromKept,
}: {
  /** The join connected (it may still have broken part way: `broke`). */
  joined: boolean;
  broke: boolean;
  /** The last run the join heard started and has not ended. */
  running: boolean;
  /** The last run the join heard start, or null when it heard none. */
  heardRun: string | null;
  /** The replay said how the last run ended (a failure, a decline, a stop). */
  saidFromReplay: boolean;
  /** The kept agent's own watch said how its turn ended. */
  saidFromKept: boolean;
}): boolean {
  if (!joined || broke) return true;
  if (saidFromReplay || saidFromKept) return false;
  return running || heardRun === null;
}

/**
 * Why the thread's last run ended without finishing, for a conversation opened without hearing its
 * end: the join that would have replayed it ran past its deadline (a reload on a slow link, a phone
 * coming back to a conversation). Null when the last run finished, stopped to ask somebody, or is
 * still going, or when nothing can say. A run that was stopped is said as stopped
 * (`TURN_STOPPED`), quietly: found in Chromium CI, a stopped turn said so live and said nothing
 * once a slow reload left the join's replay unheard, so the same turn read two ways.
 *
 * Read from the server (`lastRun` on the join token: the thread's last run and how it ended, as a
 * thread's status in LangGraph's threads API says whether its last run failed). A failed run is
 * said in its own words where this page heard them (`heardFailure`, for `heardRun`), otherwise in the
 * words the server keeps for it (`why`), and only where it has none as a turn that stopped part way,
 * with Continue. A turn the server refused (`refusedAt`) is drawn under
 * its own message, so its run is not said again here. From a server before `lastRun`, only a failure
 * the kept agent heard itself is said, once the server says that run did not finish.
 */
export async function lastRunFailure({
  conversationId,
  heardByKeptAgent,
  heardRun,
  heardFailure,
  heardCode,
  refusedAt,
  ask = askRunGoing,
  ending = askRunEnding,
  why,
}: {
  conversationId: string;
  /** Whether what was heard was heard by the agent kept from before, not by this join. */
  heardByKeptAgent: boolean;
  heardRun: string | null;
  heardFailure: string | null;
  heardCode?: string;
  /** When each of the conversation's refused turns was kept. */
  refusedAt: () => Promise<string[]>;
  ask?: typeof askRunGoing;
  ending?: (conversationId: string, runId: string) => Promise<RunEnding>;
  /** Why the server says a run failed (`askRunFailure`). */
  why: (
    conversationId: string,
    runId: string,
  ) => Promise<TurnEnding | "refused" | null>;
}): Promise<TurnEnding | null> {
  const stopped = { message: TURN_STOPPED, ending: "stopped" as const };
  const heard =
    heardFailure === null
      ? null
      : { message: heardFailure, ...(heardCode ? { code: heardCode } : {}) };
  const going = await ask(conversationId);
  if (going.liveness !== "over") return null;
  const last = going.lastRun;
  if (last === undefined) {
    if (!heardByKeptAgent || heardRun === null) return null;
    const ended = await ending(conversationId, heardRun);
    if (ended === "cancelled") return stopped;
    return ended === "stopped" ? heard : null;
  }
  if (last?.outcome === "cancelled") return stopped;
  if (last === null || last.outcome !== "failed") return null;
  if (last.id === heardRun && heard !== null) return heard;
  const ended = last.endedAt === null ? Number.NaN : Date.parse(last.endedAt);
  if (Number.isFinite(ended)) {
    const refused = (await refusedAt()).some((at) => {
      const kept = Date.parse(at);
      return (
        Number.isFinite(kept) && Math.abs(ended - kept) <= REFUSED_WITH_RUN_MS
      );
    });
    if (refused) return null;
  }
  const reason = await why(conversationId, last.id);
  if (reason === "refused") return null;
  return reason ?? { message: RUN_ENDED_UNHEARD };
}

/**
 * Watch a run for quiet. `heard` is called for everything that arrives from it, and `rest` when
 * the server's run ends with the turn still going here. After `quietMs`
 * with nothing, `ask` is asked, and again each `quietMs` while it answers "live". The first other
 * answer settles `over`, once, and the watch stops. `stop` ends it with nothing settled.
 *
 * RESTING IS STILL WATCHED, FOR THE SERVER ITSELF. Between two runs of a turn the browser takes a
 * step of its own (it saves a file, runs a command), and that step is a request to the server. Found
 * on a person's 1.1.2 Desktop: the server stopped in the middle of such a step and Docker started it
 * again, and the step's request never came back, so the turn sat on "Thinking" for good with the
 * person's next message queued behind it. No run is expected while resting, so "over" and "live"
 * both mean the server is there and the step is still its own. Only "unreachable" ends a rest.
 *
 * TIME ASLEEP IS NOT QUIET. A phone stops a page it is not showing (the screen locks, another app
 * comes to the front) and drops its socket, and the run's events go on without it. Shown again, the
 * page's socket connects again and is sent what it missed, but the watch's time had run out while
 * it slept, so the server was asked at once, said the run was over, and the turn ended before the
 * rest of the reply could arrive. So a page shown again (`onWake`) gives its socket a moment
 * ({@link WAKE_ASK_MS}) before it asks, and an answer already on its way is about the time asleep,
 * so it is not taken: the server is asked again that moment later. Not a whole quiet period: see
 * {@link WAKE_ASK_MS}.
 */
export function watchQuietRun(options: {
  /**
   * Ask the server whether the run is going. An ask on trouble says how long it waits for the
   * answer (`answerMs`: {@link TROUBLE_ANSWER_MS}); the quiet watch's own asks wait the usual time.
   */
  ask: (asked?: { answerMs?: number }) => Promise<RunLiveness>;
  quietMs?: number;
  /** How long after an ask the server could not answer it is asked again. */
  retryMs?: number;
  /** How many asks in a row it may not answer before the turn is ended as unreachable. */
  unansweredTries?: number;
  /**
   * How many asks in a row may answer that the run is going, with nothing of it heard here, before
   * the watch ends `silent` so the caller can join the thread again (`SILENT_AFTER_ASKS`). Unset,
   * a run going is waited on for as long as the server says so.
   */
  silentAfter?: number;
  /**
   * Calls `wake` whenever the page is shown again after it was hidden, and returns how to stop.
   * The page's own visibility unless a test gives its own.
   */
  onWake?: (wake: () => void) => () => void;
  /** How long after the page is shown again the server is asked ({@link WAKE_ASK_MS}). */
  wakeMs?: number;
  /**
   * The socket the run's events come down, watched for going (`realtime-trouble.ts`): gone, the
   * server is asked {@link TROUBLE_ASK_MS} later, and a run going that has not been heard since ends
   * the watch `silent`, to be joined again with a fresh token. See {@link TROUBLE_ASK_MS}.
   */
  realtime?: RealtimeTrouble;
  /** How long after the socket is found gone the server is asked ({@link TROUBLE_ASK_MS}). */
  troubleMs?: number;
  /** How long an ask on trouble waits for its answer ({@link TROUBLE_ANSWER_MS}). */
  troubleAnswerMs?: number;
  /**
   * The conversation the run is in. Given, what the server says of its run elsewhere reaches the
   * watch (`run-truth.ts`): told no run is going (a message handed mid-turn answered 409), the server
   * is asked at once; and a run the server says is going with nothing of it heard here, on a socket
   * that has gone (`realtime`), is said (`runUnheard`), so the page can say it is reconnecting.
   */
  conversationId?: string;
}): {
  heard: () => void;
  /**
   * The run on the server has ended and the turn is this browser's for now (a step it takes
   * itself, a card the person answers): no run is expected until `heard`, so only a server that
   * stops answering ends the watch.
   */
  rest: () => void;
  stop: () => void;
  over: Promise<QuietEnding>;
} {
  const quietMs = options.quietMs ?? QUIET_RUN_MS;
  const retryMs = options.retryMs ?? askTimes.retryMs;
  const unansweredTries = options.unansweredTries ?? UNANSWERED_TRIES;
  const silentAfter = options.silentAfter;
  const wakeMs = () => options.wakeMs ?? askTimes.wakeMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let asking = false;
  let resting = false;
  // Whether the page was shown again while the server was being asked: its answer is about the
  // time asleep, so the server is asked again soon rather than a whole quiet period later.
  let wokeSince = false;
  // Whether the ask waited for now is the one a page shown again makes: see `onWake` above.
  let wakeAsk = false;
  // The asks in a row the server could not answer.
  let unanswered = 0;
  // The asks in a row that said the run is going, with nothing of it heard here in between.
  let goingUnheard = 0;
  // Whether anything arrived (or the run came to rest) while the server was being asked: its
  // answer is then about a moment that has passed.
  let heardSince = false;
  let settle: (outcome: QuietEnding) => void = () => {};
  const over = new Promise<QuietEnding>((resolve) => {
    settle = resolve;
  });
  const wait = (ms = quietMs, woke = false) => {
    clearTimeout(timer);
    if (stopped) return;
    wakeAsk = woke;
    timer = setTimeout(() => {
      asking = true;
      heardSince = false;
      wokeSince = false;
      const askedResting = resting;
      const askedOnWake = wakeAsk;
      wakeAsk = false;
      void options
        .ask()
        .catch(() => "unreachable" as const)
        .then((answer) => {
          asking = false;
          if (stopped) return;
          if (heardSince) {
            unanswered = 0;
            goingUnheard = 0;
            return wait();
          }
          if (wokeSince) {
            unanswered = 0;
            return wait(wakeMs(), true);
          }
          // While resting no run is expected: a server that answers at all is still taking the step.
          if (askedResting && (answer === "live" || answer === "over")) {
            unanswered = 0;
            return wait();
          }
          // A run going that this browser has not heard a word of since: see `SILENT_AFTER_ASKS`.
          // Not when asked a moment after the page was shown again: see `onWake` above.
          if (answer === "live") {
            unanswered = 0;
            /*
             * SAID AS RECONNECTING ONLY WHEN THE STREAM HAS DROPPED. A run going with nothing heard
             * is most often a Bot thinking, or a long call to its model: seen in real use (12 Dec
             * 2026), "Reconnecting…" stood on the turn's line through every model call over 45
             * seconds, on a socket that answered every ping. Claude Code says it is retrying only
             * while it gets a dropped call through again (code.claude.com/docs/en/errors). The join
             * below still happens; the line says "Reconnecting…" only for a socket gone or wedged.
             */
            if (
              !askedOnWake &&
              options.conversationId !== undefined &&
              options.realtime?.down() === true
            )
              runUnheard(options.conversationId);
            if (
              askedOnWake ||
              silentAfter === undefined ||
              ++goingUnheard < silentAfter
            )
              return wait();
            return end("silent");
          }
          // Not answered: asked again soon, and only a server that stays silent ends the turn.
          if (answer === "unreachable" && ++unanswered < unansweredTries)
            return wait(retryMs);
          end(answer);
        });
    }, ms);
  };
  wait();
  // Not `heard`: a page shown again says nothing of whether the run is resting between runs.
  const forgetWakes = (options.onWake ?? pageWakes)(() => {
    if (stopped) return;
    unanswered = 0;
    if (asking) wokeSince = true;
    else wait(wakeMs(), true);
  });

  /*
   * The socket gone: see `TROUBLE_ASK_MS`. Asked on a timer of its own, so the quiet period and the
   * asks it counts go on as they were whatever the answer.
   */
  const realtime = options.realtime;
  let troubleTimer: ReturnType<typeof setTimeout> | undefined;
  let troubleAsking = false;
  // Whether anything arrived, or the run came to rest, since the socket was last found gone.
  let heardSinceTrouble = false;
  const troubleMs = () => options.troubleMs ?? askTimes.troubleMs;
  const troubleAnswerMs = () =>
    options.troubleAnswerMs ?? askTimes.troubleAnswerMs;
  const end = (outcome: QuietEnding) => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(troubleTimer);
    forgetWakes();
    forgetTrouble();
    forgetNoRun();
    settle(outcome);
  };
  /*
   * THE SERVER SAID NO RUN IS GOING (`serverSaysNoRun`): asked at once, as on trouble, and its answer
   * taken as a quiet period's would be. Not while an ask is out, whose answer is as new.
   */
  const forgetNoRun =
    options.conversationId === undefined
      ? () => {}
      : onServerSaysNoRun(options.conversationId, () => {
          if (stopped || asking) return;
          wait(0);
        });
  const askOnTrouble = () => {
    troubleTimer = undefined;
    if (stopped || resting || heardSinceTrouble || troubleAsking || !realtime)
      return;
    if (!realtime.down()) return;
    troubleAsking = true;
    void options
      .ask({ answerMs: troubleAnswerMs() })
      .catch(() => "unreachable" as const)
      .then((answer) => {
        troubleAsking = false;
        if (stopped || resting || heardSinceTrouble) return;
        // A run going, nothing of it heard, and the socket still gone: joined again.
        if (answer === "live" && realtime.down()) {
          if (options.conversationId !== undefined)
            runUnheard(options.conversationId);
          return end("silent");
        }
        // The run ended while nothing of it could reach here: read back now, not a quiet period on.
        if (answer === "over") return end("over");
      });
  };
  const forgetTrouble = realtime
    ? realtime.watch(() => {
        if (stopped || resting) return;
        heardSinceTrouble = false;
        if (troubleTimer === undefined)
          troubleTimer = setTimeout(askOnTrouble, troubleMs());
      })
    : () => {};

  return {
    // Something arrived: the quiet starts again, and an answer on its way is about a run that
    // has since spoken, so it is not taken.
    heard: () => {
      resting = false;
      unanswered = 0;
      goingUnheard = 0;
      heardSinceTrouble = true;
      if (asking) heardSince = true;
      else wait();
    },
    rest: () => {
      resting = true;
      goingUnheard = 0;
      heardSinceTrouble = true;
      if (asking) heardSince = true;
      else wait();
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(troubleTimer);
      forgetWakes();
      forgetTrouble();
      forgetNoRun();
    },
    over,
  };
}

/**
 * Calls `wake` each time the page is shown again: visible once more, or brought back from the
 * browser's page cache (Safari's back and forward, where no visibility change is said). Nothing where
 * there is no page.
 */
function pageWakes(wake: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const shown = () => {
    if (document.visibilityState === "visible") wake();
  };
  const restored = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) wake();
  };
  document.addEventListener("visibilitychange", shown);
  window.addEventListener("pageshow", restored);
  return () => {
    document.removeEventListener("visibilitychange", shown);
    window.removeEventListener("pageshow", restored);
  };
}
