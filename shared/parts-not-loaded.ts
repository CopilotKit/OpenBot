/**
 * A part of a Bot that didn't load as its run started, said to the person.
 *
 * WHY. A run that can't read part of what it usually has within its time limit (the person's
 * standing instructions, their memory, the Bot's skills, its apps, its computer, what it knows
 * about the person, or one of its other tools) goes on without it, so the Bot still answers. Until
 * this, only the server's log said so, and the person saw a Bot that seemed to forget something
 * with no reason why.
 *
 * WHAT THE LEADERS DO (read 17 Dec 2026):
 * - Claude Code goes on without an MCP server that failed to connect ("the run continues without the
 *   server's tools"), marks it `✘ Failed to connect` in `/mcp` and `claude mcp list` with the failure
 *   detail, shows a startup notice, and offers Reconnect from `/mcp`
 *   (code.claude.com/docs/en/mcp). A skill whose name is refused doesn't load, and a startup notice
 *   says so (code.claude.com/docs/en/skills).
 * - Gemini CLI shows one hint, "MCP issues detected. Run /mcp list for status", and carries on.
 * - Cursor marks a server that failed red in Settings, Tools & MCP, and the agent runs on with the
 *   tools it has (forum.cursor.com).
 * So: a short note the run doesn't stop for, naming what didn't load and why, with the way to the
 * place that sets it up. Sent by the server for every Bot alike, built in or connected over AG-UI,
 * as plain AG-UI (a CUSTOM event), so any Bot may also send it for a part of its own.
 *
 * THE EVENT. `CUSTOM` named {@link PARTS_NOT_LOADED}, its value `{ parts: [{ part, reason }] }`
 * (api/asyncapi.yaml, `AgUiEvent`). Said before anything the Bot says, once per part per run.
 */

/** The AG-UI CUSTOM event a run sends when a part of its Bot didn't load. */
export const PARTS_NOT_LOADED = "openbot.parts-not-loaded";

/**
 * The parts a run says, as the person knows them. The list will grow: a reader takes a part it
 * doesn't know as {@link OTHER_PART}.
 */
export const BOT_PARTS = [
  "instructions",
  "memory",
  "skills",
  "apps",
  "computer",
  "profile",
  "tools",
] as const;
export type BotPart = (typeof BOT_PARTS)[number];

/** What a reader makes of a part it doesn't know: another part of the Bot. */
export const OTHER_PART = "other";

/**
 * Why it didn't load: it couldn't be read (`failed`), or it took longer than the run waits (`slow`).
 * The list will grow: a reader takes a reason it doesn't know as `failed`.
 */
export const NOT_LOADED_REASONS = ["failed", "slow"] as const;
export type NotLoadedReason = (typeof NOT_LOADED_REASONS)[number];

/** One part that didn't load, as a run says it. */
export type PartNotLoaded = { part: BotPart; reason: NotLoadedReason };

/** One part, as a reader takes it: a part it doesn't know is {@link OTHER_PART}. */
export type PartNotLoadedRead = {
  part: BotPart | typeof OTHER_PART;
  reason: NotLoadedReason;
};

const PART_WORD = /^[a-z][a-z_]{0,39}$/;

/**
 * What one `openbot.parts-not-loaded` says, each part once, in the order it came; an empty list when
 * it says nothing a reader can use. A tolerant reader: an unknown part is {@link OTHER_PART} and an
 * unknown reason `failed`; a part that isn't a word is dropped.
 */
export function readPartsNotLoaded(value: unknown): PartNotLoadedRead[] {
  if (!value || typeof value !== "object") return [];
  const parts = (value as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return [];
  const read: PartNotLoadedRead[] = [];
  for (const entry of parts.slice(0, 32)) {
    if (!entry || typeof entry !== "object") continue;
    const { part, reason } = entry as { part?: unknown; reason?: unknown };
    if (typeof part !== "string" || !PART_WORD.test(part)) continue;
    const known = (BOT_PARTS as readonly string[]).includes(part)
      ? (part as BotPart)
      : OTHER_PART;
    if (read.some((each) => each.part === known)) continue;
    read.push({ part: known, reason: reason === "slow" ? "slow" : "failed" });
  }
  return read;
}
