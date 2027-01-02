import {
  CARRY_ON_AFTER_REFUSAL,
  declinedByPerson,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import {
  type DesktopStepEnding,
  desktopStepEnding as readDesktopStepEnding,
} from "@openbot/shared/desktop-step";
import { withoutOpenBotNotes } from "@openbot/shared/openbot-notes";

/**
 * A result without the notes OpenBot wrote onto it for the model ("Already fetched earlier in this
 * run…" above a read answered again, the run guard's "[OpenBot: you are repeating yourself]…" after
 * a step's result). Shared with OpenBot Mobile; see `shared/openbot-notes.ts`.
 */
export { withoutOpenBotNotes };

/**
 * What the server puts in front of a refused call's reason.
 *
 * Written out here rather than imported, because this crosses a network: the server's copy travels
 * in a tool result and this one reads it, the same way a status code is declared at both ends. It
 * must match `REFUSAL_MARKER` in the server.
 *
 * The alternative is guessing a refusal from its wording, which breaks the first time an
 * administrator rephrases a policy message, and fails silently by drawing a refusal as a result.
 */
export const REFUSAL_MARKER = "Refused.";

/**
 * Why a step was not carried out, when it was refused, or undefined when it was not: the reason
 * behind {@link REFUSAL_MARKER}, or the sentence the approval service answers a step the person
 * declined on the conversation's card with. That one carries no marker (the service answers every
 * kind of step the same way), and read as a result, a folder edit the person declined was drawn as
 * "Saved a file".
 */
export function refusalOf(answer: unknown): string | undefined {
  if (answer === undefined) return undefined;
  const text = textOf(answer);
  if (text.startsWith(REFUSAL_MARKER))
    return text.slice(REFUSAL_MARKER.length).trim();
  return declinedByPerson(text) ? text.trim() : undefined;
}

/** What a part a tool returned is drawn as, when it is not text. */
const PART_PLACEHOLDERS: Record<string, string> = {
  image: "Returned an image.",
  document: "Returned a document.",
  audio: "Returned an audio clip.",
  video: "Returned a video.",
};
const OTHER_PART = "Returned a file.";

/**
 * A tool message's `content` as text, or undefined when it has none.
 *
 * AG-UI 1.0 lets a tool result be a string OR A LIST OF PARTS (`ToolMessageSchema`), and the stock
 * `ag_ui_claude_sdk` adapter sends a list whenever a Claude tool result is anything but one plain
 * text block: Read on a picture or a PDF, or an MCP tool that answered in several parts. Everything
 * that reads a result here reads text, and one `.trim()` on a list took the whole conversation down.
 *
 * A string is kept as it came, so a refusal marker or a JSON envelope still reads the same, less the
 * notes OpenBot wrote onto it for the model ({@link withoutOpenBotNotes}): every card and step reads
 * its result through here, live and after a reload, so none of them reads a note as the answer.
 * A list becomes its text parts, a paragraph each, with a short line for each picture, document or
 * other part in its place. Anything else (an object, a number, `null`) is shown as JSON. The live
 * stream and a stored history both come through here, so they draw the same.
 */
export function toolResultText(content: unknown): string | undefined {
  if (content === undefined) return undefined;
  if (typeof content === "string") return withoutOpenBotNotes(content);
  if (Array.isArray(content)) {
    return withoutOpenBotNotes(
      content
        .map((part): string => {
          if (typeof part !== "object" || part === null) return jsonOf(part);
          const { type, text } = part as { type?: unknown; text?: unknown };
          if (type === "text") return typeof text === "string" ? text : "";
          if (typeof type === "string")
            return PART_PLACEHOLDERS[type] ?? OTHER_PART;
          return jsonOf(part);
        })
        .filter((line) => line !== "")
        // A blank line between parts: the result is drawn as markdown, which runs single lines together.
        .join("\n\n"),
    );
  }
  return jsonOf(content);
}

function jsonOf(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // A value JSON cannot hold (a cycle, a BigInt) still says what it was.
    return String(value);
  }
}

/**
 * A result as text whatever it arrived as, without OpenBot's notes to the model. Every reader below
 * starts here, so one handed a result that did not come through {@link toolResultText} reads it the
 * same.
 */
function textOf(value: unknown): string {
  return typeof value === "string"
    ? withoutOpenBotNotes(value)
    : (toolResultText(value) ?? "");
}

/**
 * The tool's own answer, out of whatever the transcript is carrying it in.
 *
 * A tool returns a string and the runtime puts it in a message as JSON, so what arrives here is that
 * string encoded: quotes around the whole thing, and every quote inside it escaped. Drawn as-is, a
 * refusal reads `"This deployment's policy does not allow that: ... the rule \"mcp.server ...`, with
 * the escapes on screen.
 *
 * It also breaks more than the look. `REFUSAL_MARKER` is matched against the start of this text, and
 * an encoded string starts with a quote, so a refusal is drawn as an ordinary result: the one thing
 * the marker exists to prevent.
 *
 * Only a JSON string is unwrapped. An object or an array is a vendor's envelope, which is
 * {@link forDisplay}'s job, and anything that is not JSON at all is already what it says.
 *
 * Any value is accepted: a result that is not a string is read by {@link toolResultText} first.
 */
export function asText(value: unknown): string {
  const text = textOf(value);
  if (!text.trimStart().startsWith('"')) return text;
  return decodedOnce(text);
}

/** `text` decoded from the JSON string it is, or as it is when it is not one. */
function decode(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text.trim());
    if (typeof parsed === "string") return parsed;
  } catch {
    // Not a JSON string after all: what arrived is what it says.
  }
  return text;
}

/**
 * A LONG RESULT IS READ ONCE, HOWEVER OFTEN IT IS DRAWN. Every draw of a conversation reads each
 * step's result again, several times over (whether it failed, was cut off, asks the person, which
 * app it came from, whom a Slack step named), and the SDK hands the screen a new copy of the
 * conversation at every event, so the same result arrives as a new string each time. Decoding a long
 * one, or taking its envelope off, is a whole pass and a new string of its length: following a long
 * turn, the page decoded gigabytes a minute of results it had decoded already
 * (`live-turn-memory.test.tsx`). So what a long result reads as is kept, by the text it came as.
 *
 * KEPT BY SIZE, NOT BY COUNT, THE LEAST RECENTLY READ LET GO FIRST. These were kept 256 at a time, about the
 * newest page's (`live-window.ts`), and all dropped together when full. But a conversation opened
 * again whose results the live window does not cut (a server without paged history, as Intelligence
 * replays the whole turn) draws every one of its results at every draw: 1,712 for the soak's turn.
 * Past 256 the store emptied on every draw, so nothing was ever found in it, and opening that
 * conversation allocated 1.6 GB decoding results again, and 0.2 GB more taking their envelopes off
 * (V8's sampling heap profiler, CI run 48938262819): WebKit's renderer peaked at 2.1 GiB, past its
 * bound. A cache smaller than what is read over and over in a loop finds nothing, whether it drops
 * all at once or the least recently used first; one that holds it all finds everything
 * (https://en.wikipedia.org/wiki/Cache_replacement_policies, LRU's worst case is a looping scan
 * larger than the cache). So up to {@link KEPT_CHARS} characters are kept, what came and what it
 * reads as, room for the soak's 31 MB of results in both readings with half again to spare, and the least
 * recently read go first when a new one needs the room. An envelope is taken off only results of
 * {@link KEPT_FROM} characters or more, where reading costs more than finding.
 *
 * A DECODED RESULT IS KEPT WHATEVER ITS LENGTH. Following a turn live, short results are most of
 * them: with long ones kept, the 1,650 short ones decoded again at every draw were half of all the
 * page allocated (the nightly soak's sampling profile, backend run 48485469590). Decoding one is
 * always a parse and a new string; finding it again is neither.
 */
const KEPT_FROM = 1_000;
const KEPT_CHARS = 192 * 1024 ** 2;

/** What long texts read as, by each reading (`decode`, the envelope's), and their size in all. */
const kept = new Map<string, Map<string, string>>();
let keptChars = 0;

/** `read(text)`, kept under `reading` for a `text` of `from` characters or more ({@link KEPT_CHARS}). */
function readOnce(
  reading: string,
  text: string,
  read: (text: string) => string,
  from: number,
): string {
  if (text.length < from) return read(text);
  let readings = kept.get(reading);
  if (!readings) {
    readings = new Map();
    kept.set(reading, readings);
  }
  const known = readings.get(text);
  if (known !== undefined) {
    // Read again: the newest now, the last to be let go.
    readings.delete(text);
    readings.set(text, known);
    return known;
  }
  const answer = read(text);
  const size = text.length + answer.length;
  if (size > KEPT_CHARS) return answer;
  while (keptChars + size > KEPT_CHARS) {
    const oldest = oldestKept();
    if (!oldest) break;
    keptChars -= oldest.size;
    oldest.readings.delete(oldest.text);
  }
  readings.set(text, answer);
  keptChars += size;
  return answer;
}

/** The longest-kept reading of any kind, to let go of first. */
function oldestKept():
  | { readings: Map<string, string>; text: string; size: number }
  | undefined {
  for (const readings of kept.values())
    for (const [text, answer] of readings)
      return { readings, text, size: text.length + answer.length };
  return undefined;
}

function decodedOnce(text: string): string {
  return readOnce("decoded", text, decode, 0);
}

/**
 * The content inside the untrusted-content envelope, without the notice in front of it.
 *
 * The server marks every connector result as outside data before the model reads it
 * (the server). The notice is for the model; a person reading the transcript
 * wants the vendor's answer, drawn the way it always was. Declared at both ends like
 * {@link REFUSAL_MARKER}. Text with no envelope is returned unchanged.
 */
export function withoutUntrustedEnvelope(text: unknown): string {
  return readOnce("envelope", textOf(text), unwrapped, KEPT_FROM);
}

/**
 * What the app itself said inside the untrusted-content envelope, without OpenBot's words for the
 * model around it, or undefined when there is no envelope. For a failure, this is the app's own
 * sentence: the line in front of it is how the Bot should go on, not what went wrong.
 */
export function untrustedContentOf(text: unknown): string | undefined {
  const match =
    /CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>/.exec(
      textOf(text),
    );
  return match?.[1]?.replace(/<\\\/untrusted_data/gi, "</untrusted_data");
}

function unwrapped(text: string): string {
  return text.replace(
    /CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>/g,
    (_match, inner: string) =>
      inner.replace(/<\\\/untrusted_data/gi, "</untrusted_data"),
  );
}

/**
 * The openings of the line the server puts in front of an app's answer, saying what the call did
 * for the model ("Ran: the app made this change. It answered: sheetId 12, title "Summary"."). The
 * person sees the step's own state and the app's answer, so the line is left out of what is drawn,
 * as the untrusted-content notice is. Declared at both ends like {@link REFUSAL_MARKER}.
 */
const OUTCOME_LINE = /^(?:Ran|Partly ran|Already done): [^\n]*\n/;

/** An app's answer without the outcome line the server wrote in front of it for the model. */
export function withoutOutcomeLine(text: unknown): string {
  return textOf(text).replace(OUTCOME_LINE, "");
}

/**
 * Whether the server's outcome line says the call ran: the app answered, whatever the answer says.
 * A call that failed or was refused never gets this line.
 */
export function saysItRan(text: unknown): boolean {
  return OUTCOME_LINE.test(textOf(text));
}

/**
 * A tool result, as something worth looking at.
 *
 * MCP says a text part, and vendors fill it with anything from plain markdown to a JSON envelope
 * with the markdown inside one field. Markdown is drawn as markdown, a JSON wrapper is unwrapped to
 * the markdown it was hiding, and anything else is fenced as JSON. Nothing is discarded.
 */
export function forDisplay(text: unknown): string {
  const trimmed = withoutUntrustedEnvelope(
    withoutOutcomeLine(asText(text)),
  ).trim();
  // Read once, however often it is drawn, as the readings above are (`readOnce`).
  return readOnce("display", trimmed, displayed, KEPT_FROM);
}

/**
 * THE PERSON'S VIEW IS LAID OUT HERE, NOT BY WHAT THE MODEL WAS SENT. An app's answer reaches the
 * model as the app sent it, which for Composio and Arcade is JSON on one line, because the same JSON
 * on one line costs the model fewer tokens. The card used to lean on the server having indented it.
 * A JSON answer alone was always parsed and laid out here, so it looked the same either way. The
 * exception was an answer with OpenBot's note to the model after it ("[truncated: … The first 40
 * are shown above …]", a long list cut between its records), or a long answer's first part cut
 * mid-record with the note naming the rest: neither parses whole, so the raw text was drawn, and
 * on one line it was one very long line nobody could read.
 *
 * So the JSON is found inside the text whatever surrounds it, and laid out for the person: a value
 * that parses once a note after it is set aside is drawn as any JSON answer is, a value cut short
 * is laid out as far as it goes ({@link laidOutAsFarAsItGoes}), never closed or completed with
 * anything the app didn't send, and the note is kept, readable, under it. The same as every leader
 * does it: Claude Code, Cursor and ChatGPT each send the model one thing and show the person
 * another, a collapsed step that opens to the result laid out.
 */
function displayed(trimmed: string): string {
  const { body, notes } = withNotesApart(trimmed);
  const shown = jsonForDisplay(body) ?? withLeadingText(body);
  if (shown === undefined) return trimmed;
  return [shown, ...notes].join("\n\n");
}

/**
 * The opening of each note OpenBot writes after an app's answer for the model, as the server writes
 * it: a long list cut between its records and the call that reads the rest ("[truncated: …"), an
 * answer past what one process keeps ("[cut here: …"), and a long answer's part with the handle that
 * reads on ("[OpenBot: this answer is …"). One line each, last, after a line break. Declared at both
 * ends like {@link REFUSAL_MARKER}.
 */
const NOTE_AT_END =
  /\n[ \t]*\n?[ \t]*\[(?:OpenBot|truncated|cut here): [^\n]*\]\s*$/;

/** `text` and the notes after it, in the order they came. At most three are set apart. */
export function withNotesApart(text: string): {
  body: string;
  notes: string[];
} {
  let body = text;
  const notes: string[] = [];
  for (let found = 0; found < 3; found++) {
    const match = NOTE_AT_END.exec(body);
    if (!match) break;
    notes.unshift(match[0].trim());
    body = body.slice(0, match.index).trimEnd();
  }
  return { body, notes };
}

/**
 * The most of a JSON value laid out when it does not parse. Past this the text is drawn as it came,
 * so a huge answer cut short costs one bounded pass at most. A result reaches the card at most 50,000
 * characters long (the server's one result budget), so this is room to spare.
 */
const LAID_OUT_CHARS = 200_000;

/**
 * A JSON answer as the person reads it, or undefined when `body` doesn't start with one: as it
 * always was when it parses whole; when a value that parses is followed, from its own line, by text
 * of the app's, the value laid out and the text kept under it; and when it is cut short, laid out
 * as far as it goes.
 */
function jsonForDisplay(body: string): string | undefined {
  if (!looksLikeJson(body)) return undefined;
  const whole = parsedJson(body);
  if (whole.ok) return jsonAnswer(whole.value);
  const end = jsonValueEnd(body);
  if (end > 0) {
    // A value, then the rest from its own line; on the same line it is text that starts with "[".
    const rest = body.slice(end);
    const value = parsedJson(body.slice(0, end));
    if (!value.ok || !/^[ \t]*\n/.test(rest)) return undefined;
    return `${jsonAnswer(value.value)}\n\n${rest.trim()}`;
  }
  if (body.length > LAID_OUT_CHARS) return undefined;
  return fencedJson(laidOutAsFarAsItGoes(body));
}

/**
 * Text before a JSON answer (a line of the app's or OpenBot's above it), kept, and the answer laid
 * out under it; undefined when the text holds no JSON answer of its own from a line's start to its
 * end. Only a value that parses whole is read this way, so markdown that only has a line starting
 * with a bracket is drawn as it came.
 */
function withLeadingText(body: string): string | undefined {
  const at = body.search(/\n[ \t]*[{[]/);
  if (at < 0) return undefined;
  const candidate = body.slice(at + 1).trim();
  if (!looksLikeJson(candidate)) return undefined;
  const value = parsedJson(candidate);
  if (!value.ok || value.value === null || typeof value.value !== "object")
    return undefined;
  return `${body.slice(0, at).trimEnd()}\n\n${jsonAnswer(value.value)}`;
}

/** `text` parsed as JSON, or not. */
function parsedJson(
  text: string,
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Whether `text` opens as a JSON object or array does: `{` then a key or its close, or `[` then a
 * value or its close. Markdown that starts with a link (`[the page](…)`) or a footnote does not.
 */
function looksLikeJson(text: string): boolean {
  return /^(?:\{\s*["}]|\[\s*(?:[{["\]\d-]|true\b|false\b|null\b))/.test(text);
}

/**
 * Where the JSON object or array at the start of `text` closes, one past its last character, or -1
 * when it never does: an answer cut short. Strings are read through, escapes and all, so a bracket
 * inside one is never counted.
 */
function jsonValueEnd(text: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      depth--;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/**
 * JSON laid out two spaces a level, from text that need not parse: an answer cut short mid-record.
 * What came is drawn and nothing else: no bracket is closed and no value finished that the app
 * didn't send, so the person sees where it stops. One pass, the way a browser's developer tools
 * pretty-print text they can't parse. Strings are kept exactly; the space between tokens is redone.
 */
function laidOutAsFarAsItGoes(text: string): string {
  let out = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  let from = 0;
  const lineBreak = () => `\n${"  ".repeat(depth)}`;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        inString = false;
        out += text.slice(from, index + 1);
      }
      continue;
    }
    switch (char) {
      case '"':
        inString = true;
        from = index;
        break;
      case "{":
      case "[": {
        const close = char === "{" ? "}" : "]";
        let next = index + 1;
        while (next < text.length && /\s/.test(text[next] as string)) next++;
        if (text[next] === close) {
          out += char + close;
          index = next;
          break;
        }
        depth++;
        out += char + lineBreak();
        break;
      }
      case "}":
      case "]":
        depth = Math.max(0, depth - 1);
        out += lineBreak() + char;
        break;
      case ",":
        out += `,${lineBreak()}`;
        break;
      case ":":
        out += ": ";
        break;
      case " ":
      case "\t":
      case "\n":
      case "\r":
        break;
      default:
        out += char;
    }
  }
  // Cut inside a string: what came of it, as it came.
  if (inString) out += text.slice(from);
  return out;
}

/**
 * `json` in a fenced block, its fence longer than any run of backticks inside it, so an answer that
 * holds a fence of its own (a code sample in a field) does not end the block early.
 */
function fencedJson(json: string): string {
  let longest = 0;
  for (const run of json.matchAll(/`+/g))
    longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}json\n${json}\n${fence}`;
}

/** A parsed JSON answer as the person reads it. */
function jsonAnswer(parsed: unknown): string {
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed as Record<string, unknown>);
    // The field carrying the answer, told apart from the ones carrying bookkeeping: Slack sends
    // `{ results, pagination_info }`. The rest is kept below rather than dropped.
    const markdown = entries
      .filter(
        ([, value]) =>
          typeof value === "string" &&
          (value.includes("\n#") || value.startsWith("#")),
      )
      .sort((a, b) => String(b[1]).length - String(a[1]).length)[0];

    if (markdown) {
      const rest = entries.filter(([key]) => key !== markdown[0]);
      const body = String(markdown[1]);
      if (rest.length === 0) return body;
      return `${body}\n\n${fencedJson(
        JSON.stringify(Object.fromEntries(rest), null, 2),
      )}`;
    }
  }

  return fencedJson(JSON.stringify(parsed, null, 2));
}

/**
 * Whether a server-side tool's result begins with the phrase that means it went ahead.
 *
 * TWO CALLERS AND ONE RULE, because they had two. A tool that runs on the server reaches the
 * transcript as text meant for a model, so the only thing the renderer can read an outcome out of is
 * the wording — and the wording arrives JSON-encoded, which is why this decodes before it matches.
 *
 * The awkward case is a result that is neither a string nor absent. `message_bot` treated that as
 * success and `ask_person` treated it as a refusal, for the same situation, and the handoff's own
 * comments say which way round is worse: a boundary that held drawn as a Bot getting on with it.
 * So anything unrecognisable is not success. Absent is left alone, because a call still running has
 * no result yet and the caller decides that from its status.
 */
export function saidItWentAhead(result: unknown, marker: string): boolean {
  if (result === undefined) return true;
  if (typeof result !== "string") return false;
  return asText(result).startsWith(marker);
}

/**
 * The text of a failure wrapped as the Claude Agent SDK harness wraps one, or undefined.
 *
 * `ag-ui-claude-sdk` has nowhere in an AG-UI result to put Claude Code's `is_error`, so it wraps a
 * failed result as `{"error": true, "content": "..."}`, and OpenBot's harness keeps that wrapper in
 * the history a reloaded conversation draws (`agent-claude-sdk/src/adapter.py`).
 *
 * ONLY THAT EXACT SHAPE: `error: true` and a string `content`, and nothing else. The harness also
 * parses a result that is JSON text and sends it on re-serialised, so a command that printed an
 * API's `{"error": true, "message": "..."}` arrives looking like a flagged failure, and reading any
 * `error: true` as one drew a request that worked as "Didn't work". The harness adds `error: true`
 * to a failed result that was a JSON object too, but Claude Code's own tools answer in text, and a
 * failed one starts with its exit code or `<tool_use_error>`, so none of the calls drawn here fails
 * that way. What stays ambiguous is output that is itself exactly `{"error": true, "content": "..."}`:
 * the two are the same string, and nothing else in the stream tells them apart.
 */
export function flaggedFailure(given: unknown): string | undefined {
  const answer = textOf(given);
  if (!answer.trimStart().startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(answer);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return undefined;
    const { error, content, ...rest } = parsed as Record<string, unknown>;
    if (error !== true || typeof content !== "string") return undefined;
    return Object.keys(rest).length === 0 ? content : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a call the browser answers, a gallery component, failed instead of drawing anything.
 *
 * Its successful results are known: the component's confirmation, a refusal, or a person's answer.
 * A failure comes from one of three places, each with its own mark:
 *
 * - The Claude Agent SDK harness: Claude Code refused the call before it reached the browser, for
 *   arguments it couldn't parse. Wrapped as {@link flaggedFailure} while the turn streams and in
 *   the history it keeps.
 * - History from before the harness kept that wrapper: Claude Code's bare `<tool_use_error>`.
 * - CopilotKit, for a call it couldn't run itself (arguments that don't parse, a handler that
 *   threw): `Error: ` and the reason (`executeToolHandler` in `@copilotkit/core`).
 */
export function browserCallFailed(result: unknown): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  return (
    flaggedFailure(answer) !== undefined ||
    /^\s*<tool_use_error>/.test(answer) ||
    answer.startsWith("Error: ")
  );
}

/**
 * How the server answers a step that sends or saves something for people when it cites what nothing
 * in the conversation gave it (a link, an id, a person quoted, a time in a call, an amount): the step
 * is held once, nothing goes out, and the Bot is told which items to read back or drop. The rest of
 * that answer is for the Bot. Declared at both ends like {@link REFUSAL_MARKER}.
 */
const GROUNDING_HOLD_OPENING = "Held for a check, nothing was sent or saved:";

/** What a held step says, opened. Not an error: the Bot was told, and carried on. */
export const HELD_FOR_CHECK_SENTENCE =
  "This step was held to check what it cites against what the Bot read. Nothing was sent or saved, and the Bot carried on from here.";

/**
 * Whether a step was held for that check. Not a failure and not a refusal: nothing went wrong, and
 * the Bot's next step carries on. The step reads as the one it was about to be ("Draft an email").
 */
export function heldForCheck(result: unknown): boolean {
  if (result === undefined) return false;
  return asText(result).trimStart().startsWith(GROUNDING_HOLD_OPENING);
}

/**
 * How a call's answer begins when its run was cut off before the result was recorded: the server
 * restarted, or the run crashed, with the step under way. The rest of that answer tells the Bot how
 * to carry on safely, and is for the Bot.
 */
export const CUT_OFF_ANSWER =
  "Outcome unknown: this call was started, and the run was cut off before its result was recorded";

/** What a cut-off step says, opened. Its Bot was told, and carried on. */
export const CUT_OFF_SENTENCE =
  "This step was interrupted before its result came back. The Bot carried on from here.";

/**
 * Whether a call was cut off with its outcome unknown. Not a failure, since nothing is known to
 * have gone wrong, and not still running: the step reads as interrupted.
 */
export function cutOffStep(result: unknown): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  return (flaggedFailure(answer) ?? answer)
    .trimStart()
    .replace(/^Error: /, "")
    .startsWith(CUT_OFF_ANSWER);
}

/** What a step says, opened, when its Bot asked for a tool it doesn't have. */
export const UNOFFERED_TOOL_SENTENCE =
  "This Bot asked for a tool it doesn't have, so it carried on without it.";

/**
 * How a step on a person's Windows computer ended when it didn't simply happen, read from whatever the transcript
 * carries its answer in. The rule is shared with OpenBot Mobile (`shared/desktop-step.ts`).
 */
export function desktopStepEnding(
  name: string,
  result: unknown,
): DesktopStepEnding | null {
  return readDesktopStepEnding(
    name,
    result === undefined ? undefined : asText(result),
  );
}

/**
 * Whether a call's answer is its runtime saying the Bot was never offered that tool.
 *
 * The answer is written for the model: it names every tool the Bot does have, by identifier, so the
 * model can pick one of them next time. Drawn as it came, a person opening the step reads a wall of
 * `computer_navigate, computer_read, …` under "Web search". Two wordings, each the library's own
 * and each checked against its source: the AI SDK's `NoSuchToolError` ("Model tried to call
 * unavailable tool 'web_search'. Available tools: …"), which the runtime hands back with `Error: `
 * in front, and LangGraph's prebuilt `ToolNode` ("Error: web_search is not a valid tool, try one of
 * […]."). Claude Code's wrapper is read through, as {@link browserCallFailed} reads it.
 */
export function unofferedTool(result: unknown): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  const text = (flaggedFailure(answer) ?? answer).trim();
  return (
    /^(Error: )?Model tried to call unavailable tool '[^']*'\./.test(text) ||
    /^Error: \S+ is not a valid tool, try one of \[/.test(text) ||
    text.replace(/^Error: /, "").startsWith(NOT_HELD_OPENING)
  );
}

/**
 * How OpenBot's server answers a call naming a tool the Bot doesn't hold in that run, whichever Bot
 * made it: a built-in Bot's turn the server runs (a task, a routine), where the cards that wait on the
 * person are not offered, or a Bot at its own address. Nothing ran. The rest of that answer is for the
 * Bot. Declared at both ends like {@link REFUSAL_MARKER} (the server's `notAToolYouHold`).
 *
 * FOUND ON STAGING: a task's Bot called `askApproval`, which a run nobody watches doesn't hold, and its
 * card said "Not answered", as if the person had let it go by. Nobody was ever asked.
 */
const NOT_HELD_OPENING = "Refused: you hold no tool named ";

/**
 * WHY A CALL DIDN'T RUN, IN THE PERSON'S WORDS, OR UNDEFINED WHEN NOTHING TURNED IT AWAY.
 *
 * The one reading every card that waits on the person uses before it says how its wait ended: a call
 * turned away before it ran (the tool isn't the Bot's to use there, a rule said no, the person declined
 * the step) never reached anybody, so it is never said to be unanswered. Read through the runtime's
 * `Error: ` and the Claude Agent SDK harness's wrapper, as {@link toolResultFailed} reads them.
 */
export function notRunReason(result: unknown): string | undefined {
  if (result === undefined) return undefined;
  const text = asText(result);
  const answer = (flaggedFailure(text) ?? text).replace(/^Error: /, "");
  if (unofferedTool(answer)) return UNOFFERED_TOOL_SENTENCE;
  const refused = refusalOf(answer);
  if (refused === undefined) return undefined;
  // A refusal that gave no reason still says it was refused.
  return outcomeForPerson(refused) || outcomeForPerson(CARRY_ON_AFTER_REFUSAL);
}

/**
 * Whether a server-side tool reached a terminal failure rather than returning a result.
 *
 * These prefixes are written by the two server tool doors after the distinction between policy
 * refusal and execution failure has already been made. A refusal has its own marker and must not
 * be collapsed into this state.
 */
export function toolResultFailed(result: unknown): boolean {
  if (result === undefined) return false;
  /*
   * BEHIND THE RUNTIME'S "Error: " TOO. A failed app call is handed to the model as an error rather
   * than a result, so the model is told it failed (Anthropic's `is_error`), and the runtime then
   * puts the same words in the conversation with `Error: ` in front of them.
   */
  const text = asText(result);
  /*
   * AND BEHIND THE CLAUDE AGENT SDK HARNESS'S WRAPPER (`flaggedFailure`), or Claude Code's own
   * `<tool_use_error>`. FOUND IN THE HARNESS ROUND'S LIVE PROOFS: a Bot on the harness called a
   * settings tool with arguments it got wrong, Claude Code answered it as an error, and the settings
   * card read that as failed while the line of work read the same answer as a step that worked, so
   * the retry that worked could not make it good. One reading of a failure, wherever it is drawn. A
   * refusal inside the wrapper is still a refusal, never a failure.
   */
  const flagged = flaggedFailure(text);
  if (flagged !== undefined)
    return refusalOf(flagged.replace(/^Error: /, "")) === undefined;
  if (/^\s*<tool_use_error>/.test(text)) return true;
  const answer = text.replace(/^Error: /, "");
  return (
    answer.startsWith("The vendor reported an error:") ||
    answer.startsWith("That tool could not be called") ||
    // A folder action on the person's computer that broke there, rather than being declined.
    answer.startsWith("That host operation could not be completed") ||
    drewNothing(answer)
  );
}

/**
 * Whether the runtime answered a drawing (`render_ui`) with "nothing was rendered": the Bot sent no
 * operation it could use. FOUND BY THE STOCK AG-UI SUITE on a Google ADK agent, which called
 * `render_ui` with no operations beside a question; the step read "Drew an interface" for an
 * interface nobody saw. The answer is the CopilotKit runtime's own (`generative-ui-middleware`):
 * `{"status":"error","applied":0,"calls":0,"rejected":[],"reason":"…nothing was rendered"}`.
 */
function drewNothing(answer: string): boolean {
  if (!answer.startsWith("{")) return false;
  try {
    const parsed: unknown = JSON.parse(answer);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { status?: unknown }).status === "error" &&
      (parsed as { applied?: unknown }).applied === 0
    );
  } catch {
    return false;
  }
}
