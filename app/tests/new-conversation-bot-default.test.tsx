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
import { Toaster } from "@/components/ui/toast";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPage,
  conversationPath,
  problem,
  ROUTE_PATH,
} from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
} from "./models-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

await drawHomeWithoutSidebarToggle();

/**
 * A CONVERSATION STARTED WITH A BOT SHOWS, AND RUNS ON, THAT BOT'S DEFAULT MODEL.
 *
 * Found in dogfooding (1.2.14): a Bot set to one model, opened from the Bots panel's New
 * conversation, showed the catalogue's default model in the picker instead. The first message ran
 * on the Bot's default, so the picker said one model and the run used another; and a person who
 * then picked the model the picker already showed had that saved as "the default", so it ran on
 * the Bot's instead of the one they picked.
 *
 * Every way into a first message with one Bot already named is covered: the Bots panel's box locked
 * to the Bot (`/?bot=`), a Bot named with `@` on home, and one named with `@` on `/channel/new`.
 * The Bot's default (GPT-6.1 Terra at High) differs from the catalogue's (GPT-5.5 at Medium), as
 * from the model the person last ran on.
 *
 * The server runs a first message on the pick saved with the conversation, or on the Bot's
 * default where none was saved (`model-choice.ts`, read at run start; the browser never names a
 * model on the run). So what runs is asserted here as the server reads it: the saved pick, or the
 * Bot's default when nothing was saved. Everything below the HTTP boundary is real.
 */

const NativeResponse = globalThis.Response;
const BOT = "sales-assistant";

const bot: AgentProfile = {
  assignedToMe: false,
  keyFromOpenBot: false,
  avatarSeed: "seed",
  builtIn: false,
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
  name: "Sales Assistant",
  roleDescription: "Helps with the pipeline.",
  systemOwned: false,
  title: "Sales",
  visibility: "public",
  id: BOT,
  runsOnOpenBotModel: true,
  defaultModel: { model: "gpt-6.1-terra", effort: "high", source: "openai" },
};

const channel: AgentChannel = {
  id: "sales-channel",
  name: "Sales Assistant",
  agentIds: [BOT],
  threadId: "sales-thread",
  active: true,
  lastMessageAt: "2026-12-10T00:00:00.000Z",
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

/** The pick saved with the conversation before its first run, as the server keeps it. */
let saved: (ConversationModel & { pinModel?: boolean }) | null = null;
let ran = false;
let originalFetch: typeof fetch;

/** What the server runs the first message on: the saved pick, else the Bot's default. */
function runModel() {
  if (saved?.model) return { model: saved.model, effort: saved.effort };
  return {
    model: bot.defaultModel?.model ?? catalogue.default,
    effort: saved?.effort ?? bot.defaultModel?.effort ?? null,
  };
}

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // prompt-area positions its menus at a caret with a non-empty box.
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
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
      if (url.pathname === ROUTE_PATH)
        return NativeResponse.json({
          botId: BOT,
          name: bot.name,
          reason: "matched",
          fallback: false,
          viaMention: true,
        });
      if (url.pathname === CONVERSATIONS_PATH && method === "POST")
        return NativeResponse.json(
          { conversation: conversationOf(channel) },
          { status: 201 },
        );
      if (url.pathname === CONVERSATIONS_PATH)
        return NativeResponse.json(conversationPage([]));
      if (catalogueView(url) === "offered")
        return NativeResponse.json(catalogueBody(catalogue));
      if (modelChoiceConversation(url.pathname) === channel.id) {
        if (method === "PUT") saved = JSON.parse(String(init?.body));
        return NativeResponse.json({
          model: saved?.model ?? null,
          effort: saved?.effort ?? null,
          defaultModel: bot.defaultModel,
        });
      }
      const bots = answerBotsList(url, init, { visible: [bot] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT)) return NativeResponse.json({ bot });
      if (url.pathname === `${botPath(BOT)}/delegation`)
        return NativeResponse.json({
          botId: BOT,
          mode: "self",
          model: null,
          effort: null,
          instructions: "",
          agents: [],
          canManage: true,
        });
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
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
        ran = true;
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (url.pathname === conversationPath(channel.id) && method === "GET")
        return NativeResponse.json({ conversation: conversationOf(channel) });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read|voice-sessions)$/.test(
          url.pathname,
        )
      )
        return method === "GET"
          ? NativeResponse.json({ sessions: [], nextCursor: null })
          : new NativeResponse(null, { status: 204 });
      if (/\/threads\/[^/]+(\/messages)?$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
      if (method === "GET") return problem(404, "Not found.");
      throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));

afterEach(() => {
  cleanup();
  queryClient.clear();
  saved = null;
  ran = false;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function renderAt(path: string) {
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const rootRoute = createRootRoute({ component: Outlet });
  function ChannelScreen() {
    const { channelId } = channelRoute.useParams();
    const { data } = useQuery(channelQueryOptions(channelId));
    return data ? <ChannelChat channel={data} runtimeAgentId={BOT} /> : null;
  }
  const channelRoute = createRoute({
    path: "/channel/$channelId",
    getParentRoute: () => rootRoute,
    component: ChannelScreen,
  });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/new",
      validateSearch: ChannelNewRoute.options.validateSearch,
      component: ChannelNewRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/start/$startId",
      component: () => <p>Starting</p>,
    }),
    channelRoute,
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const BOT_DEFAULT = "Model: GPT-6.1 Terra, thinking: High";

async function mention(
  view: ReturnType<typeof renderAt>,
  user: ReturnType<typeof userEvent.setup>,
) {
  // The catalogue's default while nobody is named.
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-5.5, thinking: Medium",
    }),
  ).toBeTruthy();
  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard("@Sal");
  await user.click(
    await view.findByRole("option", { hidden: true, name: /Sales Assistant/ }),
  );
}

async function send(
  view: ReturnType<typeof renderAt>,
  user: ReturnType<typeof userEvent.setup>,
  words: string,
) {
  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard(`${words}{Enter}`);
  await waitFor(() => expect(ran).toBe(true), { timeout: 5000 });
}

test("the Bots panel's New conversation shows the Bot's default, and the first message runs on it", async () => {
  const view = renderAt(`/?bot=${BOT}`);
  const user = userEvent.setup({ document });

  expect(await view.findByRole("combobox", { name: BOT_DEFAULT })).toBeTruthy();
  await send(view, user, "Draft the follow-up.");
  expect(runModel()).toEqual({ model: "gpt-6.1-terra", effort: "high" });
});

test("picking the catalogue's default for a Bot with another default runs that model, not the Bot's", async () => {
  const view = renderAt(`/?bot=${BOT}`);
  const user = userEvent.setup({ document });

  await user.click(await view.findByRole("combobox", { name: BOT_DEFAULT }));
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: "GPT-5.5",
    }),
  );
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: /^Medium/,
    }),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-5.5, thinking: Medium",
    }),
  ).toBeTruthy();
  await send(view, user, "Draft the follow-up.");
  expect(runModel()).toEqual({ model: "gpt-5.5", effort: null });
});

test("a Bot named with @ on home moves the picker to its default, and the run uses it", async () => {
  const view = renderAt("/");
  const user = userEvent.setup({ document });

  await mention(view, user);
  expect(await view.findByRole("combobox", { name: BOT_DEFAULT })).toBeTruthy();
  await send(view, user, " draft the follow-up.");
  expect(runModel()).toEqual({ model: "gpt-6.1-terra", effort: "high" });
});

test("a Bot named with @ on a new conversation with nobody in To: moves the picker to its default", async () => {
  const view = renderAt("/channel/new");
  const user = userEvent.setup({ document });

  await mention(view, user);
  expect(await view.findByRole("combobox", { name: BOT_DEFAULT })).toBeTruthy();
  await send(view, user, " draft the follow-up.");
  expect(runModel()).toEqual({ model: "gpt-6.1-terra", effort: "high" });
});

test("a Bot's own Message link on a new conversation shows its default", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);
  const user = userEvent.setup({ document });

  expect(await view.findByRole("combobox", { name: BOT_DEFAULT })).toBeTruthy();
  await send(view, user, "Draft the follow-up.");
  expect(runModel()).toEqual({ model: "gpt-6.1-terra", effort: "high" });
});
