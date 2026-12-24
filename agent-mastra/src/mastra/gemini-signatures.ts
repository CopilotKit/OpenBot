/**
 * Google's placeholder on a tool call that goes back to Gemini without its thought signature. The
 * same rule as `shared/gemini_signatures.py`, which the Python engines use.
 *
 * Gemini 3 and later give the first function call of each model step a thought signature, and
 * refuse a request whose current turn holds a step whose first call comes back without it: 400,
 * "Function call is missing a thought_signature in functionCall parts"
 * (https://ai.google.dev/gemini-api/docs/thought-signatures). On Google's OpenAI-compatible
 * endpoint it is the call's `extra_content.google.thought_signature`. OpenBot runs a Bot's tool
 * between two runs and hands the call back without it, and `@ai-sdk/openai` neither reads it nor
 * writes it, so this Bot's run that brought a tool's result to a Gemini 3 model was refused.
 *
 * Google documents a value for a call whose signature is not available,
 * `skip_thought_signature_validator`. `signingFetch` wraps the fetch this Bot's model client is
 * given and puts it on the first call of each assistant step that has none, in a request that is a
 * POST to Chat Completions, on Google's own host or OpenBot's model gateway, for a Gemini model that
 * checks signatures (Gemini 3 on). A signature already there is kept, and every other request is
 * sent exactly as it was built.
 */

export const GEMINI_SKIP_SIGNATURE = "skip_thought_signature_validator";

const GOOGLE_HOST = "generativelanguage.googleapis.com";
const GATEWAY_PATH = "/api/model-provider/";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a model name is a Gemini model that checks thought signatures: Gemini 3 on. */
export function checksSignatures(model: unknown): boolean {
  if (typeof model !== "string") return false;
  const name = model.trim().split("/").at(-1) ?? "";
  return /^gemini-/i.test(name) && !/^gemini-[12][.-]/i.test(name);
}

/** Each assistant step's first call given the placeholder where it has no signature. */
function signSteps(messages: unknown): boolean {
  let changed = false;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isObject(message) || message.role !== "assistant") continue;
    const [first] = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (!isObject(first)) continue;
    const extra = isObject(first.extra_content) ? first.extra_content : {};
    const google = isObject(extra.google) ? extra.google : {};
    if (google.thought_signature) continue;
    first.extra_content = {
      ...extra,
      google: { ...google, thought_signature: GEMINI_SKIP_SIGNATURE },
    };
    changed = true;
  }
  return changed;
}

/** A Chat Completions body for Gemini with its unsigned steps signed, or undefined to send as is. */
export function signedBody(url: string, body: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (!parsed.pathname.endsWith("/chat/completions")) return undefined;
  if (
    parsed.hostname.toLowerCase() !== GOOGLE_HOST &&
    !parsed.pathname.includes(GATEWAY_PATH)
  )
    return undefined;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isObject(json) || !checksSignatures(json.model)) return undefined;
  return signSteps(json.messages) ? JSON.stringify(json) : undefined;
}

/** `inner` (the global fetch by default), with each Gemini request's unsigned steps signed. */
export function signingFetch(inner?: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const send = inner ?? globalThis.fetch;
    const url = input instanceof Request ? input.url : String(input);
    const signed =
      typeof init?.body === "string" &&
      (init.method ?? "GET").toUpperCase() === "POST"
        ? signedBody(url, init.body)
        : undefined;
    return send(input, signed === undefined ? init : { ...init, body: signed });
  }) as typeof fetch;
}
