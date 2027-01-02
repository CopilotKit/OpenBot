/**
 * Written by scripts/generate-mobile-shared.ts from shared/coordinator.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE BOT BEHIND CHECKS ACROSS BOTS IS NOT ONE OF THE PERSON'S BOTS, IN THE NEW DESIGN.
 *
 * In the new design the Chief of Staff is no Bot a person talks to: it is a background check whose
 * findings land in the Inbox, set in Settings → Notifications → Checks across Bots and offered
 * nowhere else (the handoff keeps the existing coordinator optional and out of the default rail). So
 * no list of the person's Bots draws it: the rail and the phone's Bots tab, the Bots page, Explore
 * Bots and Home's recipients. Today's design lists it as before.
 *
 * It is hidden, never deleted: its schedule, instructions, held-back items and connections stay on
 * the server, and an old link to its chat still opens for its owner (the server keeps it private to
 * them, as any private Bot).
 *
 * The same goes for its conversation: no list of the person's conversations draws it (subthreads,
 * search, recent conversations, Move to…). That is the conversation getChiefOfStaff names
 * (`conversationId`), and any other whose only Bot is the coordinator's. A conversation it shares
 * with other Bots or people stays: that one is the person's.
 *
 * One rule, here, that every list on the web app and the phone reads; no list filters its own Bots
 * or conversations. Pure logic, no React. Which Bot it is comes from getChiefOfStaff: its `botId`
 * while it is OpenBot's own (`builtIn` not false), and `builtInBotId`, the Bot OpenBot made for the
 * role, kept while another Bot holds it. A Bot of the person's own that they chose to run the checks
 * stays theirs, and stays listed, with its conversations.
 */

/** What this rule reads of getChiefOfStaff's `chiefOfStaff`. */
export type CoordinatorState = {
  botId: string;
  builtIn?: boolean;
  builtInBotId?: string | null;
  conversationId?: string | null;
};

/** The Bots a list leaves out in the new design: the coordinator's own, none when there is none. */
export function coordinatorBotIds(
  chief: CoordinatorState | null | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!chief) return ids;
  if (chief.builtIn !== false) ids.add(chief.botId);
  if (chief.builtInBotId) ids.add(chief.builtInBotId);
  return ids;
}

/** Whether a list of the person's Bots shows this one: every Bot, less the coordinator's in the new design. */
export function showsBot(
  botId: string,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): boolean {
  return !(redesign && coordinator.has(botId));
}

/**
 * The Bots a list of the person's Bots draws: every one they haven't hidden, less the coordinator's
 * in the new design (`redesign`). `coordinator` is {@link coordinatorBotIds} of what getChiefOfStaff
 * answered.
 */
export function listedBots<T extends { id: string; hidden?: boolean | null }>(
  bots: readonly T[] | null | undefined,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): T[] {
  return (bots ?? []).filter(
    (bot) => !bot.hidden && showsBot(bot.id, redesign, coordinator),
  );
}

/**
 * Who an Inbox entry or finding is from, when the coordinator's Bot found it: the checks, never the
 * Bot's own name ("Chief of Staff"), in the new design.
 */
export const CHECKS_FROM = "Checks across Bots";

/**
 * What the new design says in place of the coordinator's Bot, wherever a screen would name a Bot: who
 * a row or finding is from, who drives a conversation, where Back goes and what Hand back hands to.
 * Its work is the Inbox's (docs/proactivity.md, "Where the Chief of Staff went"), so no screen names
 * the Bot ("Chief of Staff") or draws its orb.
 */
export const CHECKS_SAID = {
  /** Who it is from: an Inbox row, a finding's page, the name over its answer. */
  from: CHECKS_FROM,
  /** The driver line, in place of "{Bot} is driving": it runs the work, as Inbox-run work reads. */
  driving: "Run by your checks across Bots",
  /** Said once the person hands a conversation back to it. */
  handedBack: "Your checks across Bots run this subthread again.",
  /** Back from a conversation it runs: to the Inbox, where what it found is, never its hidden chat. */
  back: "Back to Inbox",
  backPath: "/inbox",
  /** The message box's + menu, in a conversation the person took over from it. */
  handBack: "Hand back to your checks across Bots",
} as const;

/**
 * A Bot as a screen names it: its own name, or {@link CHECKS_FROM} and `checks` true for the
 * coordinator's Bot in the new design. THE ONE RULE for every name a screen says for a Bot.
 */
export type ShownName = { name: string; checks: boolean };

export function shownName(
  botId: string,
  name: string,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): ShownName {
  return showsBot(botId, redesign, coordinator)
    ? { name, checks: false }
    : { name: CHECKS_FROM, checks: true };
}

/**
 * The name a row says it is from: the Bot's own, or {@link CHECKS_FROM} for the coordinator's Bot in
 * the new design. Such a row opens the finding, never the Bot.
 */
export function fromName(
  botId: string,
  name: string,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): string {
  return shownName(botId, name, redesign, coordinator).name;
}

/**
 * WHAT LEADS AN INBOX ROW, on the web and the phone: every row has a mark where the design draws its
 * Bot's orb, never an empty slot.
 *
 * - `orb`: a Bot of the person's holds it, drawn as that Bot's orb.
 * - `checks`: the checks across Bots raised it (the coordinator's Bot, in the new design), drawn as
 *   their own mark: the design's glyph for "across Bots", Every Bot's stacked layers. Never the Bot's
 *   orb, and never a blank.
 * - `kind`: no Bot is named at all, drawn as the mark of what it is ({@link kindMark}).
 *
 * Each screen draws the three in its own glyphs; which one a row gets is decided only here, so a new
 * kind of row can't come back with nothing in the slot.
 */
export type RowLead =
  | { lead: "orb" }
  | { lead: "checks" }
  | { lead: "kind"; mark: KindMark };

export function rowLead(
  entry: MarkedEntry,
  bot: { id: string } | null | undefined,
  checks: boolean,
): RowLead {
  if (checks) return { lead: "checks" };
  if (bot) return { lead: "orb" };
  return { lead: "kind", mark: kindMark(entry) };
}

/** What {@link kindMark} reads of an Inbox entry. */
export type MarkedEntry = { kind: string; state: string; looksDone?: unknown };

/**
 * The design's mark for what an Inbox entry is, as the phone's Review or Answer button draws it: a
 * tick for what is done or looks done, a shield for an approval, a bubble for a question, a computer
 * for a computer's hold, and the tray for a finding and anything else.
 */
export type KindMark =
  | "done"
  | "approval"
  | "question"
  | "computer"
  | "finding";

export function kindMark(entry: MarkedEntry): KindMark {
  if (entry.state === "done" || entry.looksDone) return "done";
  if (entry.kind === "approval") return "approval";
  if (entry.kind === "question") return "question";
  if (entry.kind === "computer") return "computer";
  return "finding";
}

/**
 * A TOOL'S ANSWER WITH EVERY BOT IT NAMES SAID BY THE ONE RULE. A card draws the Bot a settings
 * tool's answer names under the name the server wrote in it, so in the new design the coordinator's
 * Bot would read "Chief of Staff" there. This renames it, at any depth, wherever the answer names it:
 *
 * - the Bot itself, `{id, name}`: `name`;
 * - something that names its Bot, `{botId, botName}`: `botName`;
 * - a row that is the Bot, `{botId, name}` with its orb's `avatarSeed` or `finish` beside it: `name`.
 *
 * Nothing else changes: a routine's or a skill's own `name` beside its `botId` is not the Bot's.
 * Today's design, or no coordinator, gives the answer back as it is.
 */
export function namedInAnswer(
  value: unknown,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): unknown {
  if (!redesign || coordinator.size === 0) return value;
  return namedValue(value, coordinator);
}

/** {@link namedInAnswer} for an answer that is an object, as a tool's output and arguments are. */
export function namedRecordInAnswer(
  record: Record<string, unknown>,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): Record<string, unknown> {
  if (!redesign || coordinator.size === 0) return record;
  return namedRecord(record, coordinator);
}

const isAnswerRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function namedValue(value: unknown, coordinator: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) {
    const named = value.map((one) => namedValue(one, coordinator));
    return named.every((one, index) => one === value[index]) ? value : named;
  }
  return isAnswerRecord(value) ? namedRecord(value, coordinator) : value;
}

function namedRecord(
  record: Record<string, unknown>,
  coordinator: ReadonlySet<string>,
): Record<string, unknown> {
  let named: Record<string, unknown> | null = null;
  for (const [key, child] of Object.entries(record)) {
    const renamed = namedValue(child, coordinator);
    if (renamed !== child) {
      named ??= { ...record };
      named[key] = renamed;
    }
  }
  const coordinators = (key: string) => {
    const id = record[key];
    return typeof id === "string" && coordinator.has(id);
  };
  const says = (key: string) => typeof record[key] === "string";
  const rename = (key: string) => {
    if (record[key] === CHECKS_FROM) return;
    named ??= { ...record };
    named[key] = CHECKS_FROM;
  };
  if (coordinators("id") && says("name")) rename("name");
  if (coordinators("botId")) {
    if (says("botName")) rename("botName");
    const isTheBot =
      !says("id") &&
      says("name") &&
      ("avatarSeed" in record || "finish" in record);
    if (isTheBot) rename("name");
  }
  return named ?? record;
}

/** The coordinator's own conversation, as getChiefOfStaff names it, when its Bot is left out. */
export function coordinatorConversationId(
  chief: CoordinatorState | null | undefined,
): string | null {
  return chief && coordinatorBotIds(chief).has(chief.botId)
    ? (chief.conversationId ?? null)
    : null;
}

/**
 * Whether a list of the person's conversations shows this one: every conversation, less the
 * coordinator's in the new design. `botIds` are the conversation's Bots (a conversation summary's
 * `agentIds`, the API's `botIds`); `people` says other people take part, which keeps it listed.
 */
export function showsConversation(
  conversation: {
    id: string;
    botIds?: readonly string[] | null;
    people?: boolean;
  },
  redesign: boolean,
  coordinator: ReadonlySet<string>,
  conversationId: string | null,
): boolean {
  if (!redesign) return true;
  if (conversationId && conversation.id === conversationId) return false;
  const bots = conversation.botIds ?? [];
  return (
    conversation.people === true ||
    bots.length === 0 ||
    bots.some((botId) => !coordinator.has(botId))
  );
}

/**
 * The conversations a list of the person's conversations draws: every one, less the coordinator's
 * in the new design. `botIdsOf` reads a conversation's Bots in whatever shape the list holds.
 */
export function listedConversations<T extends { id: string }>(
  conversations: readonly T[] | null | undefined,
  redesign: boolean,
  chief: CoordinatorState | null | undefined,
  botIdsOf: (conversation: T) => readonly string[] | null | undefined,
): T[] {
  const bots = coordinatorBotIds(chief);
  const id = coordinatorConversationId(chief);
  return (conversations ?? []).filter((conversation) =>
    showsConversation(
      { id: conversation.id, botIds: botIdsOf(conversation) },
      redesign,
      bots,
      id,
    ),
  );
}
