import type { CopilotKitCore } from "@copilotkit/react-core/v2";
import { deferred } from "@/lib/older-browsers";
import { followLastRun, type TurnEnding } from "./stopped-turn";

/** How long a run's events are waited for before the turn is left as it was said without them. */
const HEAR_RUN_MS = 120_000;

/**
 * How a run ended by its own events, for a page whose join was cut at its deadline before they came.
 * Null when they never say: the join failed or couldn't begin, ran past `waitMs`, was let go (`signal`),
 * or brought only another run's end. It never rejects: the turn is then left as it was said.
 *
 * ON AN AGENT OF ITS OWN, never the conversation's: joined again, that one would show as working, be
 * ended by the next message, and could put an older copy of the messages over newer ones. Nothing this
 * one hears is drawn. It is joined directly rather than through the core, which would run the calls
 * the thread left unanswered.
 *
 * It lets go as soon as the run's end is in, and never with `abortRun`, which stops the thread's run on
 * the server.
 */
export async function hearRun(
  core: Pick<CopilotKitCore, "registerProxiedAgent">,
  run: HeardRun,
): Promise<TurnEnding | null> {
  try {
    return await listen(core, run);
  } catch {
    return null;
  }
}

type HeardRun = {
  runtimeAgentId: string;
  threadId: string;
  runId: string;
  signal: AbortSignal;
  waitMs?: number;
};

async function listen(
  core: Pick<CopilotKitCore, "registerProxiedAgent">,
  { runtimeAgentId, threadId, runId, signal, waitMs = HEAR_RUN_MS }: HeardRun,
): Promise<TurnEnding | null> {
  if (signal.aborted) return null;
  const { agent, unregister } = core.registerProxiedAgent({
    agentId: `hear-run:${crypto.randomUUID()}`,
    runtimeAgentId,
  });
  // It needs nothing more of the registry, so nothing lists it while it listens.
  unregister();
  agent.threadId = threadId;
  const story = followLastRun(agent);
  const ending = () => (story.runId() === runId ? story.ending() : null);
  const over = deferred<TurnEnding | null>();
  const giveUp = () => over.resolve(null);
  // After `story`, which has read the event by the time this is told of it.
  const ended = agent.subscribe({
    onRunErrorEvent: () => {
      const heard = ending();
      if (heard !== null) over.resolve(heard);
    },
  });
  const timer = setTimeout(giveUp, waitMs);
  signal.addEventListener("abort", giveUp, { once: true });
  try {
    agent.connectAgent().then(() => over.resolve(ending()), giveUp);
    return await over.promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", giveUp);
    ended.unsubscribe();
    story.stop();
    void agent.detachActiveRun().catch(() => undefined);
    // The join's own request, where it is one still open.
    agent.abortController.abort();
  }
}
