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
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { ChiefOfStaffSettingsPage } from "@/components/chief-of-staff/settings-page";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { ProactiveSetting } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH } from "./accounts-api";
import { CHECK_INS_PATH, ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's proactivity reads the same on the Chief of Staff's Settings as on its own Proactivity tab.
 *
 * FOUND ON THE TEST BOX (Dec 2026): "Ops Agent" showed its switch on in the Chief of Staff's Settings,
 * with "Reports to your Chief of Staff · looks on its schedule" under its name, and off on its own
 * Proactivity tab and on the server. The Settings row's switch is whether the Chief of Staff covers it,
 * and the row said it looks from that alone; the tab reads the Bot's own checks and its pause. Both now
 * read the one rule (shared/bot-looking.ts, through `useBotLooking`): this draws both screens through
 * the real components against one fake of OpenBot's API at the fetch boundary, for a Bot that is off,
 * on and paused, and holds the Settings row's answer to the tab's.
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

type Server = "off" | "on" | "paused";

/** The Bot's one check: on unless the Bot is off. A pause leaves it on. */
const check = (server: Server): ProactiveSetting => ({
  id: "check-1",
  botId: BOT,
  conversationId: "own-ops",
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: server !== "off",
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

/** One server, as OpenBot's answers it: covered and reporting in every case, its own switch as said. */
function serving(server: Server) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = pathOf(input);
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: [check(server)],
        allowed: true,
        nextCursor: null,
      });
    if (path === PAUSE_PATH)
      return Response.json({
        pause:
          server === "paused"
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
          covered: 1,
        },
        off: null,
      });
    if (path === `${CHIEF}/coverage`)
      return Response.json({
        coverage: [
          {
            botId: BOT,
            name: NAME,
            owned: true,
            lastUsedAt: now,
            // Covered: the switch on the Settings row. Never what says whether it looks.
            enabled: true,
            route: "reports",
            proactive: server !== "off",
            paused: server === "paused",
          },
        ],
        nextCursor: null,
      });
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    eventWakeUps: false,
  });
});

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

for (const server of ["off", "on", "paused"] as const)
  test(`a covered Bot that is ${server} reads ${server} on its tab and on the Chief of Staff's Settings alike`, async () => {
    serving(server);
    const { view, region } = await draw();

    // Its tab: the Status row's answer, and its own Proactive switch.
    await waitFor(() =>
      expect(
        view.container.querySelector(
          "[data-proactivity-setting=proactive] [data-looking]",
        ),
      ).toBeTruthy(),
    );
    const tabSays = view.container
      .querySelector("[data-proactivity-setting=proactive] [data-looking]")
      ?.getAttribute("data-looking");
    expect(tabSays).toBe(server);
    expect(
      region("Proactivity tab")
        .getByRole("switch", { name: "Proactive" })
        .getAttribute("aria-checked"),
    ).toBe(server === "off" ? "false" : "true");

    // The Chief of Staff's Settings: its row says the same, beside its covered switch, which stays on.
    const row = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>(
        `[data-row=coverage-row][data-bot-id=${BOT}]`,
      );
      if (!found) throw new Error("no row yet");
      return found;
    });
    await waitFor(() =>
      expect(
        row.querySelector("[data-looking]")?.getAttribute("data-looking"),
      ).toBe(tabSays ?? ""),
    );
    expect(
      within(row)
        .getByRole("switch", { name: `Cover ${NAME}` })
        .getAttribute("aria-checked"),
    ).toBe("true");
    // Covered never says it looks: only the one rule does.
    if (server !== "on") expect(row.textContent ?? "").not.toMatch(/looks/i);
  });
