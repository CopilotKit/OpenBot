import { queryOptions, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { BotRequest, TaskListEntry } from "@/lib/api/generated/model";
import { listRequests } from "@/lib/api/generated/requests/requests";
import { organizationId } from "@/lib/api/request";
import { askDeployment } from "@/lib/deployment/queries";
import { hinted } from "@/lib/live/hinted";
import { currentOrganizationId } from "@/lib/organizations/current";
import { closedRequestsQueryOptions } from "@/lib/requests/queries";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { forReviewCount, inboxLists } from "./model";

/*
 * WHAT INBOX READS, AND NOTHING ELSE. Safe reads only, so opening Inbox never starts a run:
 *
 * - the person's Tasks list (`tasksListQueryOptions`, the same query, so the list, the old All tasks
 *   page, the rail's badge and the phone's tab bar all change together), and
 * - where the server serves requests (`requests` on getDeployment), the person's open requests: which
 *   of them they saved for Later (`later` set), and the version Later is asked for. Later is the
 *   server's, per person and per version, so it is the same on every device, and a new version of a
 *   request brings it back by itself.
 *
 * Never the Chief of Staff's own read: its set-up can start a paid look (docs/proactivity.md).
 */

const ME = "me";

export const inboxKeys = {
  /** Under the requests prefix, so whatever reads requests again reads this too. */
  open: ["requests", "inbox-open"] as const,
  offers: (organization: string | undefined) =>
    ["deployment", "inbox-offers", organization ?? null] as const,
};

/**
 * What this server offers Inbox: dismiss for anything waiting and Later on each entry (`inbox`),
 * Later and Bring back (`requests`), and a server-side undo of a dismiss (`personalOrder`, and every
 * server that serves `inbox`).
 */
export type InboxOffers = { inbox: boolean; later: boolean; restore: boolean };

export function inboxOffersQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: inboxKeys.offers(organization),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    // The shared read retries, once for every answer taken from the deployment (`askDeployment`).
    retry: false,
    queryFn: async ({ client }): Promise<InboxOffers> => {
      const deployment = await askDeployment(
        client,
        "Couldn't load what OpenBot offers you.",
      );
      const inbox = deployment.inbox === true;
      return {
        inbox,
        later: deployment.requests === true,
        restore: inbox || deployment.personalOrder === true,
      };
    },
  });
}

/** Every request still open for the person, every page of it, as the server orders them. */
export const openRequestsQueryOptions = (enabled: boolean) =>
  queryOptions({
    queryKey: inboxKeys.open,
    enabled,
    queryFn: async ({ signal }): Promise<BotRequest[]> => {
      const options = { signal, fallback: "Couldn't load what waits on you." };
      const open: BotRequest[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await listRequests(
          organizationId(),
          ME,
          { state: "open", limit: 100, ...(cursor ? { cursor } : {}) },
          options,
        );
        open.push(...page.requests);
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      return open;
    },
    ...hinted(["approvals", "needsYou"]),
  });

/**
 * The Tasks-list entry a request stands for, as one key on both sides: an approval or a question by
 * its own id, a run paused at its limit by the paused run's id, a card by its wait. A connected Bot's
 * own interrupt is listed as a card too, by its wait (the server's tasks/task-list.ts), so it is
 * keyed as one.
 */
export function requestKey(request: Pick<BotRequest, "source">): string | null {
  const { kind, id } = request.source;
  if (kind === "interrupt") return `card:${id}`;
  return kind === "approval" ||
    kind === "question" ||
    kind === "paused_run" ||
    kind === "card"
    ? `${kind}:${id}`
    : null;
}

export function entryKey(entry: TaskListEntry): string | null {
  if (entry.pausedRun) return `paused_run:${entry.pausedRun.id}`;
  if (entry.kind === "approval") return `approval:${entry.sourceId}`;
  if (entry.kind === "question") return `question:${entry.sourceId}`;
  if (entry.kind === "card") return `card:${entry.sourceId}`;
  return null;
}

const NO_OFFERS: InboxOffers = { inbox: false, later: false, restore: false };

/**
 * Everything the page draws, read from the queries above. `receipts`: the page itself, which says how
 * each closed row closed; a badge outside it reads no receipts.
 */
export function useInbox({ receipts = false }: { receipts?: boolean } = {}) {
  const offers = useQuery(inboxOffersQueryOptions()).data ?? NO_OFFERS;
  const list = useQuery(tasksListQueryOptions());
  const open = useQuery(openRequestsQueryOptions(offers.later));
  const closed = useQuery(closedRequestsQueryOptions(receipts && offers.later));
  // TanStack Query makes a new result wrapper on every render. Its shared data, by contrast,
  // only changes when the answer does. Opening a row must not rebuild the entire Inbox.
  const data = list.data;
  const requests = open.data;
  const groups = useMemo(() => {
    const entries = data?.entries ?? [];
    const byKey = new Map<string, BotRequest>();
    for (const request of requests ?? []) {
      const key = requestKey(request);
      if (key) byKey.set(key, request);
    }
    /*
     * The closed request behind each entry no longer open: an approval or a question answered on a
     * phone, in Slack or by a rule, or closed when its work stopped. Its row says how it closed, from
     * the receipt the server wrote, never only "answered somewhere else".
     */
    const closedByKey = new Map<string, BotRequest>();
    for (const request of closed.data ?? []) {
      const key = requestKey(request);
      if (key && request.receipt && !closedByKey.has(key))
        closedByKey.set(key, request);
    }
    const closedOf = new Map<string, BotRequest>();
    for (const entry of entries) {
      const key = entryKey(entry);
      if (!key || byKey.has(key)) continue;
      const request = closedByKey.get(key);
      if (request) closedOf.set(entry.id, request);
    }
    /** The request behind each entry waiting on the person, for Later and Bring back. */
    const requestOf = new Map<string, BotRequest>();
    const laterIds = new Set<string>();
    for (const entry of entries) {
      if (entry.state !== "needs_you") continue;
      const key = entryKey(entry);
      const request = key ? byKey.get(key) : undefined;
      if (!request) continue;
      requestOf.set(entry.id, request);
      if (request.later || entry.later) laterIds.add(entry.id);
    }
    return {
      lists: inboxLists(entries, laterIds),
      requestOf,
      closedOf,
      counts: data?.counts,
      // The server counts what is saved for Later where it serves Inbox; else the requests say.
      forReview: forReviewCount(
        data?.counts.needsYou,
        data?.counts.later ?? laterIds.size,
      ),
      unavailable: data?.unavailable ?? [],
    };
  }, [data, requests, closed.data]);
  return { list, offers, ...groups };
}

/**
 * The For review count, for a badge outside the page (the rail's Inbox, the phone's tab bar):
 * undefined until it has been read. The same reads as the page, so the badge and the rows agree.
 */
export function useInboxCount(): number | undefined {
  return useInbox().forReview ?? undefined;
}

/** The read behind the count, for a route's loader or a test. */
export const inboxCountQueryOptions = tasksListQueryOptions;
