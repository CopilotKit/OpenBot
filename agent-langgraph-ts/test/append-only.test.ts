/**
 * WHAT CLAUDE IS SENT IS APPEND-ONLY, so every thinking block it passes back stays valid.
 *
 * On Claude's models with preserved thinking each thinking block is bound to everything before it:
 * `system`, `tools` and every earlier message. Anthropic's recommendation is an append-only
 * integration: "Send each assistant turn back exactly as the API returned it", "Build `system` and
 * `tools` once for each conversation, and send that copy every time", "Put every update in a new
 * message at the end, and leave it there"
 * (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks). Until
 * every request is, the engine asks for the binding control (thinking-binding.ts), which drops a
 * block whose prefix changed rather than failing.
 *
 * Read from the recorded two-turn conversation (fixtures/sent-requests/anthropic.json, a tool search,
 * parallel calls, a recall, the caller's progress reminder and a second turn): each request against the one
 * before it. `cache_control` marks are left out, as the prefix check leaves them out. Each line of
 * the report names what changed, so the owner of that part of the request can make it append-only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

type Body = {
  system?: unknown;
  tools?: unknown[];
  messages?: unknown[];
};

/** A value as the prefix check compares it: parsed JSON, cache marks and key order aside. */
function bare(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bare);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "cache_control")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, bare(entry)]),
    );
  return value;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(bare(a)) === JSON.stringify(bare(b));

/** Where request `later` stops extending request `earlier`, or nothing when it only appends. */
export function edits(earlier: Body, later: Body): string[] {
  const found: string[] = [];
  if (!same(earlier.system, later.system)) found.push("system");
  const before = earlier.tools ?? [];
  const after = later.tools ?? [];
  if (!same(before, after.slice(0, before.length)))
    found.push("tools (changed, not only added at the end)");
  else if (after.length !== before.length) found.push("tools (added)");
  const sent = earlier.messages ?? [];
  const next = later.messages ?? [];
  for (const [index, message] of sent.entries()) {
    // The last message of a request may be added to (the next step's tool result joins its turn).
    if (index === sent.length - 1) continue;
    if (!same(message, next[index])) {
      found.push(`messages[${index}]`);
      break;
    }
  }
  return found;
}

test("every request Claude is sent only appends to the one before it", () => {
  const recorded = JSON.parse(
    readFileSync(
      new URL("./fixtures/sent-requests/anthropic.json", import.meta.url),
      "utf8",
    ),
  ) as { body: Body }[];
  const report = recorded.slice(1).flatMap((request, index) => {
    const changed = edits(recorded[index]!.body, request.body);
    return changed.length
      ? [`request ${index + 2}: ${changed.join(", ")}`]
      : [];
  });
  assert.deepEqual(report, []);
});
