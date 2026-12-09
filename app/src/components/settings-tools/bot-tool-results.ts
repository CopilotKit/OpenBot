import type { Affected, ChangeLine } from "./admin-tool-results";
import {
  PROACTIVITY_ACTIONS,
  type ProactivityAction,
  type ProactivityShown,
  proactivityOf,
} from "./manage-bot-proactivity";

/**
 * What `manage_bot` and `share_bot` answer with, read tolerantly: a field this app doesn't know is
 * ignored, and an answer that isn't one of these is not drawn as one. Everything a card draws is in
 * the answer, so a card is the same live and after a reload, and asks the server nothing more.
 */

export type BotRef = { id: string; name: string; avatarSeed: string };

export type ManageBotAction =
  | "pause"
  | "resume"
  | "pin"
  | "unpin"
  | "hide"
  | "unhide"
  | "duplicate"
  | "reset"
  | "delete"
  | "allow_handoff"
  | "stop_handoff"
  | ProactivityAction;

export type ManageBotResult = {
  kind: "bot";
  action: ManageBotAction;
  bot: BotRef;
  /** The Bot as it now is for the person. Null once deleted. */
  state: { active: boolean; pinned: boolean; hidden: boolean } | null;
  copy?: BotRef;
  reset?: {
    deleted: { label: string; count: number }[];
    sharedConversationsKept: number;
    ownMemoriesKept: boolean;
  };
  handoff?: { to: BotRef; allowed: boolean; handoffsOn: boolean };
  /** The Bot's Proactivity page for the person, for its Proactivity actions. */
  proactivity?: ProactivityShown;
  screen: { label: string; path: string };
  /** Empty on read_proactivity, which changes nothing. */
  summary: string;
  changes: ChangeLine[];
  affected?: Affected;
};

export type ShareBotAction =
  | "read"
  | "publish"
  | "unpublish"
  | "assign"
  | "unassign";

export type ShareBotResult = {
  kind: "sharing";
  action: ShareBotAction;
  bot: BotRef;
  visibility: "public" | "private";
  published: boolean;
  audience: "everyone" | "people" | null;
  people: string[];
  teams: { id: string; name: string }[];
  groups: string[];
  assignedTo: string[];
  /** Where it opens a private conversation, as a path in the app. Null until published. */
  link: string | null;
  visibleToTeam: boolean;
  mine: boolean;
  screen: { label: string; path: string };
  /** Absent on a read, which changes nothing. */
  summary?: string;
  changes: ChangeLine[];
  affected?: Affected;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const texts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];

export function botRefOf(value: unknown): BotRef | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id);
  const name = text(value.name);
  if (!id || name === undefined) return undefined;
  return { id, name, avatarSeed: text(value.avatarSeed) ?? id };
}

function screenOf(value: unknown): { label: string; path: string } {
  if (isRecord(value)) {
    const label = text(value.label);
    const path = text(value.path);
    if (label && path?.startsWith("/")) return { label, path };
  }
  return { label: "Bots", path: "/bots" };
}

/** The change's rows, in the screens' words. */
export function changeLinesOf(value: unknown): ChangeLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): ChangeLine[] => {
    if (!isRecord(row) || typeof row.label !== "string") return [];
    return [
      {
        label: row.label,
        before: text(row.before) ?? null,
        after: text(row.after) ?? null,
      },
    ];
  });
}

/** Who a change reaches, as a sentence and the people named; a bare sentence reads as one. */
export function affectedOf(value: unknown): Affected | undefined {
  if (typeof value === "string")
    return value ? { summary: value, count: 0, people: [] } : undefined;
  if (!isRecord(value) || typeof value.summary !== "string") return undefined;
  const people = Array.isArray(value.people)
    ? value.people.flatMap((one): Affected["people"] => {
        if (!isRecord(one) || typeof one.name !== "string") return [];
        const effect = text(one.effect);
        return [
          {
            name: one.name,
            email: text(one.email) ?? "",
            ...(effect === "gains" ||
            effect === "loses" ||
            effect === "changes" ||
            effect === "joins" ||
            effect === "leaves"
              ? { effect }
              : {}),
          },
        ];
      })
    : [];
  return {
    summary: value.summary,
    count: typeof value.count === "number" ? value.count : people.length,
    people,
  };
}

const MANAGE_ACTIONS = new Set<string>([
  "pause",
  "resume",
  "pin",
  "unpin",
  "hide",
  "unhide",
  "duplicate",
  "reset",
  "delete",
  "allow_handoff",
  "stop_handoff",
  ...PROACTIVITY_ACTIONS,
]);

export function manageBotResultOf(value: unknown): ManageBotResult | undefined {
  if (!isRecord(value) || value.kind !== "bot") return undefined;
  const action = text(value.action);
  const bot = botRefOf(value.bot);
  if (!action || !MANAGE_ACTIONS.has(action) || !bot) return undefined;
  const state = isRecord(value.state)
    ? {
        active: value.state.active !== false,
        pinned: value.state.pinned === true,
        hidden: value.state.hidden === true,
      }
    : null;
  const reset = isRecord(value.reset)
    ? {
        deleted: Array.isArray(value.reset.deleted)
          ? value.reset.deleted.flatMap((line) =>
              isRecord(line) &&
              typeof line.label === "string" &&
              typeof line.count === "number"
                ? [{ label: line.label, count: line.count }]
                : [],
            )
          : [],
        sharedConversationsKept:
          typeof value.reset.sharedConversationsKept === "number"
            ? value.reset.sharedConversationsKept
            : 0,
        ownMemoriesKept: value.reset.ownMemoriesKept === true,
      }
    : undefined;
  const to = isRecord(value.handoff) ? botRefOf(value.handoff.to) : undefined;
  const handoff =
    isRecord(value.handoff) && to
      ? {
          to,
          allowed: value.handoff.allowed === true,
          handoffsOn: value.handoff.handoffsOn !== false,
        }
      : undefined;
  const copy = botRefOf(value.copy);
  const affected = affectedOf(value.affected);
  const proactivity = proactivityOf(value.proactivity);
  return {
    kind: "bot",
    action: action as ManageBotAction,
    bot,
    state,
    ...(copy ? { copy } : {}),
    ...(reset ? { reset } : {}),
    ...(handoff ? { handoff } : {}),
    ...(proactivity ? { proactivity } : {}),
    screen: screenOf(value.screen),
    summary: text(value.summary) ?? "",
    changes: changeLinesOf(value.changes),
    ...(affected ? { affected } : {}),
  };
}

const SHARE_ACTIONS = new Set<string>([
  "read",
  "publish",
  "unpublish",
  "assign",
  "unassign",
]);

export function shareBotResultOf(value: unknown): ShareBotResult | undefined {
  if (!isRecord(value) || value.kind !== "sharing") return undefined;
  const action = text(value.action);
  const bot = botRefOf(value.bot);
  if (!action || !SHARE_ACTIONS.has(action) || !bot) return undefined;
  const audience =
    value.audience === "everyone" || value.audience === "people"
      ? value.audience
      : null;
  const teams = Array.isArray(value.teams)
    ? value.teams.flatMap((team) =>
        isRecord(team) &&
        typeof team.id === "string" &&
        typeof team.name === "string"
          ? [{ id: team.id, name: team.name }]
          : [],
      )
    : [];
  const link = text(value.link);
  const summary = text(value.summary);
  const affected = affectedOf(value.affected);
  return {
    kind: "sharing",
    action: action as ShareBotAction,
    bot,
    visibility: value.visibility === "public" ? "public" : "private",
    published: value.published === true,
    audience,
    people: texts(value.people),
    teams,
    groups: texts(value.groups),
    assignedTo: texts(value.assignedTo),
    link: link?.startsWith("/") ? link : null,
    visibleToTeam: value.visibleToTeam !== false,
    mine: value.mine === true,
    screen: screenOf(value.screen),
    ...(summary ? { summary } : {}),
    changes: changeLinesOf(value.changes),
    ...(affected ? { affected } : {}),
  };
}
