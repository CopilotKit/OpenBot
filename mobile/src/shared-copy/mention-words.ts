/**
 * Written by scripts/generate-mobile-shared.ts from shared/mention-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * `@` IN THE NEW DESIGN: the words for it in a message box, and the one rule for finding who a sent
 * message tagged (prototype `syncBar`, `detectTrigger`, `people`, `mentionParts`).
 *
 * The `@` beside `+` is named for what a tag does there, and the list `@` opens is headed with the same
 * words (the design's `.pickHead`, over the people and Bots it offers):
 * - in a group it mentions someone in it: "Mention someone";
 * - in a Bot's main chat a tag asks that Bot to work with another one and report back: "Work with
 *   another Bot";
 * - anywhere else it brings a Bot in: "Mention a Bot".
 *
 * Said and used in the web app (app/src/lib/channels/message-box-words.ts, its composer's @ and @ list,
 * and every person's bubble through shared-chat/mention-text.tsx) and on the phone (its copy in
 * mobile/src/shared-copy/, written by `bun run mobile:shared`, for its @ list and its bubbles). It
 * imports nothing, so the phone's copy is this file word for word.
 */

/** Where the box is: a group (people or several Bots), a Bot's main chat, or any other conversation. */
export type MessageBoxPlace = "group" | "main" | "other";

/** The `@` button's name (its tooltip and what a screen reader says), and its list's heading, by place. */
export function mentionLabel(place: MessageBoxPlace): string {
  if (place === "group") return "Mention someone";
  if (place === "main") return "Work with another Bot";
  return "Mention a Bot";
}

/** Someone a message can name: a Bot or a person, by id and by the name the reader knows them by. */
export type MentionTarget = { id: string; name: string };

export type MentionPart =
  | { text: string }
  | { text: string; target: MentionTarget };

const WORD = /[\p{L}\p{N}_]/u;

/**
 * A message's words cut into plain runs and the names it mentions (`@Sales`), so each mention can be
 * drawn as the design's chip: the Bot's orb or the person's mark, and the name. One rule for every
 * bubble a person's words are drawn in, a Bot's main chat, its subthreads and groups, on the web and
 * on the phone.
 *
 * A sent message keeps only its words (`@Name` flattened by the composer): neither a conversation's
 * messages nor an AG-UI thread's carry who they named, so a mention is found by name: `@` at the start
 * or after a space or an opening bracket, then the longest name among `targets` that follows it,
 * ending at a word's end. "@Sales Ops" with a Bot named "Sales Ops" and another named "Sales" is the
 * first; "@Salesforce" is nobody. Names are matched as written, case and all: the composer wrote them
 * so. Matching by name has two limits: of two the reader knows by the same name, the first in
 * `targets` is drawn; and a tag of someone the reader doesn't know stays words.
 */
export function mentionParts<T extends MentionTarget>(
  text: string,
  targets: readonly T[],
): ({ text: string } | { text: string; target: T })[] {
  // A copy, sorted: `filter` makes a new array, so the caller's is never reordered.
  const named = targets
    .filter((target) => target.name.length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  const parts: ({ text: string } | { text: string; target: T })[] = [];
  let plain = "";
  let index = 0;
  while (index < text.length) {
    const before = text[index - 1];
    const at =
      text[index] === "@" &&
      (before === undefined || /[\s([{"'“‘]/u.test(before));
    const found = at
      ? named.find((target) => {
          if (!text.startsWith(target.name, index + 1)) return false;
          const next = text[index + 1 + target.name.length];
          return next === undefined || !WORD.test(next);
        })
      : undefined;
    if (found) {
      if (plain) parts.push({ text: plain });
      plain = "";
      parts.push({ text: `@${found.name}`, target: found });
      index += 1 + found.name.length;
      continue;
    }
    plain += text[index];
    index += 1;
  }
  if (plain) parts.push({ text: plain });
  return parts;
}

/*
 * A BOT PICKED FROM THE @ LIST IS WRITTEN WITH ITS ID: `[@Sales](openbot://bot/<id>)`, a markdown link
 * that reads as "@Sales" anywhere markdown is read, a stock AG-UI Bot's model included. As Slack keeps
 * `<@U123>` in a message and Teams `<at id="0">` with its mentions, the words carry who was tagged, so
 * two Bots with one name are never confused, and a renamed Bot is still the one picked. A Bot typed
 * by hand, `@Sales` alone, is found by its name (`mentionParts`, `botsTagged`).
 */

/** Where a Bot's link points: the app opens that Bot. */
export const BOT_LINK = "openbot://bot/";

// `[@` name `](openbot://bot/` id `)`: a `]`, `[` or `\` in a name is escaped with a `\`.
const BOT_TAG = /\[@((?:\\.|[^\]\\])*)\]\(openbot:\/\/bot\/([^)\s]+)\)/gu;

const unescaped = (name: string) => name.replace(/\\(.)/gu, "$1");

/** How the composer writes a Bot picked from the @ list. */
export function botTag(bot: MentionTarget): string {
  const name = bot.name.replace(/[\\[\]]/gu, (one) => `\\${one}`);
  return `[@${name}](${BOT_LINK}${encodeURIComponent(bot.id)})`;
}

/** A message's words cut into its Bot links and the words around them. */
export function botLinkRuns(
  text: string,
): ({ words: string } | { id: string; name: string })[] {
  const runs: ({ words: string } | { id: string; name: string })[] = [];
  let from = 0;
  for (const found of text.matchAll(BOT_TAG)) {
    const at = found.index ?? 0;
    if (at > from) runs.push({ words: text.slice(from, at) });
    let id = found[2] ?? "";
    try {
      id = decodeURIComponent(id);
    } catch {
      // Not written by `botTag`: its id as it stands.
    }
    runs.push({ id, name: unescaped(found[1] ?? "") });
    from = at + found[0].length;
  }
  if (from < text.length) runs.push({ words: text.slice(from) });
  return runs;
}

/**
 * A message's words as a person reads them where no chip is drawn: every Bot link reads "@Name". The
 * one function for every plain-text place a person's words go (a title, a preview, a notification,
 * a push, a search snippet, the Inbox, an email, the phone's lists).
 */
export function plainWords(text: string): string {
  return text.replace(BOT_TAG, (_, name: string) => `@${unescaped(name)}`);
}

/**
 * A message's words cut into plain runs and the names it tags, for drawing chips: each Bot link by
 * its id, drawn as the reader knows that Bot now (its name as written where `targets` doesn't hold
 * it, as words); every other run as `mentionParts` finds a typed `@Name`.
 */
export function tokenParts<T extends MentionTarget>(
  text: string,
  targets: readonly T[],
): ({ text: string } | { text: string; target: T })[] {
  const parts: ({ text: string } | { text: string; target: T })[] = [];
  for (const run of botLinkRuns(text)) {
    if ("words" in run) {
      // A typed name two of them share is words: which one was meant is for the Bot to ask.
      for (const part of mentionParts(run.words, targets))
        parts.push(
          "target" in part &&
            targets.filter((one) => one.name === part.target.name).length > 1
            ? { text: part.text }
            : part,
        );
      continue;
    }
    const target = targets.find((one) => one.id === run.id);
    parts.push(
      target ? { text: `@${target.name}`, target } : { text: `@${run.name}` },
    );
  }
  // Words next to words, as one run.
  return parts.reduce<typeof parts>((joined, part) => {
    const last = joined[joined.length - 1];
    if (last && !("target" in last) && !("target" in part))
      joined[joined.length - 1] = { text: last.text + part.text };
    else joined.push(part);
    return joined;
  }, []);
}

/**
 * Which of the Bots a person may use a message tags, for the server to reach them: every Bot link by
 * its id, in order; then each `@Name` typed by hand that exactly one of them is called. A name two or
 * more of them share is `unclear`, for the Bot to ask which was meant, never a guess.
 */
export function botsTagged(
  text: string,
  usable: readonly MentionTarget[],
): { ids: string[]; unclear: string[] } {
  const ids: string[] = [];
  const unclear: string[] = [];
  const names = [...new Set(usable.map((bot) => bot.name))].map((name) => ({
    id: name,
    name,
  }));
  for (const run of botLinkRuns(text)) {
    if (!("words" in run)) {
      if (usable.some((bot) => bot.id === run.id) && !ids.includes(run.id))
        ids.push(run.id);
      continue;
    }
    for (const part of mentionParts(run.words, names)) {
      if (!("target" in part)) continue;
      const called = usable.filter((bot) => bot.name === part.target.name);
      const only = called.length === 1 ? called[0] : undefined;
      if (only) {
        if (!ids.includes(only.id)) ids.push(only.id);
      } else if (!unclear.includes(part.target.name))
        unclear.push(part.target.name);
    }
  }
  return { ids, unclear };
}
