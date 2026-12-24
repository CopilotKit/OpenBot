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
 *
 * ONE APP THAT DIDN'T ANSWER, BY NAME. An app's tools are listed before the run, so an app whose
 * server is down is found only when the Bot calls it. That is the most common way a part goes
 * missing, so it is said then, mid-run, as `{ part: "apps", reason, name }`: `name` is the app as
 * the person reads it ("Notion"). claude.ai says "Couldn't reach the MCP server" and names the tool
 * whose call failed, in the conversation (claude.com/docs/connectors/building/troubleshooting,
 * read 17 Dec 2026); ChatGPT names the app and sends the person to Settings, Apps to reconnect it
 * (help.openai.com/en/articles/20001497). Each named app is said once per run.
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

/**
 * One part that didn't load, as a run says it. `name`, for one app that didn't answer: the app as
 * the person reads it.
 */
export type PartNotLoaded = {
  part: BotPart;
  reason: NotLoadedReason;
  name?: string;
};

/** One part, as a reader takes it: a part it doesn't know is {@link OTHER_PART}. */
export type PartNotLoadedRead = {
  part: BotPart | typeof OTHER_PART;
  reason: NotLoadedReason;
  name?: string;
};

const PART_WORD = /^[a-z][a-z_]{0,39}$/;

/** The longest name a reader keeps. A longer one is dropped, and the part read without it. */
export const NAME_LIMIT = 80;

/** A name a reader keeps: some words, on one line, of a sensible length. */
function nameOf(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (trimmed === "" || trimmed.length > NAME_LIMIT) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it drops.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}

/** Whether two parts are the same one: the same part, and the same app where one is named. */
export function samePart(
  a: Pick<PartNotLoadedRead, "part" | "name">,
  b: Pick<PartNotLoadedRead, "part" | "name">,
): boolean {
  return a.part === b.part && a.name === b.name;
}

/**
 * What one `openbot.parts-not-loaded` says, each part once, in the order it came; an empty list when
 * it says nothing a reader can use. A tolerant reader: an unknown part is {@link OTHER_PART} and an
 * unknown reason `failed`; a part that isn't a word is dropped, and a name that isn't one is left
 * off. A named app is its own part: "Notion" and "Linear" are two.
 */
export function readPartsNotLoaded(value: unknown): PartNotLoadedRead[] {
  if (!value || typeof value !== "object") return [];
  const parts = (value as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return [];
  const read: PartNotLoadedRead[] = [];
  for (const entry of parts.slice(0, 32)) {
    if (!entry || typeof entry !== "object") continue;
    const { part, reason, name } = entry as {
      part?: unknown;
      reason?: unknown;
      name?: unknown;
    };
    if (typeof part !== "string" || !PART_WORD.test(part)) continue;
    const known = (BOT_PARTS as readonly string[]).includes(part)
      ? (part as BotPart)
      : OTHER_PART;
    const named = nameOf(name);
    const each: PartNotLoadedRead = {
      part: known,
      reason: reason === "slow" ? "slow" : "failed",
      ...(named ? { name: named } : {}),
    };
    if (read.some((kept) => samePart(kept, each))) continue;
    read.push(each);
  }
  return read;
}
