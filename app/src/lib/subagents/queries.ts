import { subagentThreadId } from "@openbot/shared/subagent";
import { queryOptions } from "@tanstack/react-query";
import {
  HISTORY_READ_CEILING_MS,
  readShare,
  readThreadMessages,
  type StoredThread,
} from "@/lib/copilot/thread-messages";

/**
 * A subagent's steps, read from its own thread through the same route a conversation's history is.
 *
 * The thread is its owner's, so the read needs nothing new: the person who started the conversation
 * is the person the subagent ran as. While it is still working there is no result to name the thread,
 * so it is derived from the conversation and the call, as the server derived it.
 */
export const subagentKeys = {
  all: ["subagents"] as const,
  /** `settled` is its own entry, so the read after it finishes is a fresh one, not the last poll. */
  steps: (
    toolCallId: string,
    parentThreadId: string | undefined,
    settled: boolean,
  ) => ["subagents", "steps", toolCallId, { parentThreadId, settled }] as const,
};

/**
 * How often a working subagent's thread is read again, at the most, however many places show it.
 * Each read has the store build the thread's whole history, which grows with every step it takes.
 */
export const SUBAGENT_POLL_MS = 5_000;

/**
 * The reads of subagents' threads on their way, shared by every place that shows one: the row, its
 * line in the folded turn, and the row opened. A second asks the store nothing while the first is out.
 */
const reads = readShare();

export function subagentStepsQueryOptions(input: {
  toolCallId: string;
  /** The conversation the call is in. Enough to find the thread before the result names it. */
  parentThreadId: string | undefined;
  /** The thread the result named, once there is one. */
  threadId: string | undefined;
  agentId: string;
  /** Read again while the subagent is working. */
  live: boolean;
  /** How often to read again while it works; never more often than {@link SUBAGENT_POLL_MS}. */
  every?: number;
}) {
  const { toolCallId, parentThreadId, threadId, agentId, live } = input;
  const every = Math.max(input.every ?? SUBAGENT_POLL_MS, SUBAGENT_POLL_MS);
  return queryOptions({
    queryKey: subagentKeys.steps(toolCallId, parentThreadId, !live),
    queryFn: async ({ client, queryKey }): Promise<StoredThread> => {
      /*
       * READ A MOMENT AGO FOR ANOTHER PLACE THAT SHOWS IT: THAT ANSWER IS THIS ONE. Each place that
       * shows a working subagent (its row, its line in the folded turn) polls on a timer of its own,
       * so two of them a moment apart had the store build the thread twice for one change.
       */
      const kept = client.getQueryState<StoredThread>(queryKey);
      if (
        live &&
        kept?.status === "success" &&
        kept.data?.availability === "ready" &&
        Date.now() - kept.dataUpdatedAt < every - 500
      )
        return kept.data;
      const thread =
        threadId ?? (await subagentThreadId(parentThreadId ?? "", toolCallId));
      /*
       * Let run until it answers, up to the ceiling a conversation's history read has. A long
       * subagent's thread takes seconds to build, and it used to be given up at 1.5 s and asked for
       * again 1.5 s later: the store went on building every read nobody waited for, and the steps
       * never showed. Once it has finished, the read after it starts afresh rather than joining one
       * that began before the end.
       */
      return readThreadMessages(thread, agentId, {
        share: reads,
        fresh: !live,
        deadlineMs: HISTORY_READ_CEILING_MS,
      });
    },
    enabled: Boolean(threadId ?? parentThreadId),
    refetchInterval: live ? every : false,
    // The steps already drawn stay while the settled read arrives, so the list never blinks empty.
    placeholderData: (previous) => previous,
  });
}
