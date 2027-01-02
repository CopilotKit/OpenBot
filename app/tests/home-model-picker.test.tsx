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
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { Toaster, toast } from "@/components/ui/toast";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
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
import { answerNewDesignReads } from "./new-design-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

await drawHomeWithoutSidebarToggle();

/**
 * A MODEL PICKED ON THE HOME COMPOSER, BEFORE OPENBOT HAS PICKED THE BOT.
 *
 * The home screen starts a conversation with whichever Bot the message is routed to, so the picker
 * there starts on the catalogue default and the pick is saved with the conversation that Bot answers
 * in, before the first message runs, as `/channel/new` saves it. A Bot connected from outside
 * OpenBot takes no pick: nothing is saved, and the person is told the Bot picks its own model.
 *
 * Everything below the HTTP boundary is real: the home route, its composer and picker, routing, the
 * start sequence, the hand-over to `ChannelChat` and the run request. Only `fetch` is a fixture.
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
  // The person's own General Assistant: where a message nobody was named for goes.
  systemOwned: false,
  packageBotId: "general-assistant",
  title: "Analyst",
  visibility: "private",
  id: BOT,
  runsOnOpenBotModel: true,
};

const channel: AgentChannel = {
  id: "home-model-channel",
  name: "Terra Bot",
  agentIds: [BOT],
  threadId: "home-model-thread",
  active: true,
  lastMessageAt: "2026-11-16T00:00:00.000Z",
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

/** Every routing, start, model and run request, in the order they left the browser. */
let trail: string[] = [];
let saved: ConversationModel = { model: null, effort: null };
/** How the Bot works: on OpenBot's model itself, or handing work to agents. */
let mode: "self" | "orchestrate" = "self";
/** Whether the server offers the new design, where Bots set to hand work out do (task threads). */
let redesign = false;
/** Whether the Bot's Bot admin allows it only GPT-6.1 Terra (Bot Admin). */
let botAllowsOnlyTerra = false;
/** The Bot each catalogue read named, or null for none. */
let catalogueReads: (string | null)[] = [];
let originalFetch: typeof fetch;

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
      if (url.pathname === ROUTE_PATH) {
        trail.push("route");
        return NativeResponse.json({
          botId: BOT,
          name: bot.name,
          reason: "matched",
          fallback: false,
          viaMention: false,
        });
      }
      if (url.pathname === CONVERSATIONS_PATH && method === "POST") {
        trail.push("create");
        return NativeResponse.json(
          { conversation: conversationOf(channel) },
          { status: 201 },
        );
      }
      if (url.pathname === CONVERSATIONS_PATH)
        return NativeResponse.json(conversationPage([]));
      if (catalogueView(url) === "offered") {
        catalogueReads.push(url.searchParams.get("bot"));
        // As the server answers for a Bot chosen first, where its Bot admin narrowed it (Bot Admin).
        return NativeResponse.json(
          catalogueBody(
            botAllowsOnlyTerra && url.searchParams.get("bot") === BOT
              ? {
                  ...catalogue,
                  default: "gpt-6.1-terra",
                  models: catalogue.models.filter(
                    (model) => model.id === "gpt-6.1-terra",
                  ),
                }
              : catalogue,
          ),
        );
      }
      if (modelChoiceConversation(url.pathname) === channel.id) {
        if (method === "PUT") {
          const pick = JSON.parse(String(init?.body)) as ConversationModel;
          trail.push(`save ${pick.model} ${pick.effort}`);
          saved = { model: pick.model, effort: pick.effort };
        }
        return NativeResponse.json(saved);
      }
      const bots = answerBotsList(url, init, { visible: [bot] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({ bot: bot });
      if (url.pathname === `${botPath(BOT)}/delegation`)
        return NativeResponse.json({
          botId: BOT,
          mode,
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
      // getDeployment, read only for its `redesign` here; today's design unless a test turns it on.
      // On, the reads the new design adds are answered as the server answers them.
      const newDesign = answerNewDesignReads(url, redesign);
      if (newDesign) return newDesign;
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
      // The home page's own reads this test is not about (who is signed in, the edition, skills).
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
// These tests cover the full list of models and efforts: All models (lib/models/picker-mode.ts).
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));

afterEach(() => {
  cleanup();
  toast.close("home-model-not-used");
  queryClient.clear();
  trail = [];
  saved = { model: null, effort: null };
  mode = "self";
  redesign = false;
  bot.runsOnOpenBotModel = true;
  botAllowsOnlyTerra = false;
  catalogueReads = [];
  document.documentElement.removeAttribute("data-redesign");
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function renderHome(entry = "/") {
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const rootRoute = createRootRoute({ component: Outlet });
  /** The channel screen, as far as sending goes: the channel record and `ChannelChat` on it. */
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
      path: "/start/$startId",
      component: () => <p>Starting</p>,
    }),
    channelRoute,
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/agents",
      component: () => <h1>Agents</h1>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}

/** Pick GPT-6.1 Terra at Extra high on the home composer, starting from the catalogue default. */
async function pickTerraExtraHigh(
  view: ReturnType<typeof renderHome>,
  user: ReturnType<typeof userEvent.setup>,
) {
  // The catalogue's default, at its own default effort, until the person picks.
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
}

test("a model picked on the home composer is saved with the default Bot's conversation before it runs", async () => {
  const view = renderHome();
  const user = userEvent.setup({ document });

  await pickTerraExtraHigh(view, user);
  // Nothing is saved while there is no conversation, nor a Bot.
  expect(trail).toEqual([]);

  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard("Summarise the quarter.{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  // No routing request first: the default Bot is picked in the app.
  expect(trail.slice(0, 3)).toEqual([
    "create",
    "save gpt-6.1-terra xhigh",
    "run",
  ]);
  expect(saved).toEqual({ model: "gpt-6.1-terra", effort: "xhigh" });
});

/*
 * Wherever the server offers the new design, task threads are on through that same switch, and a
 * Bot set to hand work out does. Its own turn in the conversation still answers on the person's pick
 * (the server's bot-agents/run-model.ts), as Claude Code's /model sets the main conversation's model
 * while a subagent with a model of its own keeps it. So the pick is saved before the run, as for any
 * Bot on OpenBot's model.
 *
 * FOUND IN 1.5 (1 Jan 2027): the pick was dropped here, and every main chat said Auto, held on.
 */
test("in the new design, a routed Bot set to hand work to agents takes the pick for its own turn", async () => {
  mode = "orchestrate";
  redesign = true;
  const view = renderHome();
  const user = userEvent.setup({ document });

  await pickTerraExtraHigh(view, user);
  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard("Plan the launch.{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail.slice(0, 3)).toEqual([
    "create",
    "save gpt-6.1-terra xhigh",
    "run",
  ]);
  expect(saved).toEqual({ model: "gpt-6.1-terra", effort: "xhigh" });
});

/*
 * In today's design task threads are hidden (`TASK_THREADS_OFFERED`), and OpenBot runs every Bot as
 * one that does the work itself, so a Bot set to hand work out takes the pick like any Bot on
 * OpenBot's model.
 */
test("a routed Bot set to hand work to agents takes the pick, as a Bot that does the work itself", async () => {
  mode = "orchestrate";
  const view = renderHome();
  const user = userEvent.setup({ document });

  await pickTerraExtraHigh(view, user);
  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard("Plan the launch.{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  // No routing request first: the default Bot is picked in the app.
  expect(trail.slice(0, 3)).toEqual([
    "create",
    "save gpt-6.1-terra xhigh",
    "run",
  ]);
  expect(saved).toEqual({ model: "gpt-6.1-terra", effort: "xhigh" });
  expect(view.queryByText(/hands work to agents/)).toBeNull();
});

/*
 * A Bot connected from outside OpenBot picks its own model. The pick is not saved, and the person is
 * told so in words about the Bot, with nothing about agents or what runs it.
 */
test("a routed Bot that picks its own model saves no pick, and says so", async () => {
  bot.runsOnOpenBotModel = false;
  const view = renderHome();
  const user = userEvent.setup({ document });

  await pickTerraExtraHigh(view, user);
  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard("Plan the launch.{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail.some((step) => step.startsWith("save"))).toBe(false);
  expect(
    await view.findByText(
      "Terra Bot picks its own model, so it doesn't use the one you picked.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/agent/i)).toBeNull();
});

/*
 * ONE RULE FOR EVERY BOX'S MODEL CONTROL (lib/models/model-control.ts), through the real boxes.
 *
 * FOUND IN THE END-TO-END RUN (1 Jan 2027): in the new design the General Assistant's main chat and
 * subthreads had no model control while Home showed one for it. The server reads a built-in Bot
 * nobody set as handing work out there, and the conversation's box hid its control for such a Bot,
 * while Home's asked only whether it runs on OpenBot's model. The design draws "Auto" in its box
 * (`returnChat`): the picker, opening on Auto. Such a Bot's own turn answers on the person's pick
 * (the server's bot-agents/run-model.ts), so it is offered the picker like any other.
 */
const control = () =>
  document.querySelector<HTMLElement>('[data-slot="composer-model"]');

/** The new design, drawn as its frame draws it, with the server offering it. */
function drawNewDesign() {
  redesign = true;
  document.documentElement.setAttribute("data-redesign", "");
}

test("in the new design, a Bot that hands work out gets the picker in its conversation and on Home, and its pick is saved", async () => {
  drawNewDesign();
  mode = "orchestrate";
  const conversation = renderHome(`/channel/${channel.id}`);
  const user = userEvent.setup({ document });
  await user.click(
    await conversation.findByRole("combobox", { name: /^Model: GPT-5\.5/ }),
  );
  await user.click(
    within(await conversation.findByRole("dialog")).getByRole("option", {
      name: "GPT-6.1 Terra",
    }),
  );
  await waitFor(() =>
    expect(trail.some((step) => step.startsWith("save gpt-6.1-terra"))).toBe(
      true,
    ),
  );
  expect(saved.model).toBe("gpt-6.1-terra");
  // No held Auto switch: the person's pick is the Bot's model here.
  expect(
    conversation.queryByRole("switch", {
      name: "Auto · OpenBot picks the model",
    }),
  ).toBeNull();
  cleanup();

  // Home with the box on that Bot offers the same picker.
  const home = renderHome(`/?bot=${BOT}`);
  expect(await home.findByRole("combobox", { name: /^Model: / })).toBeTruthy();
});

/*
 * A Bot connected over plain AG-UI that hands work out gets exactly what a built-in one gets: OpenBot
 * answers its own turn in the conversation, on the person's pick, so its box offers the picker. One
 * that does the work itself picks its own model and gets none (below).
 */
test("in the new design, a connected Bot that hands work out gets the picker too", async () => {
  drawNewDesign();
  mode = "orchestrate";
  bot.runsOnOpenBotModel = false;
  const view = renderHome(`/channel/${channel.id}`);
  expect(
    await view.findByRole("combobox", { name: /^Model: GPT-5\.5/ }),
  ).toBeTruthy();
});

test("in the new design, a Bot that does the work itself gets the picker in its conversation, and one on its own model gets none", async () => {
  drawNewDesign();
  const picks = renderHome(`/channel/${channel.id}`);
  expect(
    await picks.findByRole("combobox", { name: /^Model: GPT-5\.5/ }),
  ).toBeTruthy();
  cleanup();

  bot.runsOnOpenBotModel = false;
  queryClient.clear();
  const own = renderHome(`/channel/${channel.id}`);
  await own.findByRole("textbox", { name: /^Message/ });
  await act(() => settleReactWork());
  expect(control()).toBeNull();
});

/*
 * BOT ADMIN ON HOME. With a Bot chosen before its conversation exists, home's picker asks the server
 * for that Bot's list and offers only what it returns, as a conversation's picker does for its Bot
 * (Claude Code's `availableModels` hides what it leaves out of /model). With no Bot chosen yet,
 * home's picker is the organization's list, and names no Bot.
 */
test("home's picker with a Bot chosen lists only the models that Bot allows", async () => {
  botAllowsOnlyTerra = true;
  const view = renderHome(`/?bot=${BOT}`);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", { name: /^Model: GPT-6\.1 Terra/ }),
  );
  const popup = await view.findByRole("dialog");
  expect(within(popup).getAllByRole("option", { name: /^GPT-/ })).toHaveLength(
    1,
  );
  expect(within(popup).queryByRole("option", { name: /GPT-5\.5/ })).toBeNull();
  expect(catalogueReads).toContain(BOT);
});

test("home's picker with no Bot chosen yet is the organization's list, and names no Bot", async () => {
  botAllowsOnlyTerra = true;
  const view = renderHome();
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", { name: /^Model: GPT-5\.5/ }),
  );
  const popup = await view.findByRole("dialog");
  expect(
    within(popup).getByRole("option", { name: /GPT-6\.1 Terra/ }),
  ).toBeTruthy();
  expect(within(popup).getByRole("option", { name: /GPT-5\.5/ })).toBeTruthy();
  expect(catalogueReads.every((named) => named === null)).toBe(true);
});
