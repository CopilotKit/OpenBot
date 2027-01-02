import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  BOT_SETTINGS_PAGES,
  type BotSettingsPage,
  botFilePath,
  botSettingsPath,
  TODAYS_BOT_PAGES,
  todaysBotPagePath,
} from "@openbot/shared/bot-settings-addresses";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ScreenLink } from "@/components/settings-tools/screen-link";
import { WhereDoIChangeCard } from "@/components/settings-tools/where-do-i-change-card";
import type { AgentProfile } from "@/lib/agents/queries";
import { getGetBotRunTraceResponseMock } from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { getGetBotDeterminedResponseMock } from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills.msw";
import { getListCheckInsResponseMock } from "@/lib/api/generated/check-ins/check-ins.msw";
import type { CheckIn } from "@/lib/api/generated/model";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { botPath, botResponse } from "./bots-api";
import {
  type Asked,
  answerServer,
  ORGANIZATION,
  type World,
  writesIn,
} from "./inbox-scene";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY PAGE OF A BOT'S SETTINGS HAS AN ADDRESS A LINK CAN OPEN.
 *
 * In the new design a Bot's settings are a side panel beside its chat. A link to one of its pages (a
 * Bot's answer, a card in a conversation, an email, a bookmark of an old page) is
 * `/bots/<id>?settings=<page>`, from the one list the app and the server share
 * (@openbot/shared/bot-settings-addresses). Followed, it opens the Bot's chat with Bot settings on that
 * page, Back walking up to Bot settings, and the address then says no more than the chat's, so a
 * reload is the chat alone (GitHub Projects opens an item's side panel from its link the same way;
 * Slack's link to a thread reply is the channel's link with the thread in its query).
 *
 * Every old address of a Bot's page lands on its page's address in the new design, and opens as it
 * always did without it; the new address opens today's page where the new design is off.
 *
 * The app as it ships (its generated route tree, sign-in gate, frames and pages) against a fake of
 * OpenBot's API at the fetch boundary.
 */

const BOT = "growth";
const MAIN_CHAT = `main-${BOT}`;

const GROWTH: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: BOT,
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
  avatarSeed: "g",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

/** The Bot's skill in the spec's example of its files. */
const SKILL = (() => {
  const skill = getGetBotDeterminedResponseMock().skills[0];
  if (!skill) throw new Error("the spec's example has a skill");
  return skill;
})();

const CONVERSATION = {
  id: MAIN_CHAT,
  name: GROWTH.name,
  botIds: [BOT],
  threadId: `thread-${MAIN_CHAT}`,
  active: true,
  lastMessageAt: null,
  main: true,
  unread: false,
  work: [],
};

let world: World;
let asked: Asked[];
let unanswered: string[];
/** Held, the Bot's main chat is never answered, so the app stays on the address it was sent to. */
let holdMainChat: boolean;
/** Whether the deployment offers Bot Admin. Off but in the test of its own pages. */
let botAdminOn: boolean;
/** Each reset asked of the server: whether it was only to count (`validateOnly`). */
let resetsAsked: boolean[] = [];
/** The person's proactive checks, as listCheckIns answers them; none but where a test gives some. */
let checkIns: CheckIn[] = [];

/** One focus of the Bot: a proactive check on its renewals, in the spec's example's shape. */
const FOCUS: CheckIn = (() => {
  const [example] = getListCheckInsResponseMock().checkIns;
  if (!example) throw new Error("the spec's example has a check-in");
  return { ...example, id: "chk_renewal", botId: BOT };
})();
const held: ((answer: Response) => void)[] = [];

/** Answers every held opening of the main chat, as a server that has gone away. */
function letHeldGo() {
  for (const resolve of held.splice(0))
    resolve(new Response(null, { status: 503 }));
}

const originalFetch = globalThis.fetch;

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  if (url.pathname === botPath(BOT) && method === "GET") {
    asked.push({ method, path: url.pathname, search: url.search });
    return botResponse(GROWTH);
  }
  // The Bot's files (Bot Admin's determined/ folder), as the spec's example gives them.
  if (url.pathname === `${botPath(BOT)}/determined` && method === "GET")
    return Response.json({ ...getGetBotDeterminedResponseMock(), botId: BOT });
  if (
    url.pathname === `${botPath(BOT)}/determined/skills/${SKILL.slug}/file` &&
    method === "GET"
  )
    return new Response("---\nname: Redline review\n---\nCompare it.\n", {
      headers: { "content-type": "text/markdown" },
    });
  // Reset Bot's page counts what a reset would delete: the reset, asked only to count.
  if (url.pathname === `${botPath(BOT)}/reset` && method === "POST") {
    const body =
      input instanceof Request ? await input.clone().text() : init?.body;
    resetsAsked.push(JSON.parse(String(body ?? "{}")).validateOnly === true);
  }
  // The person's proactive checks, where a test gives the Bot some.
  if (
    checkIns.length > 0 &&
    url.pathname === `${ORGANIZATION}/check-ins` &&
    method === "GET"
  )
    return Response.json({ checkIns, allowed: true, nextCursor: null });
  if (
    url.pathname === `${botPath(BOT)}/main-conversation` &&
    method === "POST"
  ) {
    asked.push({ method, path: url.pathname, search: url.search });
    // Held until the test lets it go (`letHeldGo`): the app's requests share a few connections.
    if (holdMainChat)
      return new Promise<Response>((resolve) => held.push(resolve));
    return Response.json({ conversation: CONVERSATION, created: false });
  }
  if (
    url.pathname === `${ORGANIZATION}/conversations/${MAIN_CHAT}` &&
    method === "GET"
  ) {
    asked.push({ method, path: url.pathname, search: url.search });
    return Response.json({ conversation: CONVERSATION });
  }
  // A run's trace, as the spec's own example.
  if (url.pathname.startsWith(`${botPath(BOT)}/runs/`) && method === "GET") {
    asked.push({ method, path: url.pathname, search: url.search });
    return Response.json(getGetBotRunTraceResponseMock());
  }
  const served = await answerServer(world, input, init, { asked, unanswered });
  // Bot Admin is its own carve-out (lib/bot-admin/redirect.ts), off but in the test of its pages, so
  // every other page is a Bot's.
  if (url.pathname === `${ORGANIZATION}/deployment`)
    return Response.json({ ...(await served.json()), botAdmin: botAdminOn });
  return served;
}

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  }),
);
beforeEach(() => {
  world = { scene: "inbox", usedUp: false, redesign: true };
  asked = [];
  unanswered = [];
  holdMainChat = false;
  botAdminOn = false;
  resetsAsked = [];
  checkIns = [];
  queryClient.clear();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(answer, {
    preconnect: originalFetch.preconnect,
  }) as typeof fetch;
});
afterEach(async () => {
  cleanup();
  letHeldGo();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function openApp(at: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const LONG = { timeout: 15_000 };

/** Where the app is: its path and its search, as the router parsed them. */
const where = (router: ReturnType<typeof openApp>["router"]) => ({
  path: router.state.location.pathname,
  search: router.state.location.search as Record<string, unknown>,
});

/** The side panel titled so, once drawn. */
const panelTitled = (view: ReturnType<typeof render>, name: string) =>
  view.findByRole("complementary", { name }, LONG);

// Every page the panel draws has an address: a compile-time check in from-address.tsx fails the
// build on a page added without one.

/** The side panel's params in the address (lib/sidebar-layout/panel-address.ts). */
const panelIn = (router: ReturnType<typeof openApp>["router"]) => {
  const { panel, panelBot, panelView, panelItem, panelTab } =
    where(router).search;
  return { panel, panelBot, panelView, panelItem, panelTab };
};

const botSettingsAt = (
  view?: string,
  item?: string,
): ReturnType<typeof panelIn> => ({
  panel: "bot-settings",
  panelBot: BOT,
  panelView: view,
  panelItem: item,
  panelTab: undefined,
});

test("a page's address opens the Bot's chat with Bot settings on that page, Back walks up, and the address keeps the page", async () => {
  for (const [page, title, backTo] of [
    ["memory", "Memory", ["Bot settings"]],
    ["identity", "Edit setup", ["Setup", "Bot settings"]],
    ["computer", "Computer settings", ["Bot settings"]],
    ["grants", "People and teams", ["Sharing", "Bot settings"]],
    ["reset", "Reset Bot?", ["Setup", "Bot settings"]],
    ["profile", "Bot settings", []],
  ] as const) {
    asked = [];
    const { view, router } = openApp(botSettingsPath(BOT, page));
    let panel = await panelTitled(view, title);
    await waitFor(() => {
      expect(where(router).path).toBe(`/channel/${MAIN_CHAT}`);
      // The side panel's own address names the page, so a reload or a copied link opens it again.
      expect(panelIn(router)).toEqual(
        botSettingsAt(page === "profile" ? undefined : page),
      );
      expect(where(router).search.botSettings).toBeUndefined();
    }, LONG);
    // Back may open another panel view: every view loaded first, as on a person's page.
    await panelViewsLoaded();
    for (const next of backTo) {
      fireEvent.click(within(panel).getByRole("button", { name: "Back" }));
      panel = await panelTitled(view, next);
    }
    await settleReactWork();
    // The one write to the Bot is opening its main chat, which each Bot already has (the chat then
    // marks itself read, as any chat opened does). Reset Bot's page asks the reset only to count
    // what it would delete, which deletes nothing.
    expect(
      writesIn(asked).filter(
        (write) =>
          write.includes(botPath(BOT)) &&
          write !== `POST ${botPath(BOT)}/reset`,
      ),
    ).toEqual([`POST ${botPath(BOT)}/main-conversation`]);
    expect(resetsAsked.filter((countOnly) => !countOnly)).toEqual([]);
    if (page === "reset") expect(resetsAsked.length).toBeGreaterThan(0);
    resetsAsked = [];
    cleanup();
    queryClient.clear();
  }
}, 90_000);

test("Routines and Proactivity open the Bot's plan in the panel from their addresses", async () => {
  for (const [page, title] of [
    ["routines", GROWTH.name],
    ["proactivity", "Proactivity"],
  ] as const) {
    const { view, router } = openApp(botSettingsPath(BOT, page));
    const plan = await panelTitled(view, title);
    // The plan panel's own address: the Bot's plan on its Routines tab, or its Proactivity.
    await waitFor(
      () =>
        expect(panelIn(router)).toEqual(
          page === "routines"
            ? {
                panel: "plan",
                panelBot: BOT,
                panelView: undefined,
                panelItem: undefined,
                panelTab: "routines",
              }
            : {
                panel: "proactivity",
                panelBot: BOT,
                panelView: undefined,
                panelItem: undefined,
                panelTab: undefined,
              },
        ),
      LONG,
    );
    // Back opens Bot settings, another panel view: every view loaded first, as on a person's page.
    await panelViewsLoaded();
    fireEvent.click(within(plan).getByRole("button", { name: "Back" }));
    await panelTitled(view, "Bot settings");
    cleanup();
    queryClient.clear();
  }
}, 60_000);

/*
 * FOUND RESTORING 1.5's DROPPED FEATURES: every page Proactivity opens had its address given to
 * Proactivity itself, so each row on it led back to the Proactivity it was on, and `/routines/
 * check-ins/<id>` opened Proactivity too. Each is a page of its own again, over Proactivity.
 */
test("each page a Bot's Proactivity opens has its own address, and opens over Proactivity, Back to it", async () => {
  checkIns = [FOCUS];
  for (const [from, title, panelView, panelItem] of [
    [`/bots/${BOT}/proactivity/reports-to`, "Reports to", "reportsTo"],
    [botSettingsPath(BOT, "proactivitySchedule"), "Schedule", "schedule"],
    [`/bots/${BOT}/proactivity/focuses/new`, "Add focus", "addFocus"],
    [`/bots/${BOT}/proactivity/events/new`, "Add event", "addEvent"],
    [`/bots/${BOT}/proactivity/learned`, "What it has learned", "learned"],
    [`/routines/check-ins/${FOCUS.id}`, "Proactive check", "focus", FOCUS.id],
  ] as const) {
    const { view, router } = openApp(from);
    const panel = await panelTitled(view, title);
    await waitFor(
      () =>
        expect(panelIn(router)).toEqual({
          panel: "proactivity",
          panelBot: BOT,
          panelView,
          panelItem,
          panelTab: undefined,
        }),
      LONG,
    );
    if (panelView === "focus")
      // The focus's own page: what it watches, then On, Run now, How often and Remove.
      await within(panel).findByRole(
        "heading",
        { level: 2, name: FOCUS.subject },
        LONG,
      );
    fireEvent.click(within(panel).getByRole("button", { name: "Back" }));
    await panelTitled(view, "Proactivity");
    cleanup();
    queryClient.clear();
  }
}, 120_000);

test("a row on a Bot's Proactivity opens its page in the panel, never the Proactivity it is on", async () => {
  checkIns = [FOCUS];
  const { view, router } = openApp(botSettingsPath(BOT, "proactivity"));
  for (const [row, title] of [
    ["learned", "What it has learned"],
    ["schedule", "Schedule"],
    ["focus", "Proactive check"],
  ] as const) {
    const proactivity = await panelTitled(view, "Proactivity");
    const opens = await waitFor(() => {
      const found = proactivity.querySelector<HTMLElement>(
        `[data-opens-setting="${row}"]`,
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    }, LONG);
    fireEvent.click(opens);
    const page = await panelTitled(view, title);
    expect(panelIn(router).panel).toBe("proactivity");
    fireEvent.click(within(page).getByRole("button", { name: "Back" }));
  }
}, 60_000);

test("a card's link to a page of Bot settings is that page's address, whichever card draws it", async () => {
  // Found building this: where_do_i_change's rows put the server's link in the path whole, so its
  // query (`?settings=`) was read as part of the path and named no screen.
  const to = botSettingsPath(BOT, "memory");
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <ScreenLink label="Open Memory" to={to} />
          <WhereDoIChangeCard
            args={{}}
            output={{ screens: [{ title: "Memory", path: to, about: "" }] }}
            state="done"
            tool="where_do_i_change"
          />
        </>
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const links = await view.findAllByRole("link", { name: /Memory/ });
  expect(links.map((link) => link.getAttribute("href"))).toEqual([to, to]);
});

test("the chat's address alone opens no Bot settings", async () => {
  const { view } = openApp(`/channel/${MAIN_CHAT}`);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  await settleReactWork();
  expect(
    view.queryByRole("complementary", { name: "Bot settings" }),
  ).toBeNull();
  expect(view.queryByRole("complementary", { name: "Memory" })).toBeNull();
}, 30_000);

test("the chat's earlier address of a page of Bot settings (`?botSettings=`) still opens it, said again as the panel's address", async () => {
  const { view, router } = openApp(`/channel/${MAIN_CHAT}?botSettings=memory`);
  await panelTitled(view, "Memory");
  await waitFor(() => {
    expect(panelIn(router)).toEqual(botSettingsAt("memory"));
    expect(where(router).search.botSettings).toBeUndefined();
  }, LONG);
}, 30_000);

/** Every old address of a Bot's page, and the page of Bot settings it is now. */
const OLD_ADDRESSES: [string, BotSettingsPage][] = [
  ...(Object.entries(TODAYS_BOT_PAGES) as [string, BotSettingsPage][]).map(
    ([rest, page]): [string, BotSettingsPage] => [`/bots/${BOT}${rest}`, page],
  ),
  [`/bots/${BOT}/setup/name`, "identity"],
  [`/bots/${BOT}/setup/agent-url`, "agentUrl"],
];

test("with the new design, every old address of a Bot's page lands on its page's address", async () => {
  holdMainChat = true;
  for (const [from, page] of OLD_ADDRESSES) {
    const { router } = openApp(from);
    await waitFor(() => {
      expect(`${from} ${where(router).path}`).toBe(`${from} /bots/${BOT}`);
      expect(where(router).search.settings).toBe(page);
    }, LONG);
    cleanup();
    letHeldGo();
    queryClient.clear();
  }
}, 120_000);

test("Bot Admin's Instructions & skills tab opens INSTRUCTIONS.md in Bot settings with the new design, and stays without it", async () => {
  holdMainChat = true;
  botAdminOn = true;
  const from = `/bot-admin/${BOT}/skills`;
  const opened = openApp(from);
  await waitFor(() => {
    expect(where(opened.router).path).toBe(`/bots/${BOT}`);
    expect(where(opened.router).search.settings).toBe("instructionsFile");
  }, LONG);
  cleanup();
  letHeldGo();
  queryClient.clear();

  world.redesign = false;
  const today = openApp(from);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  await settleReactWork();
  expect(where(today.router).path).toBe(from);
  expect(where(today.router).search.settings).toBeUndefined();
}, 60_000);

test("a skill's file has an address: it opens the file, Back walks to its skill, then Setup; the tab's link to the file lands there, and today's tab opens it without the new design", async () => {
  botAdminOn = true;
  const file = `determined/skills/${SKILL.slug}/SKILL.md`;
  for (const from of [
    botFilePath(BOT, file),
    `/bot-admin/${BOT}/skills?file=${encodeURIComponent(file)}`,
  ]) {
    const { view, router } = openApp(from);
    let panel = await panelTitled(view, "SKILL.md");
    await waitFor(() => {
      expect(where(router).path).toBe(`/channel/${MAIN_CHAT}`);
      expect(panelIn(router)).toEqual(
        botSettingsAt("botSkillFile", `${SKILL.slug}/SKILL.md`),
      );
    }, LONG);
    await waitFor(
      () =>
        expect(
          panel.querySelector('[data-determined-file="text"]'),
        ).not.toBeNull(),
      LONG,
    );
    // Back may open another panel view: every view loaded first, as on a person's page.
    await panelViewsLoaded();
    for (const next of [SKILL.title, "Setup", "Bot settings"]) {
      fireEvent.click(within(panel).getByRole("button", { name: "Back" }));
      panel = await panelTitled(view, next);
    }
    cleanup();
    queryClient.clear();
  }

  // INSTRUCTIONS.md's address is the files page's own.
  expect(botFilePath(BOT, "determined/INSTRUCTIONS.md")).toBe(
    botSettingsPath(BOT, "instructionsFile"),
  );

  world.redesign = false;
  const { router } = openApp(botFilePath(BOT, file));
  await waitFor(() => {
    expect(where(router).path).toBe(`/bot-admin/${BOT}/skills`);
    expect(where(router).search.file).toBe(file);
  }, LONG);
}, 90_000);

test("without the new design, old addresses open today's pages, and a page's address opens today's page", async () => {
  world.redesign = false;
  for (const [from] of OLD_ADDRESSES.filter(
    ([rest]) => !/\/(access|agents|responsibilities)$/.test(rest),
  )) {
    const { router } = openApp(from);
    await waitFor(
      () => expect(where(router).path).toBe(from.replace(/\/$/, "")),
      LONG,
    );
    expect(where(router).search.settings).toBeUndefined();
    cleanup();
    queryClient.clear();
  }
  for (const page of Object.keys(BOT_SETTINGS_PAGES) as BotSettingsPage[]) {
    const { router } = openApp(botSettingsPath(BOT, page));
    // INSTRUCTIONS.md's page today is Bot Admin's Instructions & skills, which gives way to the
    // Bot's page where Bot Admin isn't offered, as it is here. A run's trace is Bot Admin's
    // Activity, which gives way to Bots.
    const today =
      page === "instructionsFile"
        ? `/bots/${BOT}`
        : page === "trace"
          ? "/bots"
          : todaysBotPagePath(BOT, page);
    await waitFor(
      () => expect(where(router).path).toBe(today.replace(/\/$/, "")),
      LONG,
    );
    cleanup();
    queryClient.clear();
  }
  expect(writesIn(asked)).toEqual([]);
}, 120_000);

/**
 * Bot Admin's pages of one Bot whose content Bot settings holds, and its page there (Instructions &
 * skills has its own test above). Its Overview holds what Bot settings doesn't (the spend limit)
 * and stays.
 */
const BOT_ADMIN_MOVED: [string, BotSettingsPage][] = [
  [`/bot-admin/${BOT}/connectors`, "connectors"],
  [`/bot-admin/${BOT}/connectors/new`, "connectors"],
  [`/bot-admin/${BOT}/sharing`, "sharing"],
  [`/bot-admin/${BOT}/activity`, "activity"],
  // The plan panel's Routines & triggers, under the Bot's Routines.
  [`/bot-admin/${BOT}/routines`, "adminRoutines"],
  [`/bots/${BOT}/connectors/new`, "connectors"],
];

test("Bot Admin's pages that Bot settings holds land on its page's address with the new design, and open as before without it", async () => {
  botAdminOn = true;
  holdMainChat = true;
  for (const [from, page] of BOT_ADMIN_MOVED) {
    const { router } = openApp(from);
    await waitFor(() => {
      expect(`${from} ${where(router).path}`).toBe(`${from} /bots/${BOT}`);
      expect(where(router).search.settings).toBe(page);
    }, LONG);
    cleanup();
    letHeldGo();
    queryClient.clear();
  }
  const stays = `/bot-admin/${BOT}`;
  const { router: admin } = openApp(stays);
  await settleReactWork();
  await waitFor(() => expect(where(admin).path).toBe(stays), LONG);
  cleanup();
  queryClient.clear();

  world.redesign = false;
  for (const [from] of BOT_ADMIN_MOVED) {
    const { router } = openApp(from);
    await settleReactWork();
    await waitFor(() => expect(where(router).path).toBe(from), LONG);
    expect(where(router).search.settings).toBeUndefined();
    cleanup();
    queryClient.clear();
  }
}, 120_000);

/**
 * A link to one run's trace (an email, a card, Bot Admin's Activity with `?trace=<run>`) opens that
 * run's Agent trace in Bot settings with the new design, Back walking up through Activity, and today's
 * Activity tab with the trace open without it. Its address names the run (`&item=<run>`).
 */
test("a link to one run's trace opens its Agent trace in Bot settings with the new design, and today's tab without it", async () => {
  botAdminOn = true;
  const RUN = "run_8f2c";
  const timeline = `${botPath(BOT)}/runs/${RUN}/timeline`;
  for (const from of [
    `/bot-admin/${BOT}/activity?trace=${RUN}`,
    botSettingsPath(BOT, "trace", undefined, RUN),
  ]) {
    asked = [];
    const { view, router } = openApp(from);
    let panel = await panelTitled(view, "Agent trace");
    await within(panel).findByRole("list", { name: "Steps" }, LONG);
    expect(asked.map((one) => `${one.method} ${one.path}`)).toContain(
      `GET ${timeline}`,
    );
    await waitFor(() => {
      expect(where(router).path).toBe(`/channel/${MAIN_CHAT}`);
      expect(panelIn(router)).toEqual(botSettingsAt("trace", RUN));
    }, LONG);
    // Back may open another panel view: every view loaded first, as on a person's page.
    await panelViewsLoaded();
    for (const next of ["Activity", "Bot settings"]) {
      fireEvent.click(within(panel).getByRole("button", { name: "Back" }));
      panel = await panelTitled(view, next);
    }
    cleanup();
    queryClient.clear();
  }

  world.redesign = false;
  for (const from of [
    `/bot-admin/${BOT}/activity?trace=${RUN}`,
    botSettingsPath(BOT, "trace", undefined, RUN),
  ]) {
    const { router } = openApp(from);
    await settleReactWork();
    await waitFor(() => {
      expect(where(router).path).toBe(`/bot-admin/${BOT}/activity`);
      expect(where(router).search.trace).toBe(RUN);
    }, LONG);
    cleanup();
    queryClient.clear();
  }
}, 120_000);
