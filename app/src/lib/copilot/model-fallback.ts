import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import { modelMaker } from "@openbot/shared/model-label";
import { useEffect, useRef, useState } from "react";
import { modelNameIn } from "@/lib/models/names";
import type { ModelCatalogue } from "@/lib/models/queries";

/**
 * A turn the model declined, that the Bot answered on another model instead, said where it happened.
 *
 * FOUND ON OPENBOT CLOUD, 10 Dec 2026: Claude Opus 5.5's safety classifiers declined three turns of a
 * long conversation about ordinary work, and each one ended in a refusal the person could do nothing
 * with. Anthropic's advice is to try a declined request again on another Claude model, the one it
 * recommends for the refusal's category
 * (https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback), and Claude Code does
 * that by itself and "shows a notice in the transcript" when it switches
 * (https://code.claude.com/docs/en/model-config#automatic-model-fallback). OpenBot's server does the
 * same, for every Bot, and says so in plain AG-UI, so any Bot can (api/asyncapi.yaml, `AgUiEvent`):
 *
 * - `CUSTOM` named `openbot.model-fallback`, `{ from, to, category? }`, just before the turn is tried
 *   again on `to`.
 *
 * FOUND 11 Dec 2026: OpenAI shut down gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro, o3 and o3-pro. The
 * server moves a run on a retired model to the provider's named successor, as ChatGPT moves a retired
 * model's conversations, and says so with the same event, `category` "retired". The notice read
 * "gpt-5-nano couldn't answer this, so gpt-6-luna answered instead.": raw ids, and a refusal's words
 * for a model that is gone. It now names every provider's models as the picker does, and says why.
 *
 * The notice is drawn above what the Bot said next: the first message or call that follows the event
 * in the run. The event is stored with the run's others and replayed when the conversation is opened
 * again, in order, so the same notice is drawn in the same place after a reload. A fallback the Bot
 * said nothing after (it declined on `to` as well) draws none: the turn's own notice says why.
 */
export const MODEL_FALLBACK_EVENT = "openbot.model-fallback";

/**
 * One switch, as the run said it. `category` is the provider's word for why (`cyber`, `bio`), or
 * `retired` when the provider retired `from` and `to` is its named successor (`RETIRED_CATEGORY`).
 * `forConversation`: the conversation stays on `to` until the person picks a model, as Claude Code
 * stays on its fallback for the session; absent from a server that moved only the one turn.
 */
export type ModelFallback = {
  from: string;
  to: string;
  category?: string;
  forConversation?: boolean;
};

/** A model id as a run names it: a name a provider gives a model, nothing longer, no spaces. */
const MODEL_ID = /^[\w.:/@-]{1,120}$/;

/** What one `openbot.model-fallback` says, or null when it doesn't name both models. */
export function readModelFallback(value: unknown): ModelFallback | null {
  if (!value || typeof value !== "object") return null;
  const { from, to, category, forConversation } = value as Record<
    string,
    unknown
  >;
  if (typeof from !== "string" || !MODEL_ID.test(from)) return null;
  if (typeof to !== "string" || !MODEL_ID.test(to) || to === from) return null;
  return {
    from,
    to,
    ...(typeof category === "string" && /^[a-z0-9_]{1,40}$/.test(category)
      ? { category }
      : {}),
    ...(forConversation === true ? { forConversation: true } : {}),
  };
}

/**
 * A model as a person reads it: as the model picker names it, every provider's alike
 * (`lib/models/names.ts`, `modelNameIn`). "gpt-6.1-terra" is GPT-6.1 Terra, "claude-opus-4-8" Claude
 * Opus 4.8, and a model the provider retired, which the picker no longer offers, is named by the
 * same rule the picker's names come from (`gpt-5-mini` is GPT-5 Mini).
 */
export function modelNameOf(id: string, catalogue?: ModelCatalogue): string {
  return modelNameIn(catalogue, id);
}

/**
 * The `category` a run gives when the model it was on is one its provider retired (shut down), so
 * the conversation moved to the provider's named successor. Any other category is a refusal's.
 */
export const RETIRED_CATEGORY = "retired";

/**
 * The `category` a run gives when the model it was on was at capacity (overloaded three times in a
 * row), so the rest of the turn went on a fallback model. Claude Code says it "switched to X due to
 * high demand" and goes back to the person's model on the next message
 * (https://code.claude.com/docs/en/model-config, "Fallback model chains").
 */
export const OVERLOADED_CATEGORY = "overloaded";

/**
 * The notice's words: why the model changed, and which answered instead; and, where the
 * conversation stays on it, until when (Claude Code: "the session continues on the fallback model",
 * and `/model` goes back; here the model picker does).
 *
 * A retired model is said as retired, by whoever retired it where its id says
 * ("OpenAI retired GPT-5 Mini, so GPT-6.1 Terra answered instead."), as ChatGPT moves a retired
 * model's conversations to a named successor. A model at capacity is said as busy ("Claude Opus 5.5
 * is in high demand right now, so Claude Sonnet 5.5 answered instead."). Every other switch is a turn
 * the model declined.
 */
export function modelFallbackLine(
  fallback: ModelFallback,
  catalogue?: ModelCatalogue,
): string {
  const from = modelNameOf(fallback.from, catalogue);
  const to = modelNameOf(fallback.to, catalogue);
  const maker = modelMaker(fallback.from);
  const why =
    fallback.category === OVERLOADED_CATEGORY
      ? `${from} is in high demand right now`
      : fallback.category !== RETIRED_CATEGORY
        ? `${from} couldn't answer this`
        : maker
          ? `${maker} retired ${from}`
          : `${from} has been retired`;
  const switched = `${why}, so ${to} answered instead.`;
  return fallback.forConversation
    ? `${switched} This conversation stays on ${to} until you pick another model.`
    : switched;
}

/** A CUSTOM event's name, when it is one. */
function customName(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const { type, name } = event as { type?: unknown; name?: unknown };
  if (type !== EventType.CUSTOM) return null;
  return typeof name === "string" ? name : "";
}

/**
 * The ids what the Bot said next goes by: a message's id, a call's own id and the message it came
 * in. The transcript draws a turn's words by the message's id and its calls by either.
 */
function saidIds(event: unknown): string[] {
  if (!event || typeof event !== "object") return [];
  const { type, messageId, toolCallId, parentMessageId } = event as Record<
    string,
    unknown
  >;
  const ids =
    type === EventType.TEXT_MESSAGE_START ||
    type === EventType.TEXT_MESSAGE_CHUNK
      ? [messageId]
      : type === EventType.TOOL_CALL_START || type === EventType.TOOL_CALL_CHUNK
        ? [toolCallId, parentMessageId]
        : [];
  return ids.filter((id): id is string => typeof id === "string" && id !== "");
}

/**
 * Tells `onChange` every switch the agent's runs have said, by the ids of what the Bot said after
 * each (`saidIds`), as each one is placed. Live and replayed alike. Returns the function that stops.
 */
export function watchModelFallbacks(
  agent: Pick<AbstractAgent, "subscribe">,
  onChange: (fallbacks: ReadonlyMap<string, ModelFallback>) => void,
  /**
   * Told when a run says the conversation moved and stays moved (`forConversation`), so what reads
   * the conversation's model (the picker) reads it again.
   */
  onMoved?: (fallback: ModelFallback) => void,
): () => void {
  const placed = new Map<string, ModelFallback>();
  // Said, and nothing after it yet.
  let pending: ModelFallback | null = null;
  const subscription = agent.subscribe({
    onRunInitialized: () => {
      pending = null;
    },
    onEvent: ({ event }) => {
      if (customName(event) === MODEL_FALLBACK_EVENT) {
        pending = readModelFallback((event as { value?: unknown }).value);
        if (pending?.forConversation) onMoved?.(pending);
        return;
      }
      if (!pending) return;
      const ids = saidIds(event);
      if (ids.length === 0) return;
      for (const id of ids) placed.set(id, pending);
      pending = null;
      onChange(new Map(placed));
    },
    // A run that ends before the Bot said anything more leaves nothing to put the notice above.
    onRunFinalized: () => {
      pending = null;
    },
    onRunFailed: () => {
      pending = null;
    },
  });
  return () => subscription.unsubscribe();
}

const NONE: ReadonlyMap<string, ModelFallback> = new Map();

/** Every switch this agent's runs have said, by the ids of what came after (`watchModelFallbacks`). */
export function useModelFallbacks(
  agent: Pick<AbstractAgent, "subscribe">,
  /** See `watchModelFallbacks`. */
  onMoved?: (fallback: ModelFallback) => void,
): ReadonlyMap<string, ModelFallback> {
  const [fallbacks, setFallbacks] = useState(NONE);
  const moved = useRef(onMoved);
  moved.current = onMoved;
  useEffect(() => {
    setFallbacks(NONE);
    return watchModelFallbacks(agent, setFallbacks, (fallback) =>
      moved.current?.(fallback),
    );
  }, [agent]);
  return fallbacks;
}
