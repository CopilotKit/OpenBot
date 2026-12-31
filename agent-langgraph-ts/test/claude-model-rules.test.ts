/**
 * A NEW CLAUDE MODEL IS NEVER LEFT OUT OF A RULE ITS LINE KEEPS. This engine names Claude models by
 * id in two rules: which ones write progress updates between tool calls (progress-updates.ts) and
 * which bind each thinking block to the history before it (thinking-binding.ts). When Anthropic
 * released Opus 5.6 and Sonnet 5.6 (21 Dec 2026), both kept what 5.5 did ("Editing earlier turns
 * returns an error by default", progress updates under `display: "updates"`), but each rule named
 * 5.5 alone, so a Bot on 5.6 would have shown no progress lines and had a carried thought refused.
 *
 * Read against the real list of models: every Claude model the shipped lock offers on this engine
 * (shared/model-lock.json). Within a line (Opus, Sonnet, Haiku, Fable, Mythos), a newer version keeps
 * what the version before it has, unless Anthropic says it dropped it: then it is named in
 * `DROPPED`, with Anthropic's words.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writesProgressUpdates } from "../src/progress-updates.ts";
import { preservesThinking } from "../src/thinking-binding.ts";

const LOCK = JSON.parse(
  readFileSync(
    new URL("../../shared/model-lock.json", import.meta.url),
    "utf8",
  ),
) as {
  engines: Record<
    string,
    { providers: Record<string, { verified: string[] } | undefined> }
  >;
};

/** A rule a newer model of a line no longer keeps, by Anthropic's own account. None so far. */
const DROPPED: Record<string, string> = {};

const RULES: [string, (model: string) => boolean][] = [
  ["writes progress updates", writesProgressUpdates],
  ["binds its thinking", preservesThinking],
];

/** `claude-opus-5-6` as its line and version, `["opus", [5, 6]]`; a dated id has no minor. */
function lineOf(id: string): [string, number[]] | undefined {
  const found = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (!found) return undefined;
  return [found[1]!, [Number(found[2]), Number(found[3] ?? 0)]];
}

test("each newer Claude model the lock offers here keeps every rule the version before it has", () => {
  const verified =
    LOCK.engines["agent-langgraph-ts"]?.providers.anthropic?.verified ?? [];
  assert.ok(verified.includes("claude-opus-5-6"), "the lock offers Opus 5.6");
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
      (a, b) => a.version[0]! - b.version[0]! || a.version[1]! - b.version[1]!,
    );
    for (let index = 1; index < models.length; index += 1) {
      const before = models[index - 1]!.id;
      const after = models[index]!.id;
      for (const [rule, holds] of RULES)
        if (holds(before) && !holds(after) && !DROPPED[`${after} ${rule}`])
          missed.push(`${after} (${before} ${rule})`);
    }
  }
  assert.deepEqual(missed, []);
});
