import { NOT_USEFUL_REASONS as SHARED_NOT_USEFUL_REASONS } from "@openbot/shared/proactivity-words";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  createCheckIn,
  deleteCheckIn,
  deleteCheckInPause,
  dismissCheckInItem,
  getCheckInNote,
  getCheckInPause,
  giveCheckInItemFeedback,
  listCheckInItems,
  listCheckIns,
  runCheckIn,
  updateCheckIn,
  updateCheckInNote,
  workOnCheckInItem,
} from "@/lib/api/generated/check-ins/check-ins";
import type {
  LastCheckIn as ApiLastCheckIn,
  CheckIn,
  CheckInItem,
  CheckInItemFeedbackRequest,
  CheckInItemWork,
  CheckInItemWorkConversation,
  CheckInNote,
  CheckInPause,
  CheckInRunAnswer,
  CreateCheckInRequest,
  UpdateCheckInRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { checkInItemKeys } from "@/lib/check-in-items/queries";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";
import { everyPage } from "@/lib/routines/queries";
import { taskKeys } from "@/lib/tasks/queries";
import { type TasksList, tasksListKeys } from "@/lib/tasks-list/queries";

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
 * What a check-in watches, as a screen names it beside its Bot: its subject, or "" when it watches
 * everything the Bot reads. A subject that is only the Bot's own name says nothing the Bot's name
 * doesn't, and read "Chief of Staff · watching Chief of Staff", so it counts as none.
 */
export function watchedSubject(
  subject: string | null | undefined,
  botName: string | null | undefined,
): string {
  const watched = subject?.trim() ?? "";
  const same = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
  return botName && same(watched, botName.trim()) ? "" : watched;
}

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
  note: (botId: string) => ["proactive", "note", botId] as const,
  pause: (botId: string) => ["proactive", "pause", botId] as const,
};

/**
 * What one Bot has learned is and isn't worth raising for the person: plain lines, one for each
 * Useful, Not useful, Hide and Start, and whatever the person wrote. Every check-in of that Bot reads
 * it. The API's `CheckInNote`.
 */
export type ProactivityNote = CheckInNote;

/** The longest a note may be, as the API counts it. */
export const NOTE_MAX_CHARACTERS = 2000;

/** A Bot's Proactivity, paused for the person because nothing it raised got an answer. */
export type ProactivityPause = CheckInPause;

/**
 * The pause a check-in carries, or null. While its Bot is paused it doesn't run, and its `nextRunAt`
 * is no time it will run, so every list that shows it says Paused, never a next time. A server from
 * before `pause` sends none: null, and the Bot's own pause read (`proactivityPauseQueryOptions`)
 * still says it where a screen asks.
 */
export function checkInPause(
  checkIn: { pause?: ProactivityPause | null } | null | undefined,
): ProactivityPause | null {
  return checkIn?.pause ?? null;
}

/**
 * The pause on one check-in, read from the person's check-ins, for a screen that knows it only by id
 * (the Chief of Staff's own check-in): null while it isn't paused, or before the list is read.
 */
export function useCheckInPause(
  checkInId: string | null | undefined,
): ProactivityPause | null {
  const settings = useQuery({
    ...proactiveSettingsQueryOptions(),
    enabled: Boolean(checkInId),
  });
  return checkInPause(
    settings.data?.find((setting) => setting.id === checkInId),
  );
}

/** Why an item wasn't useful, as the person picks it. The request's own words. */
export type NotUsefulReason = NonNullable<
  CheckInItemFeedbackRequest["reasons"]
>[number];

/**
 * The reasons offered under Not useful, in the order they are shown: one list with OpenBot Mobile
 * (shared/proactivity-words.ts).
 */
export const NOT_USEFUL_REASONS: readonly {
  value: NotUsefulReason;
  label: string;
}[] = SHARED_NOT_USEFUL_REASONS;

export const proactivityNoteQueryOptions = (botId: string) =>
  queryOptions({
    queryKey: proactiveKeys.note(botId),
    queryFn: async ({ signal }): Promise<ProactivityNote> =>
      (
        await getCheckInNote(organizationId(), botId, {
          signal,
          fallback: "Couldn't load what this Bot has learned",
        })
      ).checkInNote,
  });

export const proactivityPauseQueryOptions = (botId: string) =>
  queryOptions({
    queryKey: proactiveKeys.pause(botId),
    queryFn: async ({ signal }): Promise<ProactivityPause | null> =>
      (
        await getCheckInPause(organizationId(), botId, {
          signal,
          fallback: "Couldn't load this Bot's proactivity",
        })
      ).pause ?? null,
    // A check-in that pauses moves the Bot's work on (`activity`): read again then.
    ...hinted("activity"),
  });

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
 * a conversation of the person's own with the item's Bot, made for this item alone, and the message
 * to send there, so the Bot works on it there like any other request. A server from before answered
 * the person's one conversation with the Bot, shared by every item.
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
    // The server starts the Bot on it itself: nothing goes in the person's name (`started`).
    return workOnCheckInItem(
      organizationId(),
      id,
      once(),
      { startInConversation: true },
      { fallback: "Couldn't start this. Try again." },
    );
  await dismissCheckInItem(organizationId(), id, once(), {
    fallback: "Couldn't hide this. Try again.",
  });
  return null;
};

/**
 * The person's first reply on an item's own page (docs/proactivity.md, "Your Tasks list"): the
 * server starts the Bot on it in the item's own conversation, the reply on the turn's origin line,
 * and the item leaves Needs you. Sent only where the server offers it (`useItemConversations`).
 */
export const replyToItem = (id: string, reply: string): Promise<ItemWork> =>
  workOnCheckInItem(
    organizationId(),
    id,
    once(),
    { startInConversation: true, reply },
    { fallback: "Couldn't start the conversation. Try again." },
  );

/**
 * Reply on an item's page. Once the server has answered, every list that holds the item reads again:
 * it has left Needs you for its conversation.
 */
export const replyToItemMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, reply }: { id: string; reply: string }) =>
      replyToItem(id, reply),
    onSuccess: (_work, { id }) => {
      queryClient.setQueryData<ProactiveSuggestion[]>(
        proactiveKeys.suggestions,
        (items) => items?.filter((item) => item.id !== id),
      );
      inBackground(
        settleProactive(queryClient)(),
        queryClient.invalidateQueries({ queryKey: checkInItemKeys.all }),
        queryClient.invalidateQueries({ queryKey: taskKeys.all }),
        queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
        queryClient.invalidateQueries({
          queryKey: botLifecycleKeys.attention,
        }),
      );
    },
  });

/** A setting's check-ins produce items, so a change to either refreshes both. */
const settleProactive = (queryClient: QueryClient) => () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: proactiveKeys.settings }),
    queryClient.invalidateQueries({ queryKey: proactiveKeys.suggestions }),
  ]);

/**
 * WHERE WORK ON IT TAKES THE PERSON, whichever way the server answered: the conversation it made for
 * the item, or the task's own conversation, where the server has already started the Bot (`started`,
 * so nothing is sent). Null for Hide, which starts nothing. The design's Work on it "opens the
 * returned chat" either way; the task's answer used to be dropped, so with task threads on the
 * finding's page stayed put and said "This is done." while the Bot worked elsewhere (seen in real use).
 */
export function workConversation(
  work: ItemWork | undefined | null,
): ItemConversation | null {
  if (work?.conversation) return work.conversation;
  if (work?.task)
    return { id: work.task.conversationId, message: "", started: true };
  return null;
}

/**
 * Work on an item, or Hide it. Either takes it off every list once the server has answered: the Bots
 * page, the Bot's page and the skins all read the one suggestions query, and the item leaves it then.
 * It used to stay, "Starting…", until the suggestions, the settings, every task and the badge's
 * counts had all been read again. Those are read again behind the screen now: Work on it may open a
 * task, and both move the counts on the sidebar's badge.
 *
 * Where the server answers with the person's conversation instead of a task, `openConversation` is
 * handed it, to take them there. When the server started the Bot there itself (`started`), nothing
 * is sent: the conversation shows the item and the Bot picking it up. A server from before that
 * doesn't start it answers without `started`, and its message is sent as before. Here rather than on the button's own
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
      const opened = workConversation(work);
      if (opened) openConversation?.(opened);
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

/**
 * Useful or Not useful on an item, and for Not useful, why. Both write a line in the Bot's note.
 * Not useful also hides the item, so it leaves every list as Hide does; Useful leaves it where it is,
 * marked.
 *
 * Every list that shows the item takes the server's answer at once: the suggestions (the Bots page,
 * the panel) and the Needs you board (the Tasks list), whose entry carries the same `feedback`. Each
 * is then read again behind the screen, so a reload shows what the server saved, never a guess.
 */
export const feedbackMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      id,
      feedback,
    }: {
      id: string;
      /** The Bot whose note the answer goes into. */
      botId: string;
      feedback: CheckInItemFeedbackRequest;
    }) =>
      giveCheckInItemFeedback(organizationId(), id, feedback, once(), {
        fallback: "Couldn't send that. Try again.",
      }),
    onSuccess: ({ checkInItem }, { id, botId }) => {
      // The item as the server now has it: its own page reads it, and Not useful hid it.
      queryClient.setQueryData(checkInItemKeys.detail(id), checkInItem);
      queryClient.setQueryData<ProactiveSuggestion[]>(
        proactiveKeys.suggestions,
        (items) =>
          checkInItem.status === "open"
            ? items?.map((item) => (item.id === id ? checkInItem : item))
            : items?.filter((item) => item.id !== id),
      );
      queryClient.setQueryData<TasksList>(tasksListKeys.list, (list) => {
        if (!list) return list;
        const mine = (entry: TasksList["entries"][number]) =>
          entry.kind === "item" && entry.sourceId === id;
        return {
          ...list,
          entries:
            checkInItem.status === "open"
              ? list.entries.map((entry) =>
                  mine(entry)
                    ? { ...entry, feedback: checkInItem.feedback ?? null }
                    : entry,
                )
              : list.entries.filter((entry) => !mine(entry)),
        };
      });
      inBackground(
        queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
        queryClient.invalidateQueries({ queryKey: proactiveKeys.note(botId) }),
        queryClient.invalidateQueries({ queryKey: proactiveKeys.pause(botId) }),
        queryClient.invalidateQueries({
          queryKey: botLifecycleKeys.attention,
        }),
      );
    },
  });

/** The person rewrote what a Bot has learned. Its next check-in reads it as written. */
export const writeNoteMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({
      botId,
      content,
    }: {
      botId: string;
      content: string;
    }): Promise<ProactivityNote> =>
      (
        await updateCheckInNote(organizationId(), botId, { content }, once(), {
          fallback: "Couldn't save that. Try again.",
        })
      ).checkInNote,
    onSuccess: (note, { botId }) => {
      queryClient.setQueryData(proactiveKeys.note(botId), note);
    },
  });

/**
 * Turn a paused Bot's Proactivity back on: its check-ins run again, and the days count from now.
 * Every list that shows its check-ins takes the answer at once (the pause is the Bot's, so each of
 * them is back on), then reads again: the check-ins, the Chief of Staff, whose next look moves, and
 * the morning brief, which doesn't come while the Chief of Staff's check-ins are paused.
 */
export const turnBackOnMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ botId }: { botId: string }) =>
      deleteCheckInPause(organizationId(), botId, once(), {
        fallback: "Couldn't turn it back on. Try again.",
      }),
    onSuccess: (_, { botId }) => {
      queryClient.setQueryData(proactiveKeys.pause(botId), null);
      queryClient.setQueryData<ProactiveSettingsBody>(
        proactiveKeys.settings,
        (body) =>
          body && {
            ...body,
            settings: body.settings.map((setting) =>
              setting.botId === botId && setting.pause
                ? { ...setting, pause: null }
                : setting,
            ),
          },
      );
      inBackground(
        settleProactive(queryClient)(),
        queryClient.invalidateQueries({ queryKey: chiefOfStaffKeys.state }),
        queryClient.invalidateQueries({
          queryKey: tasksListKeys.briefSettings,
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
