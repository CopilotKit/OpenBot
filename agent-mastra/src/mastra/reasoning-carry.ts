/**
 * The model's reasoning, carried with each step to every later step and turn, for this Mastra Bot.
 *
 * WHY. Every step of a job is a run of its own: the run ends at the step's calls, OpenBot runs them
 * and sends the whole thread back, and the next step is built from that thread. Without the step's
 * reasoning beside it, every later step planned again from nothing: measured live on 11 Dec 2026 on
 * OpenBot's TypeScript engine, GPT-6.1 Sol's later steps 320 -> 26 output tokens, 6.5 s -> 1.2 s
 * with it carried; Claude Opus 5.5's 151 -> 53 tokens, 2.9 s -> 1.0 s.
 *
 * WHO DOES WHAT, open source first:
 *  - The AI SDK streams each step's reasoning with what the provider needs back: Claude's thinking
 *    signature or redacted data, an OpenAI reasoning item's id and encrypted content
 *    (`providerMetadata`), and sends a reasoning part given those back natively (a thinking block;
 *    a reasoning item before its call).
 *  - Mastra passes both through: its stream's reasoning chunks carry the metadata, and a reasoning
 *    part a run brings keeps it as provider options.
 *  - `@ag-ui/mastra`, the bridge OpenBot dials this Bot through, turns them into AG-UI's own form, a
 *    reasoning message with a REASONING_ENCRYPTED_VALUE (https://docs.ag-ui.com/spec/draft/events/reasoning),
 *    and reads it back into the reasoning part on the next run. A value it did not issue is never
 *    handed to Mastra, and the AI SDK skips another provider's part (Anthropic's on an OpenAI call).
 *
 * WHAT THIS MODULE ADDS is the request each route needs for the chain above to hold, as the
 * provider table says (shared/model-call-policy.json, `reasoning`):
 *  - OpenAI's Responses API, where the route carries an encrypted item: stateless, `store: false`,
 *    with `include: ["reasoning.encrypted_content"]`, as Codex runs
 *    (https://openai.com/index/unrolling-the-codex-agent-loop/). Left stored, the AI SDK sends a
 *    reasoning item back by id alone, which works only while OpenAI still holds it, and never behind
 *    a gateway or under zero data retention.
 *  - Claude, where the route binds each thinking block to the history before it (Opus 5.5, Sonnet
 *    5.5, Haiku 5.5, Fable and Mythos 5.1 and 5.2): asked to drop a block whose prefix changed
 *    rather than refuse the request (`thinking.block_binding`, beta
 *    `thinking-binding-controls-2026-08-01`,
 *    https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks). A
 *    proxy that refuses the control is remembered for the life of the process and asked as before.
 */
import {
  familyOf,
  type RoutePolicy,
  routeFor,
  routePolicy,
} from "../../../shared/model-call-policy";

type ProviderOptions = Record<string, Record<string, unknown>>;

type Options = {
  providerOptions?: ProviderOptions;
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

/**
 * The provider-table route a model is called on: behind OpenBot's gateway, the provider's own row
 * (the gateway sends the call on to that provider's API); with a key, the row for the address it
 * dials, or the provider's own where it names none. A Claude client speaks Anthropic's Messages API
 * wherever it is pointed, so a proxy in front of Claude is Anthropic's row.
 */
export function routeAt(
  provider: "openai" | "anthropic",
  model: string,
  baseUrl: string | undefined,
  viaGateway: boolean,
): RoutePolicy {
  const route = routeFor({
    provider,
    model,
    ...(baseUrl && !viaGateway ? { baseUrl } : {}),
  });
  if (
    provider === "anthropic" &&
    route.wire !== "anthropic.messages" &&
    route.wire !== "bedrock.invoke_anthropic"
  )
    return routePolicy("anthropic-api");
  return route;
}

/**
 * A model whose every call has `extra` merged into its provider options, key by key. `extra` is
 * worked out from the call's own options, so what it gives for a key is the call's value with this
 * module's added (an `include` list joined, a `thinking` kept and bound), and it wins.
 */
function withOptions<M>(
  model: M,
  extra: (options: Options) => ProviderOptions,
): M {
  const inner = model as unknown as Model;
  const merged = (options: Options): Options => {
    const add = extra(options);
    const providerOptions: ProviderOptions = {
      ...(options.providerOptions ?? {}),
    };
    for (const [provider, values] of Object.entries(add))
      providerOptions[provider] = {
        ...(providerOptions[provider] ?? {}),
        ...values,
      };
    return { ...options, providerOptions };
  };
  return {
    specificationVersion: inner.specificationVersion,
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: (options: Options) => inner.doGenerate(merged(options)),
    doStream: (options: Options) => inner.doStream(merged(options)),
  } as unknown as M;
}

/**
 * The field this Bot adds to an OpenAI reasoning item's provider metadata: the model that wrote it.
 * The AI SDK's own metadata (`itemId`, `reasoningEncryptedContent`) names none, and
 * `@ag-ui/mastra` carries every key of it unchanged, so the item comes back on the next run with
 * the model beside it.
 */
export const WRITTEN_BY = "openbotModel";

type Part = { type?: string; providerMetadata?: ProviderOptions };

/** A reasoning part of the answer, its OpenAI metadata stamped with the model that wrote it. */
function stamped<P>(part: P, modelId: string): P {
  const { type, providerMetadata } = part as Part;
  const openai = providerMetadata?.openai;
  if (!type?.startsWith("reasoning") || !openai) return part;
  return {
    ...part,
    providerMetadata: {
      ...providerMetadata,
      openai: { ...openai, [WRITTEN_BY]: modelId },
    },
  };
}

/**
 * Who made a model (`gpt`, `grok`, `claude`, `gemini`), by the provider table's families; the
 * model's own name where the table names none.
 */
function makerOf(model: string): string {
  const bare = model.trim().toLowerCase();
  return familyOf(bare) ?? bare.split(/[:/]/).at(-1) ?? bare;
}

/**
 * The prompt without any reasoning part another maker's model wrote. Within one maker the items go
 * back and the provider leaves out what the model can't read: "When you switch model families, the
 * API omits incompatible reasoning from the model's context"
 * (https://developers.openai.com/api/docs/guides/reasoning). Across makers they never go (AG-UI: a
 * value goes only to the producer that issued it), so a Grok item on an OpenAI-shaped wire never
 * reaches GPT. A part with no stamp (written before this Bot stamped them) is left as it is.
 */
function ownReasoningOnly(prompt: unknown, modelId: string): unknown {
  if (!Array.isArray(prompt)) return prompt;
  return prompt.map((message: { role?: string; content?: unknown }) => {
    if (message?.role !== "assistant" || !Array.isArray(message.content))
      return message;
    const content = (
      message.content as { type?: string; providerOptions?: ProviderOptions }[]
    ).filter((part) => {
      if (part?.type !== "reasoning") return true;
      const writer = part.providerOptions?.openai?.[WRITTEN_BY];
      return typeof writer !== "string" || makerOf(writer) === makerOf(modelId);
    });
    return content.length === message.content.length
      ? message
      : { ...message, content };
  });
}

/**
 * An OpenAI Responses model asked statelessly with its reasoning handed back, where the route
 * carries it as an encrypted item: each answer's reasoning stamped with the model that wrote it,
 * and only its maker's sent back. Otherwise the model as it is.
 */
export function withStatelessReasoning<M>(model: M, route: RoutePolicy): M {
  if (route.reasoning.carry !== "encrypted_item") return model;
  const include =
    route.reasoning.include ??
    (route.reasoning.field === "encrypted_content"
      ? ["reasoning.encrypted_content"]
      : []);
  const inner = withOptions(model, (options) => {
    const asked = options.providerOptions?.openai?.include;
    return {
      openai: {
        ...(route.reasoning.store === false ? { store: false } : {}),
        include: [
          ...new Set([...(Array.isArray(asked) ? asked : []), ...include]),
        ],
      },
    };
  }) as unknown as Model;
  const modelId = inner.modelId;
  const own = (options: Options): Options => ({
    ...options,
    prompt: ownReasoningOnly(options.prompt, modelId),
  });
  return {
    specificationVersion: inner.specificationVersion,
    provider: inner.provider,
    modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: async (options: Options) => {
      const result = (await inner.doGenerate(own(options))) as {
        content?: unknown[];
      };
      return Array.isArray(result?.content)
        ? {
            ...result,
            content: result.content.map((part) => stamped(part, modelId)),
          }
        : result;
    },
    doStream: async (options: Options) => {
      const result = (await inner.doStream(own(options))) as {
        stream?: ReadableStream<unknown>;
      };
      if (!result?.stream) return result;
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream<unknown, unknown>({
            transform(part, controller) {
              controller.enqueue(stamped(part, modelId));
            },
          }),
        ),
      };
    },
  } as unknown as M;
}

/** The beta that adds `thinking.block_binding`; the AI SDK sends it with the field. */
export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

/**
 * The Claude models with preserved thinking, as Anthropic lists them: Fable 5.1 and 5.2, Mythos 5.1
 * and 5.2, Opus 5.5 and 5.6, Sonnet 5.5 and 5.6, and Haiku 5.5. Matched by id after a `provider:`
 * or `anthropic/` prefix, in a gateway's dotted spelling, with a date or version after it, but never
 * a later minor version. The same rule as the TypeScript engine's `thinking-binding.ts`.
 */
const PRESERVES_THINKING =
  /(?:^|[^a-z0-9])claude-(?:fable-5-[12]|mythos-5-[12]|opus-5-[56]|sonnet-5-[56]|haiku-5-5)(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])/;

/** Whether this Claude model checks each thinking block sent back against what came before it. */
export function preservesThinking(model: string): boolean {
  return PRESERVES_THINKING.test(
    model
      .trim()
      .toLowerCase()
      .replace(/(\d)\.(\d)/g, "$1-$2"),
  );
}

/** The addresses that refused the binding control, kept for the life of the process. */
const bindingRefused = new Set<string>();

/** A 4xx from a proxy in front of Claude naming the beta or the field. */
export function refusesThinkingBinding(error: unknown): boolean {
  for (
    let link = error as Record<string, unknown> | undefined, depth = 0;
    link && depth < 5;
    link = link.cause as Record<string, unknown> | undefined, depth += 1
  ) {
    const status = Number(link.statusCode ?? link.status);
    if (
      status >= 400 &&
      status < 500 &&
      /thinking-binding-controls|block_binding|prefix_mismatch_behavior/i.test(
        `${String(link.message ?? "")} ${String(link.responseBody ?? "")}`,
      )
    )
      return true;
  }
  return false;
}

/**
 * A Claude model asked to drop a thinking block whose prefix changed rather than refuse the request,
 * where the route binds thinking to the history before it and the model preserves thinking. Its
 * thinking stays adaptive, as Claude 5 and later think when nothing is said; a run that turns
 * thinking off takes no control (Anthropic refuses it there). Unless `address` has refused the
 * control: then asked as before, and every later call at it too.
 */
export function withThinkingBinding<M>(
  model: M,
  route: RoutePolicy,
  address: string,
): M {
  const inner = model as unknown as Model;
  if (
    !route.reasoning.history_before_must_be_unchanged ||
    !preservesThinking(inner.modelId)
  )
    return model;
  const bound = withOptions(model, (options) => {
    const thinking = options.providerOptions?.anthropic?.thinking as
      | { type?: string }
      | undefined;
    if (thinking && thinking.type !== "adaptive") return {};
    return {
      anthropic: {
        thinking: {
          type: "adaptive",
          ...(thinking ?? {}),
          blockBinding: { prefixMismatchBehavior: "drop_block" },
        },
      },
    };
  }) as unknown as Model;
  const ask =
    (method: "doGenerate" | "doStream") =>
    async (options: Options): Promise<unknown> => {
      if (bindingRefused.has(address)) return inner[method](options);
      try {
        return await bound[method](options);
      } catch (error) {
        if (!refusesThinkingBinding(error)) throw error;
        bindingRefused.add(address);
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
