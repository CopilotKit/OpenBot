/**
 * What more than one screen reads, under one key each, so the screens share one copy and one read of it. Every key
 * starts with the kind of data it holds, the kinds the conversation events socket names (`dataChanged` in
 * api/asyncapi.yaml): `bots`, `activity` for what a Bot is doing for the person, `approvals`, `needsYou`, `routines`,
 * `computers`, and `conversations` for a conversation's activity.
 * That first part is how ./live-updates.ts finds what to read again. A screen's own read keys itself the same way
 * (`["bots", botId, "grants"]`), so it is read again with its kind.
 */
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
import {
  getBot,
  getBotActivity,
  getBotLifecycle,
} from "./api/generated/bots/bots";
import { listCheckInItems } from "./api/generated/check-ins/check-ins";
import {
  getConversation,
  listConversations,
} from "./api/generated/conversations/conversations";
import { getModelCatalogue } from "./api/generated/models/models";
import { getPerson } from "./api/generated/people/people";
import { getRoutine, listRoutines } from "./api/generated/routines/routines";
import { listTasks } from "./api/generated/tasks/tasks";
import { everyTeam, loadDestinations, loadPublished } from "./bot-context";
import { WAITS_ON_YOU, waitingTasks } from "./tasks";

/** The kinds of data the socket names, and the first part of every key that holds one. */
export const KINDS = {
  bots: ["bots"],
  activity: ["activity"],
  approvals: ["approvals"],
  needsYou: ["needsYou"],
  routines: ["routines"],
  computers: ["computers"],
  conversations: ["conversations"],
} as const;

/** getRoutine's answer for a routine that isn't there, or isn't the person's. */
const ROUTINE_NOT_FOUND = "ROUTINE_NOT_FOUND";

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
  /** The newest conversations, every Bot's, or one Bot's (`botId`). */
  conversations: (botId?: string) => ({
    queryKey: [...KINDS.conversations, "list", botId ?? null],
    queryFn: () =>
      listConversations(ORGANIZATION_ID, {
        limit: 100,
        ...(botId ? { botId } : {}),
      }),
  }),
  conversation: (channelId: string) => ({
    queryKey: [...KINDS.conversations, channelId],
    queryFn: () => getConversation(ORGANIZATION_ID, channelId),
  }),
  /** What waits on the person: the actions their Bots asked about, and the questions they asked. */
  approvalInbox: () => ({
    queryKey: [...KINDS.approvals, "inbox"],
    queryFn: loadApprovalInbox,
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
   * The tasks that wait on the person, in Needs you's order, for Needs you and its badge. Asked of the server by status;
   * an OpenBot older than the filter answers every task, so they are kept to those here too.
   */
  waitingTasks: () => ({
    queryKey: [...KINDS.needsYou, "tasks", "waiting"],
    queryFn: async () =>
      waitingTasks(
        await everyPage(
          (page) =>
            listTasks(ORGANIZATION_ID, { ...page, status: [...WAITS_ON_YOU] }),
          (page) => page.tasks,
        ),
      ),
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
  /** The models a Bot may run on. */
  modelCatalogue: () => ({
    queryKey: ["models", "catalogue"],
    queryFn: () => getModelCatalogue(ORGANIZATION_ID),
  }),
  /** Every team in the organization. */
  teams: () => ({ queryKey: ["teams"], queryFn: everyTeam }),
};
