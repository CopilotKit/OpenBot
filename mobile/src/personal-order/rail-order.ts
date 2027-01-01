import type {
  BotGroup,
  BotOrder,
  BotOrderAnchor,
  BotOrderBot,
  BotOrderEntry,
  PlaceBotInOrderRequest,
  UpdateBotGroupRequest,
} from "../api/generated/model";
import { type OrderedBot, orderBots } from "../bot-order";
import { INBOX_WORDS } from "../shared-copy/inbox-words";

/**
 * THE PERSON'S OWN BOT ORDER, AND THEIR GROUPS, ON THE PHONE: pure rules, no React, no server call.
 *
 * Each person has their own order and their own groups, kept by the server (getBotOrder), which answers the list
 * already in order: Bots and groups at the top level, a group's Bots inside it. A move names a neighbour to go after
 * or before (placeBotInOrder), and the server's answer is the whole order again. These rules turn a gesture (a drop,
 * the row menu's Move up) into that request, show its result at once while the server answers, and say what moved
 * for a screen reader.
 *
 * The rules shared with the web app's rail (app/src/lib/sidebar-layout/rail-order.ts) are its own, line for line;
 * tests/rail-order.test.ts holds the two to the same answers. Below them are the phone's own: reading the server's
 * answer tolerantly, the rows the Bots tab draws, pinning from the menu, and the group sheet's checks.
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

/** Every Bot in the order the list draws them. */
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
 * The Bots a keyboard move steps through: every Bot, except those of a folded group while names are shown (they are
 * out of sight there; with names hidden, a folded group's orbs still show). The phone always shows names.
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
 * The request that puts a Bot right before or after another Bot, in that Bot's section. Null when it is already
 * there.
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

/** The row menu's Move up / Move down: one place among the Bots shown. */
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
 * The request that moves a group right before or after a top-level place (a dropped group); null when the group
 * already sits there.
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
 * The order a request would give, shown at once while the server answers (its answer then replaces this). The
 * server's rules: a Bot moved among pinned Bots is pinned, among unpinned ones unpinned, and on the seam keeps its
 * pin, unless the request says.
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
  // Pinned Bots head their section: a place above the last of them pins, below unpins, on the seam itself keeps the
  // pin.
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

/** What a Bot's orb says in the list. */
export type RailSignal = "input" | "unread" | "idle";

/** What a signal reads as, under the Bot's name. */
export function railSignalLabel(signal: RailSignal): string {
  return signal === "input"
    ? INBOX_WORDS.input
    : signal === "unread"
      ? "Unread messages"
      : "";
}

/**
 * A Bot's signal from what waits on the person: something to answer or decide reads as needs your input, else
 * anything unread. A request put off for later is not counted by the caller.
 */
export function railSignal(asks: number, unread: number): RailSignal {
  if (asks > 0) return "input";
  return unread > 0 ? "unread" : "idle";
}

// ---------------------------------------------------------------------------------------------------------------
// The phone's own rules.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The server's order, read tolerantly (the restore check of the design's own groups, held to the server's answer): an
 * entry of a kind this app doesn't know is left out; a Bot is drawn once, where it is first named; a group with a
 * blank name, a name another group already has, or no Bot left is left out, its Bots drawn at the top level where it
 * stood. A missing `folded` or `pinned` reads as false. So a newer server's answer, or one that briefly disagrees with
 * itself, never draws a Bot twice or an empty heading.
 */
export function readOrder(raw: BotOrder | null | undefined): BotOrder {
  const seen = new Set<string>();
  const names = new Set<string>();
  const entries: BotOrderEntry[] = [];
  const readBot = (bot: BotOrderBot | undefined): BotOrderBot | null => {
    if (!bot || typeof bot.botId !== "string" || !bot.botId) return null;
    if (seen.has(bot.botId)) return null;
    seen.add(bot.botId);
    return {
      botId: bot.botId,
      pinned: bot.pinned === true,
      placed: bot.placed === true,
    };
  };
  for (const entry of raw?.entries ?? []) {
    if (entry?.kind === "bot") {
      const bot = readBot(entry.bot);
      if (bot) entries.push({ kind: "bot", bot });
    } else if (entry?.kind === "group" && entry.group) {
      const group = entry.group;
      const bots = (group.bots ?? []).flatMap((b) => {
        const bot = readBot(b);
        return bot ? [bot] : [];
      });
      const key =
        typeof group.name === "string" ? groupNameKey(group.name) : "";
      if (!key || names.has(key) || typeof group.id !== "string") {
        for (const bot of bots) entries.push({ kind: "bot", bot });
        continue;
      }
      if (!bots.length) continue;
      names.add(key);
      entries.push({
        kind: "group",
        group: { ...group, folded: group.folded === true, bots },
      });
    }
  }
  return { entries };
}

/**
 * Today's order, for a server without personal order (./bot-order.ts): pinned first, then newest, each Bot loose. The
 * new look draws it the same way, with nothing to drag.
 */
export function orderFromBots(bots: readonly OrderedBot[]): BotOrder {
  return {
    entries: orderBots(bots).map((bot) => ({
      kind: "bot",
      bot: {
        botId: bot.id,
        pinned: bot.pinned === true || bot.assignedToMe === true,
        placed: false,
      },
    })),
  };
}

/** A row the Bots tab draws: a group's heading, or a Bot. */
export type OrderRow =
  | {
      kind: "heading";
      key: string;
      group: BotGroup;
      /** Its Bots the person can see. */
      count: number;
      /** The first heading draws no space above it. */
      first: boolean;
    }
  | {
      kind: "bot";
      key: string;
      botId: string;
      pinned: boolean;
      /** Its group's id, or {@link TOP}. */
      section: string;
      /** A loose Bot right after a group: a little space and a rule above it. */
      afterGroup: boolean;
    };

/**
 * The rows of the Bots tab, top to bottom: each group's heading, then its Bots unless it is folded, and the loose
 * Bots between. Only Bots in `shown` are drawn (the Bots listBots gives and the person hasn't hidden); a group with
 * none of them left has no heading. A Bot `shown` holds that the order doesn't yet (just made, before the order is
 * read again) goes at the end, so it is never missing.
 */
export function orderRows(
  order: BotOrder,
  shown: ReadonlySet<string> | readonly string[],
): OrderRow[] {
  const visible = shown instanceof Set ? shown : new Set(shown);
  const rows: OrderRow[] = [];
  const drawn = new Set<string>();
  let afterGroup = false;
  let first = true;
  for (const entry of order.entries) {
    if (entry.bot) {
      if (!visible.has(entry.bot.botId)) continue;
      drawn.add(entry.bot.botId);
      rows.push({
        kind: "bot",
        key: `bot:${entry.bot.botId}`,
        botId: entry.bot.botId,
        pinned: entry.bot.pinned,
        section: TOP,
        afterGroup,
      });
      afterGroup = false;
      continue;
    }
    const group = entry.group;
    if (!group) continue;
    const members = group.bots.filter((b) => visible.has(b.botId));
    if (!members.length) continue;
    rows.push({
      kind: "heading",
      key: `group:${group.id}`,
      group,
      count: members.length,
      first,
    });
    for (const bot of members) {
      drawn.add(bot.botId);
      if (group.folded) continue;
      rows.push({
        kind: "bot",
        key: `bot:${bot.botId}`,
        botId: bot.botId,
        pinned: bot.pinned,
        section: group.id,
        afterGroup: false,
      });
    }
    afterGroup = true;
    first = false;
  }
  for (const botId of visible) {
    if (drawn.has(botId)) continue;
    rows.push({
      kind: "bot",
      key: `bot:${botId}`,
      botId,
      pinned: false,
      section: TOP,
      afterGroup,
    });
    afterGroup = false;
  }
  // Only a heading after something else has space above it.
  if (rows[0]?.kind !== "heading")
    for (const row of rows) if (row.kind === "heading") row.first = false;
  return rows;
}

/** Whether groups can be moved: there is more than one top-level place, as the design gives a group its grip. */
export function groupsSortable(order: BotOrder): boolean {
  return groups(order).length > 0 && topUnits(order).length > 1;
}

/**
 * Pin or unpin a Bot from its menu: a pinned Bot goes right after the last pinned Bot of its section, an unpinned one
 * right after the pinned ones that stay, so it moves no further than it must. Null when it is already so, or for a Bot
 * an administrator assigned the person, which stays pinned.
 */
export function pinRequest(
  order: BotOrder,
  botId: string,
  pinned: boolean,
  assigned = false,
): PlaceBotInOrderRequest | null {
  const moving = botEntry(order, botId);
  if (!moving || moving.pinned === pinned || (assigned && !pinned)) return null;
  const section = sectionOf(order, botId);
  const peers: BotOrderBot[] =
    section === TOP
      ? order.entries.flatMap((e) => (e.bot ? [e.bot] : []))
      : (groupOf(order, botId)?.bots ?? []);
  const lastPinned = peers.filter((b) => b.pinned && b.botId !== botId).at(-1);
  return {
    pinned,
    after: lastPinned ? { kind: "bot", id: lastPinned.botId } : null,
  };
}

/**
 * Why a group's name can't be saved, in the sheet's words, or null when it can. A blank name says nothing (the design
 * only holds Create back until there is one): the empty string.
 */
export function groupNameProblem(
  order: BotOrder,
  name: string,
  editing?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "";
  if (Array.from(trimmed).length > GROUP_NAME_MAX)
    return `Use ${GROUP_NAME_MAX} characters or fewer.`;
  if (groupNameTaken(order, trimmed, editing))
    return "You already have a group with this name.";
  return null;
}

/**
 * The moves that make a group hold `chosen` once it exists: each chosen Bot not yet in it goes in at its end, in the
 * order chosen; each Bot taken out goes to the top level right after the group, as the design's editor frees them.
 */
export function membershipRequests(
  order: BotOrder,
  groupId: string,
  chosen: readonly string[],
): { botId: string; request: PlaceBotInOrderRequest }[] {
  const group = groups(order).find((g) => g.id === groupId);
  if (!group) return [];
  const want = new Set(chosen);
  const moves: { botId: string; request: PlaceBotInOrderRequest }[] = [];
  for (const bot of [...group.bots].reverse())
    if (!want.has(bot.botId))
      moves.push({
        botId: bot.botId,
        request: { groupId: null, after: { kind: "group", id: groupId } },
      });
  for (const botId of chosen)
    if (!group.bots.some((b) => b.botId === botId))
      moves.push({ botId, request: { groupId, before: null } });
  return moves;
}

/** The order with a group removed: its Bots back at the top level where it stood, in its order, keeping their pins. */
export function applyGroupRemove(order: BotOrder, groupId: string): BotOrder {
  return {
    entries: order.entries.flatMap((e): BotOrderEntry[] =>
      e.group?.id === groupId
        ? e.group.bots.map((bot) => ({ kind: "bot", bot }))
        : [e],
    ),
  };
}

/** What the group sheet says of a Bot in another group: where it is, and that it will move from there if chosen. */
export function membershipNote(
  order: BotOrder,
  botId: string,
  editing: string | undefined,
  checked: boolean,
): string | null {
  const parent = groupOf(order, botId);
  if (!parent || parent.id === editing) return null;
  return checked ? `Moves from ${parent.name}` : parent.name;
}
