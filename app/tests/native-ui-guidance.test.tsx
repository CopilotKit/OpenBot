import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import {
  CopilotKitProvider,
  HttpAgent,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { generativeUiProviderOptions } from "@/lib/copilot/a2ui";
import {
  NATIVE_UI_GUIDANCE,
  NATIVE_UI_GUIDANCE_DESCRIPTION,
  withNativeUiGuidance,
} from "@/lib/copilot/a2ui-guidance";
import { offerItsOwnTools } from "@/lib/copilot/bot-offer";
import { GENERATIVE_UI_DESIGN_SKILL } from "@/lib/copilot/generative-ui";
import { framePolicy } from "@/lib/copilot/sandboxed-frame";
import { readGuide } from "@openbot/shared/bot-guides";
import { HTML_PICTURES_RULE } from "@openbot/shared/html-design-guide";
import { HTML_GUIDE_POINTER } from "@openbot/shared/native-ui-guidance";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { botPath } from "./bots-api";
import { botComponentsPath } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The native generative UI guidance reaches every Bot the native catalog is offered to, built in or
 * connected, over the run's AG-UI context, and no Bot it is not offered to.
 *
 * Through the real path: CopilotKit's provider with OpenBot's catalog builds the run, each Bot's own
 * offer (`offerItsOwnTools`) shapes it, and a real `HttpAgent` posts it to a stock AG-UI endpoint
 * that knows nothing about OpenBot, which records the `RunAgentInput` it was sent.
 */

const BOT = "lisbon-bot";
const originalFetch = globalThis.fetch;
// Bun's own, before happy-dom puts its page's in their place: the stock agent is a server, not a page.
const ServerResponse = globalThis.Response;

/** A stock AG-UI agent: takes a run, says it started and finished, remembers what it was sent. */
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
const STOCK_URL = `http://127.0.0.1:${stock.port}/agui`;

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  received.length = 0;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
  stock.stop(true);
});

/** The Bots a run can belong to, as the server's `bot` read describes each. */
const BUILT_IN_ASSISTANT = {
  id: BOT,
  visibility: "public",
  canManage: true,
  builtIn: true,
  systemOwned: true,
  packageBotId: "personal-assistant",
  endpoint: null,
  framework: "OpenBot",
};
const CONNECTED_STOCK_AGENT = {
  id: BOT,
  visibility: "private",
  canManage: true,
  builtIn: false,
  systemOwned: false,
  packageBotId: null,
  endpoint: STOCK_URL,
};

/** OpenBot's API answering for one Bot; the stock agent's address goes to the stock agent. */
function serving(profile: object | undefined) {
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
      // Bun's own fetch, which takes no happy-dom AbortSignal.
      if (url.port === String(stock.port)) {
        const { signal: _page, ...request } = init ?? {};
        return originalFetch(url.href, request);
      }
      const path = url.pathname;
      if (path === botComponentsPath(BOT))
        return Response.json({ components: [], nextCursor: null });
      if (path === botPath(BOT) && profile)
        return Response.json({ bot: profile });
      if (path === MY_CAPABILITIES_PATH)
        return Response.json({ capabilities: {}, enforced: false });
      if (path === botGrantsPath(BOT)) return botGrantsResponse();
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
}

/**
 * One run of the Bot, from a page set up as OpenBot's provider sets it up: the catalog and the HTML
 * design guide when the deployment draws interfaces, neither when it doesn't.
 */
async function runOnce(drawsInterfaces: boolean): Promise<RunAgentInput> {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const agent = new HttpAgent({ url: STOCK_URL });
  offerItsOwnTools(agent, BOT, queries);
  let core: Core | undefined;
  function Hold() {
    core = useCopilotKit().copilotkit;
    return null;
  }
  render(
    <CopilotKitProvider
      agents__unsafe_dev_only={{ [BOT]: agent }}
      {...generativeUiProviderOptions(drawsInterfaces)}
      {...(drawsInterfaces
        ? { openGenerativeUI: { designSkill: GENERATIVE_UI_DESIGN_SKILL } }
        : {})}
    >
      <Hold />
    </CopilotKitProvider>,
  );
  await waitFor(() => expect(core).toBeDefined());
  await (core as Core).runAgent({ agent });
  queries.clear();
  expect(received).toHaveLength(1);
  return received[0] as RunAgentInput;
}

type Core = ReturnType<typeof useCopilotKit>["copilotkit"];

const guidanceIn = (input: RunAgentInput) =>
  input.context.filter((entry) => entry.value === NATIVE_UI_GUIDANCE);

/*
 * BUILT-IN BOTS GET NOTHING A CONNECTED BOT CAN'T HAVE. #1764 gave this guidance to the starter
 * Personal Assistant alone; a Bot a person connected was offered the same catalog and told nothing
 * about using it. Gated on which Bot the run is for, the connected case here fails.
 */
test.each([
  ["the built-in Personal Assistant", BUILT_IN_ASSISTANT],
  ["a stock AG-UI agent a person connected", CONNECTED_STOCK_AGENT],
  ["a Bot whose profile could not be read", undefined],
] as const)(
  "%s is sent the native UI guidance when the catalog is offered",
  async (_, profile) => {
    serving(profile);
    const sent = await runOnce(true);

    // The catalog went out on the run, and the guidance with it, once, as ordinary AG-UI context.
    expect(
      (
        sent.forwardedProps as {
          copilotkit: { ui: { "1.0": { supportedCatalogIds: string[] } } };
        }
      ).copilotkit.ui["1.0"].supportedCatalogIds[0],
    ).toBe("openbot/ui@1");
    expect(guidanceIn(sent)).toEqual([
      {
        description: NATIVE_UI_GUIDANCE_DESCRIPTION,
        value: NATIVE_UI_GUIDANCE,
      },
    ]);
    // It defers to the artifact rules every Bot is given, rather than saying an interactive answer
    // is always drawn: that contradiction sent an "interactive dinner planner" to a page every time.
    // Claude's rule (12 Dec 2026, decision D-3): research and analysis are drawn here; an artifact is
    // for something to keep, save or share, an asked-for document or website, or something
    // significant and self-contained the person asks for.
    expect(guidanceIn(sent)[0]?.value).toContain(
      "Something to keep, save or share, a document or a website asked for, or something significant and self-contained the person asks you to write or make goes in an artifact when your instructions offer one, and when they say to ask where the person wants it, ask: do that rather than drawing it here.",
    );
    // Drawing is the default for an answer with a shape, the same rule every Bot's working rules say
    // (14 Dec 2026), with text for what is only words or once the person asks for it.
    expect(guidanceIn(sent)[0]?.value).toStartWith(
      "Draw an answer that has a shape",
    );
    expect(guidanceIn(sent)[0]?.value).toContain(
      "everything once the person asks for text",
    );
    // And where the screen offers the canvas, it is used only when the person asks for the answer on
    // the side or the Bot's instructions say to; an answer otherwise is drawn here (D-3: PX-53 went to
    // a canvas nobody asked for while this sent "an analysis with several views" there).
    expect(guidanceIn(sent)[0]?.value).toContain(
      'Where the generative UI guide lists a "canvas" target, draw there only when the person asks for the answer on the side or your instructions say to',
    );
    // Never under OpenBot's reserved prefix, which OpenBot's Mastra harness keeps from the model.
    expect(NATIVE_UI_GUIDANCE_DESCRIPTION.startsWith("OpenBot ")).toBe(false);
    // The iframe's design guide is read on request now, and the line in its place says it is for
    // HTML only; what it reads is the guide in full, so nothing the Bot needs is out of reach.
    expect(
      sent.context.some((entry) => entry.value === GENERATIVE_UI_DESIGN_SKILL),
    ).toBe(false);
    expect(
      sent.context.filter((entry) => entry.value === HTML_GUIDE_POINTER),
    ).toHaveLength(1);
    expect(readGuide("html", { computer: false }).text).toContain(
      GENERATIVE_UI_DESIGN_SKILL,
    );
  },
);

/*
 * A PHOTO FROM THE WEB IN A BOT'S HTML WAS AN EMPTY GREY BOX (OpenBot Cloud, 20 Dec 2026). The frame a
 * Bot's HTML is drawn in refuses pictures from other websites, and the only place that said so was
 * the guide a run offered the native catalog reads on request. A Bot that drew without reading it
 * filled a card of places with pictures that could never load. So the run itself says it, for every
 * Bot, in the line that stands for the guide, and the rule it says is the frame's own.
 */
test.each([
  ["the built-in Personal Assistant", BUILT_IN_ASSISTANT],
  ["a stock AG-UI agent a person connected", CONNECTED_STOCK_AGENT],
] as const)(
  "%s is told, without reading the guide, that HTML can't show a picture from another website",
  async (_, profile) => {
    serving(profile);
    const sent = await runOnce(true);

    const pointer = sent.context.find(
      (entry) => entry.value === HTML_GUIDE_POINTER,
    );
    expect(pointer?.value).toContain(HTML_PICTURES_RULE);
    // And where a photo from the web does show: the native catalog's Image, drawn with render_ui.
    expect(pointer?.value).toContain("render_ui's Image");
    // The same words the guide says, so the two never disagree.
    expect(GENERATIVE_UI_DESIGN_SKILL).toContain(HTML_PICTURES_RULE);
    // And they are true: the frame takes pictures and media from this OpenBot, data: and blob: only.
    const policy = framePolicy(["https://openbot.example"]);
    expect(policy).toContain("img-src https://openbot.example data: blob:;");
    expect(policy).toContain("media-src https://openbot.example data: blob:");
  },
);

test.each([
  ["the built-in Personal Assistant", BUILT_IN_ASSISTANT],
  ["a stock AG-UI agent a person connected", CONNECTED_STOCK_AGENT],
] as const)(
  "%s is sent no native UI guidance when the catalog is not offered",
  async (_, profile) => {
    serving(profile);
    const sent = await runOnce(false);

    expect(
      (sent.forwardedProps as { copilotkit?: { ui?: unknown } }).copilotkit?.ui,
    ).toBeUndefined();
    expect(guidanceIn(sent)).toEqual([]);
    expect(
      sent.context.some((entry) => entry.value === HTML_GUIDE_POINTER),
    ).toBe(false);
  },
);

test("the guidance is added once, and the run it was given is left as it was", () => {
  const input = {
    context: [
      { description: "Supplied facts", value: "The trip lasts three days." },
      { description: "Design", value: GENERATIVE_UI_DESIGN_SKILL },
    ],
    forwardedProps: {
      copilotkit: { ui: { "1.0": { supportedCatalogIds: ["openbot/ui@1"] } } },
    },
  };
  const once = withNativeUiGuidance(input);
  expect(withNativeUiGuidance(once)).toBe(once);
  expect(once.context).toHaveLength(3);
  expect(once.context[0]).toBe(input.context[0]);
  expect(input.context).toHaveLength(2);
  expect(input.context[1]?.value).toBe(GENERATIVE_UI_DESIGN_SKILL);
});
