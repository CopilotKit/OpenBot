import type { ActivityMessage, Message, ToolCall } from "@ag-ui/core";
import { isMadeForTheModel } from "@openbot/shared/app-note";
import { answeredBy } from "@openbot/shared/handoff-markers";
import { pointedCallId } from "@openbot/shared/openbot-notes";
import { isProgressLine } from "@openbot/shared/progress-update";
import {
  isImportedMessageId,
  type NotInExport,
  readNotInExportLines,
} from "@openbot/shared/imported-files";
import {
  DELEGATE_TOOL,
  LINK_TOOL,
  REACT_TOOL,
  REACTIONS,
  readTaskReport,
} from "@openbot/shared/orchestration";
import { personsOwnContent } from "@openbot/shared/persons-words";
import {
  readSubagentDone,
  readSubagentLaunched,
} from "@openbot/shared/subagent";
import { leftOutOfTranscript } from "@openbot/shared/tool-steps";
import { classifyAttachment } from "@/lib/channels/attachments";
import { readBack } from "@/lib/copilot/live-window";
import { toolResultFailed, toolResultText } from "@/lib/plugins/tool-result";
import { isEmptyCanvasSurface } from "./drawn-answers";

/**
 * Transcript projection that pairs assistant tool calls with later tool-result messages.
 */

export type VisibleChatItem =
  | {
      kind: "text";
      id: string;
      role: "user" | "assistant";
      text: string;
      /**
       * When the message was written, as the history store says (`createdAt`, an ISO time). Absent
       * on a message still arriving, and on history from a store that does not say.
       */
      createdAt?: string;
    }
  | {
      kind: "tool";
      id: string;
      toolCall: ToolCall;
      /** The result, once there is one. Absent means the call is still in flight. */
      result?: string;
      /**
       * The Bot whose answer this call came with, when another Bot was asked (`answeredBy`): its
       * cards are drawn inside that Bot's block, under its words.
       */
      speaker?: string;
      /**
       * The Bot's message the call came in. Calls made side by side share one: none of them was
       * made after seeing how another went (`recoveredSteps`).
       */
      messageId?: string;
    }
  /**
   * Something a Bot is drawing rather than saying.
   *
   * Carried whole rather than projected into fields of our own, because what is inside an activity
   * belongs to whoever renders it: an interface a Bot generated arrives here as partial HTML that
   * grows on every chunk, and the renderer that paints it is the one that knows what a half-finished
   * one looks like. Reshaping it on the way past would mean this file had to understand every
   * activity type anybody registers.
   */
  | { kind: "activity"; id: string; message: ActivityMessage }
  /**
   * A line a Bot said about its work while it worked, on AG-UI's reasoning channel: a Claude model's
   * progress update ("Found the sheet; updating the Fabrikam row next."), or the reasoning a Bot
   * connected over AG-UI chose to show. Never the Bot's answer, and never drawn as its words: it is a
   * status line, folded into the turn's "Worked through" line with the steps (`foldTurnWork`).
   */
  | { kind: "progress"; id: string; text: string }
  /**
   * EVERY file a person attached to one turn, pulled out of the array form of its content.
   *
   * One item for the whole turn rather than one per file, because they are drawn as one row of
   * thumbnails and a row is a single thing to lay out, to animate and to anchor the scroller on.
   * Splitting them made three files into three stacked rows, each as wide as the transcript.
   *
   * Still separate from the text item rather than riding inside it: a screenshot pasted with no
   * caption is an array holding only attachment parts, and the text item only exists when there is
   * text to show.
   */
  | {
      kind: "attachments";
      id: string;
      attachments: readonly SentAttachment[];
    }
  /**
   * The files a Bot's message carries, as one row under its words: a picture ChatGPT drew, in a
   * conversation brought from there. Drawn with the same tiles as a person's files, on the Bot's
   * side. A kind of its own rather than `attachments`, which the scroller, the turn machinery and
   * the queue all read as the start of a person's turn.
   */
  | {
      kind: "files";
      id: string;
      attachments: readonly SentAttachment[];
    };

/** One file on a sent turn. `id` is unique across the transcript, so it is also the render key. */
export type SentAttachment = {
  id: string;
  attachmentId: string;
  url: string;
  filename?: string;
  modality: "image" | "document";
  /** The file's size when the message carries it. A picture over the inline ceiling is not drawn. */
  sizeBytes?: number;
  /** The type the server found in the bytes, when the message carries it. */
  mimeType?: string;
  /**
   * The product whose export named this file without carrying it ("Claude"), on a conversation
   * brought from elsewhere. Such a file has no address: `url` and `attachmentId` are empty, and the
   * tile says the file wasn't in the export (shared/imported-files.ts).
   */
  notInExport?: string;
};

/**
 * The SDK's own tool for drawing an interface, whose output is an activity rather than a result.
 *
 * Named here rather than imported because the SDK exports the renderer and the argument schema but
 * not the tool name; it is the string the runtime middleware matches on to emit the activity.
 */
const GENERATE_SANDBOXED_UI = "generateSandboxedUi";

/**
 * The SDK's tool for drawing native A2UI, whose output is a `generative-ui-surface` activity. Its
 * renderer draws an empty fragment ("the surface activity owns the UX"), so its row was an empty
 * child of the transcript's `gap-6` column.
 */
export const RENDER_UI_TOOL = "render_ui";

/**
 * A content part this projection is willing to read, checked rather than trusted.
 *
 * THE TYPES SAY THIS CANNOT HAPPEN AND THE TYPES ARE NOT LOAD-BEARING HERE. A stored message is
 * parsed against a schema on its way out of the database; a LIVE one is whatever the run put in
 * the array the agent hands back, and nothing between that array and this function checks it. So
 * `[null]` and `[{ type: "image" }]` are both reachable, and both used to throw a TypeError —
 * `part.type` on the hole, `part.source.type` on the sourceless part.
 *
 * A THROW HERE IS NOT ONE BAD ROW. `toVisibleChatItems` runs inside `ChatTranscript`'s render, so
 * the exception escapes into React and takes the whole channel view down with it: one malformed
 * turn anywhere in a history and the conversation is a blank screen. Skipping the part instead
 * costs that part alone, which is the same caution the malformed-content bail below already takes
 * with the message as a whole.
 */
function isReadablePart(part: unknown): part is { type: string } {
  return (
    typeof part === "object" &&
    part !== null &&
    typeof (part as { type?: unknown }).type === "string"
  );
}

/**
 * The words of a text part, when it actually carries any.
 *
 * AN EMPTY STRING IS NOT "ANY", and saying so here rather than at the join is what keeps the two
 * in step. `""` is a text part in good standing as far as the wire is concerned — a composer that
 * sends a caption part alongside a screenshot produces one whenever nothing was typed — but it has
 * no words in it, so returning it made `.join("\n")` prefix the real caption with a blank line and
 * Streamdown render a person's own message with an empty first row.
 */
function readText(part: { type: string }): string | null {
  if (part.type !== "text") return null;
  const text = (part as { text?: unknown }).text;
  return typeof text === "string" && text !== "" ? text : null;
}

/**
 * The attachment id named by a url, for a part that did not carry a usable one in its metadata.
 *
 * THE QUERY STRING AND THE FRAGMENT ARE NOT PART OF THE ID. Cutting at the last slash alone left
 * them on — `/api/attachments/<id>?v=2` became `"<id>?v=2"` — which is a wrong value sitting in a
 * field named for an id, and the field is typed `string` so nothing downstream has any reason to
 * doubt it. Only `sameAttachmentRow` compares it today, and it compares two values built the same
 * wrong way, which is exactly why this went unnoticed and why it is worth cutting properly now
 * rather than when the first reader builds a url back out of it.
 *
 * A fallback at all, rather than an empty string, because the id IS in the url for every url this
 * projection accepts: `SentAttachmentTile` refuses anything that does not start with
 * `attachmentUrl("")`, so the last segment of a servable url is the id the route will be asked for.
 */
function attachmentIdFromUrl(url: string): string {
  const [path = ""] = url.split(/[?#]/);
  return path.split("/").at(-1) ?? "";
}

/**
 * The two fields a tile reads off a part's `metadata`, checked rather than cast.
 *
 * THE LAST UNCHECKED READ IN THIS FILE, and it was unchecked for the least good reason: it does not
 * throw, so nothing ever pointed at it. `isReadablePart` and `isReadableToolCall` above were both
 * written after a TypeError took the channel view down; `metadata` fails quietly instead. `?.`
 * covers a null and a non-object yields `undefined` for both keys, so a bad value does not crash —
 * it just arrives. `metadata: { attachmentId: 42 }` put a number in `SentAttachment.attachmentId`,
 * which is DECLARED `string` and compared for identity by `sameAttachmentRow`, and a number
 * `filename` passed the truthiness spread below into `title={filename}` and an `alt` template.
 *
 * The source is the same unvalidated live-run array everything else here guards against: a stored
 * message is parsed against a schema on its way out of the database, a live one is whatever the run
 * put in the array. The types are not load-bearing here, which is this file's whole thesis.
 *
 * An EMPTY string is refused alongside a non-string, for both fields. An `attachmentId` of `""`
 * names nothing and would beat the url fallback that does; a `filename` of `""` draws a tile with a
 * blank name where "Untitled file" is the honest answer.
 */
function readAttachmentMetadata(part: { type: string }): {
  attachmentId?: string;
  filename?: string;
  sizeBytes?: number;
} {
  const raw = (part as { metadata?: unknown }).metadata;
  if (typeof raw !== "object" || raw === null) return {};
  const { attachmentId, filename, sizeBytes } = raw as {
    attachmentId?: unknown;
    filename?: unknown;
    sizeBytes?: unknown;
  };

  return {
    ...(typeof attachmentId === "string" && attachmentId
      ? { attachmentId }
      : {}),
    ...(typeof filename === "string" && filename ? { filename } : {}),
    // Narrowed like the two above: only a real size decides how a picture is drawn.
    ...(typeof sizeBytes === "number" &&
    Number.isFinite(sizeBytes) &&
    sizeBytes >= 0
      ? { sizeBytes }
      : {}),
  };
}

/**
 * The url a part points at and the type the SERVER gave the bytes behind it, or null when the part
 * does not point at a url at all.
 *
 * A `data` source is the ordinary reason for null — `copilot.ts` swaps the bytes in as the run is
 * built, so one can exist on a live turn — and a source that is missing, or carries no `value`, is
 * the malformed reason. Both answer the same question the same way: there is nothing to draw.
 *
 * `mimeType` IS READ OFF THE SOURCE AND NOT OFF `metadata` BECAUSE IT IS A REAL FIELD OF THE
 * SOURCE. `AttachmentSource` in `shared/attachments.ts` declares it optional on the url member, and
 * AG-UI's own `InputContentUrlSourceSchema` has it as `z.string().optional()` — so unlike a sibling
 * key hung off `metadata`, which that file's comment notes would be silently stripped, it survives
 * the `RunAgentInputSchema.parse` every stored message is put through on its way back through a
 * run. It is a declared field, not one invented here.
 *
 * Returned together with the url rather than through a second reader, because both come off ONE
 * value that has to be proved an object first. Two readers meant validating `source` twice and left
 * it possible for a caller to take the url from a source whose type it never checked.
 *
 * OPTIONAL, AND NARROWED THE WAY `readAttachmentMetadata` NARROWS ITS TWO. The same unvalidated
 * live-run array feeds this, so a non-string is refused — and so is `""`, which matters more than
 * it looks: `classifyAttachment("")` answers `"file"`, so an empty string taken as an answer
 * would draw a file card over a screenshot on the strength of a field that says nothing.
 */
function readUrlSource(part: { type: string }): {
  url: string;
  mimeType?: string;
} | null {
  const source = (part as { source?: unknown }).source;
  if (typeof source !== "object" || source === null) return null;
  const { type, value, mimeType } = source as {
    type?: unknown;
    value?: unknown;
    mimeType?: unknown;
  };
  /*
   * `""` IS THE "CARRIES NO `value`" CASE THIS DOC ALREADY PROMISED TO REFUSE, and `typeof` alone
   * let it through. What came out was a row rather than a skip: `attachmentIdFromUrl("")` answers
   * `""`, so `attachmentId` — a field named for an id, declared `string`, compared for identity by
   * `sameAttachmentRow` — held a value naming nothing, and `SentAttachmentTile` refuses any url
   * that does not start with `attachmentUrl("")`, so the reader was shown "This attachment is
   * unavailable." in the name of a file the server had never been asked about and had not lost.
   * That is the accusation the whole absent-file path is written to avoid, arrived at from a part
   * that simply had nothing in it.
   *
   * Narrowed the way every sibling in this file narrows: `readText`, both fields of
   * `readAttachmentMetadata`, and `mimeType` two lines below all refuse `""` as well as a
   * non-string, because an empty string is a value in good standing to `typeof` and an answer to
   * nobody.
   */
  if (type !== "url" || typeof value !== "string" || value === "") return null;
  return {
    url: value,
    ...(typeof mimeType === "string" && mimeType ? { mimeType } : {}),
  };
}

/**
 * WHAT A FILE IS DRAWN AS, DECIDED FROM THE BYTES WHEN THE BYTES HAVE BEEN READ, AND FROM THE
 * BROWSER'S GUESS ONLY WHEN THEY HAVE NOT.
 *
 * A staged attachment's `type` is a guess made before the file was uploaded and never revisited.
 * Verified against the installed SDK rather than assumed: `useAttachments.processFiles` sets
 * `type: getModalityFromMimeType(file.type)` on the placeholder, and that function maps everything
 * that is not `image/`, `audio/` or `video/` to `"document"`; when `onUpload` answers, the merge is
 * `{ ...att, source, status: "ready", thumbnail, metadata }`, which replaces the SOURCE and never
 * the `type`. So the stale guess and the server's answer sit side by side on the same object.
 *
 * THE DISAGREEMENT IS ENGINEERED, NOT EXOTIC. `composer/picked-files.ts` deliberately passes a
 * claim that names no format — `application/octet-stream`, or `""` — so that the server is the one
 * that decides, from `sniffMimeType` over the actual bytes. A PNG dragged out of an editor is
 * therefore an attachment whose `type` says `document` and whose source says `image/png`.
 *
 * IT IS NOT ONLY THE WRONG PICTURE, AND THE LOUD HALF IS THE ONE THAT MATTERS. A text file claimed
 * as an image draws an `<img>` the browser cannot decode, `onError` fires, and the tile asserts in
 * the file's own name that it is unavailable — telling somebody a file was deleted while it sits
 * there intact. That is the reason this function exists.
 *
 * The other direction used to be argued here as a cost and no longer is. `SentAttachmentTile` does
 * send a HEAD probe for a document and none for an image, and this paragraph claimed the probe
 * "costs the server the whole file out of Postgres", so that a mislabelled screenshot bought "a
 * megabyte read on every render of the transcript". The attachment route has since grown a HEAD
 * branch that selects `sizeBytes` and never the bytes, so what a mislabelled screenshot buys is one
 * cheap metadata round trip nobody needed. Still waste, not worth a sentence in this size — kept
 * only to say that the sentence it replaces is wrong, since two review rounds read it as current.
 *
 * `classifyAttachment` RATHER THAN `mimeType.startsWith("image/")`, and this is the load-bearing
 * choice. It is the same function the server gates on, so a picture
 * is drawn to the person exactly when a picture was put in front of the Bot; the two sides cannot
 * drift because they ask one question. It also settles HEIC correctly — an image by media type that
 * no `<img>` here can render, whose honest tile is the card naming the file.
 *
 * THE FALLBACK IS THE DECLARED TYPE, NOT `"document"`. `mimeType` is optional on both schemas, so a
 * part without one is well-formed rather than malformed, and today that is EVERY sent message: see
 * the note at the `modality` field in `toVisibleChatItems`. Collapsing them to file cards would
 * break every stored transcript that renders correctly now, which is a far larger population than
 * the mislabelled files this exists to fix.
 *
 * Exported because the QUEUE asks the same question of a parked message (`parkedTiles` in
 * `chat-transcript.tsx`) and a second copy of this rule is a second thing to get wrong. Those tiles
 * are meant to be the ones the turn will draw once it runs, so two rules that disagreed would show
 * as a tile changing shape at the moment of sending.
 */
export function attachmentModality(
  declaredType: string,
  mimeType?: string,
): "image" | "document" {
  if (mimeType === undefined) {
    return declaredType === "image" ? "image" : "document";
  }
  return classifyAttachment(mimeType) === "image" ? "image" : "document";
}

/**
 * A message's text with each line standing for a file its export didn't carry taken out, and those
 * files. Only on a message the import brought: the same line typed later in OpenBot is the
 * person's own words and stays as they typed it (shared/imported-files.ts).
 */
function notInExportOf(
  messageId: string,
  text: string,
): { text: string; files: NotInExport[] } {
  return isImportedMessageId(messageId)
    ? readNotInExportLines(text)
    : { text, files: [] };
}

/** The tiles for files an export named and didn't carry, after the turn's other files. */
function notInExportTiles(
  messageId: string,
  files: readonly NotInExport[],
): SentAttachment[] {
  return files.map((file, index) => ({
    id: `${messageId}:not-in-export:${index}`,
    attachmentId: "",
    url: "",
    filename: file.name,
    modality: "document",
    notInExport: file.product,
  }));
}

/**
 * A tool call with the three fields the transcript reads off it, checked rather than trusted.
 *
 * The same caution as `isReadablePart`, on the branch beside it: `toolCall.function.name` is read
 * three fields deep off whatever a live run put in the array, and the row it builds is keyed on the
 * id. Nothing between the run and here checks any of it.
 */
function isReadableToolCall(toolCall: unknown): toolCall is ToolCall {
  if (typeof toolCall !== "object" || toolCall === null) return false;
  const { id, function: called } = toolCall as {
    id?: unknown;
    function?: unknown;
  };
  if (typeof id !== "string") return false;
  if (typeof called !== "object" || called === null) return false;
  return typeof (called as { name?: unknown }).name === "string";
}

/**
 * A tool result, as it arrives, its own message, pointing back at the call it answers.
 *
 * `content` IS UNKNOWN BECAUSE IT IS. AG-UI 1.0 allows a string or a list of parts, and a connected
 * Bot sends a list for a picture it read (see `toolResultText`). Everything downstream reads
 * `VisibleChatItem.result` as a string, so it is turned into one here, once, for every reader.
 */
type ToolResultMessage = {
  role: "tool";
  toolCallId: string;
  content?: unknown;
};

/**
 * A MESSAGE THAT IS AN OBJECT AT ALL AND CARRIES AN ID, which is a lower bar than any guard above
 * and was the one nobody had checked.
 *
 * Every other guard in this file defends the INSIDE of a message — a bad part, a bad tool call, a
 * `content` that is not what it claims. This defends the message itself, and it has to, because a
 * hole in the array throws EARLIER than any of them: `isToolResult` reads `.role` in the
 * results-gathering pass that runs before the projection begins, so `[null]` cost the whole array
 * rather than the one hole in it, and every careful skip below was bypassed on the way past.
 *
 * Same stakes the rest of the file was written for, and the same answer: `toVisibleChatItems` runs
 * inside `ChatTranscript`'s render, so the TypeError escapes into React and unmounts the channel
 * view. One malformed turn anywhere in a history and the conversation is a blank screen.
 *
 * Reachable for the reason `isReadablePart` gives: a stored message is parsed against a schema on
 * its way out of the database, but a LIVE one is whatever the run put in the array the agent hands
 * back, and nothing between that array and this function checks it.
 *
 * IT DOES NOT CHECK THE ID, AND `isDrawableMessage` BELOW IS WHERE THAT LIVES. Both passes need
 * the object check; only one of them keys anything on an id.
 */
function isReadableMessage(message: unknown): message is Readonly<Message> {
  return typeof message === "object" && message !== null;
}

/**
 * A MESSAGE THIS PROJECTION CAN KEY A ROW ON, which is the check `message.id` never had.
 *
 * IT IS THE FIELD THIS FILE WAS KEYED ON HARDEST WHILE TRUSTING IT MOST. `isReadableToolCall` below
 * has checked `toolCall.id` since the day it was written, with the reason in its own comment — "the
 * row it builds is keyed on the id". `message.id` is keyed on harder and was checked nowhere: it
 * becomes `VisibleChatItem.id`, which is DECLARED `string`, and downstream that one value is the
 * React key, `MessageScrollerItem`'s `messageId`, the turn-grouping key `anchorRowIds` and `turnOf`
 * cut apart at the last colon, and the key `openingStagger` hangs a row's entrance delay off.
 *
 * IT SURVIVED BECAUSE IT DOES NOT THROW — the same reason `readAttachmentMetadata` gives for its
 * own fields having gone unchecked, and the claim there that `metadata` was "the last unchecked
 * read in this file" was simply wrong; this was. A hole gets a text row `key={undefined}`, so React
 * warns and reconciles those rows by POSITION, and `data-message-id` is omitted so the scroller
 * never registers the row and it can never be a scroll anchor. The attachments row is quieter and
 * worse: `` `${message.id}:attachments` `` stringifies the hole, so every id-less turn in a history
 * collides on the literal `"undefined:attachments"` — one render key, one registration, one delay,
 * and two people's files drawn as one row.
 *
 * SEPARATE FROM `isReadableMessage` RATHER THAN FOLDED INTO IT, and the difference is which pass
 * runs it. The results-gathering pass above reads only `role`, `toolCallId` and `content` off a
 * tool result and keys the map on the TOOL CALL's id, which `isReadableToolCall` already checks; it
 * never keys anything on `message.id`. Refusing an id-less tool result there would drop the entry
 * from `results`, and the tool line it answers would then render as still-in-flight and shimmer for
 * ever — trading a real defect for a quieter one. So the object check guards both passes and the id
 * check guards only the pass that needs it.
 *
 * SKIPPING THE MESSAGE IS THE ANSWER RATHER THAN SYNTHESISING AN ID, because an id we invented
 * would be stable only within one render: `toVisibleChatItems` runs again on every chunk of a
 * streaming answer, so a counter or a `crypto.randomUUID()` would hand React a different key for
 * the same row on every frame and remount the message — entrance animation, scroll registration and
 * all — several times a second. A row nobody can key is a row this projection cannot draw, and
 * dropping it costs that row alone, which is the caution every other guard in this file takes.
 *
 * `""` IS REFUSED ALONGSIDE A NON-STRING, for the reason `readAttachmentMetadata` refuses an empty
 * `attachmentId`: it is a string, so a bare `typeof` admits it, and it names nothing. Two turns
 * carrying it collide on `":attachments"` exactly as two holes collide on `"undefined:attachments"`.
 */
/**
 * The id OpenBot's server gives a note it sends a Bot for its next run only: "Please continue." after
 * an answer that came back empty, a turn carried on after it was cut off, work the Bot still owes.
 * The server takes them out of what it stores and sends on (`SEND_BACK_ID_PREFIX` in the backend's
 * the server, the same string); the transcript never draws one that got through, so
 * the person never reads words they didn't write as theirs.
 */
export const SEND_BACK_ID_PREFIX = "openbot-send-back:";

/**
 * Each result the server gave as a pointer to an earlier call ("[OpenBot: … is already in this
 * conversation … (call_id "…") …]", `pointedCallId`) replaced, in place, by the answer it points to,
 * following a pointer to a pointer. A pointer whose call isn't in the conversation stays as it came.
 * The backend's run guard reads a pointer as its answer the same way (`resolvePointers` in
 * already-shown.ts).
 */
function resolvePointers(results: Map<string, string | undefined>): void {
  for (const [id, text] of results) {
    let answer = text;
    const seen = new Set([id]);
    for (
      let earlier = answer === undefined ? undefined : pointedCallId(answer);
      earlier !== undefined && !seen.has(earlier) && results.has(earlier);
      earlier = answer === undefined ? undefined : pointedCallId(answer)
    ) {
      seen.add(earlier);
      answer = results.get(earlier);
    }
    if (answer !== text && answer !== undefined) results.set(id, answer);
  }
}

/** Whether a message is OpenBot's note to the Bot, not something said in the conversation. */
export function isSendBack(message: Readonly<Message>): boolean {
  const { id } = message as { id?: unknown };
  return message.role === "user" && typeof id === "string"
    ? id.startsWith(SEND_BACK_ID_PREFIX)
    : false;
}

function isDrawableMessage(message: Readonly<Message>): boolean {
  const { id } = message as { id?: unknown };
  return typeof id === "string" && id !== "";
}

function isToolResult(
  message: Readonly<Message>,
): message is Readonly<Message> & ToolResultMessage {
  return message.role === "tool" && "toolCallId" in message;
}

/**
 * The time a stored message says it was written, when it says one that reads as a date.
 *
 * Not part of AG-UI's message: the history store adds it to each message it hands back, and the
 * reader keeps the stored object whole (`readableTurns` in `lib/copilot/thread-messages.ts`), so it
 * arrives here as an extra field. Checked rather than trusted, like everything else on a turn.
 */
function writtenAt(message: Readonly<Message>): { createdAt?: string } {
  const createdAt: unknown = (message as { createdAt?: unknown }).createdAt;
  return typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt))
    ? { createdAt }
    : {};
}

export function toVisibleChatItems(
  messages: ReadonlyArray<Readonly<Message>>,
  /**
   * Which calls draw a component. Given, a component its step asked for beside another kind of call
   * is left out (`leftOutOfTranscript` in `shared/tool-steps.ts`).
   */
  isComponent?: (name: string) => boolean,
): VisibleChatItem[] {
  // Gather results first so calls render with their current completion state in the same pass.
  const results = new Map<string, string | undefined>();
  for (const message of messages) {
    // Both passes over this array are guarded, not just this one: a guard on only the first would
    // move the throw into the flatMap below rather than remove it.
    if (!isReadableMessage(message)) continue;
    /*
     * A HELPER STARTED IN THE BACKGROUND (shared/subagent.ts `SubagentLaunched`): its call was
     * answered at once, and its result comes later in a message of its own. The call is drawn as
     * still working until that message is here, and then from the result it holds, as a helper that
     * ran in place is drawn from its call's answer.
     */
    const done = readSubagentDone(message);
    if (done) {
      results.set(done.toolCallId, JSON.stringify(done.result));
      continue;
    }
    if (isToolResult(message)) {
      // A result cut short here and read back whole as its step was opened (`live-window.ts`).
      const text =
        readBack(message.toolCallId) ?? toolResultText(message.content);
      if (text !== undefined && readSubagentLaunched(text)) continue;
      results.set(message.toolCallId, text);
    }
  }
  // A read the server answered with a pointer to an earlier call is drawn from that call's answer.
  resolvePointers(results);

  const visible = messages.flatMap((message): VisibleChatItem[] => {
    /*
     * ONE MESSAGE THAT CANNOT BE DRAWN COSTS THAT MESSAGE ALONE. This runs inside `ChatTranscript`'s
     * render, outside any row's `ToolRenderBoundary`, so a throw here blanked the whole page: a list
     * where a string was expected did exactly that to every conversation that held one. Every guard
     * below is for a shape somebody has seen; this is for the next one.
     */
    try {
      return visibleItemsOf(message);
    } catch (error) {
      console.error("[transcript] a message could not be drawn", error);
      return [];
    }
  });

  return asTheBotMeantIt(visible);

  function visibleItemsOf(message: Readonly<Message>): VisibleChatItem[] {
    if (!isReadableMessage(message)) return [];
    // Every row built below is keyed on `message.id`, including the one that keys on it by string
    // interpolation. See `isDrawableMessage` for why an unkeyable row is dropped rather than given
    // an id of our own.
    if (!isDrawableMessage(message)) return [];
    // OpenBot's own note to the Bot for its next run, never the person's words (`isSendBack`).
    if (isSendBack(message)) return [];

    if (message.role === "assistant") {
      const items: VisibleChatItem[] = [];
      // Another Bot's answer: the cards it drew come with it (`answerMessageId`).
      const speaker = answeredBy(message.id);
      /*
       * `typeof`, NOT TRUTHINESS, and for the same reason the user branch below checks its own
       * content: a live turn is whatever the run produced, not whatever the type says. `[]` and
       * `{}` are both truthy, so both used to be pushed on as the `text` of a text item and handed
       * to the markdown renderer, which reads a string and throws on anything else — one flatMap
       * away from the throw the user branch was already defended against, and with the same cost:
       * the transcript renders this, so the exception unmounts the channel.
       */
      /*
       * A BOT'S MESSAGE CAN CARRY FILES, AND THEN ITS CONTENT IS PARTS. A picture ChatGPT drew, in
       * a conversation brought from there, comes as the Bot's words and the picture in one message,
       * and only a message whose content was a string used to be drawn: the picture and the words
       * with it vanished. Its words are drawn as any reply's, and its files as one row under them,
       * with the tiles a person's files get.
       */
      if (
        (typeof message.content === "string" && message.content) ||
        Array.isArray(message.content)
      ) {
        const { text, attachments } = filesAndWordsOf(
          message.id,
          message.content,
        );
        if (text)
          items.push({
            kind: "text",
            id: message.id,
            role: "assistant",
            text,
            ...writtenAt(message),
          });
        if (attachments.length > 0)
          items.push({
            kind: "files",
            id: `${message.id}:files`,
            attachments,
          });
      }
      // A `toolCalls` that is not a list is not iterable, and `for...of` reports that by throwing.
      const calls = Array.isArray(message.toolCalls)
        ? message.toolCalls.filter(isReadableToolCall)
        : [];
      for (const toolCall of calls) {
        // Read three fields deep off something nothing has validated: a hole in the array, or a
        // call with no `function`, threw before a single row could be drawn.
        if (!isReadableToolCall(toolCall)) continue;
        /*
         * A component asked for in the same step as another kind of call is not drawn: not while it
         * streams, not as an empty card, and not when the conversation is opened again. The Bot
         * draws it again from the results. See `shared/tool-steps.ts`.
         */
        if (
          isComponent &&
          leftOutOfTranscript(
            calls,
            toolCall,
            results.get(toolCall.id),
            isComponent,
          )
        )
          continue;
        /*
         * The call that draws an interface is not a row of its own; the interface is.
         *
         * Its renderer shows the waiting message and then returns nothing, so once the interface has
         * arrived this leaves an empty item behind — invisible in itself, but still a child of a
         * `gap-6` column, so every generated interface gained a stray gap under it. The activity
         * beside it already shows its own progress while it is being written.
         */
        if (toolCall.function.name === GENERATE_SANDBOXED_UI) continue;
        /*
         * The same for a native drawing (`render_ui`): the surface is the answer, and the call's
         * renderer draws nothing, so its row was an empty gap above the reply every time a Bot drew.
         * Kept only when the runtime said nothing was drawn, so that failure still has its step.
         */
        if (
          toolCall.function.name === RENDER_UI_TOOL &&
          !toolResultFailed(results.get(toolCall.id))
        )
          continue;
        items.push({
          kind: "tool",
          // One assistant message can carry multiple tool calls.
          id: toolCall.id,
          /*
           * A copy, not the agent's object: the client appends argument chunks to the call it
           * already handed over, so a row comparing the call it drew with the next one would be
           * comparing an object with itself and never see the arguments grow.
           */
          toolCall: { ...toolCall, function: { ...toolCall.function } },
          ...(results.has(toolCall.id)
            ? { result: results.get(toolCall.id) }
            : {}),
          ...(speaker ? { speaker } : {}),
          messageId: message.id,
        });
      }
      return items;
    }

    /*
     * Activities are their own messages, in order, beside the prose.
     *
     * Kept rather than dropped, which is what this projection used to do with every role it did not
     * name. A Bot that draws its own interface says nothing in `content` and calls no tool the
     * transcript can pair a result with — the whole answer is the activity. Falling through to the
     * bail below meant the turn rendered as silence.
     */
    if (message.role === "activity") {
      // A background helper's result is drawn on the call that started it, never as a row of its own.
      if (readSubagentDone(message)) return [];
      // A canvas surface with nothing in it yet (no root): no card that would open an empty canvas.
      if (isEmptyCanvasSurface(message)) return [];
      return [{ kind: "activity", id: message.id, message }];
    }

    /*
     * WHAT A BOT SAYS ABOUT ITS WORK IS A STATUS LINE, NEVER ITS ANSWER. A reasoning message with
     * words in it is drawn as a line among the turn's steps; one with none (reasoning kept only to be
     * passed back to the model, `encryptedValue`) draws nothing.
     *
     * FOUND IN DOGFOODING (16 Dec 2026): Claude Sonnet 5.5's progress update was drawn as the Bot's
     * words, and once the update's summary was a summarizing model declining to summarize ("The
     * narration you've sent is a general explanation ... I'll leave it at that rather than invent a
     * rewrite."), that sentence stood in for the Bot's answer. Claude and ChatGPT keep what is said
     * about the work in a folded "Thought" or "Thinking" area of its own, apart from the answer
     * (platform.claude.com, Thinking, "Progress updates between tool calls": "render those" as a
     * status line, read 16 Dec 2026), and so does this, for every Bot that sends reasoning. A line
     * that talks about its own input rather than the work is left out here too, by the rule every
     * engine reads (shared/progress-update.ts), so a connected Bot's, and one saved before the
     * engines kept to it, is dropped the same way.
     */
    if (message.role === "reasoning") {
      const text =
        typeof message.content === "string" ? message.content.trim() : "";
      return isProgressLine(text)
        ? [{ kind: "progress", id: message.id, text }]
        : [];
    }

    if (message.role !== "user") return [];

    // Written for the Bot's model, never said by anybody: the server keeps these out, and one an
    // older server sent, or an older conversation holds, is not drawn in the person's name.
    if (isMadeForTheModel(message)) return [];

    if (
      typeof message.content !== "string" &&
      !Array.isArray(message.content)
    ) {
      return [];
    }

    // The person's own words, never a note written onto them for the Bot (`persons-words.ts`).
    const { text, attachments } = filesAndWordsOf(
      message.id,
      personsOwnContent(message, message.content),
    );

    /*
     * ATTACHMENTS FIRST, THEN THE CAPTION, which is the order they are read in and the order every
     * chat that carries files puts them in: the picture is what the sentence is about, so a
     * question that arrives above its own screenshot asks about something the reader has not seen
     * yet. This is the reverse of the parts' order inside the message — a composer sends the text
     * part first — and deliberately so; nothing downstream depends on matching the wire order, and
     * `anchorRowIds` picks whichever of these comes first, so a turn with a picture now anchors on
     * the picture.
     */
    const items: VisibleChatItem[] = [];
    if (attachments.length > 0) {
      items.push({
        kind: "attachments",
        // `turnOf` reads the message id back off this by cutting at the last colon, which is why
        // the suffix is a word rather than something that could be mistaken for one.
        id: `${message.id}:attachments`,
        attachments,
      });
    }
    if (text)
      items.push({
        kind: "text",
        id: message.id,
        role: "user",
        text,
        ...writtenAt(message),
      });
    return items;
  }
}

/**
 * A message's words and the files it carries, read off its content: a person's turn, or a Bot's
 * message that carries files (a picture ChatGPT drew, brought from there).
 *
 * A FILE AN EXPORT NAMED AND DIDN'T CARRY IS A TILE, NOT A LINE OF THE WORDS. A conversation brought
 * from ChatGPT, Claude or Grok holds one plain line for each such file, which the Bot reads as it
 * is (shared/imported-files.ts). Drawn as words, the person read a bracketed note among them; it is
 * a file of the message, so it joins the row of files, after the files that came.
 */
function filesAndWordsOf(
  messageId: string,
  content: string | readonly unknown[],
): { text: string; attachments: SentAttachment[] } {
  if (typeof content === "string") {
    const { text, files } = notInExportOf(messageId, content);
    return { text, attachments: notInExportTiles(messageId, files) };
  }

  const { text, files: notInExport } = notInExportOf(
    messageId,
    content
      .map((part) => (isReadablePart(part) ? readText(part) : null))
      .filter((part) => part !== null)
      .join("\n"),
  );

  /*
   * One row for all of them, with the words after it (and absent rather than empty when there are
   * none). Only a `url` source ever reaches the browser this way — `copilot.ts` swaps in the `data`
   * source later, building the run — but a part is skipped rather than thrown on if one ever did
   * arrive here, and so is a part that is not a part at all: see `isReadablePart`, and the
   * whole-message caution above it that it extends.
   */
  const attachments: SentAttachment[] = [];
  content.forEach((part, index) => {
    if (!isReadablePart(part)) return;
    /*
     * THE SOURCE IS THE GATE AND `part.type` IS NOT, WHICH IS THE RULE THE SERVER ALREADY
     * APPLIES TO THE SAME PART.
     *
     * This used to require `part.type` to be `image` or `document`, and
     * `attachmentIdFor` in the server deliberately does the
     * opposite — its comment names gating on those two as "the alternative and is worse". AG-UI's
     * part union is `text | image | audio | video | document | binary`, and a client writing its
     * own message content can send any of the six naming one of our urls. The server therefore
     * RESOLVES such a part: it inlines the bytes into the run and stamps `attachedAt`, so the
     * sweeper spares the row. This file dropped it. The file went to the model, stayed on the
     * shelf for ever, and was drawn to the person who sent it nowhere at all — the one shape of
     * bug where the two sides disagreeing is invisible from either side alone.
     *
     * `readUrlSource` below is now the whole gate, and it is the same question the server asks:
     * is there a `url` source with something in it. A `text` part is unaffected, and that is not
     * luck — a well-formed one carries no `source` key, including all three the server
     * substitutes for an attachment it could not send (`unavailableNote`, `notIncludedNote` and
     * `unreadableNote` each write `{ type: "text", text }` and nothing else), so they all still
     * fall to `readText` and become the caption.
     *
     * WHAT THE PART TYPE IS STILL GOOD FOR IS THE MODALITY, AND ONLY AS A FALLBACK. It is handed
     * to `attachmentModality` below, which prefers the type the SERVER sniffed off the bytes
     * whenever the part carries one. So an `audio` part gets the file card rather than an `<img>`
     * that cannot decode — the honest tile for a kind this app has no viewer for — and a declared
     * type is never given the chance to claim a picture the bytes do not support.
     */
    const source = readUrlSource(part);
    if (source === null) return;
    const { url } = source;

    const metadata = readAttachmentMetadata(part);
    const attachmentId = metadata.attachmentId ?? attachmentIdFromUrl(url);

    attachments.push({
      // The PART's index, not the attachment's, so the id survives a caption being added or
      // removed above it and stays unique when one turn carries the same file twice. Counted
      // over the whole array, malformed parts included: skipping them in the count would
      // renumber every file after one and change the render key of a row already on screen.
      id: `${messageId}:${index}`,
      attachmentId,
      url,
      // Already narrowed to a non-empty string, or absent: see `readAttachmentMetadata`.
      ...(metadata.filename ? { filename: metadata.filename } : {}),
      ...(metadata.sizeBytes !== undefined
        ? { sizeBytes: metadata.sizeBytes }
        : {}),
      ...(source.mimeType ? { mimeType: source.mimeType } : {}),
      /*
       * `source.mimeType` WAS ABSENT HERE ON EVERY MESSAGE SENT BEFORE PICTURES COULD BE 100MB.
       *
       * A sent message's part is built by `toAttachmentPart` in `channel-chat.tsx`, which used to
       * write `source: { type: "url", value }` with no `mimeType`, so this call fell through to
       * `part.type`; it now writes the type the server found, so a newer message carries both. What changed is what `part.type` MEANS: that function now derives
       * it with this same `attachmentModality`, off the `mimeType` the server sniffed from the
       * bytes, instead of casting the browser's claim. The stored `type` is the corroborated
       * answer, so falling back to it is right rather than merely tolerable.
       *
       * The call keeps both arguments anyway. It costs nothing, it is the same rule the parked
       * tiles apply, and if a stored part ever does carry a `mimeType` — see the paragraph below,
       * which is the obvious way to fix history — this reads it without another change here.
       *
       * WHAT IS STILL WRONG IS HISTORY, AND ONLY HISTORY. A thread stored before that change kept
       * whatever the browser claimed, and no amount of client work will correct a row that is
       * already written. Putting it right means whoever serves a stored thread to the browser
       * supplying the type the attachment row already holds — a server change, written down here
       * rather than quietly half-done.
       */
      modality: attachmentModality(part.type, source.mimeType),
    });
  });

  attachments.push(...notInExportTiles(messageId, notInExport));
  return { text, attachments };
}

/** A run of nothing but the reactions a Bot may leave, as a reply's whole text. */
const REACTION_ONLY = new RegExp(
  `^(?:\\s|${REACTIONS.map((emoji) => emoji.replace(/️/g, "")).join("|")}|\\uFE0F|[\\u{1F3FB}-\\u{1F3FF}])+$`,
  "u",
);

/**
 * One turn of a Bot that holds `delegate` and `react`, drawn the way it was meant to read.
 *
 * A REACTION IS THE WHOLE ANSWER. A Bot that reacts sometimes also writes the emoji as its reply, and
 * the person saw 👍 under their message and 👍 again as a line of its own. In a turn that reacted, a
 * line that is nothing but reactions is that reaction again, and is not drawn.
 *
 * THE LINE BEFORE THE CARD. A Bot says in a line what it will do and hands the work on, and a model
 * that calls `delegate` first and writes its line after the result put the task card above "On it.".
 * A turn whose first words come after its first `delegate` call has them drawn above it. What the
 * Bot said is unchanged; only where the card sits.
 */
function asTheBotMeantIt(items: VisibleChatItem[]): VisibleChatItem[] {
  const out: VisibleChatItem[] = [];
  let turnStart = 0;
  const closeTurn = () => {
    const turn = out.splice(turnStart);
    const named = (item: VisibleChatItem, name: string) =>
      item.kind === "tool" && item.toolCall.function.name === name;
    const reacted = turn.some((item) => named(item, REACT_TOOL));
    const kept = reacted
      ? turn.filter(
          (item) =>
            !(
              item.kind === "text" &&
              item.role === "assistant" &&
              REACTION_ONLY.test(item.text)
            ),
        )
      : turn;
    /*
     * THE CARD IS THE LINK. A Bot that started a task and then looked up its thread in the same
     * turn drew the task twice, the card and a one-row link list under it. Asked for in a turn of
     * its own, the list is drawn as always.
     */
    if (kept.some((item) => named(item, DELEGATE_TOOL)))
      for (let at = kept.length - 1; at >= 0; at -= 1)
        if (named(kept[at] as VisibleChatItem, LINK_TOOL)) kept.splice(at, 1);
    const card = kept.findIndex((item) => named(item, DELEGATE_TOOL));
    const said = kept.findIndex(
      (item) => item.kind === "text" && item.role === "assistant",
    );
    if (card >= 0 && said > card) {
      const [line] = kept.splice(said, 1);
      if (line) kept.splice(card, 0, line);
    }
    /*
     * ONE LINE, THEN THE CARD. A model told that a started task ends its reply still wrote a second
     * line after the result came back ("The task is running. Its chart will be posted here."), which
     * says again what the line above and the card already say. Words after the card, up to the
     * task's own reports (which the deployment writes later, in the same turn), are not drawn.
     */
    const lastCard = kept.findLastIndex((item) => named(item, DELEGATE_TOOL));
    const firstCard = kept.findIndex((item) => named(item, DELEGATE_TOOL));
    const lineFirst = kept
      .slice(0, Math.max(firstCard, 0))
      .some((item) => item.kind === "text" && item.role === "assistant");
    if (lineFirst)
      for (let at = lastCard + 1; at < kept.length; at += 1) {
        const item = kept[at] as VisibleChatItem;
        if (item.kind === "text" && readTaskReport(item.id)) break;
        if (item.kind === "text" && item.role === "assistant") {
          kept.splice(at, 1);
          at -= 1;
        }
      }
    out.push(...kept);
  };
  for (const item of items) {
    const fromPerson =
      item.kind === "attachments" ||
      (item.kind === "text" && item.role === "user");
    if (fromPerson) {
      closeTurn();
      out.push(item);
      turnStart = out.length;
      continue;
    }
    out.push(item);
  }
  closeTurn();
  return out;
}
