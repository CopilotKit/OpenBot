/**
 * What the Subthreads tab reads, in the new design. Each list is kept under the conversations' own key
 * (`["conversations", "list", …]`), so what reads the conversation lists again on the socket reads these too, and the
 * person's own changes written into every list shown (./src/query-client.ts) reach them.
 *
 * Only what the server says it serves is asked for: the archived and driver filters only where getDeployment says
 * personalOrder, and requests only where it says requests.
 */
import type { QueryFunctionContext } from "@tanstack/react-query";
import { ORGANIZATION_ID } from "../api";
import { listConversations } from "../api/generated/conversations/conversations";
import type { ConversationSummary } from "../api/generated/model";
import { KINDS, type OpenRequestList, readOpenRequestsFor } from "../queries";
import type { NewestLoad } from "../newest-pages";
import { type DriverFilter, driverParam } from "./sections";

/** How many subthreads a page holds, as the Chats tab has always asked for. */
const SUBTHREAD_PAGE = 100;

/**
 * The person's subthreads, newest first, a page at a time: every Bot's, or one Bot's (`botId`). Where the server keeps
 * the person's own order (`personalOrder`), it leaves archived ones out (or lists only those, for Search > Archived) and
 * narrows to the filter's driver itself, so a page is never mostly rows the list hides.
 */
export function subthreadPages({
  botId,
  filter,
  archived,
  personalOrder,
  withSubthreads = false,
}: {
  botId: string | null;
  filter: DriverFilter;
  archived: boolean;
  personalOrder: boolean;
  /**
   * The subthreads the person started from a main chat and the work Bots handed out, on the list too,
   * only where getDeployment says mainConversations: a plain list leaves every one of them out. Seen
   * in real use: a new task or subthread never showed in the list, even after a reload.
   */
  withSubthreads?: boolean;
}): NewestLoad<ConversationSummary> {
  const driver = personalOrder ? driverParam(filter) : undefined;
  return {
    queryKey: [
      ...KINDS.conversations,
      "list",
      botId,
      "subthreads",
      personalOrder ? { driver: driver ?? "all", archived } : "every",
      { withSubthreads },
    ],
    pageSize: SUBTHREAD_PAGE,
    idOf: (conversation) => conversation.id,
    readPage: async (page) => {
      const answer = await listConversations(ORGANIZATION_ID, {
        ...page,
        ...(botId ? { botId } : {}),
        ...(personalOrder ? { archived } : {}),
        ...(driver ? { driver } : {}),
        ...(withSubthreads ? { withSubthreads: true } : {}),
      });
      return { items: answer.conversations, nextCursor: answer.nextCursor };
    },
  };
}

/** Search's Show only choices the phone offers, in the design's order: Shared, then Archived. */
export type ShowOnly = { shared: boolean; archived: boolean };

/**
 * The person's subthreads that match a search, narrowed by Search's Show only choices: Shared (listConversations
 * `shared`, the server's one rule: somebody besides the person and one Bot, another person or more Bots, as the web's
 * search asks it), Archived, or both. Archived is asked only where the server keeps personal order (`personalOrder`),
 * which is where it leaves archived ones out unless asked.
 */
export function narrowedSearch(
  q: string,
  only: ShowOnly,
  personalOrder: boolean,
): NewestLoad<ConversationSummary> {
  return {
    queryKey: [...KINDS.conversations, "search", q, "only", only],
    pageSize: SUBTHREAD_PAGE,
    idOf: (conversation) => conversation.id,
    readPage: async (page) => {
      const answer = await listConversations(ORGANIZATION_ID, {
        ...page,
        ...(q ? { q } : {}),
        ...(personalOrder ? { archived: only.archived } : {}),
        ...(only.shared ? { shared: true } : {}),
      });
      return { items: answer.conversations, nextCursor: answer.nextCursor };
    },
  };
}

/**
 * What the person's Bots wait on them for now, every page, for the list's For review. A later page that fails keeps
 * what was read (`readOpenRequestsFor`).
 */
export const openRequests = () => ({
  queryKey: ["requests", "open"],
  queryFn: (context: QueryFunctionContext): Promise<OpenRequestList> =>
    readOpenRequestsFor({}, context),
});
