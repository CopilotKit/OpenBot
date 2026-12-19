import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser } from "playwright-core";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  CAPABILITIES_PATH,
  DEPLOYMENT_PATH,
  deploymentResponse,
  overviewResponse,
  SETTINGS_PATH,
  SETUP_CHECKLIST_PATH,
  settingsBody,
  setupChecklistResponse,
  type TodayOverview,
} from "./admin-settings-api";
import { bundle } from "./artifacts-screens.harness";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import {
  AT_ONCE_MS,
  alerts,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  pressUntil,
  type Shown,
  shoot,
  shows,
  THEMES,
  timings,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * An admin's switch answers in the frame it is pressed in, and the work goes on behind it.
 *
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up on the screen"): a
 * switch on Admin → Permissions stayed where it was until the server had saved it and the three
 * reads the admin's settings screens are drawn from had all been read again, a second round trip,
 * and while it waited every other switch on the page was greyed out.
 *
 * So, with the server held (each write, then the read after it, kept waiting by the test):
 *
 * - a permission switch shows its new place in the frame it is pressed in, dimmed while the server
 *   has not answered, and keeps that place with the server's answer in and the read after it out;
 * - the other switches stay as they were, ready to be pressed, while one waits;
 * - a switch the server refuses goes back, and the page says the server's reason;
 * - Require SSO, which says who may sign in, shows the pressed value at once, dimmed, but its words
 *   never say SSO is required before the server has made it so (as Claude Code and the ChatGPT Apps
 *   SDK never show an approval as done before it is), and say it once the server answers.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-switches-at-once-browser.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_TIMINGS=1 each press is also timed against a server that takes 1500 ms to save and
 * 1500 ms to read, from the press to the frame where its answer shows, and printed. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved before and after its press, in light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const capability = (id: string, title: string, description: string) => ({
  capability: id,
  title,
  description,
  default: true,
  organization: null as boolean | null,
  roles: {},
  groups: {},
  teams: {},
});

/** What the organization holds when a test starts: three permissions on, SSO not required. */
function startingOverview(): TodayOverview {
  return {
    capabilities: [
      capability(
        "useBots",
        "Use Bots",
        "Everybody can use the Bots shared with them.",
      ),
      capability(
        "cloudBrowser",
        "Cloud browser",
        "Bots can browse the web in a browser of their own.",
      ),
      capability(
        "slackTeams",
        "Slack and Teams",
        "People can talk to their Bots in Slack and Microsoft Teams.",
      ),
    ],
    settings: { ssoRequired: false },
  };
}

const SSO_ON =
  "People can only sign in through a registered SAML or OpenID Connect provider.";
const SSO_OFF =
  "People can also sign in with Google, Apple, Microsoft or Okta.";
const REFUSED = "Only an owner can change this.";

/** The server, as these screens reach it: the organization's settings and permissions. */
class Server extends HeldServer {
  overview = startingOverview();

  write(method: string, url: URL, body: unknown) {
    const path = url.pathname;
    if (method === "PATCH" && path.startsWith(`${CAPABILITIES_PATH}/`)) {
      const id = decodeURIComponent(path.split("/").at(-1) ?? "");
      const sent = body as { organization?: boolean | null };
      const capabilities = (this.overview.capabilities ?? []).map((each) =>
        each.capability === id && "organization" in sent
          ? { ...each, organization: sent.organization ?? null }
          : each,
      );
      this.overview = { ...this.overview, capabilities };
      const saved = capabilities.find((each) => each.capability === id);
      if (!saved) return undefined;
      const { capability: savedId, ...rest } = saved;
      return Response.json({ id: savedId, ...rest });
    }
    if (method === "PATCH" && path === SETTINGS_PATH) {
      this.overview = {
        ...this.overview,
        settings: {
          ...this.overview.settings,
          ...(body as Record<string, unknown>),
        },
      };
      return Response.json(settingsBody(this.overview));
    }
    return undefined;
  }

  read(url: URL) {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ edition: "team", builtInBots: true });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "dana",
          name: "Dana Whitfield",
          email: "dana.whitfield@northwind.example",
          role: "admin",
        },
        version: "v1.2.12",
      });
    if (path === SETUP_CHECKLIST_PATH)
      return setupChecklistResponse({ audience: "admin", rows: [] });
    if (path === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "default",
            slug: "northwind",
            name: "Northwind Freight",
            role: "owner",
            active: true,
            personal: false,
            joinedAt: "2026-11-01T09:00:00.000Z",
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/shared-use-requests`)
      return Response.json({ sharedUseRequests: [], nextCursor: null });
    if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
    if (path === `${ORGANIZATION}/identity-providers`)
      return Response.json({ identityProviders: [], nextCursor: null });
    return overviewResponse(url.pathname, this.overview);
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("admin-switches-at-once.fixture.tsx");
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

const PERMISSIONS = "/admin/permissions";
const IDENTITY = "/admin/identity-providers";

describe.skipIf(!asked)("an admin's switch answers at once", () => {
  for (const engine of engines) {
    test(`a permission switch moves when pressed, leaves the others be, and holds while the server answers, in ${engine}`, async () => {
      const server = new Server();
      const page = await openScreen({
        browser: browserOf(engine),
        script,
        server,
        path: PERMISSIONS,
        ready: "Cloud browser",
      });
      try {
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: "Cloud browser" },
          { switchOf: "Cloud browser", checked: false },
        );
        console.log(
          `[${engine}] permission switch shown off: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(server.written).toEqual([
          `PATCH ${CAPABILITIES_PATH}/cloudBrowser`,
        ]);
        // Dimmed while the server has not answered; every other switch can still be pressed.
        expect(
          await shows(
            page,
            { switchOf: "Cloud browser", checked: false, disabled: true },
            0,
          ),
        ).toBe(true);
        expect(
          await shows(
            page,
            { switchOf: "Use Bots", checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(
          await shows(
            page,
            { switchOf: "Slack and Teams", checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
        // The server answers; the read after it is still out, and the switch stays off, not dimmed.
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Cloud browser",
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(
          await shows(
            page,
            { switchOf: "Cloud browser", checked: false, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`a permission switch the server refuses goes back and says why, in ${engine}`, async () => {
      const server = new Server();
      const page = await openScreen({
        browser: browserOf(engine),
        script,
        server,
        path: PERMISSIONS,
        ready: "Cloud browser",
      });
      try {
        server.writes = deferred();
        server.refuse = REFUSED;
        expect(
          await pressUntil(
            page,
            { switchOf: "Cloud browser" },
            { switchOf: "Cloud browser", checked: false },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Cloud browser",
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

    test(`Require SSO shows the press at once and says it is required only once the server has made it so, in ${engine}`, async () => {
      const server = new Server();
      const page = await openScreen({
        browser: browserOf(engine),
        script,
        server,
        path: IDENTITY,
        ready: "Require SSO",
      });
      try {
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: "Require SSO" },
          { switchOf: "Require SSO", checked: true, disabled: true },
        );
        console.log(
          `[${engine}] Require SSO shown pressed: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        // Not claimed: the row still says what is in force.
        expect(await shows(page, { text: SSO_ON, present: false }, 0)).toBe(
          true,
        );
        expect(await shows(page, { text: SSO_OFF, present: true }, 0)).toBe(
          true,
        );
        // The server has made it so; the read after it is still out, and the row says it now.
        server.writes.release();
        expect(await shows(page, { text: SSO_ON, present: true })).toBe(true);
        expect(
          await shows(
            page,
            { switchOf: "Require SSO", checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(
          await shows(
            page,
            { switchOf: "Require SSO", checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`Require SSO refused goes back and says why, in ${engine}`, async () => {
      const server = new Server();
      const page = await openScreen({
        browser: browserOf(engine),
        script,
        server,
        path: IDENTITY,
        ready: "Require SSO",
      });
      try {
        server.writes = deferred();
        server.refuse = REFUSED;
        expect(
          await pressUntil(
            page,
            { switchOf: "Require SSO" },
            { switchOf: "Require SSO", checked: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Require SSO",
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        expect(await shows(page, { text: SSO_OFF, present: true }, 0)).toBe(
          true,
        );
        expect(await alerts(page)).toContain(REFUSED);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test.skipIf(!timings)(
      `timed against a slow server, in ${engine}`,
      async () => {
        const cases: [string, string, string, { switchOf: string }, Shown][] = [
          [
            "Permission switch off",
            PERMISSIONS,
            "Cloud browser",
            { switchOf: "Cloud browser" },
            { switchOf: "Cloud browser", checked: false },
          ],
          [
            "Permission switch saved (solid)",
            PERMISSIONS,
            "Cloud browser",
            { switchOf: "Cloud browser" },
            { switchOf: "Cloud browser", checked: false, disabled: false },
          ],
          [
            "Require SSO pressed",
            IDENTITY,
            "Require SSO",
            { switchOf: "Require SSO" },
            { switchOf: "Require SSO", checked: true },
          ],
          [
            "Require SSO in force (row says so)",
            IDENTITY,
            "Require SSO",
            { switchOf: "Require SSO" },
            { text: SSO_ON, present: true },
          ],
        ];
        for (const [name, path, ready, press, shown] of cases) {
          const server = new Server();
          const page = await openScreen({
            browser: browserOf(engine),
            script,
            server,
            path,
            ready,
          });
          try {
            server.latency = 1_500;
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
      test(`each screen before and after its press, in ${engine}, ${theme}`, async () => {
        for (const [name, path, ready, label] of [
          ["permissions", PERMISSIONS, "Cloud browser", "Cloud browser"],
          ["identity-providers", IDENTITY, "Require SSO", "Require SSO"],
        ] as const) {
          const server = new Server();
          const page = await openScreen({
            browser: browserOf(engine),
            script,
            server,
            path,
            ready,
            theme,
          });
          try {
            await page.getByText(ready).first().scrollIntoViewIfNeeded();
            await shoot(page, `admin-${name}-before-${engine}-${theme}`);
            server.writes = deferred();
            await pressUntil(
              page,
              { switchOf: label },
              { text: ready, present: true },
            );
            await shoot(page, `admin-${name}-pending-${engine}-${theme}`);
            server.writes.release();
            server.writes = null;
            await still(page);
            await shoot(page, `admin-${name}-after-${engine}-${theme}`);
            expect(await alerts(page)).toEqual([]);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
      }, 60_000);
  }
});
