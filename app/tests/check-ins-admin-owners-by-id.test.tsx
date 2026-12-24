import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { deploymentKeys } from "@/lib/deployment/queries";
import type {
  BotCheckInMetrics,
  CheckInMetrics,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";
import { CheckInsPage } from "@/routes/_authed/admin/proactive";
import { overviewResponse } from "./admin-settings-api";
import {
  answerBotsPage,
  botListReads,
  idReads,
  largeOrganization,
} from "./bots-list-server";
import { CHECK_IN_USAGE_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Check-ins, in an organization of more Bots than two pages (bots-list-server.ts). The page
 * says whose each counted Bot is, since every person's copy of General Assistant has the one name.
 * It read every Bot in the organization for that; now it reads the counted Bots alone, by id.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const counted = (
  botId: string,
  name: string,
  peopleOn = 1,
): BotCheckInMetrics => ({
  botId,
  name,
  avatarSeed: botId,
  peopleOn,
  runs: {
    quiet: 3,
    raised: 1,
    failed: 0,
    skipped: {
      off_admin: 0,
      off_person: 0,
      paused: 0,
      capped: 0,
      unreachable: 0,
      no_sources: 0,
      busy: 0,
    },
  },
  items: { raised: 2, started: 1, hidden: 0, cleared: 0, open: 1 },
  acceptance: 1,
  pinged: 1,
});

let paths: string[];
/** The Bots the usage read counts, as the server answers them. */
let bots: BotCheckInMetrics[];

beforeEach(() => {
  // Two people's own General Assistant, past the first page by name, and a Bot for everyone.
  bots = [
    counted("ga-150", "General Assistant"),
    counted("ga-250", "General Assistant"),
    counted("zephyr", "Zephyr Ledger"),
  ];
  paths = [];
  idReads.length = 0;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const organization = largeOrganization();
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.invalid");
    const path = String(input);
    paths.push(`${url.pathname}${url.search}`);
    const listed = answerBotsPage(input, init, organization);
    if (listed) return listed;
    if (path.startsWith(`${CHECK_IN_USAGE_PATH}?days=`)) {
      const body: CheckInMetrics = {
        days: 7,
        dailyRuns: 24,
        bots,
        pings: { sent: 3, itemsPerPing: 2 },
      };
      return Response.json(body);
    }
    const overview = overviewResponse(path, {
      capabilities: [],
      settings: {
        ssoRequired: false,
        actionRecording: false,
        inactiveComputerDays: 30,
        modelAllowlist: { enabled: false, models: [] },
        mcpAllowlist: { enabled: false, servers: [] },
        skillSharing: false,
        proactiveDailyRuns: 24,
      },
      groups: [],
      network: [],
      defaultDestinations: [],
      mcpServers: [],
      builtInModel: "openai/gpt-5.6-terra",
      scim: {
        configured: false,
        connectionId: "directory",
        baseUrl: null,
        rotating: false,
      },
      otel: { configured: false },
      actionRecordRetentionDays: 90,
    });
    if (overview) return overview;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: CheckInsPage }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

/*
 * The admin switched proactivity off for everybody, so nobody has it on with any Bot now. Each row
 * is one person's own Bot under their name, and "Person 150 · 0 people" read as nonsense: a row says
 * what the Bot did in the window, then that it is off now, and a person's own Bot that is on says
 * so without counting its one person.
 */
test("a Bot nobody has proactivity on with reads Off now, never 0 people, and one person's own Bot never counts people", async () => {
  bots = [
    counted("ga-150", "General Assistant", 0),
    counted("ga-250", "General Assistant", 1),
    counted("zephyr", "Zephyr Ledger", 0),
  ];
  const view = await draw();
  fireEvent.click(await view.findByText("General Assistant"));
  const off = await view.findByRole("button", { name: /Person 150/ });
  const on = view.getByRole("button", { name: /Person 250/ });
  await waitFor(() =>
    expect(off.textContent).toContain("4 checks · 2 items · Off now"),
  );
  expect(on.textContent).toContain("4 checks · 2 items · On now");
  const everyone = view.getByRole("button", { name: /Zephyr Ledger/ });
  expect(everyone.textContent).toContain("4 checks · 2 items · Off now");
  expect(view.container.textContent).not.toMatch(/\b\d+ (people|person)\b ·/);

  fireEvent.click(off);
  const dialog = await view.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "Last 7 days. Proactivity is off for it now.",
    ),
  );
  expect(dialog.textContent).not.toContain("0 people");
});

test("whose each counted Bot is comes from those Bots alone, read by id", async () => {
  const view = await draw();
  // The two copies gathered under one row, which opens onto each person's.
  fireEvent.click(await view.findByText("General Assistant"));
  await view.findByText("Person 150");
  await view.findByText("Person 250");
  await view.findByText("Zephyr Ledger");

  // No list of Bots read at all: the counted ones, by id, once.
  expect(botListReads(paths)).toEqual([]);
  expect(idReads).toHaveLength(1);
  expect([...(idReads[0]?.ids ?? [])].sort()).toEqual([
    "ga-150",
    "ga-250",
    "zephyr",
  ]);
  expect(idReads[0]?.scope).toBe("organization");

  // Its breakdown says whose it is.
  fireEvent.click(view.getByRole("button", { name: /Person 250/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "General Assistant is Person 250's (person250@example.com).",
    ),
  );
});
