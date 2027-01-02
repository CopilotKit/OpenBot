import {
  type InvalidateQueryFilters,
  partialMatchKey,
  type QueryClient,
  type QueryKey,
  type QueryMeta,
} from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import { approvalKeys } from "@/lib/approvals";
import { artifactKeys } from "@/lib/artifacts/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { checkInItemKeys } from "@/lib/check-in-items/queries";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import { componentKeys } from "@/lib/components/queries";
import { hostAccessKeys } from "@/lib/computers/host-access";
import { computerKeys } from "@/lib/computers/queries";
import { deliveryKeys } from "@/lib/delivery";
import { memoryKeys } from "@/lib/memory";
import { pluginKeys } from "@/lib/plugins/queries";
import { sharedUseKeys } from "@/lib/plugins/shared-use";
import { proactiveKeys } from "@/lib/proactive";
import { hintHeld } from "@/lib/refresh-after-writes";
import { responsibilityKeys } from "@/lib/responsibilities";
import { routineKeys } from "@/lib/routines/queries";
import { tasksMayHaveMoved } from "@/lib/tasks/live";
import { taskKeys } from "@/lib/tasks/queries";
import { tasksListKeys } from "@/lib/tasks-list/queries";
import { teamBotKeys } from "@/lib/team-bots";
import {
  fedBy,
  HINT_KINDS,
  type Hint,
  type HintKind,
  isHintKind,
  tellHint,
} from "./hinted";

/**
 * A `dataChanged` frame from the conversation events socket, or null for anything else.
 *
 * It names no conversation and carries `changed`, which tells it from a conversation's activity and
 * from a resync (api/asyncapi.yaml, `DataChanged`). One about another organization than the one this
 * tab works in is dropped: the socket is the person's, and its hint is about rows this tab does not
 * hold. Kinds this app does not know are dropped too; a frame left with none is no hint.
 */
export function parseDataChanged(
  data: unknown,
  organization: string | undefined,
): Hint | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return null;
  const frame = parsed as {
    changed?: unknown;
    organizationId?: unknown;
    botId?: unknown;
    channelId?: unknown;
  };
  if (!Array.isArray(frame.changed) || frame.channelId !== undefined)
    return null;
  if (
    typeof frame.organizationId === "string" &&
    organization !== undefined &&
    frame.organizationId !== organization
  )
    return null;
  const changed = frame.changed.filter(isHintKind);
  if (changed.length === 0) return null;
  return {
    changed: [...new Set(changed)],
    ...(typeof frame.botId === "string" && frame.botId
      ? { botId: frame.botId }
      : {}),
  };
}

/** One set of reads a hint marks stale: a key prefix, narrowed by a predicate where it has to be. */
type Reads = {
  queryKey: QueryKey;
  predicate?: (query: { queryKey: readonly unknown[] }) => boolean;
};

/** Whether a per-Bot key (`[..., botId]` at `at`) is about the Bot a hint names, or any Bot. */
const ofBot =
  (botId: string | undefined, at: number) =>
  (query: { queryKey: readonly unknown[] }) =>
    botId === undefined ||
    query.queryKey.length <= at ||
    query.queryKey[at] === botId;

/**
 * What each kind of change makes stale: the reads `DataChanged.changed` names for it, by the key
 * factories that hold them. A hint about one Bot reaches only that Bot's per-Bot reads.
 */
export function readsFor(kind: HintKind, botId?: string): Reads[] {
  switch (kind) {
    case "approvals":
      return [
        { queryKey: approvalKeys.queue },
        { queryKey: approvalKeys.conversations },
        { queryKey: approvalKeys.grants },
        { queryKey: botLifecycleKeys.attention },
        // The Tasks list lists what waits on approval, and the morning brief's cards say each as it stands.
        { queryKey: tasksListKeys.all },
      ];
    case "requests":
      return [
        // What waits on the person, by Bot (`openRequestsQueryOptions`), and each one read alone.
        { queryKey: ["requests", "open"], predicate: ofBot(botId, 2) },
        { queryKey: ["requests", "one"] },
        { queryKey: botLifecycleKeys.attention },
      ];
    case "needsYou":
      return [
        /*
         * The task list, not the reactions or the turns kept under the root. Each task's card is laid
         * from the list's answer, or read itself where no screen reads the list (`applyHint`,
         * lib/tasks/live.ts): never one read per card on each hint.
         */
        {
          queryKey: taskKeys.all,
          predicate: (query) => query.queryKey[1] === "list",
        },
        { queryKey: proactiveKeys.suggestions },
        { queryKey: checkInItemKeys.all },
        { queryKey: chiefOfStaffKeys.state },
        { queryKey: chiefOfStaffKeys.closedAll },
        // What a look raised or held back, in the Activity log and a Bot's recent looks.
        { queryKey: chiefOfStaffKeys.activityAll },
        {
          queryKey: ["bot-proactivity", "looks"],
          predicate: ofBot(botId, 2),
        },
        { queryKey: botLifecycleKeys.attention },
        // The Tasks list, and the morning brief's cards, which say each entry as it stands now.
        { queryKey: tasksListKeys.all },
      ];
    case "bots":
      return [
        { queryKey: agentKeys.all },
        { queryKey: chiefOfStaffKeys.coverage },
        { queryKey: teamBotKeys.all },
        {
          queryKey: ["bot-lifecycle", "lifecycle"],
          predicate: ofBot(botId, 2),
        },
        { queryKey: botLifecycleKeys.routing },
        { queryKey: botLifecycleKeys.attention },
      ];
    case "activity":
      return [
        {
          queryKey: ["bot-lifecycle", "activity"],
          predicate: ofBot(botId, 2),
        },
        { queryKey: responsibilityKeys.all },
        { queryKey: proactiveKeys.settings },
        { queryKey: ["proactive", "pause"], predicate: ofBot(botId, 2) },
        // A look started or ended: its status line, its Activity and the looks used.
        { queryKey: chiefOfStaffKeys.state },
        { queryKey: chiefOfStaffKeys.activityAll },
        { queryKey: chiefOfStaffKeys.usage },
        // A Bot's own recent looks, on its Proactivity tab.
        {
          queryKey: ["bot-proactivity", "looks"],
          predicate: ofBot(botId, 2),
        },
      ];
    case "routines":
      return [
        { queryKey: routineKeys.all },
        { queryKey: responsibilityKeys.all },
        // What wakes a Bot between its looks.
        { queryKey: ["bot-proactivity", "wake-ups"] },
      ];
    case "computers":
      return [
        {
          queryKey: computerKeys.all,
          predicate: (query) =>
            query.queryKey[1] === "status" && ofBot(botId, 2)(query),
        },
        // The organization's computers, each with whether it is in use (the Computers page's "In use since").
        { queryKey: computerKeys.fleet() },
      ];
    case "artifacts":
      return [
        { queryKey: artifactKeys.lists() },
        { queryKey: ["artifacts", "sharing"] },
        // The Chief of Staff's Made tab lists the artifacts its Bots made.
        { queryKey: chiefOfStaffKeys.made },
      ];
    case "components":
      return [
        {
          queryKey: componentKeys.all,
          // One Bot's components changed: that Bot's list, and the lists of every component.
          predicate: (query) =>
            query.queryKey[1] !== "for-agent" || ofBot(botId, 2)(query),
        },
      ];
    case "grants":
      return [
        {
          queryKey: ["plugins", "for-agent"],
          predicate: ofBot(botId, 2),
        },
        // The skills of several Bots read together: each read that names this Bot.
        {
          queryKey: pluginKeys.forAgents,
          predicate: (query) => {
            const ids = (query.queryKey[2] as { ids?: unknown } | undefined)
              ?.ids;
            return (
              botId === undefined || !Array.isArray(ids) || ids.includes(botId)
            );
          },
        },
        { queryKey: ["plugins", "app-access"] },
        { queryKey: sharedUseKeys.requests() },
        { queryKey: pluginKeys.connections() },
        // The apps whose events can wake a Bot.
        { queryKey: ["bot-proactivity", "wake-up-sources"] },
      ];
    case "deliveries":
      return [{ queryKey: deliveryKeys.all }];
    case "memory":
      return [{ queryKey: memoryKeys.all }];
    case "hostAccess":
      // The person's folders, what OpenBot Desktop is still asking, and whether it is there: one read.
      return [{ queryKey: hostAccessKeys.all }];
  }
}

/**
 * Mark stale what a hint says changed. Reads on screen are read again now, once; a read already under
 * way is let finish (`cancelRefetch: false`), since the server sends at most one hint a second and
 * gathers the rest into the next. Reads not on screen are only marked, and read when next shown.
 *
 * A READ UNDER WAY MAY PREDATE THE CHANGE. Joined, its answer was taken as the news and the hint was
 * spent: the approvals queue could say a carried-on turn was still going after the server had said it
 * was over, and the conversation stayed as it was until a reload (PX-45 in the parity runs). So a read
 * that was under way when the hint came is read once more after it lands, which is after the change.
 *
 * A READ THIS TAB'S OWN WRITES WILL READ AGAIN IS LEFT TO THEM (`hintHeld`), for ten seconds at
 * most. A write's hint comes while it is out or just after, and read for both, every switch pressed
 * down a list read the list two or three times. That read starts after the hint came, so it sees
 * what the hint was about, whoever changed it; any other read the hint names is read now, and the
 * approvals queue always is (`neverHeld`).
 */
export function applyHint(queryClient: QueryClient, hint: Hint): void {
  const seen = new Set<string>();
  const markStale = (asked: InvalidateQueryFilters) => {
    const filters: InvalidateQueryFilters = {
      ...asked,
      predicate: (query) =>
        (asked.predicate?.(query) ?? true) &&
        (neverHeld(query.queryKey) || !hintHeld(queryClient, query.queryKey)),
    };
    const underWay = queryClient.isFetching(filters) > 0;
    void queryClient
      .invalidateQueries(filters, { cancelRefetch: false })
      .then(() =>
        underWay
          ? queryClient.invalidateQueries(filters, { cancelRefetch: false })
          : undefined,
      );
  };
  for (const kind of hint.changed)
    for (const reads of readsFor(kind, hint.botId)) {
      const id = JSON.stringify(reads.queryKey) + String(reads.predicate);
      if (seen.has(id)) continue;
      seen.add(id);
      markStale({
        queryKey: reads.queryKey,
        ...(reads.predicate ? { predicate: reads.predicate } : {}),
      });
    }
  markStale({ predicate: fedButUnlisted(hint) });
  if (hint.changed.includes("needsYou")) tasksMayHaveMoved(queryClient);
  tellHint(hint);
}

/**
 * Reads a hint reads at once even while this tab's own writes will read them again: the approvals
 * queue, so a request for a person's approval from anybody else shows the moment it is made.
 */
function neverHeld(queryKey: QueryKey): boolean {
  return partialMatchKey(queryKey, approvalKeys.queue);
}

/**
 * The reads a hint is for that `readsFor` does not list: each read that says it is fed by one of the
 * hint's kinds (`hinted`, through its query's `meta`), and whose key is under none of the keys
 * `readsFor` gives that kind. A read under one of those is `readsFor`'s to narrow (one Bot's, say),
 * and is left to it.
 */
export function fedButUnlisted(hint: Hint) {
  const listed = new Map(
    hint.changed.map((kind) => [
      kind,
      readsFor(kind, hint.botId).map((reads) => reads.queryKey),
    ]),
  );
  return (query: { queryKey: QueryKey; meta?: QueryMeta }) =>
    fedBy(query.meta).some(
      (kind) =>
        listed.has(kind) &&
        !(listed.get(kind) ?? []).some((key) =>
          partialMatchKey(query.queryKey, key),
        ),
    );
}

/**
 * Every read on screen works out again how often it polls. A hint-fed read's interval depends on
 * whether the server sends its kind (`hintedInterval`), which is known only once the deployment
 * answer is in, often after the read began; TanStack Query works an interval out again only when a
 * read's options are set, so they are set again here, as they are. Nothing is read by it.
 */
export function retimeReads(queryClient: QueryClient): void {
  for (const query of queryClient.getQueryCache().getAll())
    for (const observer of query.observers)
      observer.setOptions(observer.options);
}

/**
 * Every hint-fed read marked stale, as for a hint of every kind: what the socket opening, or the
 * server's resync, asks for, since any hint sent while the socket was down was never heard.
 */
export function applyEveryHint(queryClient: QueryClient): void {
  applyHint(queryClient, { changed: missedHintKinds() });
}

/** The kinds a hint missed while the socket was down is read again for (`missedHintsReread`). */
export function missedHintKinds(): HintKind[] {
  return HINT_KINDS.filter(missedHintsReread);
}

/**
 * Every kind but `grants`. A Bot's grants are read for every Bot the home page draws, a few large
 * apps whole being twenty pages each, and every tab reconnects at once after a deploy: read again
 * for all of them then, they were the load that slowed OpenBot Cloud on 2026-11-30. They are taken
 * as they stand for a minute and read again when the window is looked at (`plugins/queries.ts`),
 * which a missed hint costs at most.
 */
function missedHintsReread(kind: HintKind): boolean {
  return kind !== "grants";
}
