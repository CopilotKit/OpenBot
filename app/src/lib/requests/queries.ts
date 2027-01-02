import { queryOptions, useQuery } from "@tanstack/react-query";
import type { BotRequest } from "@/lib/api/generated/model";
import {
  getRequest,
  listRequests,
} from "@/lib/api/generated/requests/requests";
import { organizationId } from "@/lib/api/request";
import { askDeployment } from "@/lib/deployment/queries";
import { hinted } from "@/lib/live/hinted";
import { currentOrganizationId } from "@/lib/organizations/current";

/** The person asking: every request here is their own. */
export const ME = "me";

export type { BotRequest };

export const requestKeys = {
  all: ["requests"] as const,
  /**
   * The requests still waiting on one Bot: in one of its conversations, or (null) every one of
   * them, its handed-on work included, as a Bot's main chat lists them.
   */
  open: (botId: string | null, conversationId: string | null) =>
    ["requests", "open", botId, conversationId] as const,
  one: (id: string) => ["requests", "one", id] as const,
  /** The person's requests that no longer wait, newest closed first, with their receipts. */
  closed: ["requests", "closed"] as const,
  /** Whether this server serves requests (`requests` on getDeployment). */
  served: (organization: string | undefined) =>
    ["deployment", "requests", organization ?? null] as const,
};

/**
 * Whether this server serves requests: what a person's Bots wait on them for as one record each, with
 * an id and a version, answered by that id. Absent from an older server, which reads as no: the
 * conversation then asks the way it did before.
 */
export function requestsServedQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: requestKeys.served(organization),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    // The shared read retries, once for every answer taken from the deployment (`askDeployment`).
    retry: false,
    queryFn: async ({ client, queryKey }): Promise<boolean> =>
      (
        await askDeployment(
          client,
          "Couldn't load what OpenBot offers you.",
          queryKey,
        )
      ).requests === true,
  });
}

export function useRequestsServed(): boolean {
  return useQuery(requestsServedQueryOptions()).data === true;
}

/**
 * Every request still waiting on the person from one Bot, in one conversation or (null) in all of
 * its work, every page of it, as the server orders them (newest raised first). With no Bot (null),
 * every Bot's in the one conversation: a group's or a shared conversation's, where several Bots
 * ask. Read again on the server's word that requests (or the approvals and questions behind them)
 * changed.
 */
export const openRequestsQueryOptions = (
  botId: string | null,
  conversationId: string | null,
) =>
  queryOptions({
    queryKey: requestKeys.open(botId, conversationId),
    queryFn: async ({ signal }): Promise<BotRequest[]> => {
      const options = { signal, fallback: "Couldn't load what waits on you." };
      const requests: BotRequest[] = [];
      let cursor: string | undefined;
      do {
        const page = await listRequests(
          organizationId(),
          ME,
          {
            ...(botId ? { botId } : {}),
            ...(conversationId ? { conversationId } : {}),
            state: "open",
            limit: 100,
            ...(cursor ? { cursor } : {}),
          },
          options,
        );
        requests.push(...page.requests);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return requests;
    },
    ...hinted(["requests", "approvals"]),
  });

/**
 * The person's requests that no longer wait, newest first, with the receipt each closed with: who
 * answered, where, when and what came of it. One page, the newest hundred: what Inbox's rows and a
 * conversation's answered lines were closed by is among them. Read again on the server's word that
 * requests changed, and so on reconnect too (`apply-hints.ts`), which is how a receipt written while the
 * socket was down reaches the screen.
 */
export const closedRequestsQueryOptions = (enabled = true) =>
  queryOptions({
    queryKey: requestKeys.closed,
    enabled,
    queryFn: async ({ signal }): Promise<BotRequest[]> =>
      (
        await listRequests(
          organizationId(),
          ME,
          { state: "closed", limit: 100 },
          { signal, fallback: "Couldn't load what was answered." },
        )
      ).requests,
    ...hinted(["requests", "approvals", "needsYou"]),
  });

/** The closed request that stands for a record (`kind` and its id), with a receipt, or undefined. */
export function closedRequestOf(
  closed: readonly BotRequest[] | undefined,
  kind: string,
  id: string,
): BotRequest | undefined {
  return closed?.find(
    (request) =>
      request.source.kind === kind &&
      request.source.id === id &&
      request.state !== "open" &&
      request.receipt !== null,
  );
}

/**
 * The person's requests that closed most recently: the same one read as
 * {@link closedRequestsQueryOptions}. A card drawn again for a call that asked (a Bot's request for
 * a file, after a reload) finds how it closed here: given, answered in words, or withdrawn.
 */
export const recentlyClosedRequestsQueryOptions = () =>
  closedRequestsQueryOptions();

/**
 * One request as it stands now. A read changes nothing: it is how the dock checks whether an answer
 * whose connection dropped arrived, before it offers another.
 */
export const requestQueryOptions = (id: string) =>
  queryOptions({
    queryKey: requestKeys.one(id),
    staleTime: 0,
    queryFn: ({ signal }) =>
      getRequest(organizationId(), ME, id, {
        signal,
        fallback: "Couldn't check that request.",
      }),
  });
