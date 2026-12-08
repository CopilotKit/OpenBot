import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  createCheckIn,
  deleteCheckIn,
  dismissCheckInItem,
  listCheckInItems,
  listCheckIns,
  runCheckIn,
  updateCheckIn,
  workOnCheckInItem,
} from "@/lib/api/generated/check-ins/check-ins";
import type {
  LastCheckIn as ApiLastCheckIn,
  CheckIn,
  CheckInItem,
  CheckInItemWork,
  CheckInItemWorkConversation,
  CheckInRunAnswer,
  CreateCheckInRequest,
  UpdateCheckInRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { checkInItemKeys } from "@/lib/check-in-items/queries";
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";
import { everyPage } from "@/lib/routines/queries";
import { taskKeys } from "@/lib/tasks/queries";

/**
 * A Bot's newest check-in, from the run ledger: how it ended, and for one that was skipped or
 * couldn't finish, why, in one sentence the server wrote for the person. Null before the first.
 * The API's `LastCheckIn`.
 */
export type LastCheckIn = ApiLastCheckIn;

/**
 * One thing a Bot checks in on for the person: the API's `CheckIn`. `subject` is what it watches,
 * in the person's words, and is empty on one that watches everything the Bot reads.
 */
export type ProactiveSetting = CheckIn;

/**
 * What Run now answered: queued, or skipped at once (`skipped` and `why` say for what reason a
 * check-in would have been skipped anyway). A Run now that can't be tried (one is running, or one
 * ran in the last ten minutes) is refused, and the client raises the server's sentence.
 */
export type RunNowAnswer = CheckInRunAnswer;

/**
 * What `listCheckIns` answers, every page read. `allowed` is false when an admin turned check-ins
 * off for this person, so their own switches can say who turned them off.
 */
type ProactiveSettingsBody = {
  settings: ProactiveSetting[];
  allowed: boolean;
};

/**
 * Something a Bot's check-in found that needs the person: what it is, why (`detail`), and where it
 * read that. Open items only; Start and Hide take it off the list. The API's `CheckInItem`.
 *
 * A new item always names its source. Items from before check-ins may not, so `sourceApp` and
 * `sourceRef` stay nullable. `checkInId` is the check-in that found it. `pingId` is the ping that
 * told the person about it, null while it waits for their hourly slot; the list shows it either way.
 */
export type ProactiveSuggestion = CheckInItem;

/**
 * The site an item's link opens, as its Open button names it: the link's own host, without "www.".
 * Never the app the Bot read it with, which is often not where the link goes: a web search finds a
 * page on another site, and "Open in Exa Search" over a link to bun.com sent people somewhere else.
 * Null for a link that won't parse.
 */
export function sourceSite(link: string): string | null {
  try {
    return new URL(link).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

export const proactiveKeys = {
  settings: ["proactive", "settings"] as const,
  suggestions: ["proactive", "suggestions"] as const,
};

/*
 * One read of the person's check-ins answers two questions: which Bots check in, and whether an
 * admin allows it at all. Both factories share the key, so they are one request, and each component
 * sees only the half it asked for. `allowed` is on every page; the first one's is read.
 */
const proactiveSettingsQuery = {
  queryKey: proactiveKeys.settings,
  queryFn: async ({
    signal,
  }: {
    signal?: AbortSignal;
  }): Promise<ProactiveSettingsBody> => {
    let allowed: boolean | undefined;
    const settings = await everyPage(async (params) => {
      const page = await listCheckIns(organizationId(), params, {
        signal,
        fallback: "Couldn't load your proactivity settings",
      });
      allowed ??= page.allowed;
      return { items: page.checkIns, nextCursor: page.nextCursor };
    });
    return { settings, allowed: allowed ?? true };
  },
  // A check-in run moves its Bot's work on (`activity`); read again then, not every 30 seconds.
  ...hinted("activity"),
};

export const proactiveSettingsQueryOptions = () =>
  queryOptions({
    ...proactiveSettingsQuery,
    select: (body): ProactiveSetting[] => body.settings,
  });

/** Whether an admin lets this person's Bots check in. */
export const proactiveAllowedQueryOptions = () =>
  queryOptions({
    ...proactiveSettingsQuery,
    select: (body): boolean => body.allowed,
  });

export const proactiveSuggestionsQueryOptions = () =>
  queryOptions({
    queryKey: proactiveKeys.suggestions,
    queryFn: ({ signal }): Promise<ProactiveSuggestion[]> =>
      everyPage(async (params) => {
        const page = await listCheckInItems(organizationId(), params, {
          signal,
          fallback: "Couldn't load what your Bots found",
        });
        return { items: page.checkInItems, nextCursor: page.nextCursor };
      }),
    // An item raised or cleared waits on the person (`needsYou`): read again then.
    ...hinted("needsYou"),
  });

/**
 * A fresh key for each write a person asks for. TanStack does not retry a mutation, so each attempt
 * is a new write; a retry of the same write would reuse its key.
 */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * A check-in for a Bot. One on a thing the Bot already watches (the same link, or the same subject)
 * is turned back on with what was sent, which is what accepting an offer means. `refuseExisting` is
 * for a screen that asked for a new one: the server refuses that with 409 and says why.
 */
export const createProactiveSetting = (
  input: CreateCheckInRequest,
  { refuseExisting = false }: { refuseExisting?: boolean } = {},
) =>
  createCheckIn(
    organizationId(),
    input,
    once(),
    refuseExisting ? { refuseExisting } : undefined,
    { fallback: "Couldn't turn on proactivity" },
  );
export const updateProactiveSetting = (
  id: string,
  input: UpdateCheckInRequest,
) =>
  updateCheckIn(organizationId(), id, input, once(), {
    fallback: "Couldn't change proactivity",
  });
export const runProactiveNow = (id: string): Promise<RunNowAnswer> =>
  runCheckIn(organizationId(), id, once(), {
    fallback: "Couldn't start a proactive check",
  });
export const removeProactiveSetting = (id: string) =>
  deleteCheckIn(organizationId(), id, once(), {
    fallback: "Couldn't remove that proactive check",
  });

/**
 * Where Work on it took an item: the API's `CheckInItemWork`. The server decides by whether it runs
 * task threads. With them on, the item became a task in a conversation of its own (`task`), which
 * arrives on the lists through the tasks query. With them off, no task was made: `conversation` is
 * the person's own conversation with the item's Bot and the message to send there, so the Bot works
 * on it in that conversation like any other request.
 */
export type ItemWork = CheckInItemWork;

/** The person's conversation with an item's Bot, and the message that asks the Bot to work on it. */
export type ItemConversation = NonNullable<CheckInItemWorkConversation>;

/**
 * Work on an item, or Hide it. A second Work on it of the same item is refused, so a double tap
 * starts it once. Hide answers nothing a caller needs.
 */
export const resolveSuggestion = async (
  id: string,
  action: "start" | "dismiss",
): Promise<ItemWork | null> => {
  if (action === "start")
    return workOnCheckInItem(organizationId(), id, once(), {
      fallback: "Couldn't start this. Try again.",
    });
  await dismissCheckInItem(organizationId(), id, once(), {
    fallback: "Couldn't hide this. Try again.",
  });
  return null;
};

/** A setting's check-ins produce items, so a change to either refreshes both. */
const settleProactive = (queryClient: QueryClient) => () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: proactiveKeys.settings }),
    queryClient.invalidateQueries({ queryKey: proactiveKeys.suggestions }),
  ]);

/**
 * Work on an item, or Hide it. Either takes it off every list once the server has answered: the Bots
 * page, the Bot's page and the skins all read the one suggestions query, and the item leaves it then.
 * It used to stay, "Starting…", until the suggestions, the settings, every task and the badge's
 * counts had all been read again. Those are read again behind the screen now: Work on it may open a
 * task, and both move the counts on the sidebar's badge.
 *
 * Where the server answers with the person's conversation instead of a task, `openConversation` is
 * handed it, to take them there and send its message. Here rather than on the button's own
 * `mutate`, because the row is gone from the list by the time that would run.
 */
export const resolveSuggestionMutationOptions = (
  queryClient: QueryClient,
  {
    openConversation,
  }: { openConversation?: (conversation: ItemConversation) => void } = {},
) =>
  mutationOptions({
    mutationFn: ({ id, action }: { id: string; action: "start" | "dismiss" }) =>
      resolveSuggestion(id, action),
    onSuccess: (work, { id }) => {
      if (work?.conversation) openConversation?.(work.conversation);
      queryClient.setQueryData<ProactiveSuggestion[]>(
        proactiveKeys.suggestions,
        (items) => items?.filter((item) => item.id !== id),
      );
      inBackground(
        settleProactive(queryClient)(),
        // A card that shows the item where it was raised reads what became of it.
        queryClient.invalidateQueries({ queryKey: checkInItemKeys.all }),
        queryClient.invalidateQueries({ queryKey: taskKeys.all }),
        queryClient.invalidateQueries({
          queryKey: botLifecycleKeys.attention,
        }),
      );
    },
  });

export const createProactiveSettingMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (input: Parameters<typeof createProactiveSetting>[0]) =>
      createProactiveSetting(input),
    onSuccess: settleProactive(queryClient),
  });

/** What can be done to one Bot's check-ins from its row. */
export type ProactiveChange =
  | { kind: "toggle" }
  | { kind: "run" }
  | { kind: "remove" }
  | { kind: "interval"; minutes: number };

/** Every change to a check-in, Remove included, so its page can tell it was removed from there. */
export const changeProactiveSettingMutationKey = [
  ...proactiveKeys.settings,
  "change",
] as const;

export const changeProactiveSettingMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationKey: changeProactiveSettingMutationKey,
    /** Run now's answer, for the row to say what became of it; nothing for any other change. */
    mutationFn: async ({
      setting,
      change,
    }: {
      setting: Pick<ProactiveSetting, "id" | "enabled">;
      change: ProactiveChange;
    }): Promise<RunNowAnswer | null> => {
      if (change.kind === "run") return runProactiveNow(setting.id);
      if (change.kind === "remove") await removeProactiveSetting(setting.id);
      else
        await updateProactiveSetting(
          setting.id,
          change.kind === "toggle"
            ? { enabled: !setting.enabled }
            : { intervalMinutes: change.minutes },
        );
      return null;
    },
    onSuccess: settleProactive(queryClient),
  });
