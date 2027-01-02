import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPath,
  ROUTE_PATH,
} from "./conversations-api";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
  problemResponse,
} from "./models-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/**
 * A MODEL AND A THINKING EFFORT PICKED BEFORE A CONVERSATION EXISTS, SAVED BEFORE ITS FIRST RUN.
 *
 * On `/channel/new` there is no conversation to save a pick on, so the picker holds it until the
 * first message creates one, and the pick is saved before that message runs. Both halves have to
 * arrive: a model saved without its effort runs the first message at the wrong effort, and nobody
 * would see it.
 *
 * Everything below the HTTP boundary is real: the route, its composer and picker, the start
 * sequence, the hand-over to `ChannelChat` and the run request. Only `fetch` is a fixture, and its
 * model addresses answer and refuse as the API's `model-catalogue` and a person's `model-choices` do.
 */

const NativeResponse = globalThis.Response;
const BOT = "terra-bot";

const bot: AgentProfile = {
  assignedToMe: false,
  keyFromOpenBot: false,
  avatarSeed: "seed",
  builtIn: true,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  mine: true,
  name: "Terra Bot",
  roleDescription: "Answers on OpenBot's model.",
  systemOwned: false,
  title: "Analyst",
  visibility: "private",
  id: BOT,
  runsOnOpenBotModel: true,
};

const channel: AgentChannel = {
  id: "new-model-channel",
  name: "Terra Bot",
  agentIds: [BOT],
  threadId: "new-model-thread",
  active: true,
  lastMessageAt: "2026-11-05T00:00:00.000Z",
};

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
};

/** Every model-related request and run, in the order they left the browser. */
let trail: string[] = [];
let saved: ConversationModel = { model: null, effort: null };
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === CONVERSATIONS_PATH && method === "POST") {
        trail.push("create");
        return NativeResponse.json(
          { conversation: conversationOf(channel) },
          { status: 201 },
        );
      }
      if (catalogueView(url) === "offered")
        return NativeResponse.json(catalogueBody(catalogue));
      if (modelChoiceConversation(url.pathname) === channel.id) {
        if (method === "PUT") {
          const pick = JSON.parse(String(init?.body)) as ConversationModel;
          trail.push(`save ${pick.model} ${pick.effort}`);
          const runs = catalogue.models.find(
            (option) => option.id === (pick.model ?? catalogue.default),
          );
          if (!runs)
            return problemResponse(
              400,
              "VALIDATION_ERROR",
              "That model isn't available. Pick another one.",
            );
          if (pick.effort !== null && !runs.efforts?.includes(pick.effort))
            return problemResponse(
              400,
              "VALIDATION_ERROR",
              `${runs.label} doesn't take that thinking effort.`,
            );
          saved = { model: pick.model, effort: pick.effort };
        }
        return NativeResponse.json(saved);
      }
      if (url.pathname === ROUTE_PATH)
        return NativeResponse.json({
          botId: BOT,
          name: bot.name,
          reason: "chosen",
          fallback: false,
          viaMention: false,
        });
      const bots = answerBotsList(url, init, { visible: [bot] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({ bot: bot });
      // How the Bot works: on its own agent, so a model is picked per conversation.
      if (url.pathname === `${botPath(BOT)}/delegation`)
        return NativeResponse.json({
          botId: BOT,
          mode: "self",
          model: null,
          effort: null,
          instructions: "",
          agents: [
            {
              id: "bag_openbot",
              name: "OpenBot",
              description: "OpenBot's own agent.",
              kind: "openbot",
              available: true,
            },
          ],
          canManage: true,
        });
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: [] },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        trail.push("run");
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (url.pathname === conversationPath(channel.id) && method === "GET")
        return NativeResponse.json({ conversation: conversationOf(channel) });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(
          url.pathname,
        ) &&
        method === "POST"
      )
        return new NativeResponse(null, { status: 204 });
      if (/\/threads\/[^/]+(\/messages)?$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
      throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
// These tests cover the full list of models and efforts: All models (lib/models/picker-mode.ts).
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));

afterEach(() => {
  cleanup();
  queryClient.clear();
  trail = [];
  saved = { model: null, effort: null };
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);

/** The channel screen, as far as sending goes: the channel record and `ChannelChat` on it. */
function ChannelScreen() {
  const { channelId } = channelRoute.useParams();
  const { data } = useQuery(channelQueryOptions(channelId));
  return data ? <ChannelChat channel={data} runtimeAgentId={BOT} /> : null;
}
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: ChannelScreen,
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, channelRoute]),
  ]),
]);

test("a model and effort picked before the first message are both saved before it runs", async () => {
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: [`/channel/new?agent=${BOT}`],
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });

  // OpenBot's own model, at its own default effort, until the person picks.
  await user.click(
    await view.findByRole("combobox", {
      name: "Model: GPT-5.5, thinking: Medium",
    }),
  );
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: "GPT-6.1 Terra",
    }),
  );
  // The popup stays open on the model's efforts, so the effort is picked in the same go.
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: Medium",
    }),
  ).toBeTruthy();
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: "Extra high",
    }),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: Extra high",
    }),
  ).toBeTruthy();
  // Nothing is saved while the conversation does not exist.
  expect(trail).toEqual([]);

  const editor = await view.findByRole("textbox", { name: "Message" });
  await user.click(editor);
  await user.keyboard("Summarise the quarter.{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail.slice(0, 3)).toEqual([
    "create",
    "save gpt-6.1-terra xhigh",
    "run",
  ]);
  expect(saved).toEqual({ model: "gpt-6.1-terra", effort: "xhigh" });
});
