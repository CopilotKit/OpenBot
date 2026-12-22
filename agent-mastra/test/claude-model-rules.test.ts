/**
 * A NEW CLAUDE MODEL IS NEVER LEFT OUT OF THE THINKING-BINDING RULE ITS LINE KEEPS. This Bot names by
 * id the Claude models that bind each thinking block to the history before it (reasoning-carry.ts
 * `preservesThinking`), and asks for a changed block to be dropped rather than the request refused.
 * When Anthropic released Opus 5.6 and Sonnet 5.6 (21 Dec 2026), both kept the binding ("Editing
 * earlier turns returns an error by default"), but the rule named 5.5 alone.
 *
 * Read against the real list of models: every Claude model the shipped lock offers on this Bot
 * (shared/model-lock.json). Within a line, a newer version keeps the rule when the version before it
 * has it, unless Anthropic says it dropped it: then it is named in `DROPPED`, with Anthropic's words.
 * The same check as the TypeScript engine's test/claude-model-rules.test.ts.
 */
import { expect, test } from "bun:test";
import lock from "../../shared/model-lock.json";
import { preservesThinking } from "../src/mastra/reasoning-carry.ts";

/** A newer model that no longer binds its thinking, by Anthropic's own account. None so far. */
const DROPPED: Record<string, string> = {};

/** `claude-opus-5-6` as its line and version, `["opus", [5, 6]]`; a dated id has no minor. */
function lineOf(id: string): [string, number[]] | undefined {
  const found = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (!found) return undefined;
  return [found[1] ?? "", [Number(found[2]), Number(found[3] ?? 0)]];
}

test("each newer Claude model the lock offers here binds its thinking when the version before it does", () => {
  const engines = lock.engines as Record<
    string,
    { providers: Record<string, { verified: string[] } | undefined> }
  >;
  const verified = engines["agent-mastra"]?.providers.anthropic?.verified ?? [];
  expect(verified).toContain("claude-opus-5-6");
  const lines = new Map<string, { id: string; version: number[] }[]>();
  for (const id of verified) {
    const parsed = lineOf(id);
    if (!parsed) continue;
    const [line, version] = parsed;
    lines.set(line, [...(lines.get(line) ?? []), { id, version }]);
  }
  const missed: string[] = [];
  for (const models of lines.values()) {
    models.sort(
      (a, b) =>
        (a.version[0] ?? 0) - (b.version[0] ?? 0) ||
        (a.version[1] ?? 0) - (b.version[1] ?? 0),
    );
    for (let index = 1; index < models.length; index += 1) {
      const before = models[index - 1]?.id ?? "";
      const after = models[index]?.id ?? "";
      if (
        preservesThinking(before) &&
        !preservesThinking(after) &&
        !DROPPED[after]
      )
        missed.push(`${after} (after ${before})`);
    }
  }
  expect(missed).toEqual([]);
});
