import { subagentThreadId } from "@openbot/shared/subagent";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import {
  HISTORY_PAGE,
  HISTORY_READ_CEILING_MS,
  type OlderPage,
  readOlderThreadMessages,
  readShare,
  readThreadMessages,
  type StoredThread,
} from "@/lib/copilot/thread-messages";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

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
    // signal not taken: the thread's read is shared by every place that shows it (`share`),
    // and is let run until it answers.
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
       *
       * ONLY ITS NEWEST STEPS, WHERE THE SERVER PAGES. It used to read the subagent's whole thread,
       * every five seconds while it worked: the server read and parsed all of it each time, and a
       * long one is what ran OpenBot Cloud out of memory. The newest page is what the row shows
       * while it works (the step it is on, as Claude Code shows a subagent's latest tool uses), and
       * older steps are read a page at a time when the person asks for them
       * ({@link readEarlierSubagentSteps}). A server that doesn't page answers the whole thread,
       * as before.
       */
      return readThreadMessages(thread, agentId, {
        share: reads,
        fresh: !live,
        deadlineMs: HISTORY_READ_CEILING_MS,
        pageSize: await subagentPageSize(client),
      });
    },
    enabled: Boolean(threadId ?? parentThreadId),
    refetchInterval: live ? every : false,
    // The steps already drawn stay while the settled read arrives, so the list never blinks empty.
    placeholderData: (previous) => previous,
  });
}

/**
 * How many of a subagent's newest messages a read asks for: a page where the server pages
 * (`runHistoryByReference`, the same answer a conversation's own read is paged on), and the whole
 * thread where it doesn't, or where what it offers can't be read.
 */
async function subagentPageSize(
  client: QueryClient,
): Promise<number | undefined> {
  // Asked once if no screen has yet; a failure is not waited out, the thread is read as before.
  const capabilities = await client
    .ensureQueryData({ ...deploymentCapabilitiesQueryOptions(), retry: false })
    .catch(() => undefined);
  return capabilities?.runHistoryByReference === true
    ? HISTORY_PAGE
    : undefined;
}

/**
 * The page of a subagent's steps before the message `before` (the `olderThan` of the page it has),
 * read when the person asks for earlier steps. Never rejects.
 */
export async function readEarlierSubagentSteps(input: {
  toolCallId: string;
  parentThreadId: string | undefined;
  threadId: string | undefined;
  agentId: string;
  before: string;
}): Promise<OlderPage> {
  try {
    const thread =
      input.threadId ??
      (await subagentThreadId(input.parentThreadId ?? "", input.toolCallId));
    return await readOlderThreadMessages(thread, input.agentId, input.before);
  } catch {
    return { outcome: "failed" };
  }
}
