import {
  ALREADY_WAITING,
  doneByPerson,
  NOT_DONE,
  notCarriedOutReason,
  OUTCOME_UNKNOWN,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import type { ReactNode } from "react";
import type { CardPlace } from "@/lib/copilot/carry-on";
import {
  alreadySoOf,
  asText,
  flaggedFailure,
  refusalOf,
  saysItRan,
  toolResultFailed,
  untrustedContentOf,
  withNotesApart,
  withoutOutcomeLine,
  withoutUntrustedEnvelope,
} from "@/lib/plugins/tool-result";
import type { SettingsChange } from "./settings-change-card";

/**
 * The chat cards for OpenBot settings' tools: one purpose-built card per tool, keyed by the tool's
 * name, drawn where the call is in the conversation, live and after a reload.
 *
 * A settings tool is an app tool the server runs, so the model calls it as
 * `mcp__openbot-settings__<tool>` and the transcript draws it by that name. Its result is the tool's
 * structured output as JSON, inside the envelope the server puts around every app answer. A card is
 * handed that output already read, with the call's state, and never parses anything itself.
 *
 * Each slice registers its cards in its own file (`settings-tool-cards-core.tsx`,
 * `settings-tool-cards-personal.tsx`, `settings-tool-cards-admin.tsx`), so nobody edits another's.
 */

/** How the model names a settings tool: the app's key, then the tool's own name. */
export const SETTINGS_TOOL_PREFIX = "mcp__openbot-settings__";

/**
 * Where a call is: under way, answered, refused (by a rule or a person), broken, or stopped before it
 * ran without anybody refusing it (withdrawn while it waited, never run, or cut off with its outcome
 * unknown). A call waiting on the person is drawn by its approval card, not by these
 * (`ProposedChange`).
 *
 * STOPPED IS ITS OWN STATE, AS THE LEADERS KEEP IT. FOUND IN THE V4 END-TO-END RUN: a rename the
 * person's settings withdrew while it waited read "Didn't work. Ask your Bot to try again.", which is
 * neither what happened nor why. The AI SDK keeps a denied call (`output-denied`) apart from a failed
 * one (`output-error`), and Claude Code says "Interrupted", not "rejected", for a call stopped
 * before it finished.
 *
 * UNCHANGED IS NOT REFUSED. FOUND ON STAGING: a Stop jobs call whose jobs had all ended read
 * "Nothing was stopped: none of those jobs is still running." under a red "Not changed" badge, though
 * nothing went wrong. Terraform says "No changes.", kubectl "unchanged" and git "Already up to date.",
 * each as information, never as an error. The server marks such an answer, and it is drawn neutral.
 */
export type SettingsToolCallState =
  | "running"
  | "done"
  | "unchanged"
  | "refused"
  | "failed"
  | "stopped";

/** What every settings card is handed. */
export type SettingsToolCardProps<
  Output extends Record<string, unknown> = Record<string, unknown>,
> = {
  /** The tool's own name, e.g. `get_my_settings`. */
  tool: string;
  /** What the Bot called it with. */
  args: Record<string, unknown>;
  /** The tool's structured output, once it answered. Null while running, refused or failed. */
  output: Output | null;
  state: SettingsToolCallState;
  /** Why it was refused or failed, in the person's words. */
  reason?: string;
  /**
   * Where the call sits in its conversation, for a card that draws an app's live state and carries
   * the task on once the app is ready (`AppAccessCard`). Absent outside a conversation.
   */
  place?: CardPlace;
};

/** A card for one tool. */
export type SettingsToolCard = (props: SettingsToolCardProps) => ReactNode;

/** The cards one slice registers, by tool name. */
export type SettingsToolCards = Readonly<Record<string, SettingsToolCard>>;

/**
 * A tool's own body for its approval card, drawn while the change waits in place of the shared
 * before-and-after rows. `change` is the tool's preview as the server sent it.
 */
export type SettingsApprovalBody = (props: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) => ReactNode;

/** The approval bodies one slice registers, by tool name. Optional per tool. */
export type SettingsApprovalBodies = Readonly<
  Record<string, SettingsApprovalBody>
>;

/** The settings tool a call is for, or null when it isn't one. */
export function settingsToolOf(name: string): string | null {
  return name.startsWith(SETTINGS_TOOL_PREFIX)
    ? name.slice(SETTINGS_TOOL_PREFIX.length)
    : null;
}

/**
 * How the model names a tool of OpenBot's Routines app. The Routines tools that do what a Routines
 * screen does draw the same kind of card as a settings tool, from the same kind of JSON answer.
 */
export const ROUTINES_TOOL_PREFIX = "mcp__routines__";

/** The Routines tool a call is for, or null when it isn't one. */
export function routinesToolOf(name: string): string | null {
  return name.startsWith(ROUTINES_TOOL_PREFIX)
    ? name.slice(ROUTINES_TOOL_PREFIX.length)
    : null;
}

/** A call's arguments as the model wrote them, or nothing when they don't read as an object. */
export function settingsArgs(
  args: string | undefined,
): Record<string, unknown> {
  if (!args) return {};
  try {
    const parsed: unknown = JSON.parse(args);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** What a failure says when nothing said why. */
export const FAILED_WITHOUT_REASON =
  "This didn't work. Ask your Bot to try again.";

/** The longest reason a card draws whole; a longer one is cut at a word and marked. */
const REASON_CHARS = 300;

/** A reason as a card draws it: one paragraph, never a wall. */
function said(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= REASON_CHARS) return one;
  const cut = one.slice(0, REASON_CHARS);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : REASON_CHARS)}…`;
}

/** The first sentence of a text: a full stop followed by a space ends it. */
function firstSentence(text: string): string {
  const end = text.search(/[.!?](\s|$)/);
  return end === -1 ? text : text.slice(0, end + 1);
}

/**
 * What went wrong, out of a failure the server wrote for the model, or undefined when it says
 * nothing a person can use.
 *
 * FOUND IN THE V4 END-TO-END RUN: Learning answered "No Learning container is assigned." and the
 * card said only "Didn't work", twice; the Bot told the person the real reason in its reply. The
 * server sends the reason (the app's own words inside the untrusted-content envelope, or after "That
 * tool could not be called:"); the card dropped it. The AI SDK draws a failed call's `errorText` on
 * the card, in an alert; so does every card here.
 */
function failureReason(answer: string): string | undefined {
  const reason = rawFailureReason(answer);
  return reason && readable(reason) ? reason : undefined;
}

/**
 * Whether a failure's words are for a person, not for a developer. The AI SDK warns that a tool's
 * error text "can contain details from your server" and redacts it to a fixed line where it does; so
 * does a card here, where the words are a protocol's or a program's (`MCP error -32602: Output
 * validation error: …`, `TypeError: …`, a stack, JSON, an identifier): the fixed line stands.
 */
function readable(reason: string): boolean {
  // What the server tells the Bot about a failure is for the Bot, never the person's reason.
  if (
    /\bvendor reported an error\b|\buntrusted data\b|^CRITICAL:/i.test(reason)
  )
    return false;
  return !(
    /\bMCP error\b|-32\d{3}\b|\bvalidation error\b|\b[A-Z][a-z]+Error\b|\bat \S+ \(|[{}[\]<>]|\b[a-z]+_[a-z_]+\b|\b[a-z]+[A-Z][A-Za-z]*\b/.test(
      reason,
    ) || !/^[A-Z"'“]/.test(reason)
  );
}

function rawFailureReason(answer: string): string | undefined {
  const app = untrustedContentOf(answer)?.trim();
  if (app) {
    // A vendor's JSON error: its message, where it has one.
    if (app.startsWith("{")) {
      try {
        const parsed = JSON.parse(app) as Record<string, unknown>;
        const nested =
          parsed.error && typeof parsed.error === "object"
            ? (parsed.error as Record<string, unknown>).message
            : undefined;
        const message = [parsed.message, nested, parsed.error].find(
          (one): one is string => typeof one === "string" && one.trim() !== "",
        );
        return message ? said(message) : undefined;
      } catch {
        // Not JSON after all: the app's words as they came.
      }
    }
    return said(app);
  }
  // `That tool could not be called: <what went wrong>. <what the Bot should try>`: only the first.
  const called = /^That tool could not be called: ([\s\S]+)$/.exec(answer);
  if (called?.[1]) return said(firstSentence(called[1].trim()));
  return undefined;
}

/**
 * Whether the server's words say the call stopped before it ran, with nobody refusing it: withdrawn
 * while it waited, not run, not done on the check just before it ran, already waiting, or cut off
 * with its outcome unknown. Every such sentence is one of `shared/approval-outcomes.ts`'s.
 */
function stoppedBeforeRunning(answer: string): boolean {
  const text = answer.trim();
  return (
    text === NOT_DONE ||
    text === ALREADY_WAITING ||
    text === OUTCOME_UNKNOWN ||
    text.startsWith("Not run:") ||
    text.startsWith("Not done:") ||
    text.startsWith("Outcome unknown:")
  );
}

/**
 * A call's result as a card reads it: the state, the output and the reason, in the person's words.
 *
 * THE ONE PLACE EVERY SETTINGS CARD'S STATE IS DECIDED, from what the server wrote for the model:
 *
 * - unchanged: the refusal marker and the marker for nothing to change, with what is already so;
 * - refused: the refusal marker and its reason, or the person's own "no";
 * - done: the tool's JSON inside the untrusted-content envelope, or the person did it themselves;
 * - failed: a failure, with the app's own reason where it gave one (`failureReason`);
 * - stopped: one of the approval service's sentences for a step that never ran;
 * - running: no result yet.
 *
 * A sentence it doesn't recognise is the approval service answering an approved step with a refusal
 * in the person's words (`ApprovalRefusedError`, which carries no marker): drawn as refused, with
 * those words.
 */
export function settingsResult(result: string | undefined): {
  state: SettingsToolCallState;
  output: Record<string, unknown> | null;
  reason?: string;
} {
  if (result === undefined) return { state: "running", output: null };
  const text = asText(result);
  // The Claude Agent SDK harness wraps a failed result as `{"error": true, "content": "..."}`.
  const flagged = flaggedFailure(text);
  const answer = (flagged ?? text).replace(/^Error: /, "");
  const refused = refusalOf(answer);
  // Nothing needed doing: what was asked is already so. Nothing went wrong, so it is no refusal.
  const already = refused === undefined ? undefined : alreadySoOf(refused);
  if (already !== undefined)
    return { state: "unchanged", output: null, reason: already };
  // In the person's words: the sentence a Bot is told when they said no is written for the model.
  if (refused !== undefined)
    return {
      state: "refused",
      output: null,
      reason: outcomeForPerson(refused),
    };
  if (doneByPerson(answer))
    return {
      state: "done",
      output: null,
      reason: outcomeForPerson(answer),
    };
  // An approved step that broke as it ran: a failure, with what broke it.
  const broke = notCarriedOutReason(answer);
  if (broke !== undefined)
    return {
      state: "failed",
      output: null,
      reason:
        failureReason(broke) ??
        (broke && readable(said(broke)) ? said(broke) : FAILED_WITHOUT_REASON),
    };
  if (stoppedBeforeRunning(answer))
    return {
      state: "stopped",
      output: null,
      reason: outcomeForPerson(answer.trim()),
    };
  if (flagged !== undefined || toolResultFailed(answer))
    return {
      state: "failed",
      output: null,
      reason: failureReason(answer) ?? FAILED_WITHOUT_REASON,
    };
  const inner = withoutUntrustedEnvelope(withoutOutcomeLine(text)).trim();
  const parsed = leadingObject(inner);
  if (parsed) return { state: "done", output: parsed };
  /*
   * AN ANSWER THE CARD CAN'T READ WHOLE IS STILL AN ANSWER: THE CALL WORKED. FOUND IN DOGFOODING
   * (20 Dec 2026): a change to a 19,000-character skill was saved, and its answer (the skill, and
   * the skill before and after) came to 50,549 characters, past the 50,000 one result may be. The
   * server kept it whole for the Bot and sent its first 2,000 characters and a note naming the rest.
   * The card couldn't parse JSON cut short, and drew the saved change as "Didn't work" beside "Your
   * Bot still got it". The AI SDK draws a call as failed only when the call itself errored
   * (`output-error`), never because the page couldn't draw its output (`output-available`), and
   * Claude Code shows a long output's preview with the call as a success. So: with OpenBot's notes
   * set aside, a JSON answer cut short is drawn done, from the fields that came whole, and the card
   * says it can't show all of it.
   */
  const { body } = withNotesApart(inner);
  if (body.startsWith("{")) {
    const came = wholeMembersOf(body);
    return {
      state: "done",
      output: came && Object.keys(came).length > 0 ? came : null,
      reason: UNREADABLE_ANSWER,
    };
  }
  // The server said the app answered, in words this card doesn't draw: done, never failed.
  if (saysItRan(text))
    return { state: "done", output: null, reason: UNREADABLE_ANSWER };
  // A sentence, not JSON, and none of the server's own: a refusal the approval service relayed.
  const plain = said(answer);
  if (plain && readable(plain))
    return { state: "refused", output: null, reason: plain };
  return { state: "failed", output: null, reason: NOT_DONE_UNREADABLE };
}

/**
 * What a card says about an answer it can't show all of: the call worked and the Bot has the whole
 * answer, so asking it to try again only asks the same question again.
 *
 * FOUND IN DOGFOODING (16 Dec 2026): a page loaded before a server update drew three screen-guide
 * answers in a row as "Couldn't be read" and told the person to ask their Bot to try again. The
 * answers were fine, and the Bot had read them; only the card couldn't. A retry helps a failure that
 * passes (a timeout, a server busy for a moment), never an answer the card can't read. And (20 Dec
 * 2026) it is said beside "Done", never beside "Didn't work": said together, the two contradict.
 */
export const UNREADABLE_ANSWER =
  "This card can't show all of the answer. Your Bot has all of it.";

/**
 * What a card says when a call didn't go through and its reason is written for the Bot, not the
 * person (an identifier, a program's words): the Bot was told, so it can say why.
 */
export const NOT_DONE_UNREADABLE =
  "This didn't go through. Your Bot was told why.";

/**
 * The fields of a JSON object cut short that came whole, or undefined when `text` isn't one. A value
 * is kept only once it closed: a string, number or list cut short is left out, never finished with
 * anything the app didn't send. An object cut short is kept with the fields of its own that came
 * whole, so a skill cut in its instructions still has its command, title and one-liner.
 */
function wholeMembersOf(text: string): Record<string, unknown> | undefined {
  let at = 0;
  const space = () => {
    while (at < text.length && /\s/.test(text[at] as string)) at++;
  };
  /** A value from `at`: `whole` false when the text ran out inside it. Throws on what isn't JSON. */
  const value = (): { value: unknown; whole: boolean } => {
    space();
    const char = text[at];
    if (char === undefined) return { value: undefined, whole: false };
    if (char === "{") return object();
    if (char === "[") return list();
    const end = char === '"' ? stringEnd(text, at) : scalarEnd(text, at);
    if (end === undefined) return { value: undefined, whole: false };
    const parsed: unknown = JSON.parse(text.slice(at, end));
    at = end;
    return { value: parsed, whole: true };
  };
  const object = (): { value: Record<string, unknown>; whole: boolean } => {
    const fields: Record<string, unknown> = {};
    at++;
    for (;;) {
      space();
      if (at >= text.length) return { value: fields, whole: false };
      if (text[at] === "}") {
        at++;
        return { value: fields, whole: true };
      }
      const keyEnd = stringEnd(text, at);
      if (keyEnd === undefined) return { value: fields, whole: false };
      const key = JSON.parse(text.slice(at, keyEnd)) as string;
      at = keyEnd;
      space();
      if (at >= text.length) return { value: fields, whole: false };
      if (text[at] !== ":") throw new SyntaxError("Not JSON");
      at++;
      const field = value();
      if (!field.whole) {
        if (isObject(field.value) && Object.keys(field.value).length > 0)
          fields[key] = field.value;
        return { value: fields, whole: false };
      }
      fields[key] = field.value;
      space();
      if (text[at] === ",") at++;
      else if (text[at] !== "}" && at < text.length)
        throw new SyntaxError("Not JSON");
    }
  };
  const list = (): { value: unknown[]; whole: boolean } => {
    const items: unknown[] = [];
    at++;
    for (;;) {
      space();
      if (at >= text.length) return { value: items, whole: false };
      if (text[at] === "]") {
        at++;
        return { value: items, whole: true };
      }
      const item = value();
      if (!item.whole) return { value: items, whole: false };
      items.push(item.value);
      space();
      if (text[at] === ",") at++;
      else if (text[at] !== "]" && at < text.length)
        throw new SyntaxError("Not JSON");
    }
  };
  try {
    if (!text.startsWith("{")) return undefined;
    return object().value;
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** One past the string opening at `from`, or undefined when the text ends inside it. */
function stringEnd(text: string, from: number): number | undefined {
  if (text[from] !== '"') throw new SyntaxError("Not JSON");
  for (let at = from + 1; at < text.length; at++) {
    if (text[at] === "\\") at++;
    else if (text[at] === '"') return at + 1;
  }
  return undefined;
}

/**
 * One past a number, `true`, `false` or `null` at `from`, or undefined when the text ends with it:
 * a number at the very end may have been cut mid-digit.
 */
function scalarEnd(text: string, from: number): number | undefined {
  const match = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
    text.slice(from, from + 64),
  );
  if (!match) throw new SyntaxError("Not JSON");
  const end = from + match[0].length;
  return end >= text.length ? undefined : end;
}

/**
 * The tool's JSON object, read from the start of the answer, with anything the server wrote after it
 * for the Bot left out. FOUND IN DOGFOODING (16 Dec 2026): the server began writing a note for the Bot
 * after the screen guide's JSON, and every page that knew nothing of that note drew the answer as
 * unreadable. A card reads the object the tool answered with, and a note added after it, by a server
 * newer than the page, never stops it.
 */
function leadingObject(text: string): Record<string, unknown> | undefined {
  const whole = objectOf(text);
  if (whole) return whole;
  if (!text.startsWith("{")) return undefined;
  const end = endOfObject(text);
  return end === undefined ? undefined : objectOf(text.slice(0, end + 1));
}

function objectOf(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Where the JSON object the text opens with closes, minding braces inside strings. */
function endOfObject(text: string): number | undefined {
  let depth = 0;
  let inString = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return at;
  }
  return undefined;
}

/**
 * A name a person reads, out of what a Bot called a tool with, or undefined when it is an id.
 *
 * A Bot may name a thing by its name ("Market Researcher") or by its id ("bag_27803cb7…"), and a card
 * titled from the call before it has an answer drew whichever it was given. An id is never drawn: the
 * card falls back to words for what the call does. An id is one word with an underscore in it after
 * a lowercase prefix (`bag_…`, `bot_…`, `user_…`), or a UUID.
 */
export function spokenName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name) return undefined;
  // A prefixed id ("bag_27803…", "user_ab12"), not an address that happens to hold an underscore.
  if (/^[a-z][a-z0-9]*_[^\s@]+$/.test(name)) return undefined;
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name)
  )
    return undefined;
  return name;
}
