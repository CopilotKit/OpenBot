/**
 * EVERY EARLIER THOUGHT KEPT ON A CLAUDE REQUEST, AS CLAUDE CODE KEEPS IT.
 *
 * Claude Code sends one context edit, identical on every request: `clear_thinking_20251015` with
 * keep `"all"` (369K recorded requests on this Mac, 100%; never `clear_tool_uses`). Without it,
 * Anthropic applies a default that "varies by model class": every earlier thought is kept on Opus
 * 4.5 and later, Sonnet 4.6 and later, Haiku 5.5 and later and every Fable and Mythos, but only the
 * turn in progress on Opus 4.1, Sonnet 4.5, Haiku 4.5 and earlier; "If your code runs across multiple
 * model classes, include this strategy and set keep explicitly rather than relying on the per-model
 * default", and kept thinking keeps the prompt cache (platform.claude.com/docs/en/build-with-claude/
 * context-editing, read 12 Dec 2026). So the rule says it once (`context_edits` on
 * `room_rules.claude_code`, shared/model-call-policy.json) and every engine and the model gateway
 * send it the same way, from here.
 *
 * WHERE: only on a route whose row offers Anthropic's context editing (`native_clearing` of kind
 * `anthropic_context_editing`: Anthropic's API, a Claude plan, Claude on Bedrock), under that row's
 * beta; and only on a request that thinks (`thinking` adaptive or enabled, or left out on a Claude
 * that thinks by default), as every Claude Code request does. A Claude behind another wire (an
 * OpenAI-compatible address) is sent none.
 */
import {
  type ContextEdit,
  type RoutePolicy,
  roomRuleOf,
} from "./model-call-policy";

/** The edit's type, which the API asks to be first among the edits. */
export const CLEAR_THINKING = "clear_thinking_20251015";

/**
 * Whether a Claude model thinks adaptively when a request leaves `thinking` out: every Claude of the
 * fifth generation on (Opus, Sonnet, Haiku, Fable, Mythos) and Mythos Preview, whatever a gateway or cloud puts ahead of
 * the id (`anthropic/`, `us.anthropic.`). Earlier ones run without thinking when it is left out.
 */
export function thinksByDefault(model: string | undefined): boolean {
  const id = (model ?? "").trim().toLowerCase().split(/[/:]/).at(-1) ?? "";
  if (/(?:^|\.)claude-mythos-preview/.test(id)) return true;
  const generation = /(?:^|\.)claude-[a-z]+-(\d+)/.exec(id);
  return !!generation && Number(generation[1]) >= 5;
}

/**
 * Whether a request thinks: its `thinking` anything but disabled (adaptive, enabled, Sonnet 5.5's
 * `between_tools`), or left out on a model that thinks by default ({@link thinksByDefault}). "On
 * Claude 5 and later models and Claude Mythos Preview, thinking is already on and needs no
 * configuration" (platform.claude.com/docs/en/build-with-claude/thinking, read 12 Dec 2026).
 */
export function thinks(thinking: unknown, model?: string): boolean {
  if (thinking === undefined || thinking === null)
    return thinksByDefault(model);
  if (typeof thinking !== "object" || Array.isArray(thinking)) return false;
  const type = (thinking as { type?: unknown }).type;
  return typeof type === "string" && type !== "disabled";
}

/**
 * The context edits a request on `route` carries, and the beta they go under: the route's rule's
 * `context_edits`, where the row offers Anthropic's context editing and the request thinks; else
 * undefined.
 */
export function keptThinking(
  route: Pick<RoutePolicy, "context"> | undefined,
  thinking: unknown,
  model?: string,
): { beta: string; edits: readonly ContextEdit[] } | undefined {
  if (!route || !thinks(thinking, model)) return undefined;
  const native = route.context.native_clearing;
  if (native?.kind !== "anthropic_context_editing") return undefined;
  const rule = roomRuleOf(route, model);
  if (rule.kind !== "compact") return undefined;
  const edits = rule.context_edits;
  if (!edits || edits.length === 0) return undefined;
  return { beta: native.beta, edits };
}

/**
 * A request's `context_management` with the rule's edits in it: the caller's own edits kept after
 * them (the API asks `clear_thinking_20251015` first), and a caller's own `clear_thinking` left as
 * it set it.
 */
export function withKeptThinkingEdits(
  contextManagement: unknown,
  edits: readonly ContextEdit[],
): { edits: unknown[] } & Record<string, unknown> {
  const own =
    contextManagement &&
    typeof contextManagement === "object" &&
    !Array.isArray(contextManagement)
      ? (contextManagement as Record<string, unknown>)
      : {};
  const ownEdits = Array.isArray(own.edits) ? own.edits : [];
  const hasOwn = ownEdits.some(
    (edit) =>
      !!edit &&
      typeof edit === "object" &&
      (edit as { type?: unknown }).type === CLEAR_THINKING,
  );
  return {
    ...own,
    edits: hasOwn
      ? ownEdits
      : [...edits.map((edit) => ({ ...edit })), ...ownEdits],
  };
}
