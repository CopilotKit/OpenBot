import type {
  BotGroup,
  BotOrder,
  BotOrderAnchor,
  BotOrderBot,
  BotOrderEntry,
  PlaceBotInOrderRequest,
  UpdateBotGroupRequest,
} from "@/lib/api/generated/model";
import { INBOX_WORDS } from "@/lib/inbox/words";

/**
 * THE BOT RAIL'S ORDER, AND ITS GROUPS: pure rules, no React, no server call.
 *
 * Each person has their own order and their own groups, kept by the server (getBotOrder), which
 * answers the rail already in order: Bots and groups at the top level, a group's Bots inside it. A
 * move names a neighbour to go after or before (placeBotInOrder), and the server's answer is the
 * whole order again. These rules turn a gesture (a drop, Alt+Arrow, a menu's Move up) into that
 * request, show its result at once while the server answers, and say what moved for a screen reader.
 *
 * Order is a display preference: nothing here changes a Bot, its conversations or who may use it.
 */

/** The section a loose Bot is in: the top level. Otherwise a Bot's section is its group's id. */
export const TOP = "top";

export const GROUP_NAME_MAX = 48;
export const GROUP_LIMIT = 50;

type Names = (id: string) => string;

/** Two names are the same group name when they read the same: forms folded, spaces as one, no case. */
export function groupNameKey(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Whether another of the person's groups already has this name. */
export function groupNameTaken(
  order: BotOrder,
  name: string,
  editing?: string,
): boolean {
  const key = groupNameKey(name);
  return groups(order).some(
    (g) => g.id !== editing && groupNameKey(g.name) === key,
  );
}

/** The person's groups, top to bottom. */
export function groups(order: BotOrder): BotGroup[] {
  return order.entries.flatMap((e) => (e.group ? [e.group] : []));
}

/** The group a Bot is in, if any. */
export function groupOf(order: BotOrder, botId: string): BotGroup | undefined {
  return groups(order).find((g) => g.bots.some((b) => b.botId === botId));
}

/** A Bot's section: its group's id, or {@link TOP}. */
export function sectionOf(order: BotOrder, botId: string): string {
  return groupOf(order, botId)?.id ?? TOP;
}

/** Every Bot in the order the rail draws them. */
export function arranged(order: BotOrder): string[] {
  return order.entries.flatMap((e) =>
    e.bot ? [e.bot.botId] : (e.group?.bots.map((b) => b.botId) ?? []),
  );
}

/** A Bot's entry in the order. */
export function botEntry(
  order: BotOrder,
  botId: string,
): BotOrderBot | undefined {
  for (const e of order.entries) {
    if (e.bot?.botId === botId) return e.bot;
    const inGroup = e.group?.bots.find((b) => b.botId === botId);
    if (inGroup) return inGroup;
  }
  return undefined;
}

/**
 * The Bots a keyboard move steps through: every Bot, except those of a folded group while names are
 * shown (they are out of sight there; with names hidden, a folded group's orbs still show).
 */
export function shownBots(order: BotOrder, namesOpen: boolean): string[] {
  return order.entries.flatMap((e) => {
    if (e.bot) return [e.bot.botId];
    if (!e.group || (namesOpen && e.group.folded)) return [];
    return e.group.bots.map((b) => b.botId);
  });
}

/** A top-level place: a loose Bot or a group. */
export type TopUnit =
  | { kind: "bot"; id: string }
  | { kind: "group"; id: string };

export function topUnits(order: BotOrder): TopUnit[] {
  return order.entries.flatMap((e): TopUnit[] =>
    e.bot
      ? [{ kind: "bot", id: e.bot.botId }]
      : e.group
        ? [{ kind: "group", id: e.group.id }]
        : [],
  );
}

const anchorOf = (unit: TopUnit): BotOrderAnchor => ({
  kind: unit.kind,
  id: unit.id,
});

/**
 * The request that puts a Bot right before or after another Bot, in that Bot's section. Null when it
 * is already there.
 */
export function moveRequest(
  order: BotOrder,
  botId: string,
  target: string,
  before: boolean,
): PlaceBotInOrderRequest | null {
  if (botId === target) return null;
  const from = sectionOf(order, botId);
  const to = sectionOf(order, target);
  const flat = arranged(order);
  const i = flat.indexOf(botId);
  const j = flat.indexOf(target);
  if (i < 0 || j < 0) return null;
  if (from === to && (before ? j === i + 1 : j === i - 1)) return null;
  const anchor: BotOrderAnchor = { kind: "bot", id: target };
  const place = before ? { before: anchor } : { after: anchor };
  return from === to ? place : { ...place, groupId: to === TOP ? null : to };
}

/** Alt+Up or Alt+Down, and the menu's Move up / Move down: one place among the Bots shown. */
export function stepRequest(
  order: BotOrder,
  botId: string,
  direction: -1 | 1,
  namesOpen: boolean,
): PlaceBotInOrderRequest | null {
  const list = shownBots(order, namesOpen);
  const target = list[list.indexOf(botId) + direction];
  if (target === undefined || list.indexOf(botId) < 0) return null;
  return moveRequest(order, botId, target, direction < 0);
}

/** Where a dragged Bot was let go. */
export type RailDrop =
  | { kind: "sort"; target: string; before: boolean; outside?: boolean }
  | { kind: "join"; group: string }
  | { kind: "exit" };

/** The request a drop makes, or null when it changes nothing. */
export function dropRequest(
  order: BotOrder,
  botId: string,
  drop: RailDrop,
): PlaceBotInOrderRequest | null {
  const from = sectionOf(order, botId);
  if (drop.kind === "sort" && drop.outside)
    return { groupId: null, before: null };
  if (drop.kind === "sort")
    return moveRequest(order, botId, drop.target, drop.before);
  if (drop.kind === "join")
    return drop.group === from ? null : { groupId: drop.group };
  return from === TOP ? null : { groupId: null, before: null };
}

/** The request that moves a group one place up or down among the top-level places. */
export function groupStepRequest(
  order: BotOrder,
  groupId: string,
  direction: -1 | 1,
): UpdateBotGroupRequest | null {
  const units = topUnits(order);
  const i = units.findIndex((u) => u.kind === "group" && u.id === groupId);
  const over = units[i + direction];
  if (i < 0 || over === undefined) return null;
  return direction < 0 ? { before: anchorOf(over) } : { after: anchorOf(over) };
}

/**
 * The request that moves a group right before or after a top-level place (a dropped group); null when
 * the group already sits there.
 */
export function groupMoveRequest(
  order: BotOrder,
  groupId: string,
  over: TopUnit,
  before: boolean,
): UpdateBotGroupRequest | null {
  if (over.kind === "group" && over.id === groupId) return null;
  const units = topUnits(order);
  const from = units.findIndex((u) => u.kind === "group" && u.id === groupId);
  const at = units.findIndex((u) => u.kind === over.kind && u.id === over.id);
  if (from >= 0 && at >= 0 && at === from + (before ? 1 : -1)) return null;
  return before ? { before: anchorOf(over) } : { after: anchorOf(over) };
}

function insertAt<T>(list: readonly T[], index: number, item: T): T[] {
  const out = [...list];
  out.splice(Math.max(0, Math.min(index, out.length)), 0, item);
  return out;
}

const pinnedAt = (list: readonly BotOrderEntry[], i: number) =>
  list[i]?.bot?.pinned === true;

/**
 * The order a request would give, shown at once while the server answers (its answer then replaces
 * this). The server's rules: a Bot moved among pinned Bots is pinned, among unpinned ones unpinned,
 * and on the seam keeps its pin, unless the request says.
 */
export function applyPlace(
  order: BotOrder,
  botId: string,
  request: PlaceBotInOrderRequest,
): BotOrder {
  const moving = botEntry(order, botId);
  if (!moving) return order;
  const from = sectionOf(order, botId);
  const to = request.groupId === undefined ? from : (request.groupId ?? TOP);
  // Take the Bot out of where it is.
  let entries: BotOrderEntry[] = order.entries
    .filter((e) => e.bot?.botId !== botId)
    .map((e) =>
      e.group && e.group.id === from
        ? {
            ...e,
            group: {
              ...e.group,
              bots: e.group.bots.filter((b) => b.botId !== botId),
            },
          }
        : e,
    );
  const section: BotOrderEntry[] =
    to === TOP
      ? entries
      : (entries
          .find((e) => e.group?.id === to)
          ?.group?.bots.map((bot) => ({ kind: "bot", bot })) ?? []);
  const indexOf = (anchor: BotOrderAnchor) =>
    section.findIndex((e) =>
      anchor.kind === "bot"
        ? e.bot?.botId === anchor.id
        : e.group?.id === anchor.id,
    );
  let at = section.length;
  if (request.after !== undefined)
    at = request.after === null ? 0 : indexOf(request.after) + 1;
  else if (request.before !== undefined)
    at = request.before === null ? section.length : indexOf(request.before);
  if (at < 0) at = section.length;
  // Pinned Bots head their section: a place above the last of them pins, below unpins, on the seam
  // itself keeps the pin.
  const split = section.filter((_, i) => pinnedAt(section, i)).length;
  const pinned = request.pinned ?? (at === split ? moving.pinned : at < split);
  const placed: BotOrderBot = { ...moving, pinned, placed: true };
  if (to === TOP) {
    entries = insertAt(entries, at, { kind: "bot", bot: placed });
  } else {
    entries = entries.map((e) =>
      e.group?.id === to
        ? {
            ...e,
            group: {
              ...e.group,
              folded: false,
              bots: insertAt(e.group.bots, at, placed),
            },
          }
        : e,
    );
  }
  return {
    entries: entries.filter((e) => !e.group || e.group.bots.length > 0),
  };
}

/** The order a group move would give, shown at once while the server answers. */
export function applyGroupMove(
  order: BotOrder,
  groupId: string,
  request: UpdateBotGroupRequest,
): BotOrder {
  const entry = order.entries.find((e) => e.group?.id === groupId);
  if (!entry?.group) return order;
  let entries = order.entries.map((e) =>
    e === entry
      ? {
          ...e,
          group: {
            ...(e.group as BotGroup),
            ...(request.name !== undefined ? { name: request.name } : {}),
            ...(request.folded !== undefined ? { folded: request.folded } : {}),
          },
        }
      : e,
  );
  if (request.after === undefined && request.before === undefined)
    return { entries };
  const moved = entries.find((e) => e.group?.id === groupId) as BotOrderEntry;
  entries = entries.filter((e) => e !== moved);
  const find = (a: BotOrderAnchor) =>
    entries.findIndex((e) =>
      a.kind === "bot" ? e.bot?.botId === a.id : e.group?.id === a.id,
    );
  let at = entries.length;
  if (request.after !== undefined)
    at = request.after === null ? 0 : find(request.after) + 1;
  else if (request.before !== undefined)
    at = request.before === null ? entries.length : find(request.before);
  return { entries: insertAt(entries, at < 0 ? entries.length : at, moved) };
}

/** What a Bot's move announces, read from the order after it. */
export function botMoveMessage(
  before: BotOrder,
  after: BotOrder,
  botId: string,
  nameOf: Names,
): string {
  const fromGroup = groupOf(before, botId);
  const toGroup = groupOf(after, botId);
  if (fromGroup?.id !== toGroup?.id)
    return toGroup
      ? `${nameOf(botId)} moved to ${toGroup.name}`
      : `${nameOf(botId)} removed from group`;
  const flat = arranged(after);
  return `${nameOf(botId)} moved to position ${flat.indexOf(botId) + 1} of ${flat.length}`;
}

/** What a group's move announces. */
export function groupMoveMessage(after: BotOrder, groupId: string): string {
  const units = topUnits(after);
  const i = units.findIndex((u) => u.kind === "group" && u.id === groupId);
  const name = groups(after).find((g) => g.id === groupId)?.name ?? "";
  return `${name} moved to position ${i + 1} of ${units.length}`;
}

/** What the order needs of a Bot the person sees that the order read doesn't name yet. */
export type UnplacedBot = {
  botId: string;
  /** The person pinned it, or an administrator assigned it to them. */
  pinned: boolean;
  /** When it was made, as listBots says. */
  createdAt?: string | undefined;
};

const madeAt = (bot: UnplacedBot) => {
  const at = bot.createdAt ? Date.parse(bot.createdAt) : Number.NaN;
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/**
 * The order with every Bot the person sees that it doesn't name yet, put where the server's own rule
 * puts a Bot nobody placed (the server's answer to the person's order): at the top level, after the Bots
 * and groups the person placed, newest first among the Bots nobody placed, a pinned one after the
 * pinned Bots the person placed. So a Bot just made, by New Bot, a template, Duplicate, an import or a
 * Bot tool, is drawn the moment the list of Bots has it, in the place the server's next answer gives
 * it, rather than left out until the order is read again.
 *
 * A Bot only listed a moment ago is the newest of the ones nobody placed, so it goes ahead of them.
 * Several at once go newest first. The server's answer, when it comes, replaces all of this.
 */
export function withUnplaced(
  order: BotOrder,
  bots: readonly UnplacedBot[],
): BotOrder {
  const named = new Set(arranged(order));
  const missing = bots
    .filter((bot) => !named.has(bot.botId))
    .sort(
      (one, two) =>
        madeAt(two) - madeAt(one) ||
        (one.botId < two.botId ? -1 : one.botId > two.botId ? 1 : 0),
    );
  if (missing.length === 0) return order;
  let entries = [...order.entries];
  // Pinned first, so the unpinned ones are placed against the entries as they then stand.
  for (const pinned of [true, false]) {
    const these = missing.filter((bot) => bot.pinned === pinned);
    if (these.length === 0) continue;
    // The pinned run heads the top level; the unpinned run is everything after it.
    const pinnedEnd = entries.findIndex((e) => e.bot?.pinned !== true);
    const end = pinned && pinnedEnd >= 0 ? pinnedEnd : entries.length;
    // Ahead of the first Bot nobody placed in its run, else at the end of the run.
    const unplaced = entries.findIndex(
      (e, i) => i < end && e.bot?.pinned === pinned && e.bot.placed === false,
    );
    const at = unplaced >= 0 ? unplaced : end;
    entries = [
      ...entries.slice(0, at),
      ...these.map(
        (bot): BotOrderEntry => ({
          kind: "bot",
          bot: { botId: bot.botId, pinned, placed: false },
        }),
      ),
      ...entries.slice(at),
    ];
  }
  return { entries };
}

/** What a Bot's orb says in the rail. */
export type RailSignal = "input" | "unread" | "idle";

/** What a rail signal reads as, beside the Bot's name. */
export function railSignalLabel(signal: RailSignal): string {
  return signal === "input"
    ? INBOX_WORDS.input
    : signal === "unread"
      ? "Unread messages"
      : "";
}

/**
 * A Bot's rail signal from what waits on the person: something to answer or decide reads as needs
 * your input, else anything unread. A request put off for later is not counted by the caller.
 */
export function railSignal(asks: number, unread: number): RailSignal {
  if (asks > 0) return "input";
  return unread > 0 ? "unread" : "idle";
}
