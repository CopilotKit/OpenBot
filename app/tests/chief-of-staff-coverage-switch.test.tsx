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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { ChiefOfStaffSettingsPage } from "@/components/chief-of-staff/settings-page";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { ProactiveSetting } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH } from "./accounts-api";
import { sentRequest } from "./bots-api";
import { CHECK_INS_PATH, ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * THE CHIEF OF STAFF'S BOTS ROW SAYS WHAT ITS SWITCH IS SET TO, AND NOTHING ELSE.
 *
 * FOUND IN DOGFOODING (16 Dec 2026). In the Chief of Staff's settings each Bot's row had a switch for
 * whether the Chief of Staff hears from it, and, beside the Bot's name, a badge saying the Bot's own
 * Proactivity: "Proactivity off" for every Bot with no proactive check of its own. A person read the
 * badge as what the switch did. Switched on, the row still said Proactivity off; switched off, it said
 * "Not covered" under it; no press ever turned "Proactivity" on. The save itself worked every time.
 *
 * Before that (test box, Dec 2026) the same row said a Bot "looks on its schedule" from the switch alone,
 * while its own Proactivity tab said it was off. Both were one row saying two settings. Now:
 *
 * - The row says only what its switch is set to (`data-covered`, from the value the switch shows), and
 *   whether the Bot looks on its own is said on its own Proactivity tab, which the row opens.
 * - Pressed off and on, the switch and the line move together, and each holds after the page is drawn
 *   again from the server, as a reload does.
 *
 * Drawn through the real components against one fake of OpenBot's API at the fetch boundary, which
 * saves a change as the server does (PATCH .../chief-of-staff/coverage answers every Bot as saved).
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

const BOT = "ops";
const NAME = "Ops Agent";
const AGENT = {
  id: BOT,
  name: NAME,
  endpoint: null,
  mine: true,
} as AgentProfile;
const CHIEF = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;
const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-pause`;
const now = new Date().toISOString();

type Own = "off" | "on" | "paused";

/** The Bot's one check: on unless the Bot is off. A pause leaves it on. */
const check = (own: Own): ProactiveSetting => ({
  id: "check-1",
  botId: BOT,
  conversationId: "own-ops",
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: own !== "off",
  intervalMinutes: 60,
  followsChiefOfStaff: true,
  nextRunAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: now,
  updatedAt: now,
});

/**
 * One server, as OpenBot's answers it: the Bot's own switch as said, and whether the Chief of Staff
 * hears from it kept between requests, so a change is still there when the page reads it again.
 */
function serving(own: Own, covered = true) {
  const saved = { covered };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const sent = sentRequest(input, init);
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: [check(own)],
        allowed: true,
        nextCursor: null,
      });
    if (path === PAUSE_PATH)
      return Response.json({
        pause:
          own === "paused"
            ? {
                botId: BOT,
                pausedAt: now,
                why: "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
              }
            : null,
      });
    if (path === PREFERENCES_PATH)
      return Response.json({ proactive: "on", skin: "openbot" });
    if (path === CHIEF)
      return Response.json({
        chiefOfStaff: {
          botId: "cos",
          name: "Chief of Staff",
          conversationId: "conv_cos",
          checkInId: "chk_cos",
          createdAt: now,
          lastRun: null,
          nextSweepAt: null,
          intervalMinutes: 60,
          covered: saved.covered ? 1 : 0,
        },
        off: null,
      });
    if (path === `${CHIEF}/coverage`) {
      if (sent.method === "PATCH") {
        const [change] = (sent.body as { bots: { enabled?: boolean }[] }).bots;
        if (change?.enabled !== undefined) saved.covered = change.enabled;
      }
      const coverage = [
        {
          botId: BOT,
          name: NAME,
          owned: true,
          lastUsedAt: now,
          enabled: saved.covered,
          route: "reports",
          proactive: own !== "off",
          paused: own === "paused",
        },
      ];
      return Response.json(
        sent.method === "PATCH" ? { coverage } : { coverage, nextCursor: null },
      );
    }
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return saved;
}

/** Nothing read yet, as a page that has just loaded: only what the app is served with. */
function freshPage() {
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    eventWakeUps: false,
  });
}

beforeEach(freshPage);

function Surfaces() {
  return (
    <>
      <section aria-label="Proactivity tab">
        <ProactivityTab agent={AGENT} />
      </section>
      <section aria-label="Chief of Staff settings">
        <ChiefOfStaffSettingsPage />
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
  return {
    view,
    region: (name: string) => within(view.getByRole("region", { name })),
  };
}

/** The Bot's row in the Chief of Staff's settings, once drawn. */
async function rowOf(view: Awaited<ReturnType<typeof draw>>["view"]) {
  return waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      `[data-row=coverage-row][data-bot-id=${BOT}]`,
    );
    if (!found) throw new Error("no row yet");
    return found;
  });
}

/** What the row's switch and the line under the name say, by their state, never their words. */
function said(row: HTMLElement) {
  return {
    switch: within(row)
      .getByRole("switch", { name: `Cover ${NAME}` })
      .getAttribute("aria-checked"),
    line: row.querySelector("[data-covered]")?.getAttribute("data-covered"),
  };
}

for (const own of ["off", "on", "paused"] as const)
  test(`a covered Bot that is ${own} on its own tab: its Chief of Staff row says only that it's covered`, async () => {
    serving(own);
    const { view, region } = await draw();

    // Its own tab says whether it looks, with its own Proactive switch.
    await waitFor(() =>
      expect(
        view.container
          .querySelector("[data-proactivity-setting=proactive] [data-looking]")
          ?.getAttribute("data-looking"),
      ).toBe(own),
    );
    expect(
      region("Proactivity tab")
        .getByRole("switch", { name: "Proactive" })
        .getAttribute("aria-checked"),
    ).toBe(own === "off" ? "false" : "true");

    // The Chief of Staff's row: its switch and its line agree, and nothing in it says the Bot's own.
    const row = await rowOf(view);
    await waitFor(() =>
      expect(said(row)).toEqual({ switch: "true", line: "true" }),
    );
    expect(row.querySelector("[data-looking]")).toBeNull();
    // Covered never says it looks (test box, Dec 2026).
    expect(row.textContent ?? "").not.toMatch(/looks/i);
  });

test("switched off and on again, the row's switch and line move together and hold after a reload", async () => {
  const server = serving("off");
  const first = await draw();
  let row = await rowOf(first.view);
  await waitFor(() =>
    expect(said(row)).toEqual({ switch: "true", line: "true" }),
  );

  // Off: the press shows at once, the line with it, and the server has it.
  fireEvent.click(within(row).getByRole("switch", { name: `Cover ${NAME}` }));
  await waitFor(() =>
    expect(said(row)).toEqual({ switch: "false", line: "false" }),
  );
  await waitFor(() => expect(server.covered).toBe(false));

  // Drawn again from the server, as a reload does: still off.
  cleanup();
  freshPage();
  const second = await draw();
  row = await rowOf(second.view);
  await waitFor(() =>
    expect(said(row)).toEqual({ switch: "false", line: "false" }),
  );

  // On again: it turns on, the line with it, and the server has it.
  fireEvent.click(within(row).getByRole("switch", { name: `Cover ${NAME}` }));
  await waitFor(() =>
    expect(said(row)).toEqual({ switch: "true", line: "true" }),
  );
  await waitFor(() => expect(server.covered).toBe(true));

  cleanup();
  freshPage();
  const third = await draw();
  row = await rowOf(third.view);
  await waitFor(() =>
    expect(said(row)).toEqual({ switch: "true", line: "true" }),
  );
  expect(row.querySelector("[data-looking]")).toBeNull();
});
