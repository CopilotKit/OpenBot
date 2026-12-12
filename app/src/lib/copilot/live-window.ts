import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import { withoutPartNote } from "@openbot/shared/read-result-part";
import { researchRoleOfToolName } from "@openbot/shared/research";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { codingLook } from "@/lib/copilot/coding-calls";
import {
  HISTORY_PAGE,
  readOlderThreadMessages,
} from "@/lib/copilot/thread-messages";
import { asText } from "@/lib/plugins/tool-result";
import { keptByThePage } from "@/lib/page-memory";

/**
 * A CONVERSATION FOLLOWED LIVE KEEPS ITS OLDER STEPS' RESULTS SHORT, AND READS ONE BACK WHEN IT IS
 * OPENED.
 *
 * A conversation followed while its Bot works kept every step it streamed on the agent, results and
 * all. The agent's whole conversation is copied at every event it applies (AG-UI's apply, and
 * CopilotKit's bridge from the gateway's agent to the screen's), again at every join, and was read
 * again by every draw of the transcript, so a turn's cost grew with the square of its length.
 *
 * Found in the nightly soak of long turns: the tab following a turn of 1,712 steps and about 30 MB of
 * tool results, carried on after thirty approvals, crashed part way through ("Data cannot be cloned,
 * out of memory", then Chromium's "Page crashed"). In a browser test of an eighth of that turn, the
 * page allocated 16 GB following it, nearly all of it copying or re-reading results nobody could see:
 * every step of a turn is folded into one line, and a step's result is drawn only once it is opened.
 *
 * So a step's result that is long, once {@link KEPT_WHOLE} newer messages have come after it, is cut
 * to its opening and, for a part of a longer answer, OpenBot's note of which part it is: everything
 * the transcript reads of a result to draw its line (whether it failed, was refused, asks the
 * person, which part of which answer). Every message stays, so the conversation is drawn exactly as
 * before, the person's ask, every step and every card in place. Opened, a cut step reads its result
 * back from the conversation's stored history (`fullResult`). A run sent from here carries only what
 * follows the last cut result, and the server puts the stored conversation back in front of it
 * (`run-parts.ts`, `runHistoryByReference`), so a Bot is always sent every result whole.
 *
 * Coding agents keep a long result's head and tail for the model in the same way (Codex, Copilot
 * CLI); here the whole result stays with the server, and the page keeps what it draws. Only where the
 * server puts a run's left-out history back. The same for every Bot: built in or connected over
 * AG-UI, this changes only what the page keeps, never what the Bot is sent.
 */

/** How many of the newest messages keep their results whole: a page, as a fresh opening reads. */
export const KEPT_WHOLE = HISTORY_PAGE;

/** A result shorter than this is kept whole whatever its age: cutting it would save little. */
export const SHORTEN_FROM = 4_000;

/** How much of a cut result's opening is kept: past what any line reads of it, and a few lines. */
export const KEPT_OPENING = 300;

/**
 * Steps whose results are never cut: what the computer and the person's folders answered, whose
 * answers feed the computer's Activity pane and its screen as they came (and see `keptWhole`).
 */
const KEPT_TOOLS = /^(computer_|browser_|desktop_|host_)/;

/** Where a cut result can be read back from: the message after it, read before. */
type CutResult = { threadId: string; agentId: string; before: string };

/** The cut results, by the id of their call. */
const cut = new Map<string, CutResult>();
/** The cut results' message ids, by thread: what a run sent from here leaves to the server. */
const cutMessages = new Map<string, Set<string>>();

/** How a cut result says it was cut, between its opening and its part note. */
export const CUT_MARK = "\n\n[…]\n\n";

/**
 * `content` cut to its opening and its part note, in the form it came in (a JSON-encoded string stays
 * one), or null when it is short enough to keep.
 */
export function shortened(content: string): string | null {
  if (content.length < SHORTEN_FROM) return null;
  const text = asText(content);
  const encoded = text !== content;
  const { text: body, part } = withoutPartNote(text);
  const note = part === undefined ? "" : text.slice(body.length);
  const short = `${body.slice(0, KEPT_OPENING)}${CUT_MARK}${note.trimStart()}`;
  if (short.length >= text.length) return null;
  return encoded ? JSON.stringify(short) : short;
}

/** The tool calls in `messages`, by id, to tell which answers are kept whole (`keptWhole`). */
function callsOf(
  messages: readonly Message[],
): Map<string, { name: string; args: string }> {
  const calls = new Map<string, { name: string; args: string }>();
  for (const message of messages)
    if (message.role === "assistant")
      for (const call of message.toolCalls ?? [])
        calls.set(call.id, {
          name: call.function.name,
          args: call.function.arguments,
        });
  return calls;
}

/**
 * Whether a call's answer is kept whole however old: the computer's and the folders' (`KEPT_TOOLS`),
 * a subtask's, a web search's or page read's, and a coding agent's look (a file read, a search, a
 * command), whose line counts what it found in the whole of it.
 */
function keptWhole(call: { name: string; args: string } | undefined): boolean {
  if (!call) return true;
  return (
    KEPT_TOOLS.test(call.name) ||
    call.name === SUBAGENT_TOOL ||
    researchRoleOfToolName(call.name) !== null ||
    codingLook(call.name, call.args) !== null
  );
}

/**
 * `messages` with the long results of all but the newest {@link KEPT_WHOLE} messages cut
 * (`shortened`), each noted where it can be read back from; null when none needs cutting.
 */
export function shortenOlderResults(
  messages: readonly Message[],
  where: { threadId: string; agentId: string },
): Message[] | null {
  const last = messages.length - KEPT_WHOLE;
  let calls: Map<string, { name: string; args: string }> | undefined;
  let changed: Message[] | null = null;
  for (let at = 0; at < last; at += 1) {
    const message = messages[at];
    const next = messages[at + 1];
    if (
      message?.role !== "tool" ||
      typeof message.content !== "string" ||
      message.content.length < SHORTEN_FROM ||
      !next
    )
      continue;
    calls ??= callsOf(messages);
    if (keptWhole(calls.get(message.toolCallId))) continue;
    const short = shortened(message.content);
    if (short === null) continue;
    changed ??= messages.slice();
    changed[at] = { ...message, content: short };
    cut.set(message.toolCallId, { ...where, before: next.id });
    let ids = cutMessages.get(where.threadId);
    if (!ids) {
      ids = new Set();
      cutMessages.set(where.threadId, ids);
    }
    ids.add(message.id);
  }
  return changed;
}

/**
 * Keep the older results of `agent`'s conversation short as events arrive (`shortenOlderResults`),
 * while `allowed` says the server puts a run's left-out history back.
 *
 * At an event, before it is applied: the SDK's apply holds its own copy of the conversation for the
 * run, and only a subscriber's answer replaces it. For every run and join of the agent, whether it
 * started here, the server carries the turn on, or a join replays the thread.
 */
export function holdLiveWindow(
  agent: Pick<AbstractAgent, "subscribe">,
  {
    allowed,
    threadId,
    agentId,
  }: { allowed: () => boolean; threadId: string; agentId: string },
): () => void {
  const subscription = agent.subscribe({
    onEvent: ({ messages }) => {
      if (messages.length <= KEPT_WHOLE || !allowed()) return;
      const short = shortenOlderResults(messages, { threadId, agentId });
      return short === null ? undefined : { messages: short };
    },
  });
  return () => subscription.unsubscribe();
}

/** Whether the result of call `toolCallId` was cut here, and can be read back (`fullResult`). */
export function wasCut(toolCallId: string): boolean {
  return cut.has(toolCallId);
}

/**
 * The whole result of call `toolCallId`, read back from the conversation's stored history: the one
 * message before the message that followed it. Null when it was not cut here, or can't be read now.
 */
export async function fullResult(toolCallId: string): Promise<string | null> {
  const where = cut.get(toolCallId);
  if (!where) return null;
  const page = await readOlderThreadMessages(
    where.threadId,
    where.agentId,
    where.before,
    { pageSize: 1 },
  );
  if (page.outcome !== "read") return null;
  const message = page.messages.find(
    (one) => one.role === "tool" && one.toolCallId === toolCallId,
  );
  return message?.role === "tool" && typeof message.content === "string"
    ? message.content
    : null;
}

/**
 * Where a run's messages can start so it carries no cut result: just after the last one, or
 * undefined when it carries none. Everything before it the server puts back from what it stored.
 */
export function afterCutResults(
  threadId: string,
  messages: readonly { id?: unknown }[],
): number | undefined {
  const ids = cutMessages.get(threadId);
  if (!ids || ids.size === 0) return undefined;
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const id = messages[at]?.id;
    if (typeof id === "string" && ids.has(id)) return at + 1;
  }
  return undefined;
}

/**
 * THE CUT RESULTS READ BACK WHOLE, for the steps the person opened, by their call's id: drawn in
 * place of what the agent holds (`toVisibleChatItems`), so an opened step reads exactly as it did.
 * Only what was opened, and at most {@link READ_BACK_KEPT}, the oldest let go first.
 */
const readBackResults = new Map<string, string>();
const READ_BACK_KEPT = 50;
const readingBack = new Set<string>();
const readBackListeners = new Set<() => void>();
let readBackVersion = 0;

/** The whole result of call `toolCallId`, when it was cut here and has been read back. */
export function readBack(toolCallId: string): string | undefined {
  return readBackResults.get(toolCallId);
}

/**
 * Read the whole result of call `toolCallId` back, when it was cut here: as its step is opened. Said
 * to whoever listens (`onReadBack`) once it is here. Nothing for a result that was never cut.
 */
export function readBackWhenCut(toolCallId: string): void {
  if (
    !cut.has(toolCallId) ||
    readBackResults.has(toolCallId) ||
    readingBack.has(toolCallId)
  )
    return;
  readingBack.add(toolCallId);
  void fullResult(toolCallId)
    .then((whole) => {
      if (whole === null) return;
      if (readBackResults.size >= READ_BACK_KEPT) {
        const oldest = readBackResults.keys().next().value;
        if (oldest !== undefined) readBackResults.delete(oldest);
      }
      readBackResults.set(toolCallId, whole);
      readBackVersion += 1;
      for (const listener of [...readBackListeners]) listener();
    })
    .finally(() => readingBack.delete(toolCallId));
}

/** Hear when a cut result has been read back (`useSyncExternalStore`). */
export function onReadBack(listener: () => void): () => void {
  readBackListeners.add(listener);
  return () => readBackListeners.delete(listener);
}

/** Changes whenever a cut result has been read back. */
export function readBackCount(): number {
  return readBackVersion;
}

/** For tests: forget every cut result, as a fresh page would. */
export function forgetCutResults(): void {
  cut.clear();
  cutMessages.clear();
  readBackResults.clear();
}
keptByThePage(forgetCutResults);
