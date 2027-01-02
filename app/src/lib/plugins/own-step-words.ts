import {
  approvalDetails,
  isOwnTool,
  readableValue,
} from "@openbot/shared/tool-name";
import { OWN_APPS } from "./own-apps";
import { withoutOutcomeLine, withoutUntrustedEnvelope } from "./tool-result";

/**
 * WHAT ONE OF OPENBOT'S OWN STEPS ANSWERED, IN WORDS, NEVER AS JSON.
 *
 * A step with no card of its own is drawn as its line, which opens to what it answered. For an app's
 * tool that is the app's own answer, shown as it came. For OpenBot's own tools it is OpenBot's
 * bookkeeping, written for the model: found in dogfooding (11 Dec 2026), the morning brief, said by
 * a newer OpenBot to a window that had no card for it yet, opened to a JSON block of its id, summary
 * and counts. Claude, ChatGPT, Gemini and Cursor draw a tool with no interface of its own as a
 * compact step with its name, and keep the raw answer out of the person's view (MCP Apps: a host
 * that can't draw a tool's interface shows its text, which "must" be meaningful). So an OpenBot
 * step's answer is read out in labelled lines, its ids left out, or not at all.
 *
 * OpenBot's own: a tool OpenBot names (`isOwnTool`, its table or its `openbot_` namespace, so a tool
 * newer than this app counts too), and the apps OpenBot runs itself, its settings and Routines.
 */

/** The apps OpenBot runs itself, whose answers are OpenBot's too (`own-apps.ts`). */
const OWN_APP_PREFIXES = OWN_APPS.map((key) => `mcp__${key}__`);

/** Whether a step is one of OpenBot's own: a tool it names, or a tool of an app it runs itself. */
export function isOpenBotStep(name: string): boolean {
  return (
    isOwnTool(name) ||
    OWN_APP_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/**
 * A handle nobody reads: a uuid, or a prefixed id such as `channel_…`, `call_…` or `card:…:…`. An
 * answer's ids are for the model and the server, never words for the person.
 */
const HANDLE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z]+[_:][\w:-]{8,})$/i;

/** A key that names an id (`id`, `botId`, `run_id`, `entryIds`): the server's, never words. */
const ID_KEY = /^(?:id|ids)$|(?:Id|Ids|_id|_ids)$/;

/** The value with every id taken out: keys that name one, and strings that are one. */
function withoutIds(value: unknown): unknown {
  if (typeof value === "string") return HANDLE.test(value.trim()) ? "" : value;
  if (Array.isArray(value)) return value.map(withoutIds);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !ID_KEY.test(key))
        .map(([key, entry]) => [key, withoutIds(entry)]),
    );
  return value;
}

/** One value as a line's words: its parts joined on one line, since a line is one item. */
function oneLine(value: unknown): string {
  return readableValue(value)
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" · ");
}

/** A parsed answer as labelled lines, ids left out: `Summary: …`, `Counts: needs you 0 · …`. */
function linesOf(value: unknown): string[] {
  if (Array.isArray(value))
    return value.map(oneLine).filter((line) => line && !HANDLE.test(line));
  if (value && typeof value === "object")
    return approvalDetails(value)
      .filter(({ value: text }) => !HANDLE.test(text.trim()))
      .map(({ label, value: text }) => `${label}: ${oneLine(text)}`);
  const text = oneLine(value);
  return text && !HANDLE.test(text) ? [text] : [];
}

/**
 * The answer one of OpenBot's own steps opens to: its words as they are, or, where it answered with
 * JSON, its parts as a list in words, or nothing when it holds only ids. Any other step's answer is
 * returned as it is.
 */
export function ownStepBody(
  name: string,
  body: string | undefined,
): string | undefined {
  if (body === undefined || !isOpenBotStep(name)) return body;
  const trimmed = withoutUntrustedEnvelope(withoutOutcomeLine(body)).trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return body;
  }
  const lines = linesOf(withoutIds(parsed));
  if (lines.length === 0) return undefined;
  return lines.length === 1
    ? lines[0]
    : lines.map((line) => `- ${line}`).join("\n");
}
