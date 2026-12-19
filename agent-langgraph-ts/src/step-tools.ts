/**
 * The tools each step of a run is bound with.
 *
 * The caller's tools are the run's (`input.tools`): whatever it offers this run, a tool it found by
 * search on an earlier step included, is what every step of this run is sent, and nothing else. Every
 * call is handed back to the caller (run.ts), `recall_earlier_results` included: reading a cleared
 * result back is the host's, which cleared it (context-room.ts).
 *
 * run.ts takes from here what the model is bound with on each step; step-history.ts makes the
 * conversation it is sent with them.
 */
import type { Tool } from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { routeFor } from "../../shared/model-call-policy.ts";
import { cachedTools, cachesPrompt, EPHEMERAL } from "./prompt-cache.ts";
import type { RunContext } from "./run-context.ts";

/**
 * How this run turns its tools off, when its caller turned them off (`openbotToolsOff`): by the row
 * of shared/model-call-policy.json for the route the run's model is reached by. A sign-in names its
 * route (the ChatGPT or Claude plan); a call through OpenBot's gateway, its provider; else the
 * deployment's own provider, address and model.
 */
export function toolsOffFor(
  props: Record<string, unknown>,
  how: {
    via?: string;
    provider?: string;
    baseUrl?: string;
    model?: string;
  },
): RunContext["toolsOff"] {
  if (props.openbotToolsOff !== true) return undefined;
  const signIn =
    how.via === "chatgpt-plan"
      ? "chatgpt"
      : how.via === "claude-plan"
        ? "claude"
        : undefined;
  const route = routeFor(
    signIn
      ? { signIn, model: how.model }
      : how.via === "openai" || how.via === "anthropic"
        ? { provider: how.via, model: how.model }
        : {
            provider: how.provider,
            baseUrl: how.baseUrl,
            model: how.model,
          },
  );
  return { choiceNone: route.tools.off_step === "tool_choice_none" };
}

/** The step's tools as OpenAI-format function tools, which every LangChain chat model binds. */
export function boundTools(tools: readonly Tool[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: "object", properties: {} },
    },
  }));
}

/** The tools one step offers, as every request carries them beside the conversation. */
export function stepTools(run: RunContext): ReturnType<typeof boundTools> {
  return boundTools(run.tools);
}

/**
 * The run's model bound with the step's tools. On Claude, the last tool is marked for Anthropic's
 * prompt cache, and the request itself where there are no tools (prompt-cache.ts).
 */
export function boundModel(
  run: RunContext,
  offered: ReturnType<typeof boundTools>,
): BaseChatModel | ReturnType<NonNullable<BaseChatModel["bindTools"]>> {
  // A step with tools off keeps its tools, and says "none" where the route turns them off that way.
  const choice = run.toolsOff?.choiceNone ? { tool_choice: "none" } : {};
  return cachesPrompt(run.model)
    ? offered.length
      ? run.model.bindTools(cachedTools(run.tools), {
          cache_control: EPHEMERAL,
          ...choice,
        })
      : run.model.withConfig({ cache_control: EPHEMERAL })
    : offered.length && run.model.bindTools
      ? run.model.bindTools(offered, choice)
      : run.model;
}
