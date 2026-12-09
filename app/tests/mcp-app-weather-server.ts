import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  SendMcpAppRequestBody,
  SendMcpAppRequestResponse,
} from "@/lib/api/generated/apps/apps.zod";

/**
 * A real MCP server, on the official TypeScript SDK, with an MCP Apps widget: the weather app.
 *
 * `get_forecast` declares its widget (`_meta.ui.resourceUri`, a `ui://` page of the MCP Apps
 * mime type) and answers with text for the model and `structuredContent` for the widget.
 * `refresh_forecast` is for the widget alone (`visibility: ["app"]`). `answerMcpAppRequest` is
 * OpenBot's API as the browser sees it (sendMcpAppRequest): the same request and answer, held to
 * the spec's own schemas, sent on to this server with the SDK's client as the server does.
 */

export const WIDGET_URI = "ui://weather/forecast.html";
export const MCP_APP_MIME = "text/html;profile=mcp-app";

/** The widget's page: its look in the host's variables, and its script (mcp-app-widget.app.ts). */
export function widgetPage(script: string): string {
  // A module script's text can't hold its own end tag.
  const inline = script.replaceAll("</script", "<\\/script");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
:root{color-scheme:light dark}
[hidden]{display:none!important}
body{margin:0;font-family:var(--font-sans,system-ui,sans-serif);color:var(--color-text-primary,#111);background:transparent;-webkit-font-smoothing:antialiased}
.wrap{padding:16px;display:flex;flex-direction:column;gap:12px}
.tile{display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--color-background-secondary,#f4f4f5);border-radius:var(--border-radius-lg,12px);padding:14px 16px}
.city{margin:0;font-size:var(--font-heading-sm-size,16px);line-height:var(--font-heading-sm-line-height,24px);font-weight:var(--font-weight-semibold,600)}
.sky{margin:2px 0 0;color:var(--color-text-secondary,#555);font-size:var(--font-text-sm-size,14px);line-height:var(--font-text-sm-line-height,20px)}
.temp{margin:0;font-size:var(--font-heading-2xl-size,30px);line-height:var(--font-heading-2xl-line-height,36px);font-weight:var(--font-weight-semibold,600);font-variant-numeric:tabular-nums}
.row{display:flex;gap:8px;flex-wrap:wrap}
button{font:inherit;font-size:var(--font-text-sm-size,14px);line-height:var(--font-text-sm-line-height,20px);font-weight:var(--font-weight-semibold,600);border-radius:var(--border-radius-md,8px);border:1px solid var(--color-border-primary,#ddd);background:var(--color-background-primary,#fff);color:var(--color-text-primary,#111);padding:6px 12px;cursor:pointer}
button.primary{background:var(--color-background-inverse,#111);color:var(--color-text-inverse,#fff);border-color:transparent}
.said{margin:0;color:var(--color-text-secondary,#555);font-size:var(--font-text-xs-size,12px);line-height:var(--font-text-xs-line-height,16px);min-height:16px}
</style></head><body>
<div class="wrap" id="app" hidden>
<div class="tile"><div><p class="city" data-city></p><p class="sky" data-sky></p></div><p class="temp" data-temperature></p></div>
<div class="row"><button class="primary" id="refresh" type="button">Refresh</button><button id="ask" type="button">Ask the Bot</button><button id="open" type="button">Open forecast</button></div>
<p class="said" id="said"></p>
</div>
<script type="module">${inline}</script>
</body></html>`;
}

/** The weather app's server, and the SDK's client connected to it. */
export async function startWeatherServer(page: string): Promise<{
  client: Client;
  calls: { name: string; arguments: unknown }[];
  close(): Promise<void>;
}> {
  const calls: { name: string; arguments: unknown }[] = [];
  const server = new McpServer({ name: "weather", version: "1.0.0" });
  server.registerResource(
    "forecast-widget",
    WIDGET_URI,
    { mimeType: MCP_APP_MIME },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: MCP_APP_MIME,
          text: page,
          _meta: { ui: { prefersBorder: true } },
        },
      ],
    }),
  );
  server.registerTool(
    "get_forecast",
    {
      description: "Today's forecast for a city.",
      inputSchema: { city: z.string() },
      _meta: { ui: { resourceUri: WIDGET_URI } },
    },
    async ({ city }) => {
      calls.push({ name: "get_forecast", arguments: { city } });
      return {
        content: [{ type: "text", text: `${city}: 21°C and sunny.` }],
        structuredContent: { city, temperature: 21, sky: "sunny" },
      };
    },
  );
  server.registerTool(
    "refresh_forecast",
    {
      description: "The forecast again, for the widget.",
      inputSchema: { city: z.string() },
      _meta: { ui: { resourceUri: WIDGET_URI, visibility: ["app"] } },
    },
    async ({ city }) => {
      calls.push({ name: "refresh_forecast", arguments: { city } });
      return {
        content: [{ type: "text", text: `${city}: 22°C and clear.` }],
        structuredContent: { city, temperature: 22, sky: "clear" },
      };
    },
  );
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "openbot", version: "1.0.0" });
  await client.connect(clientSide);
  return {
    client,
    calls,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

type ToolMeta = {
  ui?: { resourceUri?: unknown; visibility?: unknown };
  "ui/resourceUri"?: unknown;
};

/**
 * OpenBot's sendMcpAppRequest, as the browser sees it: the request held to the spec's schema, a
 * page read only when one of the app's tools declared it, a tool run only when a widget may call
 * it, and the server's own answer sent back whole.
 */
export async function answerMcpAppRequest(
  client: Client,
  body: unknown,
): Promise<unknown> {
  const request = SendMcpAppRequestBody.parse(body);
  const { tools } = await client.listTools();
  const refused = (refusal: string) =>
    SendMcpAppRequestResponse.parse({ outcome: "refused", refusal });
  if (request.method === "resources/read") {
    const uri = request.params.uri;
    const declared = tools.some((tool) => {
      const meta = tool._meta as ToolMeta | undefined;
      return (meta?.ui?.resourceUri ?? meta?.["ui/resourceUri"]) === uri;
    });
    if (typeof uri !== "string" || !uri.startsWith("ui://") || !declared)
      return refused("That page isn't one of this app's views.");
    const result = await client.readResource({ uri });
    return SendMcpAppRequestResponse.parse({ outcome: "done", result });
  }
  const name = request.params.name;
  const tool = tools.find((one) => one.name === name);
  const visibility = (tool?._meta as ToolMeta | undefined)?.ui?.visibility;
  const forApps = Array.isArray(visibility) ? visibility.includes("app") : true;
  if (!tool || !forApps)
    return refused(`This Bot can't use the Weather action ${String(name)}.`);
  const result = await client.callTool({
    name: tool.name,
    arguments: (request.params.arguments ?? {}) as Record<string, unknown>,
  });
  return SendMcpAppRequestResponse.parse({ outcome: "done", result });
}
