import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";

/**
 * A tool call's arguments made to fit the shape its renderer declared, before the renderer reads
 * them.
 *
 * WHAT A CARD IS GIVEN IS WHATEVER THE MODEL WROTE. CopilotKit hands a renderer the call's
 * arguments as parsed, and never checks them against the schema the renderer registered with, so
 * a card that declares `parts` as a list is handed whatever arrived under that name. Models do not
 * always send what the schema says: a list or an object JSON-encoded into a string is a well-known
 * habit of Claude models in particular, a number arrives as a string, an optional field arrives as
 * `null`. On 13 December 2026 a Bot on OpenBot Cloud asked a question with its `parts` written as a
 * string, and the question card's `parts.map` threw ("e.parts.map is not a function"). The card's
 * boundary caught it and drew the call's plain line, but the question was not drawn as one.
 *
 * WHAT THE LEADERS DO. Claude Code refuses a call whose input does not fit the tool's schema and
 * says which parameter is wrong; the AI SDK checks every call against its schema and marks the ones
 * that do not fit; the common fix MCP servers ship for the string-encoded list is to decode it.
 * This is the drawing side of the same thing: each value is checked against the kind the schema
 * says (a list, an object, a string, one of the named values), a value encoded as a JSON string is
 * decoded when that gives the right kind, and a value that still does not fit is left out, as a
 * field the model left out. The card then draws what it was given, and its own fallbacks for a
 * missing field do the rest. The server still answers the call on its own terms, so a call it
 * refused is drawn as refused.
 *
 * ONLY THE KIND IS CHECKED, NOT THE RULES. A string under its minimum length, a list missing a
 * field each entry needs: those are what a call still streaming looks like, and the cards draw
 * them as they arrive. What throws is a value of the wrong kind (`.map` on a string, `.join` on an
 * object), and only that is changed. The card's boundary stays behind this for anything else.
 *
 * EVERY CARD, EVERY BOT. This runs where the transcript draws every call (`ToolCallBody`), against
 * whichever renderer is registered for the call's name, so it covers every `useRenderTool`,
 * `useFrontendTool` and `useHumanInTheLoop` card, and the call is the same whichever Bot made it,
 * built-in or connected over AG-UI, live or read back after a reload.
 */

/** A value that does not fit and is left out. */
const MISFIT: unique symbol = Symbol("misfit");
type Fitted = unknown | typeof MISFIT;

/** Zod 4's description of a schema: what kind it is and what it holds. */
type Definition = {
  type?: string;
  innerType?: unknown;
  in?: unknown;
  getter?: () => unknown;
  shape?: Record<string, unknown>;
  element?: unknown;
  items?: unknown[];
  rest?: unknown;
  valueType?: unknown;
  options?: unknown[];
  values?: unknown[];
  entries?: Record<string, unknown>;
};

function definitionOf(schema: unknown): Definition | undefined {
  if (typeof schema !== "object" || schema === null) return undefined;
  const internal = (schema as { _zod?: { def?: Definition } })._zod?.def;
  return internal ?? (schema as { def?: Definition }).def;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string that holds JSON, decoded; `MISFIT` when it does not. */
function decoded(value: string): Fitted {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return MISFIT;
  }
}

/** Kinds a value written as a JSON string can be decoded into. */
const DECODABLE = new Set([
  "array",
  "object",
  "record",
  "tuple",
  "number",
  "boolean",
  "null",
]);

/** How many schemas deep a fit goes: a lazy, recursive schema stops here and keeps what it has. */
const DEPTH = 32;

/**
 * `value` as `schema` would take it, or `MISFIT`. `null` and `undefined` only fit a schema that
 * allows them, so a field sent as `null` where the schema only lets it be left out is left out.
 */
function fit(schema: unknown, value: unknown, depth = 0): Fitted {
  const def = definitionOf(schema);
  if (!def?.type || depth > DEPTH) return value;
  const next = depth + 1;
  switch (def.type) {
    case "optional":
      return value === undefined ? value : fit(def.innerType, value, next);
    case "nullable":
      return value === null ? value : fit(def.innerType, value, next);
    case "default":
    case "prefault":
    case "catch":
      return value === undefined ? value : fit(def.innerType, value, next);
    case "readonly":
    case "nonoptional":
      return fit(def.innerType, value, next);
    case "pipe":
      return fit(def.in, value, next);
    case "lazy":
      return def.getter ? fit(def.getter(), value, next) : value;
    case "union":
      return fitUnion(def.options ?? [], value, next);
    default:
      break;
  }
  const kind = def.type;
  const direct = fitKind(def, value, next);
  if (direct !== MISFIT) return direct;
  if (typeof value === "string" && DECODABLE.has(kind)) {
    const parsed = decoded(value);
    if (parsed !== MISFIT && typeof parsed !== "string")
      return fitKind(def, parsed, next);
  }
  return MISFIT;
}

/** `value` against one schema kind, without decoding. */
function fitKind(def: Definition, value: unknown, depth: number): Fitted {
  switch (def.type) {
    case "string":
    case "template_literal":
      if (typeof value === "string") return value;
      // A number or a yes/no where words were expected draws as those words.
      return typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : MISFIT;
    case "number":
      return typeof value === "number" ? value : MISFIT;
    case "boolean":
      return typeof value === "boolean" ? value : MISFIT;
    case "null":
      return value === null ? value : MISFIT;
    case "literal":
      return (def.values ?? []).includes(value) ? value : MISFIT;
    case "enum":
      return Object.values(def.entries ?? {}).includes(value) ? value : MISFIT;
    case "array":
      return Array.isArray(value) ? fitList(def.element, value, depth) : MISFIT;
    case "tuple":
      return Array.isArray(value)
        ? value.flatMap((item, index) => {
            const each = fit(def.items?.[index] ?? def.rest, item, depth);
            return each === MISFIT ? [] : [each];
          })
        : MISFIT;
    case "object":
      return isRecord(value)
        ? fitObject(def.shape ?? {}, value, depth)
        : MISFIT;
    case "record":
      return isRecord(value)
        ? fitObject(
            Object.fromEntries(
              Object.keys(value).map((key) => [key, def.valueType]),
            ),
            value,
            depth,
          )
        : MISFIT;
    default:
      // Anything the schema leaves open (`unknown`, `any`, a custom check) is taken as it came.
      return value;
  }
}

function fitList(element: unknown, list: unknown[], depth: number): unknown[] {
  const kept: unknown[] = [];
  for (const item of list) {
    const each = fit(element, item, depth);
    if (each !== MISFIT) kept.push(each);
  }
  return kept;
}

/** Every declared field fitted, a misfit left out, and anything undeclared passed through. */
function fitObject(
  shape: Record<string, unknown>,
  value: Record<string, unknown>,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!(key in shape)) {
      out[key] = field;
      continue;
    }
    const each = fit(shape[key], field, depth);
    if (each !== MISFIT && each !== undefined) out[key] = each;
  }
  return out;
}

/** The option that keeps the most of `value`, or `MISFIT` when none takes it at all. */
function fitUnion(options: unknown[], value: unknown, depth: number): Fitted {
  let best: Fitted = MISFIT;
  let bestLoss = Number.POSITIVE_INFINITY;
  for (const option of options) {
    const each = fit(option, value, depth);
    if (each === MISFIT) continue;
    const loss = lost(value, each);
    if (loss === 0) return each;
    if (loss < bestLoss) {
      best = each;
      bestLoss = loss;
    }
  }
  return best;
}

/** How many values fitting left out of `before`: 0 when everything was kept. */
function lost(before: unknown, after: unknown): number {
  if (Array.isArray(before))
    return Array.isArray(after)
      ? before.length - after.length
      : before.length + 1;
  if (isRecord(before))
    return isRecord(after)
      ? Object.keys(before).filter((key) => !(key in after)).length
      : Object.keys(before).length + 1;
  return 0;
}

/**
 * A call's arguments, as JSON text, fitted to `schema`. The same text when nothing needed to
 * change, so a card memoised on its arguments is not drawn again, and when the text is not whole
 * JSON yet (a call still streaming): the card's boundary already waits out a half-arrived value.
 */
export function fittedArguments(schema: unknown, args: string): string {
  if (!definitionOf(schema)) return args;
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return args;
  }
  const fitted = fit(schema, parsed);
  const result = fitted === MISFIT || !isRecord(fitted) ? {} : fitted;
  const text = JSON.stringify(result);
  return text === JSON.stringify(parsed) ? args : text;
}

const NO_RENDERERS: readonly { name: string; args?: unknown }[] = [];

/**
 * `args` fitted to the schema of the renderer registered for `name`, read from CopilotKit's own
 * registry (as `useDrawnTool` reads it, from the context so it is safe without a provider). A call
 * with no renderer, or one registered without a schema (`*`), keeps its arguments as they came.
 */
export function useFittedArguments(name: string, args: string): string {
  const copilotkit = useContext(CopilotKitContext)?.copilotkit;
  const subscribe = useCallback(
    (onChange: () => void) =>
      copilotkit
        ? copilotkit.subscribe({ onRenderToolCallsChanged: onChange })
            .unsubscribe
        : () => {},
    [copilotkit],
  );
  const renderers = useSyncExternalStore(
    subscribe,
    () =>
      (copilotkit?.renderToolCalls as
        | readonly { name: string; args?: unknown }[]
        | undefined) ?? NO_RENDERERS,
  );
  const schema = renderers.find(
    (renderer) => renderer.name === name && renderer.args !== undefined,
  )?.args;
  return useMemo(() => fittedArguments(schema, args), [schema, args]);
}
