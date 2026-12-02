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

export type RunPartReferences = Partial<Record<RunPartName, RunPartReference>>;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const HASH = /^[0-9a-f]{64}$/;

/** The SHA-256, in hex, of a part as JSON: what names it. */
export async function runPartHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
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
 * A run in the by-reference form, and the hashes of the parts it carries whole.
 *
 * A part whose hash `held` says the server holds goes by its hash alone; any other goes with its
 * value, for the server to keep. `whole` sends every part with its value: the run sent again after
 * the server said it holds one of them no longer.
 */
export async function byReference(
  input: Json,
  held: (hash: string) => boolean,
  options: { whole?: boolean } = {},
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
  | { outcome: "needed"; parts: RunPartName[] };

/**
 * A run in the by-reference form, made whole again: every part put back where the run had it, so
 * the result is, byte for byte once serialised, the run the browser would have sent whole.
 *
 * `held` answers a part's JSON by its hash, or undefined when it isn't held. A part carried whole is
 * used as it came, and is offered for keeping only when its hash is the hash of what came: a part
 * sent under another part's hash is never kept under it. A body this can't read as the form is
 * `as-sent`, which the runtime then refuses as it refuses any run whose context is not a list.
 */
export async function fillRunParts(
  body: unknown,
  held: (hash: string) => Promise<string | undefined>,
): Promise<FilledRun> {
  if (!isObject(body) || !sentByReference(body)) return { outcome: "as-sent" };
  const context = body.context as Json;
  const references = context[RUN_PARTS];
  if (!isObject(references) || Object.keys(context).length !== 1)
    return { outcome: "as-sent" };
  const filled: Json = { ...body, context: [] };
  const keep: { hash: string; json: string }[] = [];
  const needed: RunPartName[] = [];
  for (const [name, reference] of Object.entries(references)) {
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
  if (needed.length > 0) return { outcome: "needed", parts: needed };
  return { outcome: "filled", body: filled, keep };
}
