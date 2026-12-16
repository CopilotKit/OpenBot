import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { ME_PATH, meResponse } from "./accounts-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPage,
  problem,
  ROUTE_PATH,
} from "./conversations-api";
import { catalogueBody, MODEL_CATALOGUE_PATH } from "./models-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A NEW CONVERSATION WITH BOTS AND PEOPLE, CHOSEN IN ONE PLACE.
 *
 * Reported by the owner: a conversation with a Bot and a person could not be started from scratch;
 * the conversation had to be made first and the person invited after. The People line was there, but
 * only once a Bot was picked, and nobody found it. Now To: takes Bots and people, lists both the moment
 * it opens, and a person with no Bot lets OpenBot pick the Bot from the message.
 *
 * Everything above `fetch` is real: the route, its To: field, the composer, the start
 * sequences in lib/channels/start.ts and the generated client.
 */

const NativeResponse = globalThis.Response;

function bot(id: string, name: string, at: string | null): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: id,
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
    name,
    roleDescription: "Role",
    systemOwned: false,
    title: `${name}'s work`,
    visibility: "private",
    id,
    lastConversationAt: at,
  } as AgentProfile;
}

const ADA = bot("ada", "Ada", "2026-12-03T10:00:00.000Z");
const GRACE = bot("grace", "Grace", "2026-12-02T10:00:00.000Z");
const HOPPER = bot("hopper", "Hopper", "2026-12-01T10:00:00.000Z");
const LINUS = bot("linus", "Linus", null);
const ROSTER = [LINUS, HOPPER, GRACE, ADA];

const ORGANIZATION = [
  organizationMember("Me", "me@example.test", "member", { id: "me" }),
  organizationMember("Marcus", "marcus@example.test", "member", {
    id: "usr_marcus",
  }),
  organizationMember("Sam", "sam@example.test", "member", { id: "usr_sam" }),
  organizationMember("Mara", "mara@example.test", "member", {
    id: "usr_mara",
  }),
];

let offered = true;
let routeAnswer: () => Response;
let created: Record<string, unknown>[] = [];
/** Whether the organization answers a model catalogue, so the composer offers a model. */
let catalogued = false;
let sent: Record<string, unknown>[] = [];
let originalFetch: typeof fetch;
let originalRect: typeof Range.prototype.getBoundingClientRect;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The `@` menu opens at the caret, and happy-dom lays nothing out: a caret a line tall, as a
  // browser's is (new-group-at-menu does the same).
  originalRect = Range.prototype.getBoundingClientRect;
  const caret = { x: 8, y: 8, top: 8, left: 8, width: 1, height: 16 };
  Range.prototype.getBoundingClientRect = () =>
    ({ ...caret, right: 9, bottom: 24, toJSON: () => caret }) as DOMRect;
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (url.pathname.endsWith("/deployment"))
      return NativeResponse.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: offered,
      });
    if (catalogued && url.pathname === MODEL_CATALOGUE_PATH)
      return NativeResponse.json(
        catalogueBody({
          provider: "openai",
          source: "openai",
          exposure: "all",
          default: "gpt-5.5",
          models: [
            {
              id: "gpt-5.5",
              label: "GPT-5.5",
              vendor: "openai",
              efforts: ["low", "medium", "high"],
              defaultEffort: "medium",
            },
            {
              id: "gpt-6.1-terra",
              label: "GPT-6.1 Terra",
              vendor: "openai",
              efforts: ["low", "medium", "high"],
              defaultEffort: "medium",
            },
          ],
        }),
      );
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url.pathname === MEMBERS_PATH) {
      const typed = (url.searchParams.get("search") ?? "").toLowerCase();
      return membersResponse(
        url.href,
        ORGANIZATION.filter(
          (one) =>
            one.email.includes(typed) ||
            (one.name ?? "").toLowerCase().includes(typed),
        ),
      );
    }
    if (url.pathname === ROUTE_PATH && method === "POST") return routeAnswer();
    if (url.pathname === CONVERSATIONS_PATH && method === "GET")
      return NativeResponse.json(conversationPage([]));
    if (url.pathname === CONVERSATIONS_PATH && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { botIds: string[] };
      created.push(body);
      return NativeResponse.json(
        {
          conversation: conversationOf({
            id: "made",
            name: "Made",
            agentIds: body.botIds,
            threadId: "made-thread",
            active: true,
            lastMessageAt: null,
          }),
        },
        { status: 201 },
      );
    }
    if (
      url.pathname.endsWith("/conversations/made/messages") &&
      method === "POST"
    ) {
      sent.push(JSON.parse(String(init?.body)));
      return NativeResponse.json({ id: "line-1" }, { status: 202 });
    }
    for (const entry of ROSTER)
      if (url.pathname === botGrantsPath(entry.id))
        return botGrantsResponse({ tools: [], skills: [] });
    return problem(404, "Not here.");
  }) as typeof fetch;
});

afterEach(async () => {
  // A list left open marks the rest of the page hidden, and that outlives this file: the next
  // file's dialogs then have no buttons a screen reader, or a test, can find. Closed first.
  const open = document.querySelector(
    '[role="combobox"][aria-expanded="true"]',
  );
  if (open) {
    fireEvent.keyDown(open, { key: "Escape" });
    await waitFor(() =>
      expect(
        document.querySelector('[role="combobox"][aria-expanded="true"]'),
      ).toBeNull(),
    );
  }
  cleanup();
  // Parts of the screen read the person through the app's own client too; the next file starts
  // from nobody.
  appQueryClient.clear();
  offered = true;
  catalogued = false;
  created = [];
  sent = [];
});

afterAll(async () => {
  await settleReactWork();
  Range.prototype.getBoundingClientRect = originalRect;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const routesTo = (picked: AgentProfile) => () =>
  NativeResponse.json({
    botId: picked.id,
    name: picked.name,
    reason: "It fits.",
    fallback: false,
    viaMention: false,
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
const groupRoute = createRoute({
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
  component: () => <p>Shared conversation opened</p>,
});
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => <p>Conversation opened</p>,
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, groupRoute, channelRoute]),
  ]),
]);

function renderApp(initialEntry = "/channel/new") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), ROSTER);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}
type View = ReturnType<typeof renderApp>;

const messageBox = (view: View) =>
  view.findByRole("textbox", { name: "Message" });
/** To:'s box, the one in its row of chips (the model picker is a combobox too). */
const to = (view: View) =>
  waitFor(() => {
    const box = view.container.querySelector<HTMLInputElement>(
      '[data-slot="combobox-chips"] input[role="combobox"]',
    );
    if (!box) throw new Error("To: is not drawn yet.");
    return box;
  });
/** Add somebody to To: as a person does: type part of the name and pick them from the list. */
async function addToTo(view: View, name: string) {
  const user = userEvent.setup({ document });
  await user.type(await to(view), name.slice(0, 3).toLowerCase());
  await user.click(await view.findByRole("option", { name: new RegExp(name) }));
  await view.findByRole("button", { name: `Remove ${name}` });
}

async function write(view: View, text: string) {
  const editor = await messageBox(view);
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard(text);
  await waitFor(() => expect(editor.textContent).toBe(text));
  await user.keyboard("{Enter}");
}

test("To: says it takes Bots and people, and nothing is in it at first", async () => {
  const view = renderApp();
  await waitFor(async () =>
    expect((await to(view)).placeholder).toBe(
      "OpenBot picks the right Bot, or choose Bots and people…",
    ),
  );
  expect(view.queryByRole("button", { name: /^Remove / })).toBeNull();
});

test("a person in To: says what a shared conversation is, and comes out again", async () => {
  const view = renderApp();
  await addToTo(view, "Marcus");
  expect(
    view.getByText(
      "Bots here work for the conversation, so they can't use anyone's personal accounts or memory. To ask one, start a message with @ and its name.",
    ),
  ).not.toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Remove Marcus" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Remove Marcus" })).toBeNull(),
  );
  expect(
    view.queryByText(
      "Bots here work for the conversation, so they can't use anyone's personal accounts or memory. To ask one, start a message with @ and its name.",
    ),
  ).toBeNull();
});

test("To: lists people as well as Bots the moment it opens, never the person themselves", async () => {
  const view = renderApp();
  const user = userEvent.setup({ document });
  await user.click(await to(view));
  expect(await view.findByRole("option", { name: /Ada/ })).not.toBeNull();
  expect(await view.findByRole("option", { name: /Marcus/ })).not.toBeNull();
  expect(view.getByText("People")).not.toBeNull();
  expect(view.queryByRole("option", { name: /^Me\b/ })).toBeNull();
});

test("typing a name in To: finds people too", async () => {
  const view = renderApp();
  const user = userEvent.setup({ document });
  await user.type(await to(view), "mar");
  const mara = await view.findByRole("option", { name: /Mara/ });
  await user.click(mara);
  expect(
    await view.findByRole("button", { name: "Remove Mara" }),
  ).not.toBeNull();
});

/*
 * IN A SHARED CONVERSATION A BOT ANSWERS ONLY WHEN NAMED, as Claude and Copilot do in Slack and
 * Microsoft Teams. OpenBot never picks a Bot for the room: with people and no Bot, the message has to
 * name one, and nothing is made until it does.
 */
test("a person and no Bot: nothing starts until a Bot is named, and the page says how", async () => {
  routeAnswer = routesTo(GRACE);
  const view = renderApp();
  await addToTo(view, "Marcus");
  await write(view, "Plan the offsite");
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("@");
  expect(created).toEqual([]);
  expect(view.router.state.location.pathname).toBe("/channel/new");
});

test("a person and a Bot in To:: the first message goes to that Bot", async () => {
  const view = renderApp();
  await addToTo(view, "Grace");
  await addToTo(view, "Marcus");
  await write(view, "Plan the offsite");
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/group/made"),
  );
  expect(created).toEqual([
    { botIds: ["grace"], shared: true, people: ["marcus@example.test"] },
  ]);
  expect(sent[0]?.text).toBe("Plan the offsite");
  expect(sent[0]?.botIds).toEqual(["grace"]);
});

test("without shared conversations, To: offers Bots only", async () => {
  offered = false;
  const view = renderApp();
  await waitFor(async () =>
    expect((await to(view)).placeholder).toBe(
      "OpenBot picks the right Bot, or choose one…",
    ),
  );
  const user = userEvent.setup({ document });
  await user.type(await to(view), "mar");
  await waitFor(() =>
    expect(view.queryByRole("option", { name: /Mara/ })).toBeNull(),
  );
});

test("a Bot the link names is in To:", async () => {
  const view = renderApp("/channel/new?agent=grace");
  expect(
    await view.findByRole("button", { name: "Remove Grace" }),
  ).not.toBeNull();
});

test("a person and two Bots named with @: the shared conversation starts with both Bots", async () => {
  const view = renderApp();
  await addToTo(view, "Marcus");
  const editor = await messageBox(view);
  const user = userEvent.setup({ document });
  await user.click(editor);
  for (const name of ["Ada", "Grace"]) {
    await user.keyboard("@");
    await view.findByRole("listbox", { hidden: true, name: "@ suggestions" });
    await user.keyboard(name);
    await user.click(
      await view.findByRole("option", { hidden: true, name: new RegExp(name) }),
    );
  }
  await user.keyboard("plan the offsite{Enter}");
  await waitFor(() => expect(created).toHaveLength(1));
  expect(created[0]).toEqual({
    botIds: ["ada", "grace"],
    shared: true,
    people: ["marcus@example.test"],
  });
});

test("a shared start offers no model choice, since the conversation's Bots keep their own", async () => {
  catalogued = true;
  const view = renderApp();
  await waitFor(() =>
    expect(
      document.querySelector('[data-slot="composer-model"]'),
    ).not.toBeNull(),
  );
  await addToTo(view, "Marcus");
  await waitFor(() =>
    expect(document.querySelector('[data-slot="composer-model"]')).toBeNull(),
  );
});
