import type { Affected, ChangeLine } from "./admin-tool-results";
import { type CardBot, cardBotOf } from "./card-bot";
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

/**
 * A Bot as a result names it, with its seed and saved finish where the server sends them
 * (`card-bot.tsx`). Never seeded from its id: a result without them is drawn from the person's list.
 */
export type BotRef = CardBot;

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
  | ProactivityAction
  | "templates"
  | "from_template"
  | "stop_handed_work"
  | "saved_copies"
  | "restore_computer"
  | "turn_on_computer"
  | "pause_computer"
  | "resume_computer";

/**
 * Where a Bot's computer is for the person, as the Computer beside a conversation says it
 * (turn_on_computer), and whether they have paused it (pause_computer, resume_computer: the
 * computer's status, as getComputer answers it).
 */
export type ComputerShown = {
  state: "absent" | "starting" | "ready" | "unreachable" | "failed";
  /** Why it can't start or can't be reached, in words for the person. */
  reason?: string;
  /** True while the person has paused the Bot's use of it, until they resume it. */
  paused?: boolean;
};

/** A task handed between two Bots, as its row on the Bot's Activity page names it. */
export type HandedWork = {
  id: string;
  task: string;
  from: string;
  to: string;
  status: string;
};

/** One saved copy of a computer, as the Saved copies section lists it. */
export type SavedCopy = {
  id: string;
  takenAt: string;
  kind: "daily" | "before-restore";
};

/** A restore of a computer, running or ended. */
export type RestoreRun = {
  id: string;
  snapshotId: string;
  snapshotTakenAt: string;
  beforeSnapshotId: string | null;
  state: "running" | "done" | "failed";
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
};

/** A Bot's computer's saved copies, newest first, and its latest restore. */
export type SavedCopies = {
  available: boolean;
  canRestore: boolean;
  copies: SavedCopy[];
  restore: RestoreRun | null;
};

/** A template a new Bot can start from, as the Templates tab draws it. */
export type TemplateView = {
  id: string;
  name: string;
  summary: string;
  category: string;
  /** A name the app's icon set exports, drawn by `templateIcon`. */
  icon: string;
  needs: string;
  examples: string[];
  skills: { slug: string; title: string; summary: string }[];
};

/** Where one of a template's skills went on the Bot made from it. */
export type PlacedSkill = {
  wanted: string;
  slug: string;
  title: string;
  reused: boolean;
};

export type ManageBotResult = {
  kind: "bot";
  action: ManageBotAction;
  /** The Bot it was done to, or the new Bot a template made. Absent on a read of the templates. */
  bot?: BotRef;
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
  /** templates: every template. */
  templates?: TemplateView[];
  /** from_template: the template the new Bot was made from, and its skills as they went on. */
  template?: TemplateView;
  skills?: PlacedSkill[];
  /** stop_handed_work: the task, as its Activity row names it. */
  handedWork?: HandedWork;
  /** saved_copies and restore_computer: the computer's saved copies and its latest restore. */
  savedCopies?: SavedCopies;
  /**
   * turn_on_computer, pause_computer and resume_computer: the computer the Bot runs on for the
   * person, as it now stands.
   */
  computer?: ComputerShown;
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
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  return cardBotOf(value);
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
  "templates",
  "from_template",
  "stop_handed_work",
  "saved_copies",
  "restore_computer",
  "pause_computer",
  "resume_computer",
  "turn_on_computer",
]);

const COMPUTER_STATES = new Set<string>([
  "absent",
  "starting",
  "ready",
  "unreachable",
  "failed",
]);

/** A computer's state, as the server sent it, or undefined where it isn't one. */
export function computerShownOf(value: unknown): ComputerShown | undefined {
  if (!isRecord(value)) return undefined;
  const state = text(value.state);
  if (!state || !COMPUTER_STATES.has(state)) return undefined;
  const reason = text(value.reason);
  return {
    state: state as ComputerShown["state"],
    ...(reason ? { reason } : {}),
    // Pausing and resuming answer the computer's status, which says whether it is paused.
    ...(typeof value.paused === "boolean" ? { paused: value.paused } : {}),
  };
}

/** A handed task, as the server sent it, or undefined where it isn't one. */
export function handedWorkOf(value: unknown): HandedWork | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id);
  const task = text(value.task);
  if (!id || !task) return undefined;
  return {
    id,
    task,
    from: text(value.from) ?? "",
    to: text(value.to) ?? "",
    status: text(value.status) ?? "",
  };
}

/** A restore, as the server sent it, or null where it isn't one. */
export function restoreRunOf(value: unknown): RestoreRun | null {
  if (!isRecord(value)) return null;
  const snapshotId = text(value.snapshotId);
  const snapshotTakenAt = text(value.snapshotTakenAt);
  const state = value.state;
  if (
    !snapshotId ||
    !snapshotTakenAt ||
    (state !== "running" && state !== "done" && state !== "failed")
  )
    return null;
  return {
    id: text(value.id) ?? snapshotId,
    snapshotId,
    snapshotTakenAt,
    beforeSnapshotId: text(value.beforeSnapshotId) ?? null,
    state,
    startedAt: text(value.startedAt) ?? snapshotTakenAt,
    finishedAt: text(value.finishedAt) ?? null,
    error: text(value.error) ?? null,
  };
}

/** A computer's saved copies, as the server sent them, or undefined where they aren't. */
export function savedCopiesOf(value: unknown): SavedCopies | undefined {
  if (!isRecord(value)) return undefined;
  return {
    available: value.available !== false,
    canRestore: value.canRestore === true,
    copies: Array.isArray(value.copies)
      ? value.copies.flatMap((one): SavedCopy[] =>
          isRecord(one) &&
          typeof one.id === "string" &&
          typeof one.takenAt === "string"
            ? [
                {
                  id: one.id,
                  takenAt: one.takenAt,
                  kind:
                    one.kind === "before-restore" ? "before-restore" : "daily",
                },
              ]
            : [],
        )
      : [],
    restore: restoreRunOf(value.restore),
  };
}

/** A template, as the server sent it, or undefined where it isn't one. */
export function templateOf(value: unknown): TemplateView | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id);
  const name = text(value.name);
  if (!id || !name) return undefined;
  return {
    id,
    name,
    summary: text(value.summary) ?? "",
    category: text(value.category) ?? "",
    icon: text(value.icon) ?? "",
    needs: text(value.needs) ?? "",
    examples: texts(value.examples),
    skills: Array.isArray(value.skills)
      ? value.skills.flatMap((skill) =>
          isRecord(skill) && typeof skill.slug === "string"
            ? [
                {
                  slug: skill.slug,
                  title: text(skill.title) ?? skill.slug,
                  summary: text(skill.summary) ?? "",
                },
              ]
            : [],
        )
      : [],
  };
}

/** A template's skills as they went on a new Bot, as the server sent them. */
export function placedSkillsOf(value: unknown): PlacedSkill[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one) =>
    isRecord(one) && typeof one.slug === "string"
      ? [
          {
            wanted: text(one.wanted) ?? one.slug,
            slug: one.slug,
            title: text(one.title) ?? one.slug,
            reused: one.reused === true,
          },
        ]
      : [],
  );
}

export function manageBotResultOf(value: unknown): ManageBotResult | undefined {
  if (!isRecord(value) || value.kind !== "bot") return undefined;
  const action = text(value.action);
  const bot = botRefOf(value.bot);
  if (!action || !MANAGE_ACTIONS.has(action)) return undefined;
  // Only a read of the templates is about no Bot.
  if (!bot && action !== "templates") return undefined;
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
  const template = templateOf(value.template);
  const handedWork = handedWorkOf(value.handedWork);
  const savedCopies = savedCopiesOf(value.savedCopies);
  const computer = computerShownOf(value.computer);
  const templates = Array.isArray(value.templates)
    ? value.templates.flatMap((one) => {
        const read = templateOf(one);
        return read ? [read] : [];
      })
    : undefined;
  return {
    kind: "bot",
    action: action as ManageBotAction,
    ...(bot ? { bot } : {}),
    state,
    ...(copy ? { copy } : {}),
    ...(reset ? { reset } : {}),
    ...(handoff ? { handoff } : {}),
    ...(proactivity ? { proactivity } : {}),
    ...(templates ? { templates } : {}),
    ...(template ? { template } : {}),
    ...(Array.isArray(value.skills)
      ? { skills: placedSkillsOf(value.skills) }
      : {}),
    ...(handedWork ? { handedWork } : {}),
    ...(savedCopies ? { savedCopies } : {}),
    ...(computer ? { computer } : {}),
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
