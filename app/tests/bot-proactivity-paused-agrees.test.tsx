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
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { BotRoster } from "@/components/bots/bot-roster";
import { ProactivityPointer } from "@/components/routines/proactivity-pointer";
import { CheckInPage } from "@/components/suggestions/check-in-page";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { ProactiveSetting } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  activityResponse,
  answerBotAttention,
  answerBotsList,
  attentionOf,
  botOperationPath,
} from "./bots-api";
import { CONVERSATIONS_PATH, TASKS_PATH } from "./conversations-api";
import {
  CHECK_IN_ITEMS_PATH,
  CHECK_INS_PATH,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Paused is a state of its own, and every screen that says whether a Bot looks says it alike.
 *
 * FOUND IN REVIEW (Dec 2026): a Bot whose Proactivity paused after 14 days unanswered showed
 * "Proactivity is paused ... it stopped looking" over a Status row that read "Looks every hour and
 * tells you when something needs you". The notice read the pause; the row read only its checks'
 * switches, which a pause leaves on. Every surface now reads one derived answer (`useBotLooking`):
 * the tab's notice and Status row, its check rows on the Overview tab and on their own page, the
 * Routines pointer rows, and the Bots list. This draws them all at once, paused, and then turned
 * back on, through the real components and a fake of OpenBot's API at the fetch boundary.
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
  queryClient.clear();
});

const BOT = "inbox";
const NAME = "Inbox Bot";
const AGENT = {
  id: BOT,
  name: NAME,
  endpoint: null,
  mine: true,
} as AgentProfile;
const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-pause`;
const now = new Date().toISOString();

/** The Bot's one check, on, every hour: a pause leaves it on. */
const CHECK: ProactiveSetting = {
  id: "check-1",
  botId: BOT,
  conversationId: "own-inbox",
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  followsChiefOfStaff: false,
  nextRunAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: now,
  updatedAt: now,
};

let paused = true;

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === PAUSE_PATH) {
      if (method === "DELETE") {
        paused = false;
        return new Response(null, { status: 204 });
      }
      return Response.json({
        pause: paused
          ? {
              botId: BOT,
              pausedAt: now,
              why: "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
            }
          : null,
      });
    }
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: [CHECK],
        allowed: true,
        nextCursor: null,
      });
    if (path === PREFERENCES_PATH)
      return Response.json({ proactive: "on", skin: "openbot" });
    if (path === botOperationPath(BOT, "activity")) return activityResponse({});
    if (path === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (path === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    if (path === CONVERSATIONS_PATH)
      return Response.json({ conversations: [], nextCursor: null });
    return (
      answerBotAttention(input, init, { bots: [attentionOf(BOT, NAME)] }) ??
      answerBotsList(input, init, {
        visible: [{ id: BOT, name: NAME, mine: true }],
      }) ??
      approvalInboxResponse(input) ??
      Response.json({ detail: "not served" }, { status: 404 })
    );
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  paused = true;
  // The app's one client is shared by every file in the run: start from nothing another left.
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    eventWakeUps: false,
  });
});

/** Every screen that says whether the Bot looks, side by side, each in a region of its own. */
function Surfaces() {
  return (
    <>
      <section aria-label="Proactivity tab">
        <ProactivityTab agent={AGENT} />
      </section>
      <section aria-label="Overview tab">
        <BotActivitySections agentId={BOT} />
      </section>
      <section aria-label="Check page">
        <CheckInPage
          back={{ to: "/bots/$agentId/proactivity", params: { agentId: BOT } }}
          botName={NAME}
          off={null}
          setting={CHECK}
        />
      </section>
      <section aria-label="Bot's Routines">
        <ProactivityPointer agentId={BOT} />
      </section>
      <section aria-label="Routines">
        <ProactivityPointer />
      </section>
      <section aria-label="Bots list">
        <BotRoster />
      </section>
      <section aria-label="Settings tab">
        <BotSettingsRows agent={AGENT} />
      </section>
    </>
  );
}

async function draw() {
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: Surfaces,
      }),
    ]),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const region = (name: string) => within(view.getByRole("region", { name }));
  return { view, region };
}

/** The pointer row's line, on a Bot's Routines page or on Routines. */
const pointerLine = (scope: ReturnType<typeof within>) =>
  scope
    .getByRole("link", { name: /proactivity/i })
    .querySelector("[data-looking]");

test("a paused Bot says it is paused on every screen that says whether it looks, and none says it looks", async () => {
  serving();
  const { view, region } = await draw();

  // Its tab: the notice, and the Status row under it, which keeps the person's switch on.
  const tab = region("Proactivity tab");
  expect(await tab.findByText("Proactivity is paused")).toBeTruthy();
  await waitFor(() =>
    expect(
      view.container.querySelector(
        "[data-proactivity-setting=proactive] [data-looking]",
      )?.textContent,
    ).toBe("Paused. It doesn't look until you turn it back on."),
  );
  expect(
    tab.getByRole("switch", { name: "Proactive" }).getAttribute("aria-checked"),
  ).toBe("true");

  // Its check, on the Overview tab and on its own page.
  await waitFor(() =>
    expect(region("Overview tab").getByText(/Paused/)).toBeTruthy(),
  );
  expect(region("Check page").getByText("Paused")).toBeTruthy();

  // The Routines pointer rows, for the one Bot and for every Bot.
  for (const name of ["Bot's Routines", "Routines"])
    await waitFor(() =>
      expect(pointerLine(region(name))?.getAttribute("data-looking")).toBe(
        "paused",
      ),
    );

  // The Bots list.
  await waitFor(() =>
    expect(region("Bots list").getByText(/Proactivity paused/)).toBeTruthy(),
  );

  // Nowhere, the Settings tab included, says it looks or when it looks next.
  await region("Settings tab").findByText("Routines");
  const all = view.container.textContent ?? "";
  expect(all).not.toMatch(/Looks every/);
  expect(all).not.toMatch(/Next check/);
  expect(all).not.toMatch(/Proactive\. Every/);

  // Turned back on, every one of them says it looks again, from the same answer.
  const user = userEvent.setup({ document });
  await user.click(tab.getByRole("button", { name: "Turn back on" }));
  await waitFor(() =>
    expect(
      view.container.querySelector(
        "[data-proactivity-setting=proactive] [data-looking]",
      )?.textContent,
    ).toBe("Looks every hour and tells you when something needs you."),
  );
  expect(tab.queryByText("Proactivity is paused")).toBeNull();
  for (const name of ["Bot's Routines", "Routines"])
    expect(pointerLine(region(name))?.getAttribute("data-looking")).toBe("on");
  expect(region("Overview tab").getByText(/Next check/)).toBeTruthy();
  expect(region("Check page").getByText(/Next check/)).toBeTruthy();
  expect(region("Bots list").queryByText(/Proactivity paused/)).toBeNull();
});
