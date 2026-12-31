import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { botTemplate } from "@openbot/shared/bot-templates";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BLANK_INSTRUCTIONS } from "@/lib/agents/new-bot";
import type { Bot } from "@/lib/api/generated/model";
import {
  deploymentCapabilitiesQueryOptions,
  redesignQueryOptions,
} from "@/lib/deployment/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import { GIVEABLE_APPS_PATH, giveableAppsResponse } from "./bot-grants-api";
import {
  answerBotsList,
  BOTS_PATH,
  botOperationPath,
  botPath,
  botResponse,
} from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * `import.meta.glob` is Vite's, and `bun test` has no Vite: a brand with a vendored mark resolves to
 * something drawable, one without to null, as the sheet's tests stub it.
 */
mock.module("@/lib/marks", () => ({
  markFor: (id: string | null | undefined) =>
    id ? `data:image/svg+xml,${id}` : null,
}));

const { NewBotSheet } = await import("@/components/agents/new-bot-sheet");
const { BotMaker } = await import("@/components/bots/bot-maker");

/**
 * New Bot in the new design, through the real dialog against a stubbed server: what it refuses as a
 * name, what a template fills in and takes back, the apps a new Bot starts without and is sent as
 * refused, a duplicate's name and what it changes on the copy, Escape as Back, and today's sheet
 * wherever the server doesn't offer the new design.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A Bot that runs on OpenBot, as the list and the server answer it. */
function botOf(id: string, name: string, extra: Partial<Bot> = {}): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: `You are ${name}.`,
    avatarSeed: id,
    visibility: "private",
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    builtIn: false,
    mine: true,
    canManage: true,
    pinned: false,
    hidden: false,
    ...extra,
  } as Bot;
}

const originalFetch = global.fetch;
let listed: Bot[] = [];
let giveable: {
  key: string;
  displayName: string;
  logo: null;
  account: "personal";
}[] = [];
let creates: Record<string, unknown>[] = [];
let given: string[] = [];
let takenBack: string[] = [];
let duplicated: string[] = [];
let duplicateBodies: unknown[] = [];
let changes: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  appQueryClient.clear();
  listed = [];
  giveable = [];
  creates = [];
  given = [];
  takenBack = [];
  duplicated = [];
  duplicateBodies = [];
  changes = [];
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path === DEPLOYMENT_PATH)
        return deploymentResponse({ edition: "team", builtInBots: true });
      const list = answerBotsList(input, init, { visible: listed });
      if (list) return list;
      if (path === BOTS_PATH && method === "POST") {
        creates.push(body);
        return botResponse(botOf("agent_new", body.name), 201);
      }
      if (path.startsWith(GIVEABLE_APPS_PATH))
        return giveableAppsResponse(giveable);
      if (path.endsWith("/give") && method === "POST") {
        given.push(path);
        return Response.json({ given: [] });
      }
      if (path.endsWith("/take-back") && method === "POST") {
        takenBack.push(path);
        return Response.json({ takenBack: [] });
      }
      const source = listed.find(
        (bot) => path === botOperationPath(bot.id, "duplicate"),
      );
      if (source && method === "POST") {
        duplicated.push(source.id);
        duplicateBodies.push(body);
        // The server names the copy its own way; the dialog renames it to what the person chose.
        return botResponse(
          botOf("agent_copy", `${source.name} (copy)`, {
            roleDescription: source.roleDescription,
            avatarSeed: "agent_copy",
            // Carried over as the source has them, so the test sees what the dialog changes.
            visibility: source.visibility,
            isolated: source.isolated,
          }),
          201,
        );
      }
      if (path === botPath("agent_copy")) {
        if (method === "PATCH") changes.push({ path, body });
        return botResponse(
          botOf("agent_copy", body?.name ?? "agent copy", body ?? {}),
        );
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

async function draw(screen: ReactNode, redesign = true) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
  // The server offers the new design (getDeployment's `redesign`).
  queryClient.setQueryData(redesignQueryOptions().queryKey, redesign);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => screen }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  return { view, user };
}

/** Long enough for what a press started to reach `fetch`. */
async function settle(ms = 60) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

test("Create refuses a missing name and a name in use, whatever its case, at the name", async () => {
  listed = [botOf("agent_1", "Expense Review")];
  const created: string[] = [];
  const { view, user } = await draw(
    <NewBotSheet
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const name = await view.findByLabelText("Name");
  await settle();
  const create = view.getByRole("button", { name: "Create Bot" });

  await user.click(create);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Give your Bot a name.",
  );
  expect(name.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(name));

  await user.type(name, "  expense   REVIEW ");
  expect(view.queryByRole("alert")).toBeNull();
  await user.click(create);
  expect((await view.findByRole("alert")).textContent).toBe(
    "That name is in use. Choose a different one.",
  );
  expect(creates).toHaveLength(0);

  await user.clear(name);
  await user.type(name, "  Travel   Desk ");
  await user.click(create);
  await waitFor(() => expect(creates).toHaveLength(1));
  // Spaces tidied, blank instructions given the design's default, the finish sent with it.
  expect(creates[0]?.name).toBe("Travel Desk");
  expect(creates[0]?.roleDescription).toBe(BLANK_INSTRUCTIONS);
  expect(creates[0]?.visibility).toBe("private");
  expect(typeof creates[0]?.finish).toBe("string");
  await waitFor(() => expect(created).toEqual(["agent_new"]));
});

test("a template fills the form once and its × takes back only what it wrote", async () => {
  listed = [botOf("agent_1", "Plan My Day")];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  const name = await view.findByLabelText("Name");
  await settle();
  await user.type(name, "Morning");
  const before = document
    .querySelector("#botBuilder form")
    ?.getAttribute("data-finish");

  await user.click(view.getByRole("button", { name: "Templates" }));
  expect(view.getByRole("heading", { name: "Templates" })).toBeTruthy();
  const plan = botTemplate("plan-my-day");
  if (!plan) throw new Error("Plan My Day is in the library");
  await user.click(view.getByRole("radio", { name: /^Plan My Day/ }));

  // Back on About with the template's words, a free name, and its colour.
  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Plan My Day 2",
  );
  const guide = view.getByLabelText("Instructions") as HTMLTextAreaElement;
  expect(guide.value).toBe(plan.instructions);
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe("yellow");
  // Focus returns to what opened the screen.
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Templates" }),
  );

  // The person's own edit stays when the template goes; the template's name goes back to theirs.
  await user.type(guide, " Keep it short.");
  await user.click(
    view.getByRole("button", { name: "Remove Plan My Day template" }),
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Morning",
  );
  expect(
    (view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe(`${plan.instructions} Keep it short.`);
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe(before ?? "");
});

test("a colour the person chose stays through a template and is the one the Bot is made in", async () => {
  listed = [];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  const orb = view.getByRole("button", { name: /^Choose orb color/ });
  await user.click(orb);
  await user.click(await view.findByRole("button", { name: "Lagoon" }));
  // A new colour shows with the palette still open; the chosen one again closes it, back on the orb.
  expect(
    view.getByRole("button", { name: "Lagoon" }).getAttribute("aria-pressed"),
  ).toBe("true");
  await user.click(view.getByRole("button", { name: "Lagoon" }));
  expect(view.queryByRole("group", { name: "Orb color" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Choose orb color, Lagoon" }),
    ),
  );

  await user.click(view.getByRole("button", { name: "Templates" }));
  await user.click(view.getByRole("radio", { name: /^Plan My Day/ }));
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe("teal");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.finish).toBe("teal");
});

test("connectors start off, the Bot is made with none of them, and only the ones turned on are given", async () => {
  giveable = [
    { key: "gmail", displayName: "Gmail", logo: null, account: "personal" },
    { key: "slack", displayName: "Slack", logo: null, account: "personal" },
  ];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  const row = view.getByRole("button", { name: /^Connectors & computer/ });
  expect(row.textContent).toContain("None");
  await user.click(row);
  const gmail = await view.findByRole("switch", { name: "Gmail" });
  const slack = view.getByRole("switch", { name: "Slack" });
  expect(gmail.getAttribute("aria-checked")).toBe("false");
  expect(slack.getAttribute("aria-checked")).toBe("false");
  await user.click(slack);
  expect(slack.getAttribute("aria-checked")).toBe("true");
  await user.click(view.getByRole("button", { name: "Done" }));
  expect(
    view.getByRole("button", { name: /^Connectors & computer/ }).textContent,
  ).toContain("1");

  await user.type(view.getByLabelText("Name"), "Inbox Helper");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(given).toHaveLength(1));
  expect(given[0]).toContain("slack");
  // Made with none of the person's apps, so an app left off needs no take-back of its own.
  expect(creates[0]?.connectedApps).toBe("none");
  expect(takenBack).toEqual([]);
});

test("a duplicate is named as a copy, made by the server, then changed to what the dialog says", async () => {
  const source = botOf("agent_src", "Expense Review", {
    roleDescription: "Check receipts.",
    finish: "teal",
    visibility: "public",
  });
  listed = [source, botOf("agent_2", "expense review copy")];
  giveable = [
    { key: "gmail", displayName: "Gmail", logo: null, account: "personal" },
    { key: "slack", displayName: "Slack", logo: null, account: "personal" },
  ];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={source}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const name = (await view.findByLabelText("Name")) as HTMLInputElement;
  // Named against the person's list, even when it arrives after the dialog opened.
  await waitFor(() => expect(name.value).toBe("Expense Review copy 2"));
  expect(
    (view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe("Check receipts.");
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe("teal");
  await settle();
  // The copy's accounts start off like a new Bot's; the person ticks the ones it may use.
  await user.click(
    view.getByRole("button", { name: /^Connectors & computer/ }),
  );
  const gmail = await view.findByRole("switch", { name: "Gmail" });
  expect(gmail.getAttribute("aria-checked")).toBe("false");
  await user.click(view.getByRole("switch", { name: "Slack" }));
  await user.click(view.getByRole("button", { name: "Done" }));

  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  // The copy is made with none of the person's apps; the one turned on is given to it.
  expect(duplicateBodies).toEqual([{ connectedApps: "none" }]);
  expect(takenBack).toEqual([]);
  expect(given).toHaveLength(1);
  expect(given[0]).toContain("agent_copy");
  expect(given[0]).toContain("slack");
  expect(duplicated).toEqual(["agent_src"]);
  expect(creates).toHaveLength(0);
  expect(changes).toHaveLength(1);
  expect(changes[0]?.body.name).toBe("Expense Review copy 2");
  expect(changes[0]?.body.finish).toBe("teal");
  // Shared with the organization, the source; the copy starts private.
  expect(changes[0]?.body.visibility).toBe("private");
});

test("a Bot made opens its main chat, and its page when the chat can't open", async () => {
  const { BotMakerHost } = await import("@/components/bots/bot-maker-host");
  const { openBotMaker, closeBotMaker } = await import("@/lib/bot-maker");
  const opened: string[] = [];
  let chatOpens = true;
  const stub = global.fetch;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      if (path === `${BOTS_PATH}/agent_new/main-conversation`) {
        opened.push(path);
        if (!chatOpens) return new Response(null, { status: 503 });
        return Response.json({
          conversation: {
            id: "chan_main",
            name: "",
            kind: "main",
            botIds: ["agent_new"],
            visibility: "private",
            createdAt: "2026-12-31T00:00:00Z",
            updatedAt: "2026-12-31T00:00:00Z",
          },
          created: false,
        });
      }
      return stub(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );

  for (const [opens, lands] of [
    [true, "/channel/chan_main"],
    [false, "/bots/agent_new"],
  ] as const) {
    chatOpens = opens;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
    queryClient.setQueryData(redesignQueryOptions().queryKey, true);
    const root = createRootRoute({ component: () => <BotMakerHost /> });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/channel/$channelId",
        }),
        createRoute({ getParentRoute: () => root, path: "/bots/$agentId" }),
      ]),
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    act(() => openBotMaker());
    await user.type(await view.findByLabelText("Name"), `Travel ${lands}`);
    await settle();
    await user.click(view.getByRole("button", { name: "Create Bot" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(lands));
    act(() => closeBotMaker());
    cleanup();
  }
  expect(opened).toHaveLength(2);
});

test("Escape goes back one level at a time, and focus returns to the row that opened each screen", async () => {
  const closed: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      onClose={() => closed.push("closed")}
      onCreated={() => {}}
      open
    />,
  );
  await view.findByLabelText("Name");
  await settle();
  await user.click(view.getByRole("button", { name: /^Model/ }));
  expect(view.getByRole("heading", { name: "Model" })).toBeTruthy();
  await user.click(view.getByRole("button", { name: /^Connect an agent/ }));
  expect(view.getByRole("heading", { name: "Connect an agent" })).toBeTruthy();

  await user.keyboard("{Escape}");
  expect(view.getByRole("heading", { name: "Model" })).toBeTruthy();
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /^Connect an agent/ }),
  );
  await user.keyboard("{Escape}");
  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /^Model/ }),
  );
  expect(closed).toEqual([]);
  await user.keyboard("{Escape}");
  expect(closed).toEqual(["closed"]);
});

test("without the new design, New Bot is today's sheet", async () => {
  const { view } = await draw(
    <NewBotSheet onClose={() => {}} onCreated={() => {}} open />,
    false,
  );
  await view.findByLabelText("Name");
  expect(
    view.getByRole("button", { name: /^Bring your own agent/ }),
  ).toBeTruthy();
  expect(document.getElementById("botBuilder")).toBeNull();
});
