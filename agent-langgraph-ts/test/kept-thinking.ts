/**
 * What a Claude request carries, as Claude Code's own do: exactly one context edit,
 * `clear_thinking_20251015` keep "all", under the context-management beta, and never Anthropic's
 * clearing of tool results (`clear_tool_uses`). Claude Code sends it on every request (369K recorded
 * on this Mac, 100%); Anthropic's default without it drops earlier thinking on older models
 * (platform.claude.com/docs/en/build-with-claude/context-editing, read 12 Dec 2026).
 */
import assert from "node:assert/strict";
import type { Recorded } from "./fake-provider.ts";

export const KEEP_ALL_THINKING = {
  edits: [{ type: "clear_thinking_20251015", keep: "all" }],
};

/** Exactly Claude Code's one edit, and never a clearing of tool results. */
export function assertKeepsAllThinking(
  request: Pick<Recorded, "body" | "headers">,
  name?: string,
): void {
  assert.deepEqual(request.body.context_management, KEEP_ALL_THINKING, name);
  assert.ok(
    String(request.headers["anthropic-beta"] ?? "")
      .split(",")
      .includes("context-management-2025-06-27"),
    name,
  );
  assert.ok(!JSON.stringify(request.body).includes("clear_tool_uses"), name);
}
