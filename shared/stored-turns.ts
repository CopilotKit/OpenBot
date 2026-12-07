/**
 * A conversation's stored messages, read in the form a run carries them.
 *
 * The history store writes some turns in its own dialect, and the browser has always translated
 * them as it read a conversation back (`app/src/lib/copilot/thread-messages.ts`). Now the server reads
 * the same history too: a run that leaves out the older part of its conversation has it put back by
 * the server (`runHistoryByReference`, `shared/run-parts.ts`), and what each Bot is sent must be what
 * the browser would have sent had it read and carried those messages itself. So the one reading lives
 * here, and both read through it.
 *
 * WHAT ARRIVES IS NOT TRUSTED. Each turn is translated, then checked by `isMessage` (AG-UI's own
 * message schema, which each side imports for itself), and a turn that still does not pass is left
 * out and counted, never handed on. The original object is kept, not a parsed copy: a parse that
 * strips keys it does not name would quietly rewrite every message that passed.
 *
 * `{id, name, args}` IS NOT A CORRUPTION. It is how the runtime persists every tool call it stores,
 * so it is translated into AG-UI's shape rather than refused: refusing it once made every turn in
 * which a Bot used a tool vanish on reload.
 */

type Json = Record<string, unknown>;

/** The turns that pass, kept in order, and how many did not. */
export function readableStoredTurns(
  stored: readonly unknown[],
  isMessage: (candidate: unknown) => boolean,
): { messages: unknown[]; unreadable: number } {
  const messages: unknown[] = [];
  let unreadable = 0;
  for (const turn of stored) {
    const candidate = withCurrentA2uiVersion(
      withNormalisedToolCalls(withoutNullAssistantContent(turn)),
    );
    if (isMessage(candidate)) messages.push(candidate);
    else unreadable += 1;
  }
  return { messages, unreadable };
}

/**
 * An assistant turn whose content is `null`, read as one that simply has no content.
 *
 * The schema makes an assistant's content optional and does not allow it to be null, so the two say
 * the same thing and only one parses. A turn that called a tool and said nothing alongside it is
 * written exactly that way.
 *
 * ASSISTANT ONLY. A user turn's content is required, and `content: null` there is not a message
 * somebody sent, so it is refused and counted rather than quietly shown.
 */
function withoutNullAssistantContent(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Json;
  if (record.role !== "assistant" || record.content !== null) return turn;
  const { content: _dropped, ...rest } = record;
  return rest;
}

/**
 * The A2UI version CopilotKit reads, and the spelling of the same version that CopilotKit 1.83 wrote.
 *
 * 1.84 spells A2UI 1.0 `"1.0"`, as Google's A2UI SDKs do, and refuses an operation that says
 * `"v1.0"` (CopilotKit #8155, which migrates nothing). Every interface a Bot drew on 1.83 is stored
 * with `"v1.0"`.
 */
const A2UI_VERSION = "1.0";
const STORED_A2UI_VERSION = "v1.0";

/**
 * A generated interface written in 1.83's spelling, in the one CopilotKit reads now. Only a surface
 * activity's operations that say `"v1.0"` change, and only their `version`. Any other turn, and a
 * surface already in `"1.0"`, is returned as it came.
 */
export function withCurrentA2uiVersion(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Json;
  if (
    record.role !== "activity" ||
    record.activityType !== "generative-ui-surface" ||
    typeof record.content !== "object" ||
    record.content === null
  )
    return turn;
  const content = record.content as Json;
  const operations = content.operations;
  if (!Array.isArray(operations) || !operations.some(isStoredA2uiVersion))
    return turn;
  return {
    ...record,
    content: {
      ...content,
      operations: operations.map((operation) =>
        isStoredA2uiVersion(operation)
          ? { ...operation, version: A2UI_VERSION }
          : operation,
      ),
    },
  };
}

function isStoredA2uiVersion(operation: unknown): operation is Json {
  return (
    typeof operation === "object" &&
    operation !== null &&
    (operation as { version?: unknown }).version === STORED_A2UI_VERSION
  );
}

/** A tool call as the history store writes one. */
type StoredToolCall = { id?: unknown; name?: unknown; args?: unknown };

/**
 * The store's dialect for a tool call, in the shape AG-UI describes.
 *
 * `{id, name, args}` becomes `{id, type: "function", function: {name, arguments}}`. Only the array is
 * rebuilt and only when every entry is in that dialect: a turn already in AG-UI's shape is returned
 * untouched, and a mixed or unrecognised array is left exactly as it came so the check still refuses
 * it rather than this quietly inventing something.
 */
function withNormalisedToolCalls(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const calls = (turn as { toolCalls?: unknown }).toolCalls;
  if (!Array.isArray(calls) || calls.length === 0) return turn;

  const isStoredDialect = (call: unknown): call is StoredToolCall =>
    typeof call === "object" &&
    call !== null &&
    "name" in call &&
    "args" in call &&
    !("function" in call);
  if (!calls.every(isStoredDialect)) return turn;

  return {
    ...(turn as Json),
    toolCalls: calls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: argumentsOf(call.args) },
    })),
  };
}

/**
 * The arguments, as a string, because that is what the protocol says they are.
 *
 * A string is already right and is left exactly as it is, down to its whitespace: it may be a
 * fragment of a stream that was never valid JSON, and re-encoding it would change what the model
 * actually said. Anything else is encoded. `undefined` becomes `"{}"`, which is what a call with no
 * arguments means.
 */
function argumentsOf(args: unknown): string {
  if (typeof args === "string") return args;
  if (args === undefined || args === null) return "{}";
  try {
    return JSON.stringify(args);
  } catch {
    // Circular, or something else that cannot be encoded: a call the reader can still parse.
    return "{}";
  }
}
