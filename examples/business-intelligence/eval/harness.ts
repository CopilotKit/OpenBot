/**
 * Plays OpenBot's server for one Bot, over plain AG-UI, against any AG-UI endpoint.
 *
 * Each run is built the way OpenBot builds it (docs/agent-frameworks.md, "What your agent is sent"):
 * the Bot's role as the system message `standing-role:<bot id>`, what it may use as
 * `granted-tools:<bot id>`, then the conversation; the data app's tools and the browser's in
 * `tools`; the browser's context and generative UI envelope (captured from OpenBot's own provider,
 * capture.ts). The run then goes through CopilotKit's own `GenerativeUIMiddleware`, as it does in front
 * of every Bot: it adds `render_ui` and the generative UI guide, checks every operation against the
 * catalog, and answers each `render_ui` call. The envelope is taken off before the run leaves, as
 * OpenBot does, so the endpoint gets the tool and the guide and not the 100 KB catalog a second time.
 *
 * When the agent ends a run on a tool call, the harness runs it (a data tool against the data app over
 * MCP), and sends the next run with the result, until the agent ends a run in words alone.
 *
 * What is the harness's own and not captured: the wording of the granted-tools message and of a data
 * app's error, written plainly here (see README).
 */
import { randomUUID } from "node:crypto";
import type {
  BaseEvent,
  Message,
  RunAgentInput,
  Tool,
  ToolCall,
} from "@ag-ui/core";
import type { Observable } from "rxjs";
import {
  promptSection,
  ROLE_SCOPE_GUIDANCE,
  todayGuidance,
} from "../../../shared/bot-prompt";
import type { BrowserRun } from "./capture";
import { fromRuntime, REPO } from "./from-app";
import { type McpClient, type McpTool, resultText } from "./mcp";

type AgUiClient = typeof import("@ag-ui/client");
type Runtime = {
  GenerativeUIMiddleware: new () => {
    run(input: RunAgentInput, next: unknown): Observable<BaseEvent>;
  };
};

const { HttpAgent } = await fromRuntime<AgUiClient>("@ag-ui/client");
const { GenerativeUIMiddleware } = (await import(
  Bun.resolveSync("@copilotkit/runtime/v2", REPO)
)) as Runtime;

export const RENDER_UI = "render_ui";

/** A data app the Bot was given, as OpenBot offers it: each tool as `<app key>__<tool>`. */
export type DataApp = {
  /** The app's key, which its tools are named under. */
  key: string;
  /** Its name, as the person gave it. */
  name: string;
  client: McpClient;
  /** Its tools, as `tools/list` gave them. Listed once, when the Bot was given the app. */
  tools: McpTool[];
};

export type BotUnderTest = {
  id: string;
  name: string;
  instructions: string;
  /** The moment the run is sent at, which the Bot is told as today's date and time. */
  now: Date;
  timeZone: string;
};

export type Endpoint = { url: string; headers?: Record<string, string> };

/** One surface as the conversation holds it: every operation the runtime accepted, in order. */
export type Surface = {
  surfaceId: string;
  target: string;
  operations: Record<string, unknown>[];
  rejected: { index: number; reason: string }[];
};

export type ToolCallRecord = {
  id: string;
  name: string;
  args: unknown;
  /** What the agent was answered. */
  result: string;
  /** The data app's structured result, when it gave one. */
  structured?: unknown;
  isError?: boolean;
};

export type TurnRecord = {
  user: string;
  runs: number;
  calls: ToolCallRecord[];
  /** The words the agent ended the turn with. */
  reply: string;
  /** The surfaces this turn created or changed, by id, as they stand after it. */
  touched: string[];
  /** Surfaces this turn created (an accepted createSurface). */
  created: string[];
  /** The surfaces it touched, as they stood when it ended. */
  surfaces: Surface[];
  error?: string;
};

export type Conversation = {
  threadId: string;
  messages: Message[];
  surfaces: Map<string, Surface>;
  turns: TurnRecord[];
};

export function newConversation(): Conversation {
  return {
    threadId: randomUUID(),
    messages: [],
    surfaces: new Map(),
    turns: [],
  };
}

/** The data app's tools as a run offers them. */
export function appTools(app: DataApp): Tool[] {
  return app.tools.map((tool) => {
    const { $schema: _dialect, ...parameters } = (tool.inputSchema ?? {
      type: "object",
      properties: {},
    }) as Record<string, unknown>;
    return {
      name: `${app.key}__${tool.name}`,
      description: tool.description ?? "",
      parameters,
    };
  });
}

/** The Bot's role, as the first system message of every run. */
export function standingRole(bot: BotUnderTest): Message {
  return {
    id: `standing-role:${bot.id}`,
    role: "system",
    content: [
      ...promptSection("identity", `You are ${bot.name}, a Bot in OpenBot.`),
      ...promptSection(
        "role",
        [bot.instructions, ROLE_SCOPE_GUIDANCE].join("\n\n"),
      ),
      ...promptSection("date", todayGuidance(bot.now, bot.timeZone)),
    ].join("\n\n"),
  };
}

/** What the Bot may use, as the second system message: the apps it was given, and their tools. */
export function grantedTools(bot: BotUnderTest, apps: DataApp[]): Message {
  const lines = apps.map((app) => {
    const tools = app.tools
      .map(
        (tool) =>
          `${app.key}__${tool.name}${tool.annotations?.readOnlyHint ? " (reads only)" : ""}`,
      )
      .join(", ");
    return `- ${app.name}: ${tools}`;
  });
  return {
    id: `granted-tools:${bot.id}`,
    role: "system",
    content: [
      "You can reach these apps, each through its own tools:",
      ...lines,
    ].join("\n"),
  };
}

/** The browser's envelope, with the surfaces this conversation holds, as the browser describes them. */
function forwardedProps(
  browser: BrowserRun,
  conversation: Conversation,
): Record<string, unknown> {
  const props = structuredClone(browser.forwardedProps ?? {}) as {
    copilotkit?: {
      ui?: { metadata?: { extensions?: Record<string, unknown> } };
    };
  };
  const extensions = props.copilotkit?.ui?.metadata?.extensions;
  if (extensions) {
    extensions.copilotkit_surfaces = Object.fromEntries(
      [...conversation.surfaces.values()].map((surface) => [
        surface.surfaceId,
        { target: surface.target },
      ]),
    );
  }
  return props as Record<string, unknown>;
}

/** OpenBot's transport: the endpoint, without the browser's generative UI envelope. */
function transport(endpoint: Endpoint) {
  class Transport extends HttpAgent {
    run(input: RunAgentInput) {
      const props = input.forwardedProps as
        | { copilotkit?: Record<string, unknown> }
        | undefined;
      if (!props?.copilotkit || !("ui" in props.copilotkit))
        return super.run(input);
      const { ui: _envelope, ...copilotkit } = props.copilotkit;
      const { copilotkit: _namespace, ...rest } = props;
      return super.run({
        ...input,
        forwardedProps:
          Object.keys(copilotkit).length > 0 ? { ...rest, copilotkit } : rest,
      });
    }
  }
  return new Transport({ url: endpoint.url, headers: endpoint.headers ?? {} });
}

function collect(events: Observable<BaseEvent>): Promise<BaseEvent[]> {
  return new Promise((resolve, reject) => {
    const seen: BaseEvent[] = [];
    events.subscribe({
      next: (event) => seen.push(event),
      error: (error) =>
        reject(
          Object.assign(new Error(String(error?.message ?? error)), { seen }),
        ),
      complete: () => resolve(seen),
    });
  });
}

type Event = BaseEvent & Record<string, unknown>;

/** The surfaces' changes in one run's events, applied to the conversation's surfaces. */
function applySurfaceEvents(
  events: Event[],
  conversation: Conversation,
  touched: Set<string>,
  created: Set<string>,
): void {
  for (const event of events) {
    if (event.type !== "ACTIVITY_SNAPSHOT" && event.type !== "ACTIVITY_DELTA")
      continue;
    if (event.activityType !== "generative-ui-surface") continue;
    if (event.type === "ACTIVITY_SNAPSHOT") {
      const content = event.content as Surface & { surfaceId: string };
      conversation.surfaces.set(content.surfaceId, {
        surfaceId: content.surfaceId,
        target: content.target,
        operations: [...(content.operations ?? [])],
        rejected: [...(content.rejected ?? [])],
      });
      touched.add(content.surfaceId);
      created.add(content.surfaceId);
      continue;
    }
    // `genui:<surface id>` (`generativeUISurfaceMessageId` in @copilotkit/shared).
    const surfaceId = String(event.messageId ?? "").replace(/^genui:/, "");
    const surface = conversation.surfaces.get(surfaceId);
    if (!surface) continue;
    touched.add(surface.surfaceId);
    for (const op of (event.patch ?? []) as {
      op: string;
      path: string;
      value: unknown;
    }[]) {
      if (op.path === "/operations/-")
        surface.operations.push(op.value as Record<string, unknown>);
      else if (op.path === "/rejected/-")
        surface.rejected.push(op.value as Surface["rejected"][number]);
      else if (op.path === "/rejected" && Array.isArray(op.value))
        surface.rejected = [...(op.value as Surface["rejected"])];
    }
  }
}

export type TurnOptions = {
  endpoint: Endpoint;
  bot: BotUnderTest;
  browser: BrowserRun;
  apps: DataApp[];
  /** Runs one turn may take before the harness gives up on it. */
  maxRuns?: number;
  /** Called with each run's input, for a record of exactly what was sent. */
  onRun?: (input: RunAgentInput, events: BaseEvent[]) => void;
};

/** Answers a data tool's call: the app's result, or what went wrong reaching it, worded plainly. */
async function callDataTool(
  apps: DataApp[],
  name: string,
  args: unknown,
): Promise<Omit<ToolCallRecord, "id" | "name" | "args">> {
  const app = apps.find((candidate) => name.startsWith(`${candidate.key}__`));
  if (!app) return { result: `There is no tool named ${name}.`, isError: true };
  const tool = name.slice(app.key.length + 2);
  try {
    const answer = await app.client.callTool(tool, args);
    const text = resultText(answer);
    return answer.isError
      ? {
          result: `${app.name} answered with an error: ${text}`,
          isError: true,
        }
      : { result: text, structured: answer.structuredContent };
  } catch (error) {
    return {
      result: `${app.name} could not be reached: ${(error as Error).message}`,
      isError: true,
    };
  }
}

/** One turn: the person's message, then runs until the agent ends one in words alone. */
export async function runTurn(
  conversation: Conversation,
  user: string,
  options: TurnOptions,
): Promise<TurnRecord> {
  const record: TurnRecord = {
    user,
    runs: 0,
    calls: [],
    reply: "",
    touched: [],
    created: [],
    surfaces: [],
  };
  const touched = new Set<string>();
  const created = new Set<string>();
  conversation.messages.push({ id: randomUUID(), role: "user", content: user });
  const tools = [
    ...options.apps.flatMap(appTools),
    ...(options.browser.tools ?? []),
  ];
  const middleware = new GenerativeUIMiddleware();
  const maxRuns = options.maxRuns ?? 14;

  while (record.runs < maxRuns) {
    record.runs += 1;
    const input: RunAgentInput = {
      threadId: conversation.threadId,
      runId: randomUUID(),
      state: {},
      messages: [
        standingRole(options.bot),
        grantedTools(options.bot, options.apps),
        ...conversation.messages,
      ],
      tools,
      context: options.browser.context ?? [],
      forwardedProps: forwardedProps(options.browser, conversation),
    };
    let events: Event[];
    try {
      events = (await collect(
        middleware.run(input, transport(options.endpoint)),
      )) as Event[];
    } catch (error) {
      record.error = (error as Error).message;
      break;
    }
    options.onRun?.(input, events);
    applySurfaceEvents(events, conversation, touched, created);

    const runError = events.find((event) => event.type === "RUN_ERROR");
    if (runError) {
      record.error = String(runError.message ?? "RUN_ERROR");
      break;
    }

    let text = "";
    const calls = new Map<string, { name: string; args: string }>();
    const answered = new Map<string, string>();
    for (const event of events) {
      if (event.type === "TEXT_MESSAGE_CONTENT")
        text += String(event.delta ?? "");
      else if (event.type === "TOOL_CALL_START")
        calls.set(String(event.toolCallId), {
          name: String(event.toolCallName),
          args: "",
        });
      else if (event.type === "TOOL_CALL_ARGS") {
        const call = calls.get(String(event.toolCallId));
        if (call) call.args += String(event.delta ?? "");
      } else if (event.type === "TOOL_CALL_RESULT")
        answered.set(String(event.toolCallId), String(event.content ?? ""));
    }
    if (text.trim()) record.reply = text.trim();

    const toolCalls: ToolCall[] = [...calls].map(([id, call]) => ({
      id,
      type: "function",
      function: { name: call.name, arguments: call.args || "{}" },
    }));
    conversation.messages.push({
      id: randomUUID(),
      role: "assistant",
      ...(text ? { content: text } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    } as Message);
    if (toolCalls.length === 0) break;

    for (const [id, call] of calls) {
      let args: unknown = {};
      try {
        args = JSON.parse(call.args || "{}");
      } catch {
        args = call.args;
      }
      const answer = answered.has(id)
        ? { result: answered.get(id) as string }
        : call.name === RENDER_UI
          ? { result: "render_ui was not answered.", isError: true }
          : options.apps.some((app) => call.name.startsWith(`${app.key}__`))
            ? await callDataTool(options.apps, call.name, args)
            : {
                result: `${call.name} is not available in this conversation.`,
                isError: true,
              };
      record.calls.push({ id, name: call.name, args, ...answer });
      conversation.messages.push({
        id: randomUUID(),
        role: "tool",
        toolCallId: id,
        content: answer.result,
      } as Message);
    }
  }
  if (record.runs >= maxRuns && !record.error)
    record.error = `No answer in words after ${maxRuns} runs.`;
  record.touched = [...touched];
  record.created = [...created];
  record.surfaces = record.touched
    .map((id) => conversation.surfaces.get(id))
    .filter((surface): surface is Surface => surface !== undefined)
    .map((surface) => structuredClone(surface));
  conversation.turns.push(record);
  return record;
}
