import type { AbstractAgent } from "@copilotkit/react-core/v2";
import type { McpAppAnswer, McpAppAsk } from "@/lib/apps/mutations";
import { type WidgetCsp, withWidgetPolicy } from "./policy";

/**
 * The agent an MCP Apps widget is bound to (`bindMcpApp`), standing in front of the conversation's
 * real one.
 *
 * CopilotKit's MCP Apps session reaches the widget's server through its agent: it reads the
 * widget's page with `ɵrunMcpResourceRead` and runs its server's tools with `runAgent`, both
 * carrying `forwardedProps.__proxiedMCPRequest`, and it hands a `ui/message` to `addMessage` and a
 * follow-up run. Here:
 *
 * - **An OpenBot app's widget** (its activity names the Bot that drew it) goes to OpenBot's API
 *   (sendMcpAppRequest), which reads the page or runs the action under the Bot's grant, the action
 *   rules and the audit trail, for the signed-in person. Nothing waits for the Bot's turn to end:
 *   the request is not part of it.
 * - **An agent's own MCP Apps** (no Bot named: a stock AG-UI agent behind CopilotKit's MCP Apps
 *   middleware) go back to that agent the standard CopilotKit way, unchanged.
 *
 * Either way, every page read gets the policy its resource declared (`withWidgetPolicy`), a message
 * the widget asks for is put in the message box for the person to send (never sent for them), and
 * no follow-up turn is started.
 */

/** Where an OpenBot app's widget sends its requests: the Bot and app that drew it. */
export type McpAppTarget = {
  botId: string;
  appId: string;
  conversationId?: string;
};

type Proxied = {
  method?: unknown;
  params?: unknown;
};

type RunParameters = { forwardedProps?: Record<string, unknown> } | undefined;

type RunResult = { result: unknown; newMessages: unknown[] };

type ResourceContent = {
  uri?: unknown;
  mimeType?: unknown;
  text?: unknown;
  blob?: unknown;
  _meta?: { ui?: { csp?: WidgetCsp } } & Record<string, unknown>;
} & Record<string, unknown>;

/** The proxied MCP request a run carries, if it carries one. */
function proxiedRequest(parameters: RunParameters): Proxied | null {
  const proxied = parameters?.forwardedProps?.__proxiedMCPRequest;
  return proxied && typeof proxied === "object" ? (proxied as Proxied) : null;
}

/** The text of a `ui/message`'s content as `addMessage` is handed it. */
function messageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const { content } = message as { content?: unknown };
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text: unknown }).text ?? "")
          : "",
      )
      .filter(Boolean)
      .join("\n");
  return "";
}

/** The surfaces a widget may be drawn on: OpenBot's card, or the panel when it asks for no border. */
export type Backdrops = { card?: string; panel?: string };

/**
 * A `resources/read` answer with each HTML page under the policy its resource declared, on the
 * surface it is drawn on (`withWidgetPolicy`). A page sent as base64 is decoded first and sent on as
 * text, so the policy can be written into it.
 */
export function withPolicies(
  result: unknown,
  decode: (base64: string) => string,
  backdrops: Backdrops = {},
): unknown {
  if (!result || typeof result !== "object") return result;
  const { contents } = result as { contents?: unknown };
  if (!Array.isArray(contents)) return result;
  return {
    ...(result as Record<string, unknown>),
    contents: contents.map((entry: ResourceContent) => {
      if (!entry || typeof entry !== "object") return entry;
      const mime = typeof entry.mimeType === "string" ? entry.mimeType : "";
      const isHtml = mime === "" || mime.toLowerCase().startsWith("text/html");
      if (!isHtml) return entry;
      const ui = entry._meta?.ui as
        | { csp?: WidgetCsp; prefersBorder?: unknown }
        | undefined;
      const backdrop =
        ui?.prefersBorder === false ? backdrops.panel : backdrops.card;
      const policed = (page: string) =>
        withWidgetPolicy(page, ui?.csp, backdrop);
      if (typeof entry.text === "string")
        return { ...entry, text: policed(entry.text) };
      if (typeof entry.blob === "string") {
        const { blob, ...rest } = entry;
        return { ...rest, text: policed(decode(blob as string)) };
      }
      return entry;
    }),
  };
}

/** A refused `tools/call`, as the widget reads a tool's error: the refusal is its text. */
function refusedCall(refusal: string) {
  return { content: [{ type: "text", text: refusal }], isError: true };
}

export function mcpAppAgent({
  real,
  target,
  threadId,
  send,
  prefill,
  decode,
  backdrops = {},
}: {
  /** The conversation's own agent, when the SDK has one for it. */
  real: () => AbstractAgent | undefined;
  /** The Bot and app an OpenBot app's widget answers to. Null for an agent's own MCP Apps. */
  target: McpAppTarget | null;
  /** The conversation's thread, when the real agent can't say. */
  threadId: string | undefined;
  send: (ask: McpAppAsk) => Promise<McpAppAnswer>;
  /** Put the widget's message in the conversation's box for the person. */
  prefill: (text: string) => void;
  decode: (base64: string) => string;
  /** The surfaces the widget is drawn on, in the mode it is drawn in. */
  backdrops?: Backdrops;
}): AbstractAgent {
  const ask = async (proxied: Proxied): Promise<McpAppAnswer> => {
    if (!target)
      return { outcome: "refused", refusal: "No app to answer this." };
    const method =
      proxied.method === "resources/read" || proxied.method === "tools/call"
        ? proxied.method
        : null;
    if (!method)
      return {
        outcome: "refused",
        refusal: "OpenBot doesn't pass that request to an app.",
      };
    const params =
      proxied.params && typeof proxied.params === "object"
        ? (proxied.params as Record<string, unknown>)
        : {};
    return send({
      botId: target.botId,
      appId: target.appId,
      method,
      params,
      ...(target.conversationId
        ? { conversationId: target.conversationId }
        : {}),
    });
  };

  const readResource = async (
    parameters: RunParameters,
  ): Promise<RunResult> => {
    const proxied = proxiedRequest(parameters);
    if (target && proxied) {
      const answer = await ask(proxied);
      if (answer.outcome === "refused") throw new Error(answer.refusal);
      return {
        result: withPolicies(answer.result, decode, backdrops),
        newMessages: [],
      };
    }
    const agent = real();
    if (!agent) throw new Error("No agent available to fetch resource");
    const own = agent as AbstractAgent & {
      ɵrunMcpResourceRead?: (p: RunParameters) => Promise<RunResult>;
    };
    const answered = own.ɵrunMcpResourceRead
      ? await own.ɵrunMcpResourceRead(parameters)
      : ((await agent.runAgent(parameters as never)) as unknown as RunResult);
    return {
      ...answered,
      result: withPolicies(answered.result, decode, backdrops),
    };
  };

  const run = async (parameters: RunParameters): Promise<RunResult> => {
    const proxied = proxiedRequest(parameters);
    if (target) {
      // A widget never starts a turn of an OpenBot Bot: only its own app's requests go anywhere.
      if (!proxied) return { result: undefined, newMessages: [] };
      if (proxied.method === "resources/read") return readResource(parameters);
      const answer = await ask(proxied);
      return answer.outcome === "done"
        ? { result: answer.result, newMessages: [] }
        : { result: refusedCall(answer.refusal), newMessages: [] };
    }
    const agent = real();
    if (!agent) throw new Error("No agent available for proxying");
    // The agent's own MCP Apps request goes to it as CopilotKit sends it; nothing else runs it.
    if (!proxied) return { result: undefined, newMessages: [] };
    if (proxied.method === "resources/read") return readResource(parameters);
    return (await agent.runAgent(parameters as never)) as unknown as RunResult;
  };

  const facade = {
    get threadId() {
      return real()?.threadId ?? threadId ?? "default";
    },
    get messages() {
      return real()?.messages ?? [];
    },
    /*
     * An OpenBot app's request is the API's, not part of the Bot's turn, so it never waits for the
     * turn to end: a widget drawn while the Bot is still answering loads at once. An agent's own
     * request runs through that agent and waits for it, as CopilotKit's queue does.
     */
    get isRunning() {
      return target ? false : (real()?.isRunning ?? false);
    },
    subscribe(subscriber: unknown) {
      const agent = real();
      return agent
        ? agent.subscribe(subscriber as never)
        : { unsubscribe() {} };
    },
    addMessage(message: unknown) {
      const role =
        message && typeof message === "object"
          ? (message as { role?: unknown }).role
          : undefined;
      // Only words the person could send are theirs to send; a widget can't speak for the Bot.
      if (role !== undefined && role !== "user") return;
      const text = messageText(message);
      if (text.trim()) prefill(text);
    },
    runAgent: run,
    ɵrunMcpResourceRead: readResource,
  };
  return facade as unknown as AbstractAgent;
}

/** The follow-up host a `ui/message` would start a turn through: it starts none. */
export const NO_FOLLOW_UP = {
  runAgent: async () => ({ result: undefined, newMessages: [] }),
};
