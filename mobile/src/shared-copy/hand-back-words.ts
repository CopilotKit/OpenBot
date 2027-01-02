/**
 * Written by scripts/generate-mobile-shared.ts from shared/hand-back-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE HAND BACK DIALOG'S WORDS, one source for the web app and OpenBot Mobile (which reads a generated copy,
 * scripts/generate-mobile-shared.ts): a subthread the person took over, handed back to its Bot.
 *
 * It names the Bot AND the work first (the orchestrator design's "Hand back the Subthread": "OpenBot names the Bot and
 * the work first"), so the person sees which work goes back to whom before anything else. Then what will happen: the
 * Bot reports back, and what stays as it is. Handing back leaves computer control and approvals alone: it decides
 * nothing and gives no computer back. The person's unsent draft stays theirs, where it is.
 */

/**
 * THE WORK A HAND BACK NAMES, for every Bot and job: the first of `names` that is a name of its own, in the order
 * given (the job's own name, then the thread's), never the Bot's own name. A job's thread can be named after its Bot,
 * and the dialog read "Hand back General Assistant to General Assistant?" (found on staging, 1.5). Null where none
 * is: the dialog then names the Bot alone.
 */
export function handBackWork(
  bot: string,
  ...names: readonly (string | null | undefined)[]
): string | null {
  const botName = bot.trim().toLowerCase();
  for (const name of names) {
    const named = name?.trim();
    if (named && named.toLowerCase() !== botName) return named;
  }
  return null;
}

/** The dialog's title: "Hand back {work} to {Bot}?", or the Bot alone where the work has no name of its own. */
export function handBackTitle(bot: string, work?: string | null): string {
  const named = handBackWork(bot, work);
  return named ? `Hand back ${named} to ${bot}?` : `Hand back to ${bot}?`;
}

/** What waits on the person in the subthread, as far as the dialog tells it. */
export type HandBackWaiting = { kind: string };

/** What the dialog says will happen, after "{Bot} will report back in your chat." */
export function handBackDetail({
  waiting,
  computerStep,
  unsent,
}: {
  waiting: HandBackWaiting;
  /** The work waits on the person at its Bot's computer. */
  computerStep: boolean;
  /** Something is typed in the message box and not sent. */
  unsent: boolean;
}): string {
  const parts: string[] = [];
  if (computerStep)
    parts.push(
      "This hands back the subthread only. Computer control stays the same.",
    );
  else if (waiting.kind === "approval")
    parts.push("Your decision is still required.");
  else if (waiting.kind === "question")
    parts.push("The question will stay open.");
  if (unsent) parts.push("Your draft stays here.");
  return parts.join(" ");
}

/** The dialog's sentence under its title: the Bot reports back, and what stays as it is. */
export function handBackSummary(bot: string, detail: string): string {
  return `${bot} will report back in your chat.${detail ? ` ${detail}` : ""}`;
}

/**
 * What the message box's + says it opens while it offers Hand back (the design's "Attach a file or hand back to
 * {Bot}"), so the person who took a thread over can see where Hand back is: `row` is the Hand back row's own words,
 * after Attach a file where files can be attached there.
 */
export function plusOffersHandBack(row: string, attachments: boolean): string {
  return attachments
    ? `Attach a file or ${row.charAt(0).toLowerCase()}${row.slice(1)}`
    : row;
}

/** The longest note a person can leave when handing back. */
export const HAND_BACK_NOTE_MAX = 2000;
