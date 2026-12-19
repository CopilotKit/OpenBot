import { isMidTurnMessage, midTurnWords } from "./mid-turn-message";

/**
 * A PERSON'S MESSAGE IS DRAWN AS THEIR OWN WORDS, AND NOTHING OPENBOT WROTE ONTO IT FOR THE BOT.
 *
 * On its way to a Bot, OpenBot's backend writes notes onto the person's message for the model: the
 * date and time of the turn, in a `<date_and_time>` note at its end, and the wrapper round a message
 * sent while the Bot worked (`mid-turn-message.ts`). The backend keeps them out of what the thread
 * stores and of every snapshot a Bot hands back. This is the app's backstop, where a person's message
 * enters the transcript (`toVisibleChatItems`): a thread that already holds a note, stored before the
 * backend kept it out, or a Bot at its own address that echoes what it was sent, still draws the
 * person's words.
 *
 * FOUND ON THE REAL STACK (2026-12-12): after "Allow once" on a step, the person's own bubble showed
 * the `<date_and_time>` note. Claude Code adds `<system-reminder>` notes to the conversation for the
 * model and never draws them, and treats one drawn in its interface as a bug (anthropics/claude-code
 * #5818); Codex keeps what it attaches to a user turn out of the message it shows (openai/codex
 * #3127).
 *
 * Declared at both ends, as a status code is: the backend writes the note and this reads its tags.
 */

/** Where the date and time note begins and ends. */
export const DATE_AND_TIME_OPEN = "<date_and_time>";
export const DATE_AND_TIME_CLOSE = "</date_and_time>";

/** The text without any date and time note in it, and the blank line in front of one. */
export function withoutDateAndTime(text: string): string {
  if (!text.includes(DATE_AND_TIME_OPEN)) return text;
  let out = text;
  for (;;) {
    const at = out.indexOf(`${DATE_AND_TIME_OPEN}\n`);
    if (at === -1) return out;
    const end = out.indexOf(`\n${DATE_AND_TIME_CLOSE}`, at);
    if (end === -1) return out;
    const before = out.slice(0, at).replace(/\n\n$/, "");
    out = before + out.slice(end + DATE_AND_TIME_CLOSE.length + 1);
  }
}

type Part = { type?: unknown; text?: unknown };

/**
 * A person's message's content as they wrote it: no date and time note, on its text or as a part of
 * its own, and a message sent mid-turn out of the wrapper the model reads it in. The same value when
 * there is nothing to take off.
 */
export function personsOwnContent<Content>(
  message: { id?: unknown; role?: unknown },
  content: Content,
): Content {
  if (message.role !== "user") return content;
  if (typeof content === "string") {
    const words = withoutDateAndTime(content);
    const own = isMidTurnMessage(message) ? midTurnWords(words) : words;
    return own as Content;
  }
  if (!Array.isArray(content)) return content;
  let changed = false;
  const parts = (content as Part[]).flatMap((part) => {
    if (part?.type !== "text" || typeof part.text !== "string") return [part];
    const text = withoutDateAndTime(part.text);
    if (text === part.text) return [part];
    changed = true;
    return text.trim() === "" ? [] : [{ ...part, text }];
  });
  return changed ? (parts as Content) : content;
}
