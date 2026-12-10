import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import { useEffect, useRef, useState } from "react";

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
 * The notice is drawn above what the Bot said next: the first message or call that follows the event
 * in the run. The event is stored with the run's others and replayed when the conversation is opened
 * again, in order, so the same notice is drawn in the same place after a reload. A fallback the Bot
 * said nothing after (it declined on `to` as well) draws none: the turn's own notice says why.
 */
export const MODEL_FALLBACK_EVENT = "openbot.model-fallback";

/**
 * One switch, as the run said it. `category` is the provider's word for why (`cyber`, `bio`).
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

/** The family names Anthropic gives its models, as a person reads them. */
const CLAUDE_FAMILIES: Record<string, string> = {
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  fable: "Fable",
  mythos: "Mythos",
};

/**
 * A model as a person reads it. Claude's ids name the model in a fixed shape, so they are read here
 * ("claude-opus-4-8" is Claude Opus 4.8, "claude-opus-5" Claude Opus 5, a date or a provider's
 * prefix left off); any other id is shown as it is, as the app does for a model no listing names
 * (`lib/models/names.ts`).
 */
export function modelNameOf(id: string): string {
  const bare = id.split("/").at(-1) ?? id;
  const claude =
    /(?:^|[.:])claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:-v\d+(?::\d+)?)?$/.exec(
      bare,
    );
  const family = claude ? CLAUDE_FAMILIES[claude[1] ?? ""] : undefined;
  if (!claude || !family) return id;
  return `Claude ${family} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
}

/**
 * The notice's words: which model couldn't answer, and which answered instead; and, where the
 * conversation stays on it, until when (Claude Code: "the session continues on the fallback model",
 * and `/model` goes back; here the model picker does).
 */
export function modelFallbackLine(fallback: ModelFallback): string {
  const to = modelNameOf(fallback.to);
  const switched = `${modelNameOf(fallback.from)} couldn't answer this, so ${to} answered instead.`;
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
