import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { ReactNode } from "react";
import { PluginBotPage } from "@/components/manage/plugin-bot-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { PluginToolPage } from "@/components/manage/plugin-tool-page";
import { SkillPage } from "@/components/manage/skill-page";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { botLabels } from "@/lib/agents/owners";
import type { Bot, BotOwner } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import type {
  BotCheckInMetrics,
  CheckInMetrics,
} from "@/lib/enterprise/queries";
import { CheckInsPage } from "@/routes/_authed/admin/proactive";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, BOTS_PATH, sentRequest } from "./bots-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import { CHECK_IN_USAGE_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";
import { SKILLS_PATH, skillsResponse } from "./skills-api";

/**
 * Admin's other lists of every Bot in the organization say whose each Bot is, as Available to on a
 * UI component does (component-bots-owners.test.tsx): a skill's Bots, an app's By Bot and a tool's
 * Bots, the check-ins each Bot made, and the one-line names approval rules, Activity, Learning and
 * the grant dialog use.
 *
 * Every person gets their own copy of the Bots OpenBot starts with, under the one name, so each of
 * these drew "General Assistant" once per person: an admin couldn't tell whose Bot they were
 * switching, opening or reading. The organization is production-sized: 180 people, each with their
 * own General Assistant, two of them both called Sam Lee and one with no name at all, plus a Bot
 * OpenBot made for everyone and two people's Bots that happen to share a name.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const PEOPLE = 180;
const COPIES = PEOPLE + 4;
const APP = "fernhill-seed-shop";
const TOOL = "look_up_stock";
const originalFetch = global.fetch;
let sent: ReturnType<typeof sentRequest>[];

function person(index: number): BotOwner {
  return {
    id: `user_${index}`,
    name: `Person ${String(index).padStart(3, "0")}`,
    email: `person${index}@example.com`,
    image: null,
  };
}

/** Somebody else's private copy of General Assistant, as the list of every Bot answers it. */
function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: "General Assistant",
    title: "",
    roleDescription: "",
    avatarSeed: "general-assistant",
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: false,
    mine: false,
    withheld: false,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

const ME: BotOwner = {
  id: "user_me",
  name: "Dana Whitfield",
  email: "dana@example.com",
  image: null,
};
const SAM_ONE: BotOwner = {
  id: "user_sam1",
  name: "Sam Lee",
  email: "sam.lee@example.com",
  image: null,
};
const SAM_TWO: BotOwner = {
  id: "user_sam2",
  name: "Sam Lee",
  email: "slee@example.com",
  image: null,
};
const NAMELESS: BotOwner = {
  id: "user_nameless",
  name: null,
  email: "contractor@example.com",
  image: null,
};

const ORGANIZATION: Bot[] = [
  bot("ga-me", { mine: true, canManage: true, owner: ME }),
  ...Array.from({ length: PEOPLE }, (_, index) =>
    bot(`ga-${index}`, { owner: person(index) }),
  ),
  bot("ga-sam1", { owner: SAM_ONE }),
  bot("ga-sam2", { owner: SAM_TWO }),
  bot("ga-nameless", { owner: NAMELESS }),
  bot("knowledge", {
    name: "Knowledge",
    ownerless: true,
    visibility: "public",
  }),
  bot("research-ada", { name: "Researcher", owner: person(7) }),
  bot("research-sam", { name: "Researcher", owner: SAM_TWO }),
  bot("expenses", { name: "Expenses", owner: SAM_ONE }),
];

/** Which Bots hold the skill, the tool, and anything of the app: some of the copies, not all. */
const HOLDERS = ["ga-me", "ga-3", "ga-sam1", "knowledge", "research-ada"];

const shop = {
  id: APP,
  title: "Fernhill Seed Shop",
  vendor: "Fernhill",
  url: "https://shop.example/mcp",
  summary: "Seed stock.",
  docsUrl: "",
  provenance: "first-party",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: null,
  tools: [
    {
      name: TOOL,
      ref: `${APP}/${TOOL}`,
      description: "Look up seed stock.",
      serverId: APP,
      inputSchema: {},
      effect: "read",
      destructive: false,
      grantedTo: HOLDERS,
    },
  ],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
} as TodayServer;

const skipped = {
  off_admin: 0,
  off_person: 0,
  paused: 0,
  capped: 0,
  unreachable: 0,
  no_sources: 0,
  busy: 0,
};

/** Each Bot's check-ins, counted per Bot as the server counts them: one row per person's copy. */
const CHECK_INS: BotCheckInMetrics[] = ORGANIZATION.map((one, index) => ({
  botId: one.id,
  name: one.name,
  avatarSeed: one.avatarSeed,
  peopleOn: 1,
  runs: { quiet: 10, raised: index % 3, failed: 0, skipped },
  items: { raised: index % 3, started: 0, hidden: 0, cleared: 0, open: 0 },
  acceptance: null,
  pinged: 0,
}));

beforeEach(() => {
  sent = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = sentRequest(input, init);
      const path = request.path.split("?")[0];
      // readBots is a POST that writes nothing: answered, and not counted among the writes.
      if (request.method === "POST" && path === `${BOTS_PATH}/read`)
        return answerBotsList(input, init, {
          visible: ORGANIZATION,
          hidden: [],
        });
      sent.push(request);
      if (request.method !== "GET") return new Response(null, { status: 204 });
      if (path === ME_PATH)
        return meResponse({
          user: {
            id: ME.id,
            name: ME.name as string,
            email: ME.email,
            role: "admin",
          },
        });
      if (path === SKILLS_PATH)
        return skillsResponse([
          {
            slug: "triage",
            title: "Triage the inbox",
            summary: "Sorts new mail by what needs an answer",
            grantedTo: HOLDERS,
          },
        ]);
      if (path === CHECK_IN_USAGE_PATH) {
        const body: CheckInMetrics = {
          days: 7,
          dailyRuns: 24,
          bots: CHECK_INS,
          pings: { sent: 0, itemsPerPing: null },
        };
        return Response.json(body);
      }
      if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
      if (path === APP_ACCESS_REQUESTS_PATH)
        return appAccessRequestsResponse([]);
      return (
        answerBotsList(input, init, { visible: ORGANIZATION, hidden: [] }) ??
        answerAppsApi(input, init, {
          catalogue: [],
          servers: [shop],
          botsMayCallBack: true,
          redirectUri: null,
          composioConfigured: true,
          provider: "composio",
          authorizesPerAction: false,
        }) ??
        Response.json({ detail: "Not here." }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

/** A screen under Admin, where lists hold every Bot in the organization. */
function underAdmin(screen: () => ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: screen }),
  });
  return render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

type View = ReturnType<typeof render>;

/** The row of one Bot, by its id. */
function rowOf(view: View, id: string): HTMLElement {
  const row = view.container.querySelector(`[data-bot='${id}']`);
  if (!row) throw new Error(`no row for ${id}`);
  return row as HTMLElement;
}

/** Opens the gathered General Assistant row and waits for each person's copy. */
async function openCopies(view: View) {
  const gathered = await view.findByText(
    new RegExp(`^${COPIES} people each have one\\.`),
  );
  // One row for them all until it is opened.
  expect(view.getAllByText("General Assistant")).toHaveLength(1);
  expect(view.container.querySelector("[data-bot='ga-0']")).toBeNull();
  fireEvent.click(gathered);
  await waitFor(() => rowOf(view, `ga-${PEOPLE - 1}`));
  return gathered;
}

/** Every copy names its owner, yours first and saying so, two Sams told apart by address. */
function expectEveryCopyNamed(view: View) {
  const copies = [
    ...view.container.querySelectorAll<HTMLElement>("[data-bot^='ga-']"),
  ];
  expect(copies).toHaveLength(COPIES);
  const first = copies[0] as HTMLElement;
  expect(first.getAttribute("data-bot")).toBe("ga-me");
  expect(within(first).getByText("Yours")).toBeTruthy();
  for (let index = 0; index < PEOPLE; index += 1)
    expect(rowOf(view, `ga-${index}`).textContent).toContain(
      person(index).name as string,
    );
  expect(
    within(rowOf(view, "ga-sam1")).getByText("sam.lee@example.com"),
  ).toBeTruthy();
  expect(
    within(rowOf(view, "ga-sam2")).getByText("slee@example.com"),
  ).toBeTruthy();
  expect(
    within(rowOf(view, "ga-nameless")).getByText("contractor@example.com"),
  ).toBeTruthy();
  // No copy is a row that says only "General Assistant".
  for (const copy of copies)
    expect(
      copy.querySelector("[data-slot=item-title]")?.textContent?.trim(),
    ).not.toBe("General Assistant");
}

/** Every switch on the screen, by what it is called. */
function switchNames(view: View): string[] {
  return view
    .getAllByRole("switch")
    .map((element) => element.getAttribute("aria-label") ?? "");
}

describe("a skill's Bots, under Admin", () => {
  test("gathers each person's copy under one row, names every owner, and switches one copy only", async () => {
    const view = underAdmin(() => <SkillPage place="admin" slug="triage" />);
    await view.findByText("Triage the inbox");
    const gathered = await openCopies(view);
    expect(gathered.textContent).toBe(
      `${COPIES} people each have one. On for 3 of ${COPIES}.`,
    );
    expectEveryCopyNamed(view);

    // Somebody's own Bot and everyone's say whose they are.
    expect(within(rowOf(view, "expenses")).getByText("Sam Lee")).toBeTruthy();
    expect(
      within(rowOf(view, "knowledge")).getByText(
        "For everyone in the organization",
      ),
    ).toBeTruthy();

    // No two switches are called the same.
    const names = switchNames(view);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(
      "General Assistant, Sam Lee (slee@example.com) offers Triage the inbox",
    );

    const samTwo = within(rowOf(view, "ga-sam2")).getByRole("switch");
    expect(samTwo.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(samTwo);
    await waitFor(() =>
      expect(sent.filter((request) => request.method !== "GET")).toHaveLength(
        1,
      ),
    );
    expect(sent.find((request) => request.method !== "GET")?.path).toContain(
      "ga-sam2",
    );
  });
});

describe("an app's page, under Admin", () => {
  test("By Bot gathers each person's copy, and each copy opens that person's Bot", async () => {
    const view = underAdmin(() => <PluginPage pluginKey={APP} />);
    await view.findByText("By Bot");
    const gathered = await openCopies(view);
    expect(gathered.textContent).toBe(
      `${COPIES} people each have one. 3 of ${COPIES} can call some of its actions.`,
    );
    expectEveryCopyNamed(view);
    // Each copy is a link to its own Bot's page for this app.
    for (const id of ["ga-me", "ga-0", "ga-sam1", "ga-sam2"])
      expect(rowOf(view, id).getAttribute("href")).toBe(
        `/admin/plugins/${APP}/bots/${id}`,
      );
    expect(rowOf(view, "ga-3").textContent).toContain("1 tool");
  });

  test("a tool's page gathers each person's copy and names every owner", async () => {
    const view = underAdmin(() => (
      <PluginToolPage pluginKey={APP} toolName={TOOL} />
    ));
    await view.findByText("Look up seed stock.");
    const gathered = await openCopies(view);
    expect(gathered.textContent).toBe(
      `${COPIES} people each have one. On for 3 of ${COPIES}.`,
    );
    expectEveryCopyNamed(view);
    const names = switchNames(view);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(
      // The tool in words, as its page's title names it.
      "Let General Assistant, Person 000 (person0@example.com) call Look up stock",
    );
  });

  test("one person's Bot's page says whose it is", async () => {
    const view = underAdmin(() => (
      <PluginBotPage agentId="ga-sam2" pluginKey={APP} />
    ));
    await view.findByText(
      /^General Assistant is Sam Lee's \(slee@example\.com\)\. Which Fernhill Seed Shop actions/,
    );
  });
});

describe("check-ins, under Admin", () => {
  test("each person's copy is gathered and names its owner, and its breakdown says whose", async () => {
    const view = underAdmin(() => <CheckInsPage />);
    await openCopies(view);
    expectEveryCopyNamed(view);
    fireEvent.click(rowOf(view, "ga-sam2"));
    const dialog = await view.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "General Assistant is Sam Lee's (slee@example.com).",
    );
  });
});

describe("a Bot's name in a sentence, a menu or a picker", () => {
  test("a name more than one Bot has says whose each is, and no two are the same", () => {
    const labels = botLabels(ORGANIZATION);
    const all = [...labels.values()];
    expect(all).toHaveLength(ORGANIZATION.length);
    expect(new Set(all).size).toBe(all.length);
    expect(labels.get("ga-me")).toBe("General Assistant (yours)");
    expect(labels.get("ga-0")).toBe("General Assistant (Person 000)");
    expect(labels.get("ga-sam1")).toBe(
      "General Assistant (Sam Lee, sam.lee@example.com)",
    );
    expect(labels.get("ga-sam2")).toBe(
      "General Assistant (Sam Lee, slee@example.com)",
    );
    expect(labels.get("ga-nameless")).toBe(
      "General Assistant (contractor@example.com)",
    );
    expect(labels.get("research-sam")).toBe("Researcher (Sam Lee)");
    // A name only one Bot has reads as it always did.
    expect(labels.get("knowledge")).toBe("Knowledge");
    expect(labels.get("expenses")).toBe("Expenses");
  });
});
