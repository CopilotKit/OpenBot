import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  DEVICES_PATH,
  NOTIFICATION_SETTINGS_PATH,
  notificationsResponse,
  type TodayReachability,
} from "./notifications-api";
import { still } from "./page-still";
import {
  AT_ONCE_MS,
  alerts,
  askFirst,
  confirmOf,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  type Press,
  pressUntil,
  type Shown,
  shoot,
  shows,
  THEMES,
  timings,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A press in Settings answers in the frame it is pressed in, and the work goes on behind it.
 *
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up on the screen"): a
 * switch under Settings → Notifications, Where updates go, stayed where it was until the server
 * had saved it and every notification read had been read again, a second round trip; a phone's
 * Remove greyed out every phone's Remove, and the phone stayed listed until the list was read
 * again, though the server had already removed it.
 *
 * So, with the server held (each write, then the read after it, kept waiting by the test):
 *
 * - a switch shows its new place in the frame it is pressed in, dimmed while the server has not
 *   answered, and keeps that place with the server's answer in and the read after it still out;
 * - a switch the server refuses goes back, and the page says the server's reason;
 * - removing one phone says so at once, leaves every other phone's Remove as it was, and the phone
 *   goes once the server has removed it, not before and not after the list is read again.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-switches-at-once-browser.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_TIMINGS=1 each press is also timed against a server that takes 1500 ms to save and
 * 1500 ms to read, from the press to the frame where its answer shows, and printed. With
 * OPENBOT_APP_SHOTS=<dir> the screen is saved before, during and after each press, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** What the person has when a test starts: Slack and Teams set up, two phones, every update everywhere. */
function startingReachability(): TodayReachability {
  return {
    available: { slack: true, teams: true },
    devices: [
      { id: "phone-1", platform: "ios" },
      { id: "phone-2", platform: "android" },
    ],
    routing: {},
  };
}

const PROGRESS_BY_SLACK = "Progress by Slack";
const REFUSED = "Your admin turned Slack off for updates.";

/** The server, as Settings → Notifications reaches it: the person's routing and phones. */
class Server extends HeldServer {
  today = startingReachability();

  write(method: string, url: URL, body: unknown) {
    const path = url.pathname;
    const answer = notificationsResponse(method, path, this.today, body);
    if (method === "PATCH" && path === NOTIFICATION_SETTINGS_PATH)
      this.today = {
        ...this.today,
        routing: {
          ...this.today.routing,
          ...((body as { routing?: Record<string, string[] | "all"> })
            ?.routing ?? {}),
        },
      };
    if (method === "DELETE" && path.startsWith(`${DEVICES_PATH}/`)) {
      const id = decodeURIComponent(path.split("/").at(-1) ?? "");
      this.today = {
        ...this.today,
        devices: (this.today.devices ?? []).filter((one) => one.id !== id),
      };
    }
    return answer;
  }

  read(url: URL) {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ edition: "team", builtInBots: true });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "sam",
          name: "Sam Ortiz",
          email: "sam.ortiz@northwind.example",
          role: "member",
        },
        version: "v1.2.12",
      });
    if (path === SETUP_CHECKLIST_PATH)
      return setupChecklistResponse({ audience: "member", rows: [] });
    if (path === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "default",
            slug: "northwind",
            name: "Northwind Freight",
            role: "member",
            active: true,
            personal: false,
            joinedAt: "2026-11-01T09:00:00.000Z",
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/check-ins`)
      return Response.json({ checkIns: [], allowed: true, nextCursor: null });
    // The person's own preferences, as the API answers them: not wrapped.
    if (path === `${ORGANIZATION}/people/me/preferences`)
      return Response.json({
        messageListEmphasis: "thread",
        selfHostBannerDismissed: true,
        dismissedNotices: [],
        narration: null,
        skin: "openbot",
        proactive: "on",
      });
    return notificationsResponse("GET", url.pathname, this.today);
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("settings-switches-at-once.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

const NOTIFICATIONS = "/settings/notifications";
const READY = "Where updates go";

/**
 * A phone's Remove asks first: the press opens the confirm and sends nothing. The confirm's own
 * Remove is the press that is timed, from there.
 */
async function askToRemove(page: Page, server: Server) {
  const before = server.written.length;
  await askFirst(page, "Remove");
  expect(server.written.slice(before)).toEqual([]);
}
const CONFIRM_REMOVE = confirmOf("Remove");

describe.skipIf(!asked)("a press in Settings answers at once", () => {
  for (const engine of engines) {
    const open = (server: Server, theme?: (typeof THEMES)[number]) =>
      openScreen({
        browser: browserOf(engine),
        script,
        server,
        path: NOTIFICATIONS,
        ready: PROGRESS_BY_SLACK.split(" ")[0] as string,
        theme,
      }).then(async (page) => {
        await page
          .locator(`[role=switch][aria-label="${PROGRESS_BY_SLACK}"]`)
          .waitFor();
        return page;
      });

    test(`a switch moves when pressed and holds while the server answers, in ${engine}`, async () => {
      const server = new Server();
      const page = await open(server);
      try {
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: PROGRESS_BY_SLACK },
          { switchOf: PROGRESS_BY_SLACK, checked: false },
        );
        console.log(
          `[${engine}] Where updates go switch shown off: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(server.written).toEqual([`PATCH ${NOTIFICATION_SETTINGS_PATH}`]);
        // Dimmed while the server has not answered.
        expect(
          await shows(
            page,
            { switchOf: PROGRESS_BY_SLACK, checked: false, disabled: true },
            0,
          ),
        ).toBe(true);
        // The server answers; the read after it is still out, and the switch stays off.
        server.writes.release();
        await Bun.sleep(300);
        expect(
          await shows(page, { switchOf: PROGRESS_BY_SLACK, checked: false }, 0),
        ).toBe(true);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(
          await shows(page, {
            switchOf: PROGRESS_BY_SLACK,
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`a switch the server refuses goes back and says why, in ${engine}`, async () => {
      const server = new Server();
      const page = await open(server);
      try {
        server.writes = deferred();
        server.refuse = REFUSED;
        expect(
          await pressUntil(
            page,
            { switchOf: PROGRESS_BY_SLACK },
            { switchOf: PROGRESS_BY_SLACK, checked: false },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: PROGRESS_BY_SLACK,
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toContain(REFUSED);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`removing one phone waits on that phone alone, and it goes when the server has removed it, in ${engine}`, async () => {
      const server = new Server();
      const page = await open(server);
      try {
        server.writes = deferred();
        server.reads = deferred();
        await askToRemove(page, server);
        const ms = await pressUntil(page, CONFIRM_REMOVE, {
          button: "Removing…",
          disabled: true,
        });
        console.log(
          `[${engine}] Remove shown as removing: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        // The other phone can still be removed while the first one goes.
        expect(
          await shows(page, { button: "Remove", disabled: false, count: 1 }, 0),
        ).toBe(true);
        // Gone once the server removed it, with the read after it still out.
        server.writes.release();
        expect(await shows(page, { button: "Removing…", count: 0 })).toBe(true);
        // The confirm closes once the server has removed it.
        await page.getByRole("dialog").waitFor({ state: "detached" });
        expect(await shows(page, { button: "Remove", count: 1 }, 0)).toBe(true);
        expect(await shows(page, { text: "iOS", present: false }, 0)).toBe(
          true,
        );
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test.skipIf(!timings)(
      `timed against a slow server, in ${engine}`,
      async () => {
        const cases: [string, Press, Shown][] = [
          [
            "Where updates go switch off",
            { switchOf: PROGRESS_BY_SLACK },
            { switchOf: PROGRESS_BY_SLACK, checked: false },
          ],
          [
            "Where updates go switch saved (solid)",
            { switchOf: PROGRESS_BY_SLACK },
            { switchOf: PROGRESS_BY_SLACK, checked: false, disabled: false },
          ],
          // Timed from the confirm's Remove: the row's Remove only asks.
          [
            "Remove phone: shown removing",
            CONFIRM_REMOVE,
            { button: "Removing…", disabled: true },
          ],
          [
            "Remove phone: gone",
            CONFIRM_REMOVE,
            // The phone's own row, by its name: its button says "Removing…" from the press.
            { text: "iOS", present: false },
          ],
        ];
        for (const [name, press, shown] of cases) {
          const server = new Server();
          const page = await open(server);
          try {
            server.latency = 1_500;
            if (press === CONFIRM_REMOVE) await askToRemove(page, server);
            const ms = await pressUntil(page, press, shown, 10_000);
            console.log(`[timing ${engine}] ${name}: ${ms.toFixed(0)} ms`);
          } finally {
            await page.close();
          }
        }
      },
      120_000,
    );

    for (const theme of THEMES)
      test(`the screen before and after each press, in ${engine}, ${theme}`, async () => {
        for (const [name, press] of [
          ["routing", { switchOf: PROGRESS_BY_SLACK }],
          ["devices", CONFIRM_REMOVE],
        ] as const) {
          const server = new Server();
          const page = await open(server, theme);
          try {
            const anchor =
              name === "routing"
                ? page.getByText(READY).first()
                : page.getByText("Your devices").first();
            await anchor.scrollIntoViewIfNeeded();
            await shoot(page, `settings-${name}-before-${engine}-${theme}`);
            server.writes = deferred();
            if (press === CONFIRM_REMOVE) await askToRemove(page, server);
            await pressUntil(page, press, { text: READY, present: true });
            await Bun.sleep(150);
            await shoot(page, `settings-${name}-pending-${engine}-${theme}`);
            server.writes.release();
            server.writes = null;
            await Bun.sleep(300);
            await still(page);
            await shoot(page, `settings-${name}-after-${engine}-${theme}`);
            expect(await alerts(page)).toEqual([]);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
      }, 60_000);
  }
});
