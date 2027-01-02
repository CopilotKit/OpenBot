/**
 * What more than one screen reads, under one key each, so the screens share one copy and one read of it. Every key
 * starts with the kind of data it holds, the kinds the conversation events socket names (`dataChanged` in
 * api/asyncapi.yaml): `bots`, `activity` for what a Bot is doing for the person, `approvals`, `needsYou`, `routines`,
 * `computers`, and `conversations` for a conversation's activity.
 * That first part is how ./live-updates.ts finds what to read again. A screen's own read keys itself the same way
 * (`["bots", botId, "grants"]`), so it is read again with its kind.
 */
import type { QueryFunctionContext } from "@tanstack/react-query";
import {
  ApiError,
  everyBot,
  everyPage,
  loadApprovalInbox,
  ME,
  ORGANIZATION_ID,
  organizationChoices,
  readDeployment,
} from "./api";
import { getApprovalMode } from "./api/generated/approvals/approvals";
import {
  getBot,
  getBotActivity,
  getBotLifecycle,
} from "./api/generated/bots/bots";
import {
  getCheckInItem,
  getCheckInNote,
  getCheckInPause,
  listCheckInItems,
  listCheckIns,
} from "./api/generated/check-ins/check-ins";
import {
  getChiefOfStaff,
  getChiefOfStaffInstructions,
  listChiefOfStaffApps,
  listChiefOfStaffClosedItems,
  listChiefOfStaffCoverage,
  listChiefOfStaffInstructionVersions,
} from "./api/generated/chief-of-staff/chief-of-staff";
import {
  getConversation,
  listConversations,
} from "./api/generated/conversations/conversations";
import { listEventWakeUps } from "./api/generated/event-wake-ups/event-wake-ups";
import type {
  BotRequest,
  ConversationSummary,
  OrganizationPlan,
} from "./api/generated/model";
import { getModelCatalogue } from "./api/generated/models/models";
import {
  getOrganizationPlan,
  listInvitations,
} from "./api/generated/organizations/organizations";
import { getPerson } from "./api/generated/people/people";
import { getBotOrder } from "./api/generated/personal-order/personal-order";
import { listProactivityActivity } from "./api/generated/proactivity-activity/proactivity-activity";
import { getRequest, listRequests } from "./api/generated/requests/requests";
import { getRoutine, listRoutines } from "./api/generated/routines/routines";
import {
  getMorningBriefSettings,
  getTask,
  listTaskListEntries,
  listTasks,
} from "./api/generated/tasks/tasks";
import { loadDestinations, loadPublished } from "./bot-context";
import { SEARCH_PAGE, searchText } from "./conversation-search";
import { type LoadPages, PAGE_SIZE } from "./load-pages";
import type { NewestLoad } from "./newest-pages";
import { readOrder } from "./personal-order/rail-order";
import type { PlanStanding } from "./shared-copy/account-places";
import {
  type OpenRequests,
  readOpenRequests,
} from "./shared-copy/open-requests-read";
import { ASKED_WAITING, STOPPED, waitingTasks } from "./tasks";

/** The kinds of data the socket names, and the first part of every key that holds one. */
export const KINDS = {
  bots: ["bots"],
  activity: ["activity"],
  approvals: ["approvals"],
  needsYou: ["needsYou"],
  routines: ["routines"],
  computers: ["computers"],
  conversations: ["conversations"],
  // What the person's Bots wait on them for (getDeployment `requests`): one record each, for the dock and Inbox.
  requests: ["requests"],
} as const;

/** The open requests a read found, and whether it read every page (./shared-copy/open-requests-read.ts). */
export type OpenRequestList = OpenRequests<BotRequest>;

/**
 * Every open request one listRequests filter finds, every page, as the server orders them. A later page that fails
 * keeps what was read, with what the query held before, and says the read isn't complete; a first page that fails
 * fails the read, as before. Every phone read of the open requests goes through here.
 */
export function readOpenRequestsFor(
  filter: { botId?: string; conversationId?: string },
  { client, queryKey, signal }: QueryFunctionContext,
): Promise<OpenRequestList> {
  return readOpenRequests<BotRequest>(
    (cursor) =>
      listRequests(ORGANIZATION_ID, ME, {
        limit: 100,
        ...(cursor ? { cursor } : {}),
        ...filter,
        state: "open",
      }),
    client.getQueryData<OpenRequestList>(queryKey),
    signal,
  );
}

/**
 * Whether a read of the open requests left some out: it failed, or a page after the first did (`complete: false`).
 * Either way the dock keeps what it knows and says some may be missing, with Retry; never an all-clear (R49).
 */
export const openReadFailed = (read: {
  isError: boolean;
  data?: OpenRequestList | undefined;
}) => read.isError || read.data?.complete === false;

/** A list of open requests with one request as the server now has it: in its place while open, gone once not. */
export function withRequestNow(
  held: unknown,
  id: string,
  now: BotRequest | undefined,
): unknown {
  // Only a list of open requests: a count kept under the same key (the Bots list's) is read again instead.
  if (
    typeof held !== "object" ||
    held === null ||
    !Array.isArray((held as Partial<OpenRequestList>).requests)
  )
    return held;
  const list = held as OpenRequestList;
  return {
    ...list,
    requests: list.requests.flatMap((one) =>
      one.id !== id ? [one] : now?.state === "open" ? [now] : [],
    ),
  };
}

/** getRoutine's answer for a routine that isn't there, or isn't the person's. */
const ROUTINE_NOT_FOUND = "ROUTINE_NOT_FOUND";

/** The answer of a person with no Chief of Staff yet, where a part of it is asked for. */
const CHIEF_OF_STAFF_NOT_FOUND = "CHIEF_OF_STAFF_NOT_FOUND";

/**
 * Whether a read was refused because this OpenBot doesn't have the address at all: one from before Chief of Staff, or
 * before what a Bot learned and pausing. It answers 404 or 405 with no code of the feature's own (`known`), and the
 * phone then leaves the feature off rather than saying something failed.
 */
export function notOffered(error: unknown, known: readonly string[] = []) {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.status === 405) &&
    !(error.code && known.includes(error.code))
  );
}

/**
 * How much of the server's Tasks list the phone reads: the API's most in one page. Past it, an entry is placed by the
 * phone's own rule, and the badge still says the server's count of the whole list.
 */
const TASK_LIST_PAGE = 100;

/** How many of a Bot's looks its Proactivity screen lists, newest first, in one page. */
const RECENT_LOOKS = 20;

/** How long the Bots' list is shown as it is when a screen opens on it: the socket says when it changes. */
const BOTS_FRESH_MS = 10 * 60_000;

/** Each one is the options `useLoad` and TanStack Query take: a key, and how to read it. */
export const queries = {
  /** The person's organizations, and the one they work in. Not a kind the socket names: read on sign-in and a pick. */
  organizations: () => ({
    queryKey: ["organizations"],
    queryFn: organizationChoices,
  }),
  /** What this OpenBot offers, as the organization the person works in answers it. */
  deployment: () => ({
    queryKey: ["deployment"],
    queryFn: () => readDeployment(true),
  }),
  /**
   * The organization's plan, for Billing's row on Account. As the web app reads it (app/src/lib/plan/queries.ts): an
   * OpenBot that needs no plan, or is from before plans, has no such address (404 with no code of its own, or
   * NOT_FOUND), and that is read as a plan not required, so Billing is left off.
   */
  organizationPlan: () => ({
    queryKey: ["organizationPlan"],
    queryFn: async (): Promise<OrganizationPlan | PlanStanding> => {
      try {
        return await getOrganizationPlan(ORGANIZATION_ID);
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status === 404 &&
          (!error.code || error.code === "NOT_FOUND")
        )
          return { required: false, status: "not_required" };
        throw error;
      }
    },
  }),
  /**
   * How many invitations wait for the person's answer, for the count beside Organization on Account: those still
   * pending, as the web app counts them (app/src/lib/organizations/queries.ts). None where this OpenBot keeps one
   * organization and has no list of them (no such address).
   */
  invitationsWaiting: () => ({
    queryKey: ["invitationsWaiting"],
    queryFn: async (): Promise<number> => {
      try {
        const invitations = await everyPage(
          (page) => listInvitations(page),
          (page) => page.invitations,
        );
        return invitations.filter(
          (invitation) => invitation.status === "pending",
        ).length;
      } catch (error) {
        if (notOffered(error)) return 0;
        throw error;
      }
    },
  }),
  /** The person asking, as their organization knows them: their role, their onboarding. */
  me: () => ({
    queryKey: ["me"],
    queryFn: () => getPerson(ORGANIZATION_ID, ME),
  }),
  /**
   * Every Bot the person can reach, for their names and orbs on every screen. One copy for all of them, kept fresh for
   * {@link BOTS_FRESH_MS}: the socket says when a Bot changes, so opening a screen doesn't read them again.
   */
  bots: () => ({
    queryKey: [...KINDS.bots, "all"],
    queryFn: everyBot,
    staleTime: BOTS_FRESH_MS,
  }),
  /**
   * The person's own order of their Bots (getBotOrder), the one the web app and OpenBot Desktop show.
   * Asked only where `deployment.personalOrder` is true. Under the Bots kind, so a change the socket
   * announces for the Bots reads it again.
   *
   * Read tolerantly (./personal-order/rail-order.ts `readOrder`), the one reader for this key: the Bots tab, Home
   * and New chat share the cache, so each gets the order in the same shape whichever asked first.
   */
  botOrder: () => ({
    queryKey: [...KINDS.bots, "order"],
    queryFn: async () => readOrder(await getBotOrder(ORGANIZATION_ID)),
    staleTime: BOTS_FRESH_MS,
  }),
  bot: (botId: string) => ({
    queryKey: [...KINDS.bots, botId],
    queryFn: () => getBot(ORGANIZATION_ID, botId),
  }),
  botLifecycle: (botId: string) => ({
    queryKey: [...KINDS.bots, botId, "lifecycle"],
    queryFn: () => getBotLifecycle(ORGANIZATION_ID, botId),
  }),
  /** What a Bot is doing and has done. The person's tasks with it are {@link queries.tasks}. */
  botActivity: (botId: string) => ({
    queryKey: [...KINDS.activity, botId],
    queryFn: () => getBotActivity(ORGANIZATION_ID, botId),
  }),
  /** Who a Bot is published to, or null while it isn't. */
  botPublication: (botId: string) => ({
    queryKey: [...KINDS.bots, botId, "publication"],
    queryFn: () => loadPublished(botId),
  }),
  /** The places outside OpenBot the person continues conversations with one Bot. */
  botDestinations: (botId: string) => ({
    queryKey: [...KINDS.bots, botId, "destinations"],
    queryFn: () => loadDestinations(botId),
  }),
  /**
   * The conversations newest first, every Bot's or one Bot's (`botId`), a page at a time (./use-newest-pages.ts). A
   * conversation's activity reads the newest page again (./live-updates.ts), never the older pages read before it.
   * The Chats tab asks for 100 a page, as it always has; a Bot's page for 50.
   */
  conversationPages: (botId?: string): NewestLoad<ConversationSummary> => ({
    queryKey: [...KINDS.conversations, "list", botId ?? null],
    pageSize: botId ? PAGE_SIZE : 100,
    idOf: (conversation) => conversation.id,
    readPage: async (page) => {
      const answer = await listConversations(ORGANIZATION_ID, {
        ...page,
        ...(botId ? { botId } : {}),
      });
      return { items: answer.conversations, nextCursor: answer.nextCursor };
    },
  }),
  /**
   * The person's chats that match a search, from their whole history, {@link SEARCH_PAGE} at a time. Its own key under
   * `search`, so a message read in no chat doesn't read a search again; ./live-updates.ts writes a chat's newest
   * message into the matches the phone holds instead.
   */
  conversationSearch: (typed: string): LoadPages<ConversationSummary> => {
    const q = searchText(typed);
    return {
      queryKey: [...KINDS.conversations, "search", q],
      pageSize: SEARCH_PAGE,
      readPage: async (page) => {
        const answer = await listConversations(ORGANIZATION_ID, {
          q,
          ...page,
        });
        return { items: answer.conversations, nextCursor: answer.nextCursor };
      },
    };
  },
  /**
   * One Bot's newest conversations, to pick which one Slack, Teams or a phone continues (app/bot-reach.tsx), older ones
   * a page at a time as the person asks. Under `reach`, which a chat's activity reads again only when it names a
   * conversation this page doesn't have (./live-updates.ts): a new message in a chat already listed changes nothing
   * the picker shows.
   */
  reachConversations: (botId: string): NewestLoad<ConversationSummary> => ({
    queryKey: [...KINDS.conversations, "reach", botId],
    idOf: (conversation) => conversation.id,
    readPage: async (page) => {
      const answer = await listConversations(ORGANIZATION_ID, {
        ...page,
        botId,
      });
      return { items: answer.conversations, nextCursor: answer.nextCursor };
    },
  }),
  conversation: (channelId: string) => ({
    queryKey: [...KINDS.conversations, channelId],
    queryFn: () => getConversation(ORGANIZATION_ID, channelId),
  }),
  /** What waits on the person: the actions their Bots asked about, and the questions they asked. */
  /**
   * Every request a Bot waits on the person for, still open: its own and those of Bots it handed work to, every page.
   * With a conversation, only that conversation's; without, the Bot's whole work (its main chat's dock). Read again
   * when the socket says `requests` changed (./live-updates.ts). A later page that fails never drops what was read:
   * it is kept with what was known, and the read says it isn't complete (./shared-copy/open-requests-read.ts), which
   * the dock says as it says a read that failed.
   */
  openRequests: (botId: string, conversationId: string | null) => ({
    queryKey: [...KINDS.requests, "open", botId, conversationId],
    queryFn: (context: QueryFunctionContext) =>
      readOpenRequestsFor(
        { botId, ...(conversationId ? { conversationId } : {}) },
        context,
      ),
  }),
  /**
   * The person's requests that no longer wait, newest closed first, with the receipt each closed with: how a card in a
   * conversation says its question ended (./gallery/ended-request.ts). The newest hundred, as the web app reads them.
   * Read again when the socket says `requests` changed, under the same key.
   */
  closedRequests: () => ({
    queryKey: [...KINDS.requests, "closed"],
    queryFn: async () =>
      (await listRequests(ORGANIZATION_ID, ME, { state: "closed", limit: 100 }))
        .requests,
  }),
  /** One request as the server has it now: after an answer may have been lost on the way, or refused as changed. */
  request: (requestId: string) => ({
    queryKey: [...KINDS.requests, "one", requestId],
    queryFn: () => getRequest(ORGANIZATION_ID, ME, requestId),
    staleTime: 0,
  }),
  approvalInbox: () => ({
    queryKey: [...KINDS.approvals, "inbox"],
    queryFn: loadApprovalInbox,
  }),
  /**
   * Whether the person's Bots act without asking in one conversation, by its thread. Null on an OpenBot from before
   * Skip approvals, which has no choice to show.
   */
  conversationSkip: (threadId: string) => ({
    queryKey: [...KINDS.approvals, "skip", threadId],
    queryFn: async () => {
      try {
        return (
          (await getApprovalMode(ORGANIZATION_ID, ME, threadId))
            .skipApprovals ?? null
        );
      } catch (error) {
        if (notOffered(error, ["CONVERSATION_NOT_FOUND"])) return null;
        throw error;
      }
    },
  }),
  /** What the Bots' check-ins found for the person, every page. */
  checkIns: () => ({
    queryKey: [...KINDS.needsYou, "checkIns"],
    queryFn: () =>
      everyPage(
        (page) => listCheckInItems(ORGANIZATION_ID, page),
        (page) => page.checkInItems,
      ),
  }),
  /**
   * The person's proactive checks, every page: what each Bot watches and whether it looks on the Chief of Staff's
   * schedule (`followsChiefOfStaff`). Under `needsYou`, with the Chief of Staff, so a change of what it covers or of
   * its schedule reads them again.
   */
  proactiveChecks: () => ({
    queryKey: [...KINDS.needsYou, "proactiveChecks"],
    queryFn: () =>
      everyPage(
        (page) => listCheckIns(ORGANIZATION_ID, page),
        (page) => page.checkIns,
      ),
  }),
  /**
   * The tasks that wait on the person, in Needs you's order, for Needs you and its badge. Asked of the server by status;
   * an OpenBot older than the filter answers every task, so they are kept to those here too.
   */
  waitingTasks: () => ({
    queryKey: [...KINDS.needsYou, "tasks", "waiting"],
    queryFn: async () => {
      /*
       * `stopped` ON ITS OWN. A server from before it refuses a `status` it doesn't know with a 400,
       * for the whole list: asked together, Needs you showed nothing on any older OpenBot. Its
       * refusal of the second request alone means it has no stopped task to show.
       */
      const [waiting, stopped] = await Promise.all([
        everyPage(
          (page) =>
            listTasks(ORGANIZATION_ID, {
              ...page,
              status: [...ASKED_WAITING],
            }),
          (page) => page.tasks,
        ),
        everyPage(
          (page) => listTasks(ORGANIZATION_ID, { ...page, status: [STOPPED] }),
          (page) => page.tasks,
        ).catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 400) return [];
          throw error;
        }),
      ]);
      const seen = new Set(waiting.map((task) => task.id));
      return waitingTasks([
        ...waiting,
        ...stopped.filter((task) => !seen.has(task.id)),
      ]);
    },
  }),
  /**
   * The person's tasks, every page, for a Bot's activity, which shows them all (working, waiting, done). The server
   * lists the open ones and those done in the last 7 days, so it doesn't grow with time.
   */
  tasks: () => ({
    queryKey: [...KINDS.needsYou, "tasks"],
    queryFn: () =>
      everyPage(
        (page) => listTasks(ORGANIZATION_ID, page),
        (page) => page.tasks,
      ),
  }),
  /**
   * One task as it stands, for the line that opens its conversation: which Bot sent it, and the conversation that
   * asked for it. Under `needsYou`, with the person's other tasks.
   */
  task: (taskId: string) => ({
    queryKey: [...KINDS.needsYou, "task", taskId],
    queryFn: async () => (await getTask(ORGANIZATION_ID, taskId)).task,
  }),
  /** One Bot's check-in items: asked of the server by Bot, and kept to it here for an OpenBot older than the filter. */
  botCheckIns: (botId: string) => ({
    queryKey: [...KINDS.needsYou, "checkIns", botId],
    queryFn: async () =>
      (
        await everyPage(
          (page) => listCheckInItems(ORGANIZATION_ID, { ...page, botId }),
          (page) => page.checkInItems,
        )
      ).filter((item) => item.botId === botId),
  }),
  /**
   * One item, open or not, as it stands now: the card a conversation draws for it and the screen a notification opens
   * show what became of it. Under `needsYou`, so it is read again when what waits on the person changes.
   */
  checkInItem: (itemId: string) => ({
    queryKey: [...KINDS.needsYou, "item", itemId],
    queryFn: async () =>
      (await getCheckInItem(ORGANIZATION_ID, itemId)).checkInItem,
  }),
  /**
   * The person's Chief of Staff and whether Proactivity is off for them, or null where this OpenBot has none (one from
   * before Chief of Staff): every way to it is left off there. Under `needsYou`, with what it raises.
   */
  chiefOfStaff: () => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff"],
    queryFn: async () => {
      try {
        return await getChiefOfStaff(ORGANIZATION_ID, ME);
      } catch (error) {
        if (notOffered(error, ["ORGANIZATION_NOT_FOUND"])) return null;
        throw error;
      }
    },
  }),
  /** Every Bot the person uses, and how the Chief of Staff covers each: what setting it up would cover, before it is. */
  chiefOfStaffCoverage: () => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff", "coverage"],
    queryFn: () =>
      everyPage(
        (page) => listChiefOfStaffCoverage(ORGANIZATION_ID, ME, page),
        (page) => page.coverage,
      ),
  }),
  /**
   * The apps the person connected, each with whether the Chief of Staff reads it (listChiefOfStaffApps), every page.
   * Null on an OpenBot from before it reads apps, which doesn't have the address: its section is left off there.
   */
  chiefOfStaffApps: () => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff", "apps"],
    queryFn: async () => {
      try {
        return await everyPage(
          (page) => listChiefOfStaffApps(ORGANIZATION_ID, ME, page),
          (page) => page.apps,
        );
      } catch (error) {
        if (
          notOffered(error, [
            "ORGANIZATION_NOT_FOUND",
            "CHIEF_OF_STAFF_NOT_FOUND",
          ])
        )
          return null;
        throw error;
      }
    },
  }),
  /**
   * The person's morning brief (getMorningBriefSettings): on or off, its time and days. Null on an OpenBot from before
   * the brief, which doesn't have the address: its section is left off there.
   */
  morningBrief: () => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff", "morningBrief"],
    queryFn: async () => {
      try {
        return await getMorningBriefSettings(ORGANIZATION_ID, ME);
      } catch (error) {
        if (notOffered(error, ["ORGANIZATION_NOT_FOUND"])) return null;
        throw error;
      }
    },
  }),
  /** The instructions the Chief of Staff works to now. */
  chiefOfStaffInstructions: () => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff", "instructions"],
    queryFn: () => getChiefOfStaffInstructions(ORGANIZATION_ID, ME),
  }),
  /** Every version of its instructions, newest first. */
  chiefOfStaffVersions: () => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff", "versions"],
    queryFn: () =>
      everyPage(
        (page) =>
          listChiefOfStaffInstructionVersions(ORGANIZATION_ID, ME, page),
        (page) => page.versions,
      ),
  }),
  /**
   * What the Chief of Staff closed of the Bots' items in the last 30 days, every Bot's or one Bot's: raised to the
   * person as its own, or held back. Empty for a person with no Chief of Staff, or an OpenBot without one.
   */
  closedItems: (botId?: string) => ({
    queryKey: [...KINDS.needsYou, "chiefOfStaff", "closed", botId ?? "every"],
    queryFn: async () => {
      try {
        return await everyPage(
          (page) =>
            listChiefOfStaffClosedItems(ORGANIZATION_ID, ME, {
              ...page,
              ...(botId ? { botId } : {}),
            }),
          (page) => page.items,
        );
      } catch (error) {
        if (
          (error instanceof ApiError &&
            error.code === CHIEF_OF_STAFF_NOT_FOUND) ||
          notOffered(error, ["ORGANIZATION_NOT_FOUND"])
        )
          return [];
        throw error;
      }
    },
  }),
  /**
   * What one Bot has learned is and isn't worth raising for the person, or null where this OpenBot doesn't keep it
   * (one from before it): the note is left off there.
   */
  checkInNote: (botId: string) => ({
    queryKey: [...KINDS.needsYou, "note", botId],
    queryFn: async () => {
      try {
        return (await getCheckInNote(ORGANIZATION_ID, botId)).checkInNote;
      } catch (error) {
        if (notOffered(error, ["BOT_NOT_FOUND", "ORGANIZATION_NOT_FOUND"]))
          return null;
        throw error;
      }
    },
  }),
  /** Whether one Bot's Proactivity paused for the person because nothing it raised got an answer: null while it runs. */
  checkInPause: (botId: string) => ({
    queryKey: [...KINDS.needsYou, "pause", botId],
    queryFn: async () => {
      try {
        return (await getCheckInPause(ORGANIZATION_ID, botId)).pause;
      } catch (error) {
        if (notOffered(error, ["BOT_NOT_FOUND", "ORGANIZATION_NOT_FOUND"]))
          return null;
        throw error;
      }
    },
  }),
  /**
   * The server's merged Tasks list (listTaskListEntries): its first page, by rank, with its counts of the whole list,
   * for each entry's part, speed and place. Null on an OpenBot from before the list, which doesn't have the address:
   * the Tasks tab then places the same records itself (./task-list.ts). Under `needsYou`, with what it orders.
   */
  serverTaskList: () => ({
    queryKey: [...KINDS.needsYou, "taskList"],
    queryFn: async () => {
      try {
        const page = await listTaskListEntries(ORGANIZATION_ID, ME, {
          limit: TASK_LIST_PAGE,
        });
        return { entries: page.entries, counts: page.counts };
      } catch (error) {
        if (notOffered(error, ["ORGANIZATION_NOT_FOUND"])) return null;
        throw error;
      }
    },
  }),
  /**
   * The app events one check wakes on (listEventWakeUps), oldest first: one page holds a check's at most 20. Asked only
   * where `deployment.eventWakeUps` is true, as an OpenBot from before them has no such address.
   */
  eventWakeUps: (checkInId: string) => ({
    queryKey: [...KINDS.needsYou, "eventWakeUps", checkInId],
    queryFn: async () =>
      (await listEventWakeUps(ORGANIZATION_ID, checkInId)).eventWakeUps,
  }),
  /**
   * One Bot's recent looks (listProactivityActivity), newest first. Null on an OpenBot from before the activity log,
   * which doesn't have the address: its screen then leaves Recent looks off.
   */
  looks: (botId: string) => ({
    queryKey: [...KINDS.needsYou, "looks", botId],
    queryFn: async () => {
      try {
        return (
          await listProactivityActivity(ORGANIZATION_ID, ME, {
            botId,
            limit: RECENT_LOOKS,
          })
        ).looks;
      } catch (error) {
        if (notOffered(error, ["ORGANIZATION_NOT_FOUND"])) return null;
        throw error;
      }
    },
  }),
  /** One Bot's routines: asked of the server by Bot, and kept to it here for an OpenBot older than the filter. */
  botRoutines: (botId: string) => ({
    queryKey: [...KINDS.routines, "bot", botId],
    queryFn: async () =>
      (
        await everyPage(
          (page) => listRoutines(ORGANIZATION_ID, { ...page, botId }),
          (page) => page.routines,
        )
      ).filter((routine) => routine.botId === botId),
  }),
  /**
   * One routine, or null when there is none. An OpenBot older than getRoutine answers its address as one that takes
   * only PATCH and DELETE (405), or as an address it doesn't know (404 with no routine's code), so it is looked for in
   * the list there.
   */
  routine: (routineId: string) => ({
    queryKey: [...KINDS.routines, "one", routineId],
    queryFn: async () => {
      try {
        return (await getRoutine(ORGANIZATION_ID, routineId)).routine;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.code === ROUTINE_NOT_FOUND) return null;
        if (error.status !== 405 && error.status !== 404) throw error;
        const all = await everyPage(
          (page) => listRoutines(ORGANIZATION_ID, page),
          (page) => page.routines,
        );
        return all.find((routine) => routine.id === routineId) ?? null;
      }
    },
  }),
  /** Every routine, for the Routines list. */
  routines: () => ({
    queryKey: [...KINDS.routines, "all"],
    queryFn: () =>
      everyPage(
        (page) => listRoutines(ORGANIZATION_ID, page),
        (page) => page.routines,
      ),
  }),
  /**
   * The models a Bot may run on. For a chat's picker, the chat's: where Bot Admin is offered and its
   * Bot allows only some models, the server lists only those, its default always among them.
   */
  modelCatalogue: (conversationId?: string) => ({
    queryKey: conversationId
      ? ["models", "catalogue", { conversation: conversationId }]
      : ["models", "catalogue"],
    queryFn: () =>
      getModelCatalogue(
        ORGANIZATION_ID,
        conversationId ? { conversation: conversationId } : undefined,
      ),
  }),
};
