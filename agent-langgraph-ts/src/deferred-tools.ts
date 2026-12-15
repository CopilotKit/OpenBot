/**
 * Tools that wait behind `search_tools`, sent to the model the way its provider loads them.
 *
 * WHY. Past its tool-search floor, a Bot's apps wait behind `search_tools`. The tools a request
 * starts with come before the instructions and the conversation in everything a provider caches, so
 * a tool list that changes after a search is a new prompt from its first byte. OpenBot never changes
 * the list it sends a step, and a Bot that declares nothing calls what a search found through
 * `call_found_tool`, from the definition in the search's answer.
 *
 * This engine declares more (`openbot.deferredTools` in its AG-UI capabilities, served at
 * `GET /capabilities`): OpenBot then sends it every waiting tool, whole, on every step, in the same
 * order, and names them in one reserved context entry, which never reaches the model. Where the run's
 * model calls go through OpenBot's model gateway, every one of those tools is sent marked
 * `defer_loading: true`, the field OpenAI's Responses API and Anthropic's Messages API both use, and
 * the gateway loads a found one the way the provider the call reaches does: Anthropic's
 * `tool_reference`, OpenAI's `additional_tools`, or `call_found_tool` where the provider has no such
 * thing. Anywhere else (a key on this engine, a plan's harness), the waiting tools are left out of
 * what the model is bound with, and the Bot calls what it finds through `call_found_tool`, exactly as
 * a Bot that declared nothing does.
 */

/** The capability this engine declares, and the one version of it it reads. */
export const DEFERRED_TOOLS_CAPABILITY = "openbot.deferredTools";
export const DEFERRED_TOOLS_VERSION = 1;
/** The reserved context entry OpenBot names a run's waiting tools in. */
export const DEFERRED_TOOLS_CONTEXT = "OpenBot deferred tools";

/**
 * That this engine turns its own tools off on a step its caller marks so (`openbotToolsOff`,
 * `toolsOffFor` in step-tools.ts): OpenBot then sends that step with the tool list the step before
 * had, so the provider's cache holds, where a Bot that declares nothing is sent it with no tools
 * (docs/agent-frameworks.md). Any Bot a person connects may declare the same.
 */
export const TOOLS_OFF_CAPABILITY = "openbot.toolsOff";
export const TOOLS_OFF_VERSION = 1;

/** What this engine declares at `GET /capabilities` (AG-UI `AgentCapabilities`). */
export function engineCapabilities(): { custom: Record<string, unknown> } {
  return {
    custom: {
      [DEFERRED_TOOLS_CAPABILITY]: { version: DEFERRED_TOOLS_VERSION },
      [TOOLS_OFF_CAPABILITY]: { version: TOOLS_OFF_VERSION },
    },
  };
}

/** The waiting tools a run's context names; none where it names none, or in a version not read here. */
export function deferredToolNames(
  context: readonly { description: string; value: string }[],
): ReadonlySet<string> {
  const entry = context.find(
    (candidate) => candidate.description === DEFERRED_TOOLS_CONTEXT,
  );
  if (!entry) return new Set();
  try {
    const parsed = JSON.parse(entry.value) as {
      version?: unknown;
      tools?: unknown;
    };
    if (
      parsed.version !== DEFERRED_TOOLS_VERSION ||
      !Array.isArray(parsed.tools)
    )
      return new Set();
    return new Set(
      parsed.tools.filter((name): name is string => typeof name === "string"),
    );
  } catch {
    return new Set();
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A tool's name in any wire's shape: Chat Completions nests it under `function`. */
function nameOf(tool: Json): unknown {
  return (
    tool.name ?? (isObject(tool.function) ? tool.function.name : undefined)
  );
}

/**
 * A request body with every waiting tool marked `defer_loading: true`, on the tool object itself
 * whatever the wire. The same string where none is there.
 */
export function markedBody(body: string, waiting: ReadonlySet<string>): string {
  if (waiting.size === 0 || !body.includes('"tools"')) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (!isObject(parsed) || !Array.isArray(parsed.tools)) return body;
  let marked = false;
  const tools = parsed.tools.map((tool) => {
    if (!isObject(tool)) return tool;
    const name = nameOf(tool);
    if (typeof name !== "string" || !waiting.has(name)) return tool;
    marked = true;
    return { ...tool, defer_loading: true };
  });
  return marked ? JSON.stringify({ ...parsed, tools }) : body;
}

/** A `fetch` that sends each model call to the gateway with the run's waiting tools marked. */
export function deferringFetch(
  next: typeof fetch,
  waiting: ReadonlySet<string>,
): typeof fetch {
  if (waiting.size === 0) return next;
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body !== "string") return next(input, init);
    const body = markedBody(init.body, waiting);
    if (body === init.body) return next(input, init);
    const headers = new Headers(init.headers);
    headers.delete("content-length");
    return next(input, { ...init, headers, body });
  }) as typeof fetch;
}
