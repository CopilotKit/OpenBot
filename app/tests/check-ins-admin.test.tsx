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
import userEvent from "@testing-library/user-event";
import { deploymentKeys } from "@/lib/deployment/queries";
import type {
  BotCheckInMetrics,
  CheckInMetrics,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";
import { CheckInsPage } from "@/routes/_authed/admin/proactive";
import {
  capabilityPath,
  overviewResponse,
  SETTINGS_PATH,
} from "./admin-settings-api";
import { answerBotsList } from "./bots-api";
import { CHECK_IN_USAGE_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Check-ins: the organization's switch, the daily limit, and each Bot's numbers. The server
 * is faked at the fetch boundary with the API's answers for the settings and the switches, and
 * `getCheckInUsage`'s for the numbers; the writes are the API's own.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const skipped = (counts: Partial<BotCheckInMetrics["runs"]["skipped"]>) => ({
  off_admin: 0,
  off_person: 0,
  paused: 0,
  capped: 0,
  unreachable: 0,
  no_sources: 0,
  busy: 0,
  ...counts,
});

const inbox: BotCheckInMetrics = {
  botId: "inbox-bot",
  name: "Inbox Bot",
  avatarSeed: "inbox-bot",
  peopleOn: 11,
  runs: {
    quiet: 1227,
    raised: 37,
    failed: 12,
    skipped: skipped({ paused: 4, capped: 2 }),
  },
  // 29 started and 3 more said useful are taken up; 9 hidden (4 of them said not useful) aren't.
  items: {
    raised: 47,
    started: 29,
    hidden: 9,
    cleared: 2,
    open: 7,
    useful: 5,
    notUseful: 4,
  },
  acceptance: 32 / 41,
  pinged: 44,
};
const fresh: BotCheckInMetrics = {
  botId: "general-assistant",
  name: "General Assistant",
  avatarSeed: "general-assistant",
  peopleOn: 2,
  runs: { quiet: 0, raised: 0, failed: 0, skipped: skipped({}) },
  items: { raised: 0, started: 0, hidden: 0, cleared: 0, open: 0 },
  acceptance: null,
  pinged: 0,
};

let organization: boolean | null = null;
let dailyRuns = 24;
const writes: { request: string; body: unknown }[] = [];

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method === "PATCH") {
      const body = JSON.parse(String(init?.body));
      writes.push({ request: `${method} ${path}`, body });
      if (path === capabilityPath("proactive")) {
        organization = body.organization;
        return Response.json({
          id: "proactive",
          title: "Proactivity",
          description: "",
          default: true,
          organization,
          roles: {},
          groups: {},
        });
      }
      if (path === SETTINGS_PATH) {
        dailyRuns = body.proactiveDailyRuns;
        return Response.json({});
      }
    }
    const overview = overviewResponse(path, {
      capabilities: [
        {
          capability: "proactive",
          title: "Proactivity",
          description:
            "Bots check people's apps in the background and tell them when something needs them.",
          default: true,
          organization,
          roles: {},
          groups: {},
        },
      ],
      settings: {
        ssoRequired: false,
        actionRecording: false,
        inactiveComputerDays: 30,
        modelAllowlist: { enabled: false, models: [] },
        mcpAllowlist: { enabled: false, servers: [] },
        skillSharing: false,
        proactiveDailyRuns: dailyRuns,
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
    // Whose each Bot is comes from the list of Bots (check-in-owners.test.tsx); none here.
    const listed = answerBotsList(input, init, { visible: [] });
    if (listed) return listed;
    if (path.startsWith(`${CHECK_IN_USAGE_PATH}?days=`)) {
      const days = Number(path.split("=")[1]) as 7 | 30;
      const body: CheckInMetrics = {
        days,
        dailyRuns,
        bots: [fresh, inbox],
        pings: { sent: 59, itemsPerPing: 2.2291 },
      };
      return Response.json(body);
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

/** The team edition, as a server from before the edition switch reads. */
function seedTeamEdition() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
}

beforeEach(() => {
  organization = null;
  dailyRuns = 24;
  queryClient.clear();
  seedTeamEdition();
  serving();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: CheckInsPage }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the page is titled Proactivity and says what it holds, with no word of routines", async () => {
  const view = await draw();
  await view.findByRole("switch", { name: "Proactivity for everybody" });
  const title = view.getByRole("heading", { level: 1 });
  expect(title.textContent).toBe("Proactivity");
  // The page's header and its sections speak of proactivity alone: no routine is set here.
  const header = title.closest("header");
  expect(header?.textContent?.toLowerCase()).not.toContain("routine");
  // The section under the title doesn't say the title again.
  expect(
    view
      .getAllByRole("heading")
      .filter((heading) => heading.textContent === "Proactivity"),
  ).toHaveLength(1);
});

test("each Bot shows how often people took up what it raised, and its breakdown counts only, skips by reason", async () => {
  const view = await draw();
  const row = await view.findByRole("button", { name: /Inbox Bot/ });
  expect(row.textContent).toContain(
    "1,276 checks · 47 items · On for 11 people",
  );
  expect(row.textContent).toContain("78% accepted");
  // Nothing answered yet is not 0%.
  expect(
    (await view.findByRole("button", { name: /General Assistant/ }))
      .textContent,
  ).toContain("No answers yet");
  expect(view.getByText("2.2 items in each, on average")).toBeTruthy();

  fireEvent.click(row);
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "Last 7 days. 11 people have proactivity on for it now.",
  );
  expect(dialog.textContent).toContain("Skipped before looking6");
  expect(dialog.textContent).toContain("Bot paused4");
  expect(dialog.textContent).toContain("Over the daily limit2");
  // A reason nothing was skipped for is left out.
  expect(dialog.textContent).not.toContain("Turned off by an admin");
  // What people said of its items, beside where each stands.
  expect(dialog.textContent).toContain("Useful5");
  expect(dialog.textContent).toContain("Not useful4");
});

test("the switch turns check-ins off for the organization, and the limit saves only a whole number from 1 to 1440", async () => {
  const view = await draw();
  const toggle = await view.findByRole("switch", {
    name: "Proactivity for everybody",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `PATCH ${capabilityPath("proactive")}`,
      body: { organization: false },
    }),
  );
  await view.findByText("Off. No Bot is proactive for anybody.");

  fireEvent.click(view.getByRole("button", { name: /Daily limit/ }));
  const field = await view.findByLabelText("Looks per person per day");
  const save = view.getByRole("button", { name: "Save" });
  /*
   * Typed, not set: the box is a Base UI input, which reads keystrokes, so `fireEvent.change` would
   * move the DOM value and leave the dialog's own state where it was.
   */
  const user = userEvent.setup({ document });
  for (const value of ["0", "1441", "2.5", ""]) {
    await user.clear(field);
    if (value) await user.type(field, value);
    expect(save.hasAttribute("disabled")).toBe(true);
  }
  await user.clear(field);
  await user.type(field, "12");
  expect(save.hasAttribute("disabled")).toBe(false);
  fireEvent.click(save);
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `PATCH ${SETTINGS_PATH}`,
      body: { proactiveDailyRuns: 12 },
    }),
  );
  await view.findByText(
    "Up to 12 looks a day for each person. A Chief of Staff's round counts once.",
  );
});
