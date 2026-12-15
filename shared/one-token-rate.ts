/**
 * ONE RATE OF CHARACTERS PER TOKEN, READ FROM THE ROOM'S RULE. Every place that turns characters into
 * tokens, or tokens into characters, reads the rate through `charsPerTokenOf` (the rule's own,
 * shared/model-call-policy.ts) or, where a request is bounded with no provider count to correct it,
 * `WORST_CHARS_PER_TOKEN`. No file keeps a rate of its own.
 *
 * FOUND WHEN GPT TOOK CODEX'S RULE ON EVERY HOST (15 Dec 2026): after a refusal the engines counted
 * the request at the table's 3.0 characters a token, but cleared by Codex's rule at 4. The lowered
 * trigger was in one unit and the clearing measured in the other, so the harder tries cleared
 * nothing, each was refused again, and the run ended "too long". The same class #4039 fixed for
 * Claude Code's rule. Six files kept rates of their own (1.5, 2.3, 2.5, 3.0, 4).
 *
 * This is the check that holds it: `secondRatesIn` names every line of a source file that keeps a
 * rate of its own. The tests run it over every engine, the shared code and the apps.
 */

/** A line that keeps a rate of its own, and why it reads as one. */
export type SecondRate = { line: number; text: string; why: string };

/** The files that may read the table's rates directly: the policy table's own readers. */
export const RATE_READERS = new Set([
  "shared/model-call-policy.ts",
  "shared/model_call_policy.py",
]);

const CHECKS: { test: RegExp; why: string }[] = [
  {
    // CHARS_PER_TOKEN = 2.5, charsPerToken: 4, chars_per_token=3.0
    test: /(?:chars?|characters)_?per_?token\w*\s*(?::\s*[\w.]+\s*)?[:=]\s*\d/i,
    why: "a characters-per-token rate of its own",
  },
  {
    test: /chars_per_token_(?:fallback|worst)\b/,
    why: "reads the table's rate directly, not through charsPerTokenOf / WORST_CHARS_PER_TOKEN",
  },
  {
    // chars / 4, text.length / 3, len(text) / 2.5, characters // 4: on a line about tokens
    test: /(?:chars\w*|Chars\w*|characters|\.length|len\([^)]*\))\s*\)?\s*\/\/?\s*\d+(?:\.\d+)?\b/,
    why: "divides characters by a number of its own",
  },
  {
    // tokens * 4 into characters, on a line about characters
    test: /(?:tokens?\w*|Tokens?\w*|TOKENS\w*)\s*\*\s*\d+(?:\.\d+)?\b[^\n]*$/,
    why: "multiplies tokens by a number of its own",
  },
];

/** Whether a line is about tokens and characters both, where the arithmetic checks apply. */
const ABOUT_TOKENS = /token/i;
const ABOUT_CHARS = /char|length|len\(/i;

/** Every line of `text` that keeps a rate of its own. `path` is relative to the repository. */
export function secondRatesIn(path: string, text: string): SecondRate[] {
  if (RATE_READERS.has(path)) return [];
  const found: SecondRate[] = [];
  const lines = text.split("\n");
  // A comment says what a rate was; only code keeps one. Python's `//` is division, not a comment.
  const comment = path.endsWith(".py") ? /#.*$/ : /(?:^|\s)\/\/.*$/;
  for (const [at, line] of lines.entries()) {
    const code = line.replace(comment, "").trim();
    // A doc comment's lines, in TypeScript; in Python a line can start with `*` and multiply.
    if (!code || (!path.endsWith(".py") && /^(?:\*|\/\*)/.test(code))) continue;
    for (const [index, check] of CHECKS.entries()) {
      const arithmetic = index >= 2;
      if (arithmetic && !(ABOUT_TOKENS.test(code) && ABOUT_CHARS.test(code)))
        continue;
      if (check.test.test(code)) {
        found.push({ line: at + 1, text: line.trim(), why: check.why });
        break;
      }
    }
  }
  return found;
}
