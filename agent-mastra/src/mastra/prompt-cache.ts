/**
 * Anthropic's prompt cache, for this Bot's Claude runs.
 *
 * Every step of a job sends the same tools, the same instructions and a conversation that only
 * grows. Anthropic reads a prompt's prefix back from its cache, at a tenth of the input price, only
 * where the request marks where the prefix ends (`cache_control`); nothing on the way adds a mark
 * (OpenBot's model gateway passes the body through as it came), so every step was billed in full.
 *
 * WHERE THE MARKS GO, as Anthropic lays them out for an agent loop
 * (https://platform.claude.com/docs/en/build-with-claude/prompt-caching), and as the AI SDK's
 * Anthropic provider takes them (`providerOptions.anthropic.cacheControl`):
 *  - The last tool. Tools lead the prefix and are the same on every step of a job.
 *  - The last of the system messages that lead the prompt: the Bot's instructions.
 *  - The conversation, by the request's own top-level `cache_control`: Anthropic marks the last block
 *    it can and moves the mark on as the conversation grows, so each step reads what the step before
 *    it wrote. Three of the four marks a request may carry.
 *
 * Five minutes, the default: the steps of a job start well inside that.
 *
 * A wrapper around the model because a step's tools only exist in the call itself: Mastra builds
 * them from the run's client tools on every call. A proxy in front of Claude that refuses the field
 * is remembered for the life of the process and asked again unmarked.
 */

const EPHEMERAL = { type: "ephemeral" } as const;

/** The addresses that refused a cache mark, kept for the life of the process. */
const refused = new Set<string>();

type Options = {
  tools?: Record<string, unknown>[];
  prompt: Record<string, unknown>[];
  providerOptions?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
};

type Model = {
  specificationVersion: string;
  provider: string;
  modelId: string;
  supportedUrls: unknown;
  doGenerate: (options: Options) => PromiseLike<unknown>;
  doStream: (options: Options) => PromiseLike<unknown>;
};

function marked<T extends Record<string, unknown>>(part: T): T {
  const options = (part.providerOptions ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  return {
    ...part,
    providerOptions: {
      ...options,
      anthropic: { ...(options.anthropic ?? {}), cacheControl: EPHEMERAL },
    },
  };
}

/** A tool Anthropic loads up front: the only kind the mark may go on. */
function upFront(tool: Record<string, unknown>): boolean {
  const options = tool.providerOptions as
    | Record<string, Record<string, unknown>>
    | undefined;
  return tool.type === "function" && options?.anthropic?.deferLoading !== true;
}

/** One call with the marks in place; nothing else changes. */
export function withCacheMarks(options: Options): Options {
  const tools = options.tools ? [...options.tools] : undefined;
  if (tools) {
    const last = tools.findLastIndex(upFront);
    const tool = tools[last];
    if (tool) tools[last] = marked(tool);
  }
  const prompt = [...options.prompt];
  const leading = prompt.findIndex((message) => message.role !== "system");
  const lastSystem = (leading < 0 ? prompt.length : leading) - 1;
  const system = prompt[lastSystem];
  // An empty block can't carry the mark: the API refuses it.
  if (
    system?.role === "system" &&
    typeof system.content === "string" &&
    system.content.trim()
  )
    prompt[lastSystem] = marked(system);
  return {
    ...marked(options),
    ...(tools ? { tools } : {}),
    prompt,
  };
}

/** A 4xx from a proxy in front of Claude naming the field. */
function refusesCacheMarks(error: unknown): boolean {
  for (
    let link = error as Record<string, unknown> | undefined, depth = 0;
    link && depth < 5;
    link = link.cause as Record<string, unknown> | undefined, depth += 1
  ) {
    const status = Number(link.statusCode ?? link.status);
    if (
      status >= 400 &&
      status < 500 &&
      /cache[_-]control/i.test(
        `${String(link.message ?? "")} ${String(link.responseBody ?? "")}`,
      )
    )
      return true;
  }
  return false;
}

/**
 * A Claude model whose every call carries the cache marks, unless `address` has refused them; a
 * refusal is remembered and the same call asked again unmarked.
 */
export function withPromptCache<M>(model: M, address: string): M {
  const inner = model as unknown as Model;
  const ask =
    (method: "doGenerate" | "doStream") =>
    async (options: Options): Promise<unknown> => {
      if (refused.has(address)) return inner[method](options);
      try {
        return await inner[method](withCacheMarks(options));
      } catch (error) {
        if (!refusesCacheMarks(error)) throw error;
        refused.add(address);
        return inner[method](options);
      }
    };
  return {
    specificationVersion: inner.specificationVersion,
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: ask("doGenerate"),
    doStream: ask("doStream"),
  } as unknown as M;
}
