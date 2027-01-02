/**
 * Written by scripts/generate-mobile-shared.ts from shared/affirmation-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A BARE "YES" IS NEVER AN ANSWER. While a Bot waits on the person (a question, an approval, a run
 * paused at its limit, a connected Bot's own interrupt), a message that only agrees is held: the
 * server doesn't post it, starts no run and closes nothing, and answers the send with the request's
 * id, so the app brings that request's card forward and keeps the words in the box. Only the card's
 * own control answers or grants. The design's rule: if the person says "yes" while a request is open,
 * take them to the decision, and never read that alone as a grant.
 *
 * The words are the prototype's own reply words that only agree ("yes", "yeah", "yep", "sure", "ok",
 * "okay", "go ahead", "do it", "approve", "allow"), alone or with a courtesy after them ("please",
 * "thanks"), in any case, with any spacing and closing punctuation ("Yes!", "ok.", "yes?"). Anything
 * more is an ordinary message and goes as one: "yes, but use EMEA" says something the card can't.
 *
 * Kept once, here. The server reads it (through its copy of this repository) to decide a send; the
 * phone has a generated copy (scripts/generate-mobile-shared.ts). The server decides every send. The
 * web app also reads it before a message leaves the page or joins its queue (`heldOnThePage`,
 * app/src/lib/requests/held-for.ts), against the requests it lists: a run still going while an
 * approval waits queues what is sent, where the server never saw it, and a queued "yes" posted once
 * the approval was decided (staging, 1 Jan 2027). The phone has no queue: every send reaches the server.
 */

/** The words that only agree, as the prototype lists them. */
export const AFFIRMATION_WORDS: readonly string[] = [
  "yes",
  "yeah",
  "yep",
  "sure",
  "ok",
  "okay",
  "go ahead",
  "do it",
  "approve",
  "allow",
];

/** What may follow them and still say nothing more: a courtesy, or the same agreement again. */
export const AFFIRMATION_COURTESIES: readonly string[] = [
  "please",
  "please do",
  "thanks",
  "thank you",
  "go ahead",
  "do it",
];

/** Closing punctuation and marks a bare agreement may carry: "Yes!", "ok.", "yes?", "yes…". */
const CLOSING = /[\s.!?…,;:'"’”)\]]+$/u;

/** The text as the rule reads it: lower case, spaces made one, closing punctuation taken off. */
export function affirmationForm(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim()
    .replace(CLOSING, "")
    .trim();
}

const escaped = (words: readonly string[]) =>
  words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const BARE = new RegExp(
  `^(?:${escaped(AFFIRMATION_WORDS)})(?:[ ,]+(?:${escaped(AFFIRMATION_COURTESIES)}))?$`,
  "u",
);

/** The longest a bare agreement can be: a longer message is an ordinary one, whatever it says. */
const LONGEST = 40;

/**
 * Whether `text` only agrees: one of {@link AFFIRMATION_WORDS}, with at most a courtesy after it,
 * in any case, spacing and closing punctuation.
 */
export function isBareAffirmation(text: string): boolean {
  if (text.length > LONGEST * 4) return false;
  const form = affirmationForm(text);
  return form.length > 0 && form.length <= LONGEST && BARE.test(form);
}

/**
 * What a screen reader hears when a message was held for a request, said politely by the dock's own
 * live region (web and Desktop) or the phone's announcement: the request by its subject, and what it
 * still needs. One copy for every app. `kind` is the request's (BotRequestKind): an approval needs a
 * decision; a question, or anything else that waits, an answer.
 */
export function heldAnnouncement(subject: string, kind: string): string {
  const what = kind === "approval" ? "decision" : "answer";
  const named = subject.trim();
  return named
    ? `${named} still needs your ${what}.`
    : `A request still needs your ${what}.`;
}

/**
 * What a sighted person reads by the message box when a message was held for a request: the same
 * reason the live region says, as the design's own reply to a bare "yes" words it ("Use the controls
 * on the request to confirm your decision." for an approval; "Choose a response or write a reply on
 * this request." for anything else), pointed at the card above the box. Shown until the person edits
 * the box, answers the card, or the request ends. One copy for every app, like `heldAnnouncement`.
 */
export function heldHint(kind: string): string {
  return kind === "approval"
    ? "Use the controls on the request above to confirm your decision."
    : "Choose a response or write a reply on the request above.";
}
