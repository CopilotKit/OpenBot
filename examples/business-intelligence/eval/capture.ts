/**
 * The run OpenBot's browser sends for one Bot, captured from OpenBot's own code rather than written
 * out by hand: CopilotKit's provider with OpenBot's catalog and theme (`generativeUiProviderOptions`,
 * as app/src/lib/copilot/provider.tsx sets it), the HTML design guide, and the Bot's own offer
 * (`offerItsOwnTools`, which adds the native generative UI guidance), posted by a real `HttpAgent` to
 * a stock AG-UI endpoint that records what it was sent. The same path as
 * app/tests/native-ui-guidance.test.tsx.
 *
 * Needs a DOM: the caller registers happy-dom first (a bun test file does, see eval.test.ts).
 *
 * What the browser sends is then turned into the `render_ui` tool and the generative UI guide by
 * CopilotKit's own runtime middleware (`GenerativeUIMiddleware`), which the harness runs on every run
 * (agui.ts), exactly as the runtime in front of every Bot does.
 */
import type { RunAgentInput } from "@ag-ui/core";
import { generativeUiProviderOptions } from "../../../app/src/lib/copilot/a2ui";
import { offerItsOwnTools } from "../../../app/src/lib/copilot/bot-offer";
import { GENERATIVE_UI_DESIGN_SKILL } from "../../../app/src/lib/copilot/generative-ui";
import { MY_CAPABILITIES_PATH } from "../../../app/tests/admin-settings-api";
import {
  botGrantsPath,
  botGrantsResponse,
} from "../../../app/tests/bot-grants-api";
import { botPath } from "../../../app/tests/bots-api";
import { botComponentsPath } from "../../../app/tests/components-api";
import { fromApp } from "./from-app";
import { CANVAS_TARGET, STAND_IN_CANVAS_DESCRIPTION } from "./stand-ins";

type ReactCore = typeof import("@copilotkit/react-core/v2");
type ReactQuery = typeof import("@tanstack/react-query");
type TestingLibrary = typeof import("@testing-library/react");
type ReactModule = typeof import("react");

/** Bun's own, taken before a test puts happy-dom's in its place: the stock endpoint is a server. */
const PLATFORM_RESPONSE = globalThis.Response;
/** Bun's own fetch, likewise: happy-dom's would send the stock endpoint a CORS preflight. */
const PLATFORM_FETCH = globalThis.fetch;

// At module scope: Testing Library registers its own hooks when it is first imported, which a test
// runner takes only outside a test.
const { CopilotKitProvider, HttpAgent, useCopilotKit } =
  await fromApp<ReactCore>("@copilotkit/react-core/v2");
const { QueryClient } = await fromApp<ReactQuery>("@tanstack/react-query");
const { render, waitFor } = await fromApp<TestingLibrary>(
  "@testing-library/react",
);
const { createElement } = await fromApp<ReactModule>("react");
const { GenerativeUISurface } = await fromApp<
  typeof import("@copilotkit/react-core/v2/generative-ui")
>("@copilotkit/react-core/v2/generative-ui");

/** What the browser contributes to a run: everything but the messages, which the server builds. */
export type BrowserRun = Pick<
  RunAgentInput,
  "tools" | "context" | "forwardedProps"
>;

/** A Bot a person connected, as the server's `bot` read describes it. */
function connectedBot(id: string, endpoint: string) {
  return {
    id,
    visibility: "private",
    canManage: true,
    builtIn: false,
    systemOwned: false,
    packageBotId: null,
    endpoint,
  };
}

/**
 * One run of the Bot `botId`, as the browser builds it with generative UI on, and what reached the
 * endpoint. OpenBot's API is answered for that Bot alone (no components granted, no grants); every
 * other request is a 404.
 */
export async function captureBrowserRun(botId: string): Promise<BrowserRun> {
  const ServerResponse = PLATFORM_RESPONSE;
  const received: RunAgentInput[] = [];
  const stock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      received.push(input);
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
      return new ServerResponse(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const endpoint = `http://127.0.0.1:${stock.port}/agui`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://127.0.0.1",
      );
      if (url.port === String(stock.port)) {
        // Bun's own fetch, which takes no happy-dom AbortSignal.
        const { signal: _page, ...request } = init ?? {};
        return PLATFORM_FETCH(url.href, request);
      }
      const path = url.pathname;
      if (path === botComponentsPath(botId))
        return Response.json({ components: [], nextCursor: null });
      if (path === botPath(botId))
        return Response.json({ bot: connectedBot(botId, endpoint) });
      if (path === MY_CAPABILITIES_PATH)
        return Response.json({ capabilities: {}, enforced: false });
      if (path === botGrantsPath(botId)) return botGrantsResponse();
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  ) as typeof fetch;

  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    const agent = new HttpAgent({ url: endpoint });
    offerItsOwnTools(agent, botId, queries);
    let core: ReturnType<typeof useCopilotKit>["copilotkit"] | undefined;
    function Hold() {
      core = useCopilotKit().copilotkit;
      return null;
    }
    const view = render(
      createElement(
        CopilotKitProvider,
        {
          agents__unsafe_dev_only: { [botId]: agent },
          ...generativeUiProviderOptions(true),
          openGenerativeUI: { designSkill: GENERATIVE_UI_DESIGN_SKILL },
        },
        createElement(Hold),
        // The side canvas, mounted where a conversation screen mounts it (stand-ins.ts).
        createElement(GenerativeUISurface, {
          id: CANVAS_TARGET,
          description: STAND_IN_CANVAS_DESCRIPTION,
        }),
      ),
    );
    await waitFor(() => {
      if (!core) throw new Error("The provider has not started.");
    });
    await core?.runAgent({ agent });
    view.unmount();
    const sent = received[0];
    if (!sent || received.length !== 1)
      throw new Error(`Expected one run, the endpoint got ${received.length}.`);
    return {
      tools: sent.tools,
      context: sent.context,
      forwardedProps: sent.forwardedProps,
    };
  } finally {
    queries.clear();
    globalThis.fetch = originalFetch;
    stock.stop(true);
  }
}
