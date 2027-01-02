/**
 * Written by scripts/generate-mobile-shared.ts from shared/next-step.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHAT A BOT RAISED WITH `suggest_next_step`, READ ONE WAY IN EVERY APP: the item its call opened, and
 * what the item asks of the person. The web app's card in a conversation and OpenBot Mobile's (through
 * its copy, `bun run mobile:shared`) both read a call's answer here, so an answer one app draws as a
 * card the other never draws as a plain step.
 *
 * It imports only ./openbot-notes.ts, copied beside it.
 */
import { withoutOpenBotNotes } from "./openbot-notes";

/** The tool a Bot raises an item with. Its call, in a conversation the person watches, is drawn as the item's card. */
export const SUGGEST_NEXT_STEP_TOOL = "suggest_next_step";

/**
 * The server's answer to a call, decoded however many times it was encoded as JSON text, without the
 * notes OpenBot wrote onto it for the model (./openbot-notes.ts), which would leave the answer no JSON
 * at all. A text that isn't JSON is kept as it is.
 */
export function decodedAnswer(result: unknown): unknown {
  let value = typeof result === "string" ? withoutOpenBotNotes(result) : result;
  for (let depth = 0; depth < 3 && typeof value === "string"; depth++) {
    try {
      value = JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * The id of the item a `suggest_next_step` call opened (`{"suggested": "<id>"}`), or undefined for a
 * refusal or any other step's answer. A step read back carries only its answer, so this is how its card
 * is told apart.
 */
export function suggestedItemOf(result: unknown): string | undefined {
  const value = decodedAnswer(result);
  if (!value || typeof value !== "object") return undefined;
  const { suggested } = value as Record<string, unknown>;
  return typeof suggested === "string" && suggested ? suggested : undefined;
}

/** What an item asks of the person, as the Chief of Staff's instructions have every detail start. */
export type NextStepKind = "Decision" | "Action" | "For information";

const KIND =
  /^\s*(?:\*\*)?(decision|action|for information)(?:\*\*)?\s*(?::|\.|-|–|—)(?:\*\*)?\s*/i;

/**
 * The kind an item's detail starts with, and the detail after it. A detail that starts with none of
 * the three has no kind, and is kept whole.
 */
export function kindOf(detail: string): {
  kind: NextStepKind | null;
  rest: string;
} {
  const match = KIND.exec(detail);
  if (!match?.[1]) return { kind: null, rest: detail };
  const word = match[1].toLowerCase();
  const kind: NextStepKind =
    word === "decision"
      ? "Decision"
      : word === "action"
        ? "Action"
        : "For information";
  return { kind, rest: detail.slice(match[0].length) };
}
