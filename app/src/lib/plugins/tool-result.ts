import { declinedByPerson } from "@openbot/shared/approval-outcomes";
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
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Not JSON after all. Draw what the server sent, without the model's notice.
    return trimmed;
  }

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
      return `${body}\n\n\`\`\`json\n${JSON.stringify(
        Object.fromEntries(rest),
        null,
        2,
      )}\n\`\`\``;
    }
  }

  return `\`\`\`json\n${JSON.stringify(parsed, null, 2)}\n\`\`\``;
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
const CUT_OFF_ANSWER =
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
 * How a step on a person's Windows computer ended when it didn't simply happen: still waiting for the
 * computer to start, didn't happen, or nobody knows. Null for a step that happened, one with no
 * answer yet, and any other tool.
 *
 * The desktop tools (server `desktop/tools.ts`) answer a step they didn't do in three ways: JSON with
 * `ok: false` and `notPerformed` (no computer yet, or `starting` while it boots), a refusal thrown as
 * an error, which the runtime hands on with `Error: ` in front, and JSON with `outcome: "unknown"`
 * when the link closed after the step may have been delivered. Read as an answer, each of them used
 * to draw the step's done words ("Opened program") for a step that opened nothing.
 */
export type DesktopStepEnding = "starting" | "failed" | "unknown";

export function desktopStepEnding(
  name: string,
  result: unknown,
): DesktopStepEnding | null {
  if (!name.startsWith("desktop_") || result === undefined) return null;
  const answer = withoutOpenBotNotes(asText(result)).trim();
  if (answer.startsWith("Error: ")) return "failed";
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const outcome = parsed as Record<string, unknown>;
  if (outcome.ok !== false) return null;
  if (outcome.outcome === "unknown") return "unknown";
  return outcome.starting === true ? "starting" : "failed";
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
    /^Error: \S+ is not a valid tool, try one of \[/.test(text)
  );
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
  const answer = asText(result).replace(/^Error: /, "");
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
