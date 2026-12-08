/**
 * Just enough of an MCP client over Streamable HTTP (MCP 2025-06-18) to list a data app's tools and
 * call them: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, each a JSON-RPC
 * POST, the answer read as JSON or as the one `message` event of an SSE stream. The session id the
 * server gives at `initialize`, if any, goes on every request after it.
 */

export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; [hint: string]: unknown };
};

export type McpCallResult = {
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};

const PROTOCOL_VERSION = "2025-06-18";

export class McpClient {
  private session: string | undefined;
  private nextId = 1;
  private ready: Promise<void> | undefined;

  constructor(readonly url: string) {}

  private async post(
    method: string,
    params?: unknown,
    notification = false,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
    };
    if (this.session) headers["mcp-session-id"] = this.session;
    const body = notification
      ? { jsonrpc: "2.0", method, ...(params ? { params } : {}) }
      : {
          jsonrpc: "2.0",
          id: this.nextId++,
          method,
          ...(params ? { params } : {}),
        };
    const response = await fetch(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) this.session = session;
    if (notification) return undefined;
    if (!response.ok)
      throw new Error(
        `The data app answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
      );
    const text = await response.text();
    const json = (response.headers.get("content-type") ?? "").includes(
      "text/event-stream",
    )
      ? text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .at(-1)
      : text;
    const message = JSON.parse(json ?? "null") as {
      result?: unknown;
      error?: { message?: string };
    };
    if (message?.error)
      throw new Error(
        `The data app refused ${method}: ${message.error.message}`,
      );
    return message?.result;
  }

  private initialize(): Promise<void> {
    this.ready ??= (async () => {
      await this.post("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "bi-eval", version: "0" },
      });
      await this.post("notifications/initialized", undefined, true);
    })();
    return this.ready;
  }

  async listTools(): Promise<McpTool[]> {
    await this.initialize();
    const result = (await this.post("tools/list", {})) as { tools?: McpTool[] };
    return result?.tools ?? [];
  }

  async callTool(name: string, args: unknown): Promise<McpCallResult> {
    await this.initialize();
    return (await this.post("tools/call", {
      name,
      arguments: args ?? {},
    })) as McpCallResult;
  }
}

/** The text of a tool result, as a model is given it: each text part, in order. */
export function resultText(result: McpCallResult): string {
  const parts = (result.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string);
  if (parts.length > 0) return parts.join("\n");
  return result.structuredContent === undefined
    ? ""
    : JSON.stringify(result.structuredContent);
}
