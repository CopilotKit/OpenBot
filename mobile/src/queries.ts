/**
 * What more than one screen reads, under one key each, so the screens share one copy and one read of it. Every key
 * starts with the kind of data it holds, the kinds the conversation events socket names (`dataChanged` in
 * api/asyncapi.yaml): `bots`, `activity` for what a Bot is doing for the person, `approvals`, `needsYou`, `routines`,
 * `computers`, and `conversations` for a conversation's activity.
 * That first part is how ./live-updates.ts finds what to read again. A screen's own read keys itself the same way
 * (`["bots", botId, "grants"]`), so it is read again with its kind.
 */
import {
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
import { listRoutines } from "./api/generated/routines/routines";
import { listTasks } from "./api/generated/tasks/tasks";
import { everyTeam, loadDestinations, loadPublished } from "./bot-context";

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
  /** Every Bot the person can reach. */
  bots: () => ({ queryKey: [...KINDS.bots, "all"], queryFn: everyBot }),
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
  /** The person's tasks, every page: what waits on them is counted over all of them. */
  tasks: () => ({
    queryKey: [...KINDS.needsYou, "tasks"],
    queryFn: () =>
      everyPage(
        (page) => listTasks(ORGANIZATION_ID, page),
        (page) => page.tasks,
      ),
  }),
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
