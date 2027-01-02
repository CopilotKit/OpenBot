/**
 * The large parts of a run, sent once and then by reference.
 *
 * WHY. Every run the browser starts carries the same three large parts: the tools it offers the Bot
 * (about 40 KB for a Bot holding every component and its computer), the context (the generated
 * interface's design guide) and the generative UI catalog (about 100 KB, in
 * `forwardedProps.copilotkit.ui`). They are the same from one run to the next, yet they went with
 * every message and with every step of a turn, about 145 KB each time, and the conversation itself
 * was a few hundred bytes of that. Joining a conversation (`agent/<id>/connect`) sent them too.
 *
 * HOW. Where the server says it takes them this way (`runPartsByReference` on `deployment`), the
 * browser names each part by the SHA-256 of its JSON, and carries the part itself only until the
 * server has taken it once. The server puts every part back where it was before the run goes
 * anywhere, so what runs, and what every Bot is sent, is exactly the run the browser would have sent
 * whole: built-in Bots and Bots connected over AG-UI alike. Nothing about this reaches a Bot.
 *
 * THE FORM. `tools` is sent empty, the catalog (`inlineCatalogs`) is left out of the envelope, and
 * `context` is an object rather than a list: `{ openbotRunParts: { tools, context, catalog } }`, each
 * part `{ hash, value? }`. The object is the point: a server from before this refuses a run whose
 * context is not a list (AG-UI's own schema), so a run in this form never runs anywhere that cannot
 * put its parts back, even when the app was told otherwise by a newer server.
 *
 * A part named by a hash the server doesn't hold is refused with {@link RUN_PARTS_NEEDED}, before
 * anything runs, and the browser sends that run again whole.
 *
 * THE STATE, TOO. A run also carries the Bot's state as the last run left it, and some Bots keep
 * large things there: a stock LangGraph agent keeps the run's tools and context in it twice
 * (`ag-ui.tools`, `ag-ui.context`, `copilotkit.actions`, `copilotkit.context`), so every message
 * after a conversation's first sent about 520 KB of state back. Where the server also says
 * `runStateByReference`, the large pieces of the state ({@link stateParts}) go by hash as well:
 * `openbotRunParts.state` lists each one as `{ path, hash, value? }`, and `state` is sent with
 * `null` where each one sits. The server keeps the state every run ends on, so the browser names
 * those pieces by hash from the very next run on, and the server puts each one back where it was,
 * so the Bot is sent the state it would have been sent whole, byte for byte.
 *
 * THE HISTORY, TOO. A run carries every message of its conversation, and the browser holds only the
 * newest of a long one (the newest page of its stored messages, and the older pages the person
 * scrolled back to): reading and sending the rest is what made a long conversation slow to open and
 * every message in it a large upload. Where the server also says `runHistoryByReference`, a run
 * whose messages start part way through the conversation says so: `openbotRunParts.history` is
 * `{ before: <its first message's id> }`. The server puts every stored message before that one back
 * in front of the run's messages, read from the conversation's stored history as the browser would
 * have read it ({@link readableStoredTurns}), so every Bot is sent the whole conversation, as before.
 * A message the stored history doesn't hold is refused like a part the server doesn't hold, and the
 * browser reads the whole history and sends the run again with every message.
 *
 * OR EVERYTHING STORED. A run sent for a conversation the page doesn't hold at all (Home's message
 * into a Bot's main chat, sent as it is pressed) carries only the new message, and says the rest is
 * everything the conversation has stored: `openbotRunParts.history` is `{ latest: true }`. Where the
 * server says `runAfterStored`, it puts in front of the new message the stored messages the
 * conversation's screen would have sent (its newest page as the screen reads it, and the stored
 * messages before that, as `before` puts them back), so the Bot is sent the run that screen would
 * have sent. A run the server can't fill so, because the screen's would have differed in something
 * the server can't know, is refused like a part it doesn't hold, and nothing runs: the page then
 * opens the conversation and sends the run from there.
 */

/** The key, in `context`, that holds a run's parts sent by reference. */
export const RUN_PARTS = "openbotRunParts";

/** The problem `code` of a run that names a part the server doesn't hold. Nothing ran. */
export const RUN_PARTS_NEEDED = "RUN_PARTS_NEEDED";

/** And its problem type. */
export const RUN_PARTS_NEEDED_TYPE = "https://open.bot/errors/run-parts-needed";

/** The parts a run may send by reference. */
export type RunPartName = "tools" | "context" | "catalog";

const PART_NAMES: readonly RunPartName[] = ["tools", "context", "catalog"];

/** A part sent by reference: its hash, and the part itself while the server may not hold it. */
export type RunPartReference = { hash: string; value?: unknown };

/**
 * A large piece of a run's state sent by reference: the keys that lead to it from the top of
 * `state` (none for the whole state), its hash, and the piece itself while the server may not hold
 * it.
 */
export type StatePartReference = {
  path: string[];
  hash: string;
  value?: unknown;
};

/**
 * The older part of a run's conversation, left out: the stored messages before `before`, or
 * (`latest`) every stored message the conversation's screen would have sent before the run's own.
 */
export type HistoryReference = { before: string } | { latest: true };

export type RunPartReferences = Partial<
  Record<RunPartName, RunPartReference>
> & { state?: StatePartReference[]; history?: HistoryReference };

/**
 * How many of a conversation's newest messages its screen reads as it opens, where the server takes
 * the history by reference, and so what a screen holds when it sends: the server reads the same page
 * to fill a run sent as `{ latest: true }` exactly as that screen would have sent it.
 */
export const SCREEN_HISTORY_PAGE = 100;

/** The longest message id a history reference may name: the store's own limit on an anchor. */
export const HISTORY_ANCHOR_MAX = 256;

/** A large piece of a state: where it sits, the piece, and its JSON. */
export type StatePart = { path: string[]; value: unknown; json: string };

/**
 * The smallest piece of a state that goes by reference, in characters of JSON. Naming one costs
 * about a hundred, and every piece the server keeps is a row of its own.
 */
export const STATE_PART_MIN_CHARS = 2048;

/** How deep into the state's objects its large pieces are looked for. */
const STATE_PART_DEPTH = 4;

/** The most pieces of a state one run may name, and the longest path to one. */
const STATE_PARTS_MAX = 1024;
const STATE_PATH_MAX = 16;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const owns = (value: object, key: string) => Object.hasOwn(value, key);

const HASH = /^[0-9a-f]{64}$/;

/** The SHA-256, in hex, of a part as JSON: what names it. */
export async function runPartHash(value: unknown): Promise<string> {
  return jsonHash(JSON.stringify(value));
}

/** The SHA-256, in hex, of a part's JSON as it is written. */
export async function jsonHash(json: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(json),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Where a run's generative UI catalog sits: the envelope's A2UI 1.0 entry, whose `inlineCatalogs`
 * is the catalog. Undefined when the run carries none.
 */
function catalogHolder(forwardedProps: unknown): Json | undefined {
  if (!isObject(forwardedProps)) return undefined;
  const copilotkit = forwardedProps.copilotkit;
  if (!isObject(copilotkit) || !isObject(copilotkit.ui)) return undefined;
  const entry = copilotkit.ui["1.0"];
  return isObject(entry) ? entry : undefined;
}

/** The run's forwardedProps, copied down to the catalog's entry, with the catalog left out. */
function withoutCatalog(forwardedProps: Json): Json {
  const copilotkit = forwardedProps.copilotkit as Json;
  const ui = copilotkit.ui as Json;
  const { inlineCatalogs: _catalog, ...entry } = ui["1.0"] as Json;
  return {
    ...forwardedProps,
    copilotkit: { ...copilotkit, ui: { ...ui, "1.0": entry } },
  };
}

/** The parts of a run that can go by reference: each one only where the run has it. */
function partsOf(input: Json): Partial<Record<RunPartName, unknown>> {
  const parts: Partial<Record<RunPartName, unknown>> = {};
  if (Array.isArray(input.tools)) parts.tools = input.tools;
  if (Array.isArray(input.context)) parts.context = input.context;
  const catalog = catalogHolder(input.forwardedProps)?.inlineCatalogs;
  if (Array.isArray(catalog)) parts.catalog = catalog;
  return parts;
}

/** Whether a run is already in the by-reference form. */
export function sentByReference(input: Json): boolean {
  return isObject(input.context) && RUN_PARTS in input.context;
}

/**
 * The large pieces of a state, each with where it sits: what goes by reference.
 *
 * A value whose JSON is under {@link STATE_PART_MIN_CHARS} stays where it is. A larger object is
 * looked into, down to {@link STATE_PART_DEPTH} levels, and its large values are the pieces, as
 * long as what is left of it is small; otherwise the object is one piece. Anything else that is
 * large (a list, a long string) is one piece. So the same state always comes apart the same way,
 * wherever it is taken apart: in the browser, and in the server keeping the state a run ended on.
 *
 * An object holding a `__proto__` key is never looked into, so no path ever names one.
 */
export function stateParts(state: unknown): StatePart[] {
  return partsAt(state, [], 0) ?? [];
}

function partsAt(
  value: unknown,
  path: string[],
  depth: number,
): StatePart[] | undefined {
  const json = JSON.stringify(value);
  if (json === undefined || json.length < STATE_PART_MIN_CHARS)
    return undefined;
  if (
    isObject(value) &&
    depth < STATE_PART_DEPTH &&
    !owns(value, "__proto__")
  ) {
    const parts: StatePart[] = [];
    const rest: Json = {};
    for (const [key, child] of Object.entries(value)) {
      const inner = partsAt(child, [...path, key], depth + 1);
      if (inner) parts.push(...inner);
      rest[key] = inner ? null : child;
    }
    if (
      parts.length > 0 &&
      (JSON.stringify(rest)?.length ?? 0) < STATE_PART_MIN_CHARS
    )
      return parts;
  }
  return [{ path, value, json }];
}

/**
 * The state with `null` where each piece sat, every key where it was. Copied down to each piece,
 * so nothing the caller holds is changed.
 */
function withoutParts(state: unknown, paths: readonly string[][]): unknown {
  if (paths.some((path) => path.length === 0)) return null;
  const root: Json = { ...(state as Json) };
  for (const path of paths) {
    let node = root;
    for (const key of path.slice(0, -1)) {
      const copy: Json = { ...(node[key] as Json) };
      node[key] = copy;
      node = copy;
    }
    node[path[path.length - 1] as string] = null;
  }
  return root;
}

/** Whether one path leads to, or into, another. */
const within = (outer: string[], inner: string[]) =>
  outer.length <= inner.length && outer.every((key, at) => inner[at] === key);

/**
 * The run's state with every piece put back where it sat, or undefined when the references don't
 * fit the state that came: a path that isn't there, a place that isn't `null`, two pieces in one
 * place. Copied down to each piece.
 */
function stateWithParts(
  state: unknown,
  pieces: readonly { path: string[]; value: unknown }[],
): { state: unknown } | undefined {
  const whole = pieces.find((piece) => piece.path.length === 0);
  if (whole) return state === null ? { state: whole.value } : undefined;
  if (!isObject(state)) return undefined;
  const root: Json = { ...state };
  for (const { path, value } of pieces) {
    let node = root;
    for (const key of path.slice(0, -1)) {
      const next = node[key];
      if (!owns(node, key) || !isObject(next)) return undefined;
      const copy: Json = { ...next };
      node[key] = copy;
      node = copy;
    }
    const last = path[path.length - 1] as string;
    if (!owns(node, last) || node[last] !== null) return undefined;
    node[last] = value;
  }
  return { state: root };
}

/** The state references a run sent, when they are well formed. */
function stateReferencesOf(
  references: unknown,
): StatePartReference[] | undefined {
  if (!Array.isArray(references)) return undefined;
  if (references.length === 0 || references.length > STATE_PARTS_MAX)
    return undefined;
  const read: StatePartReference[] = [];
  for (const reference of references) {
    if (!isObject(reference)) return undefined;
    const { path, hash } = reference;
    if (typeof hash !== "string" || !HASH.test(hash)) return undefined;
    if (
      !Array.isArray(path) ||
      path.length > STATE_PATH_MAX ||
      !path.every((key) => typeof key === "string" && key !== "__proto__")
    )
      return undefined;
    read.push(reference as StatePartReference);
  }
  for (const [at, one] of read.entries())
    for (const other of read.slice(at + 1))
      if (within(one.path, other.path) || within(other.path, one.path))
        return undefined;
  return read;
}

/**
 * A run in the by-reference form, and the hashes of the parts it carries whole.
 *
 * A part whose hash `held` says the server holds goes by its hash alone; any other goes with its
 * value, for the server to keep. `whole` sends every part with its value: the run sent again after
 * the server said it holds one of them no longer.
 *
 * `stateHeld`, given only where the server takes the state by reference too, says which of the
 * state's large pieces go by hash alone besides those `held` names: the server keeps the state
 * every run ends on, so a page may name the pieces of a state the server's own runs left it with.
 * Without it the state goes as it is.
 *
 * `historyBefore`, given only where the server takes the history by reference too, says the run's
 * messages start part way through its conversation, at the message with that id: the server puts
 * the stored messages before it back. It is named whatever `whole` says, since `whole` is about the
 * parts the server holds by hash, and a run sent again with every message leaves it out.
 *
 * `historyLatest`, given only where the server says `runAfterStored`, says the run carries only its
 * new message and every stored message goes in front of it (`{ latest: true }`). Never with
 * `historyBefore`.
 */
export async function byReference(
  input: Json,
  held: (hash: string) => boolean,
  options: {
    whole?: boolean;
    stateHeld?: (hash: string) => boolean;
    historyBefore?: string;
    historyLatest?: boolean;
  } = {},
): Promise<{ body: Json; carried: string[] }> {
  const parts = partsOf(input);
  const references: RunPartReferences = {};
  const carried: string[] = [];
  for (const name of PART_NAMES) {
    if (!(name in parts)) continue;
    const value = parts[name];
    const hash = await runPartHash(value);
    if (!options.whole && held(hash)) {
      references[name] = { hash };
    } else {
      references[name] = { hash, value };
      carried.push(hash);
    }
  }
  const body: Json = { ...input };
  const stateHeld = options.stateHeld;
  const pieces = stateHeld && "state" in input ? stateParts(input.state) : [];
  if (stateHeld && pieces.length > 0) {
    const state: StatePartReference[] = [];
    for (const { path, value, json } of pieces) {
      const hash = await jsonHash(json);
      if (!options.whole && (held(hash) || stateHeld(hash))) {
        state.push({ path, hash });
      } else {
        state.push({ path, hash, value });
        carried.push(hash);
      }
    }
    references.state = state;
    body.state = withoutParts(
      input.state,
      pieces.map((piece) => piece.path),
    );
  }
  if (options.historyBefore !== undefined)
    references.history = { before: options.historyBefore };
  else if (options.historyLatest) references.history = { latest: true };
  if ("tools" in parts) body.tools = [];
  body.context = { [RUN_PARTS]: references };
  if ("catalog" in parts)
    body.forwardedProps = withoutCatalog(input.forwardedProps as Json);
  return { body, carried };
}

/** What the server makes of a run's body. */
export type FilledRun =
  /** Not in the by-reference form: run it as it came. */
  | { outcome: "as-sent" }
  /** Made whole again, with the parts it carried that are worth keeping, as JSON, by hash. */
  | { outcome: "filled"; body: Json; keep: { hash: string; json: string }[] }
  /** It names parts that `held` doesn't have. Nothing may run: it goes again whole. */
  | { outcome: "needed"; parts: (RunPartName | "state" | "history")[] };

/**
 * The stored messages of a run's conversation before the message `before`, in order and in the form
 * a run carries them ({@link readableStoredTurns}), or undefined when the stored history doesn't hold
 * that message.
 */
export type StoredHistoryBefore = (
  threadId: string,
  before: string,
) => Promise<unknown[] | undefined>;

/**
 * The stored messages that go in front of a run that carries only its new message (`{ latest: true
 * }`): every one the conversation's screen would have sent before it, in order and in the form a run
 * carries them, or undefined when the server can't say that the screen would have sent exactly this
 * run (the run is then refused, and nothing runs). Handed the run's own messages and state.
 */
export type StoredHistoryLatest = (
  threadId: string,
  run: { messages: readonly unknown[]; state: unknown },
) => Promise<unknown[] | undefined>;

/** A history reference as a run sent it, when it is well formed. */
function historyReferenceOf(reference: unknown): HistoryReference | undefined {
  if (!isObject(reference) || Object.keys(reference).length !== 1)
    return undefined;
  if (owns(reference, "latest"))
    return reference.latest === true ? { latest: true } : undefined;
  const { before } = reference;
  return typeof before === "string" &&
    before.length > 0 &&
    before.length <= HISTORY_ANCHOR_MAX
    ? { before }
    : undefined;
}

/**
 * A run in the by-reference form, made whole again: every part put back where the run had it, so
 * the result is, byte for byte once serialised, the run the browser would have sent whole.
 *
 * `held` answers a part's JSON by its hash, or undefined when it isn't held. A part carried whole is
 * used as it came, and is offered for keeping only when its hash is the hash of what came: a part
 * sent under another part's hash is never kept under it. A body this can't read as the form is
 * `as-sent`, which the runtime then refuses as it refuses any run whose context is not a list.
 *
 * `history` reads the stored messages a run's history reference left out. Without it, a run that
 * names its history is `as-sent`, and so refused, as a server from before history went by reference
 * refuses it: such a run carries only the newest of its conversation, and must never run as though
 * that were all of it. The reference names the run's own first message, which is where the stored
 * messages go back in.
 *
 * `latest` does the same for a run that says every stored message goes in front (`{ latest: true
 * }`); without it such a run is `as-sent`, and so refused.
 */
export async function fillRunParts(
  body: unknown,
  held: (hash: string) => Promise<string | undefined>,
  options: { history?: StoredHistoryBefore; latest?: StoredHistoryLatest } = {},
): Promise<FilledRun> {
  if (!isObject(body) || !sentByReference(body)) return { outcome: "as-sent" };
  const context = body.context as Json;
  const references = context[RUN_PARTS];
  if (!isObject(references) || Object.keys(context).length !== 1)
    return { outcome: "as-sent" };
  const filled: Json = { ...body, context: [] };
  const keep: { hash: string; json: string }[] = [];
  const needed: (RunPartName | "state" | "history")[] = [];
  for (const [name, reference] of Object.entries(references)) {
    if (name === "state" || name === "history") continue;
    if (!PART_NAMES.includes(name as RunPartName))
      return { outcome: "as-sent" };
    if (!isObject(reference) || typeof reference.hash !== "string")
      return { outcome: "as-sent" };
    if (!HASH.test(reference.hash)) return { outcome: "as-sent" };
    let value: unknown;
    if ("value" in reference) {
      value = reference.value;
      if ((await runPartHash(value)) === reference.hash)
        keep.push({ hash: reference.hash, json: JSON.stringify(value) });
    } else {
      const json = await held(reference.hash);
      if (json === undefined) {
        needed.push(name as RunPartName);
        continue;
      }
      value = JSON.parse(json);
    }
    if (!Array.isArray(value)) return { outcome: "as-sent" };
    if (name === "catalog") {
      const holder = catalogHolder(filled.forwardedProps);
      if (!holder || "inlineCatalogs" in holder) return { outcome: "as-sent" };
      // Copied down to the entry, so nothing the caller still holds is changed.
      filled.forwardedProps = withoutCatalog(filled.forwardedProps as Json);
      (catalogHolder(filled.forwardedProps) as Json).inlineCatalogs = value;
    } else {
      filled[name] = value;
    }
  }
  if (owns(references, "state")) {
    const stateReferences = stateReferencesOf(references.state);
    if (!stateReferences || !owns(body, "state")) return { outcome: "as-sent" };
    const pieces: { path: string[]; value: unknown }[] = [];
    let missing = false;
    for (const reference of stateReferences) {
      if (owns(reference, "value")) {
        const json = JSON.stringify(reference.value);
        if (json === undefined) return { outcome: "as-sent" };
        if ((await jsonHash(json)) === reference.hash)
          keep.push({ hash: reference.hash, json });
        pieces.push({ path: reference.path, value: reference.value });
        continue;
      }
      const json = await held(reference.hash);
      if (json === undefined) {
        missing = true;
        continue;
      }
      pieces.push({ path: reference.path, value: JSON.parse(json) });
    }
    if (missing) needed.push("state");
    else {
      const state = stateWithParts(body.state, pieces);
      if (!state) return { outcome: "as-sent" };
      filled.state = state.state;
    }
  }
  if (owns(references, "history")) {
    const reference = historyReferenceOf(references.history);
    const messages = body.messages;
    const first = Array.isArray(messages) ? messages[0] : undefined;
    const threadId = body.threadId;
    if (!reference || typeof threadId !== "string" || !Array.isArray(messages))
      return { outcome: "as-sent" };
    let read: () => Promise<unknown[] | undefined>;
    if ("latest" in reference) {
      const latest = options.latest;
      if (!latest || messages.length === 0) return { outcome: "as-sent" };
      read = () => latest(threadId, { messages, state: filled.state });
    } else {
      const history = options.history;
      if (!history || !isObject(first) || first.id !== reference.before)
        return { outcome: "as-sent" };
      read = () => history(threadId, reference.before);
    }
    // Only once nothing else is missing: a run that goes again whole is not worth reading for.
    if (needed.length === 0) {
      const older = await read();
      if (older === undefined) needed.push("history");
      else {
        // A message the run carries is never sent twice: the store can list one out of its place.
        const sent = new Set(
          (messages as unknown[]).map((message) =>
            isObject(message) ? message.id : undefined,
          ),
        );
        filled.messages = [
          ...older.filter(
            (message) => !isObject(message) || !sent.has(message.id),
          ),
          ...(messages as unknown[]),
        ];
      }
    }
  }
  if (needed.length > 0) return { outcome: "needed", parts: needed };
  return { outcome: "filled", body: filled, keep };
}
