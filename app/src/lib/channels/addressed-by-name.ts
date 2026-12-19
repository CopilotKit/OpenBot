import type { AgentProfile } from "@/lib/agents/queries";

/**
 * The Bot a message ADDRESSES by its name, with no `@` chip: "Chief of Staff, plan my week", "hey
 * Research, …", "ask Risk Analyst to …", "@Writer …" typed as plain words. No request and no model:
 * the names on the person's own roster, matched as written.
 *
 * WHY THIS IS HERE (18 Dec 2026). Until 1.2.25 a message with no `@` went to the server's
 * `POST .../conversations/route`, which first matched the names a message addressed (this rule, in
 * `explicitNameRoute`) and only then asked a model. The harness round took the whole call away to
 * start chats faster, and the name match went with the model. So Onboarding Email 1's link, which
 * types "Chief of Staff, plan my week with me…" into Home's box, sent every new person to their
 * General Assistant instead of their Chief of Staff. The same rule now runs here, before the default
 * Bot, as the server ran it: a name only counts where the message speaks to that Bot, so "don't send
 * this to Risk Analyst" is not addressed to Risk Analyst.
 *
 * Addressed means: the message opens with the Bot's full name (after an optional "hey", "hi" or
 * "hello"), or the name follows an `@` or the word "ask". Names listed straight after one addressed
 * ("ask Writer and Research") are addressed too, so a message to two Bots stays a choice to make.
 * Full names only, on word boundaries, case and spacing ignored: never part of a name, never fuzzy.
 *
 * Several Bots with the same name (an organization's copy beside the person's own) are the person's
 * own when exactly one of them is theirs: "Chief of Staff" in a link means their own Chief of Staff.
 */
export type AddressedByName =
  | { kind: "one"; bot: AgentProfile }
  | { kind: "several"; names: string[]; sameName: boolean }
  | { kind: "none" };

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}_]/u;
/** "hey", "hi" or "hello" opening a message, then an optional `@`, before the name addressed. */
const OPENING_ADDRESS = /^(?:(?:hey|hi|hello)(?![\p{L}\p{N}\p{M}_])[\s,]*)?@?/u;
/**
 * "ask" as a whole word, then an optional `@`, before the name addressed. The character before it is
 * matched, not looked behind at: Safari before 16.4 can't compile a lookbehind, and the app supports
 * Safari 16.0 (older-safari-build.test.ts). Only where the match ends is used.
 */
const ASK_ADDRESS = /(?:^|[^\p{L}\p{N}\p{M}_])ask\s+@?/gu;
/** A list of names addressed together: "ask Writer and Research", "@Ann, @Bob". */
const LIST_CONTINUATION = /^(?:\s*,\s*|\s*&\s*|\s+(?:and|or)\s+)@?/u;

/** A name as people type it: case, width and runs of spaces ignored, nothing fuzzier. */
export function normalizeBotName(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
}

type Occurrence = { start: number; end: number; bots: AgentProfile[] };

function onWordBoundaries(text: string, start: number, end: number): boolean {
  const before = [...text.slice(0, start)].at(-1);
  const after = [...text.slice(end)][0];
  return (
    (!before || !WORD_CHARACTER.test(before)) &&
    (!after || !WORD_CHARACTER.test(after))
  );
}

function occurrencesOf(
  text: string,
  name: string,
  bots: AgentProfile[],
): Occurrence[] {
  const found: Occurrence[] = [];
  if (!name) return found;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const end = at + name.length;
    if (onWordBoundaries(text, at, end)) found.push({ start: at, end, bots });
  }
  return found;
}

/** Only the names the message speaks to, as the server's `addressedOccurrences` keeps them. */
function addressed(text: string, occurrences: Occurrence[]): Occurrence[] {
  const starts = new Set<number>([OPENING_ADDRESS.exec(text)?.[0].length ?? 0]);
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1))
    starts.add(at + 1);
  for (const match of text.matchAll(ASK_ADDRESS))
    starts.add((match.index ?? 0) + match[0].length);
  const kept: Occurrence[] = [];
  const sorted = [...occurrences].sort(
    (left, right) => left.start - right.start || right.end - left.end,
  );
  for (const occurrence of sorted) {
    // A name that starts inside an addressed one and runs past it is addressed too: still a choice.
    const overlaps = kept.some(
      (prior) =>
        occurrence.start > prior.start &&
        occurrence.start < prior.end &&
        occurrence.end > prior.end,
    );
    if (!starts.has(occurrence.start) && !overlaps) continue;
    kept.push(occurrence);
    const more = LIST_CONTINUATION.exec(text.slice(occurrence.end));
    if (more) starts.add(occurrence.end + more[0].length);
  }
  // A shorter name inside a longer one addressed at the same place ("Research" in "Research Lead")
  // is the longer one's.
  let reach = -1;
  return kept
    .sort((left, right) => left.start - right.start || right.end - left.end)
    .filter((occurrence) => {
      const inside = reach >= occurrence.end;
      reach = Math.max(reach, occurrence.end);
      return !inside;
    });
}

export function addressedByName(
  text: string,
  roster: readonly AgentProfile[] | undefined,
): AddressedByName {
  if (!roster?.length || !text.trim()) return { kind: "none" };
  const said = normalizeBotName(text);
  const byName = new Map<string, AgentProfile[]>();
  for (const bot of roster) {
    const name = normalizeBotName(bot.name);
    if (!name) continue;
    byName.set(name, [...(byName.get(name) ?? []), bot]);
  }
  const occurrences = [...byName.entries()].flatMap(([name, bots]) =>
    occurrencesOf(said, name, bots),
  );
  const bots = new Map<string, AgentProfile>();
  for (const occurrence of addressed(said, occurrences))
    for (const bot of occurrence.bots) bots.set(bot.id, bot);
  const named = [...bots.values()];
  const [only] = named;
  if (!only) return { kind: "none" };
  if (named.length === 1) return { kind: "one", bot: only };
  const sameName = new Set(named.map((bot) => normalizeBotName(bot.name)));
  if (sameName.size === 1) {
    const own = named.filter((bot) => bot.mine);
    const [theirs] = own;
    if (own.length === 1 && theirs) return { kind: "one", bot: theirs };
  }
  return {
    kind: "several",
    names: [...new Set(named.map((bot) => bot.name))],
    sameName: sameName.size === 1,
  };
}

/** What a message that names more than one Bot is told, so the person picks one with `@`. */
export function severalNamedSaid(
  result: Extract<AddressedByName, { kind: "several" }>,
): string {
  if (result.sameName)
    return `More than one Bot is called ${result.names[0]}. Choose one with @.`;
  const last = result.names.at(-1);
  const rest = result.names.slice(0, -1).join(", ");
  return `Your message names more than one Bot: ${rest} and ${last}. Choose one with @.`;
}
