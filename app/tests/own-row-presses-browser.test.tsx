import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { PEOPLE_PATH } from "./accounts-api";
import { APPS_PATH } from "./apps-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { MEMBERS_PATH, OwnRowServer } from "./own-row-presses.server";
import { still } from "./page-still";
import {
  AT_ONCE_MS,
  alerts,
  deferred,
  engines,
  openScreen,
  pressUntil,
  shoot,
  shows,
  style,
  THEMES,
  type Theme,
  timings,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A write on one row holds that row alone, and a list's row says it is done when the server says so.
 *
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up on the screen"): on
 * Admin's People, Organization settings' Members and the requests to use a shared account, one press
 * greyed out every row of the list until the server had answered it, because every row read the one
 * write's `isPending`. On Browse apps a press of Connect said "Connecting…" until every plugin read
 * had been read again after the add, a second round trip, before the row said the app was added.
 *
 * So, with the server held (each write, then the reads after it, kept waiting by the test):
 *
 * - People: Sam's Admin switch waits, dimmed, and so does his Remove; Lee's switch and Remove stay
 *   free. A refusal puts Sam's switch back and says the server's sentence.
 * - Members: Sam's Role menu and Remove wait while his role changes; Lee's stay free.
 * - Shared account requests: the request pressed says "Approving…" and stays on the list until the
 *   server has approved it (as Claude Code and the ChatGPT Apps SDK never show an approval as done
 *   before it is), the other request can be decided meanwhile, and a refusal says why.
 * - Browse apps: the app pressed says "Connecting…" and the others stay free; once the server has
 *   added it, the row says Added with every read after it still held. A refusal says why.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/own-row-presses-browser.test.tsx
 *
 * Chromium by default, as CI has it. With OPENBOT_APP_TIMINGS=1 each press is also timed against a
 * server that takes 1500 ms to write and 1500 ms to read, and printed. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved idle, waiting on a press and refused, in light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("own-row-presses.fixture.tsx");
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

const PEOPLE = { path: "/people", ready: "Lee Park" };
const MEMBERS = { path: "/organization", ready: "Lee Park" };
const SHARED_USE = {
  path: "/shared-use",
  ready: "Invoices wants the shared Team Stripe account",
};
const BROWSE = { path: "/connections/browse/composio", ready: "Tide Tables" };
const REFUSED = "Only an owner can change this.";

async function open(
  engine: string,
  where: { path: string; ready: string },
  theme: Theme = "light",
) {
  const server = new OwnRowServer();
  const page = await openScreen({
    browser: browserOf(engine),
    script,
    server,
    path: where.path,
    ready: where.ready,
    theme,
  });
  return { server, page };
}

const disabled = (page: Page, role: "button" | "switch", name: string) =>
  page.getByRole(role, { name, exact: true }).isDisabled();

/** Until `holds` is true, looked at every frame's worth of time, for at most `ms`. */
async function until(holds: () => Promise<boolean>, what: string, ms = 3_000) {
  const deadline = Date.now() + ms;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`Not within ${ms}ms: ${what}`);
    await Bun.sleep(16);
  }
}

/** The requests' rows, by their title, and the buttons in each. */
const requestRow = (page: Page, botName: string) =>
  page
    .locator("[data-slot=item]")
    .filter({ hasText: `${botName} wants the shared` });

describe.skipIf(!asked)("a write holds its own row alone", () => {
  for (const engine of engines) {
    test(`People: Sam's Admin switch waits on its own write, and Lee's row stays free, in ${engine}`, async () => {
      const { server, page } = await open(engine, PEOPLE);
      try {
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: "Admin: sam@acme.test" },
          { switchOf: "Admin: sam@acme.test", checked: true, disabled: true },
        );
        console.log(
          `[${engine}] People, Admin switch shown: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(server.written).toEqual([`PATCH ${PEOPLE_PATH}/sam`]);
        // Sam's row waits; Lee's can be pressed.
        expect(await disabled(page, "button", "Remove Sam Ortiz")).toBe(true);
        expect({
          switch: await disabled(page, "switch", "Admin: lee@acme.test"),
          remove: await disabled(page, "button", "Remove Lee Park"),
        }).toEqual({ switch: false, remove: false });
        // Lee's own press goes out while Sam's waits, and holds Lee's row alone.
        await page
          .getByRole("switch", { name: "Admin: lee@acme.test" })
          .click();
        expect(
          await shows(page, {
            switchOf: "Admin: lee@acme.test",
            checked: true,
            disabled: true,
          }),
        ).toBe(true);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Admin: sam@acme.test",
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        expect(
          await shows(page, {
            switchOf: "Admin: lee@acme.test",
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
        expect(server.unanswered).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`People: Removing Sam holds his row alone, in ${engine}`, async () => {
      const { server, page } = await open(engine, PEOPLE);
      try {
        await page.getByRole("button", { name: "Remove Sam Ortiz" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await style(page);
        server.writes = deferred();
        await dialog
          .getByRole("button", { name: "Remove", exact: true })
          .click();
        await dialog.getByRole("button", { name: "Removing…" }).waitFor();
        await page.keyboard.press("Escape");
        await until(
          async () => (await page.getByRole("dialog").count()) === 0,
          "the dialog closed while the removal is out",
        );
        expect({
          samSwitch: await disabled(page, "switch", "Admin: sam@acme.test"),
          leeSwitch: await disabled(page, "switch", "Admin: lee@acme.test"),
          leeRemove: await disabled(page, "button", "Remove Lee Park"),
        }).toEqual({ samSwitch: true, leeSwitch: false, leeRemove: false });
        server.writes.release();
        await page
          .getByText(/^sam@acme\.test · Removed from Acme Freight/)
          .waitFor();
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`People: a refused Admin switch goes back and says why, and Lee's row never waits, in ${engine}`, async () => {
      const { server, page } = await open(engine, PEOPLE);
      try {
        server.writes = deferred();
        server.refuse = REFUSED;
        await page
          .getByRole("switch", { name: "Admin: sam@acme.test" })
          .click();
        expect(await disabled(page, "switch", "Admin: lee@acme.test")).toBe(
          false,
        );
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Admin: sam@acme.test",
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        await until(
          async () => (await alerts(page)).includes(REFUSED),
          "the server's sentence",
        );
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Members: Sam's Role menu and Remove wait on his role change, and Lee's stay free, in ${engine}`, async () => {
      const { server, page } = await open(engine, MEMBERS);
      try {
        await page
          .getByRole("button", { name: "Change role for Sam Ortiz" })
          .click();
        await page.getByRole("menuitem", { name: "Admin" }).waitFor();
        server.writes = deferred();
        await page.getByRole("menuitem", { name: "Admin" }).click();
        await page.getByText("sam@acme.test · Admin").waitFor();
        expect(server.written).toEqual([`PATCH ${MEMBERS_PATH}/sam`]);
        expect({
          samRole: await disabled(page, "button", "Change role for Sam Ortiz"),
          samRemove: await disabled(page, "button", "Remove Sam Ortiz"),
          leeRole: await disabled(page, "button", "Change role for Lee Park"),
          leeRemove: await disabled(page, "button", "Remove Lee Park"),
        }).toEqual({
          samRole: true,
          samRemove: true,
          leeRole: false,
          leeRemove: false,
        });
        server.writes.release();
        await until(
          async () =>
            !(await disabled(page, "button", "Change role for Sam Ortiz")),
          "Sam's Role menu let go once the server answered",
        );
        await expectSettled(() =>
          page.getByText("sam@acme.test · Admin").count(),
        ).toBe(1);
        expect(server.unanswered).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Shared account requests: Approve says Approving… on its own row, the other stays free, and it leaves when the server has approved it, in ${engine}`, async () => {
      const { server, page } = await open(engine, SHARED_USE);
      try {
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { button: "Approve", nth: 0 },
          { button: "Approving…", disabled: true, count: 1 },
        );
        console.log(
          `[${engine}] Shared account Approve shown: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        // Not approved before the server says so: the request is still waiting on the list.
        const helpdesk = requestRow(page, "Helpdesk");
        const invoices = requestRow(page, "Invoices");
        await expectSettled(() => helpdesk.count()).toBe(1);
        await expectSettled(async () => ({
          helpdeskDecline: await helpdesk
            .getByRole("button", { name: "Decline" })
            .isDisabled(),
          invoicesApprove: await invoices
            .getByRole("button", { name: "Approve" })
            .isDisabled(),
          invoicesDecline: await invoices
            .getByRole("button", { name: "Decline" })
            .isDisabled(),
        })).toEqual({
          helpdeskDecline: true,
          invoicesApprove: false,
          invoicesDecline: false,
        });
        // Approved, with the reads after it still held: the request has left the list.
        server.writes.release();
        await until(
          async () => (await helpdesk.count()) === 0,
          "the approved request off the list before anything is read again",
        );
        await expectSettled(() => invoices.count()).toBe(1);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(await alerts(page)).toEqual([]);
        expect(server.unanswered).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Shared account requests: a refused decision stays on the list and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, SHARED_USE);
      try {
        server.refuse = "That request has already been decided.";
        await requestRow(page, "Helpdesk")
          .getByRole("button", { name: "Approve" })
          .click();
        await until(
          async () =>
            (await alerts(page)).includes(
              "That request has already been decided.",
            ),
          "the server's sentence",
        );
        const helpdesk = requestRow(page, "Helpdesk");
        await expectSettled(() => helpdesk.count()).toBe(1);
        await expectSettled(() =>
          helpdesk.getByRole("button", { name: "Approve" }).isDisabled(),
        ).toBe(false);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Browse apps: Connect says Connecting… on its own row, and the row says Added as soon as the server has added it, in ${engine}`, async () => {
      const { server, page } = await open(engine, BROWSE);
      try {
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { button: "Connect Weather Desk" },
          { button: "Connecting…", disabled: true, count: 1 },
        );
        console.log(
          `[${engine}] Browse apps Connect shown: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(server.written).toEqual([`POST ${APPS_PATH}`]);
        expect(await disabled(page, "button", "Connect Tide Tables")).toBe(
          false,
        );
        // Added, with every read after it still held: the row says so now.
        server.reads = deferred();
        server.writes.release();
        const row = page.getByTestId("directory-weatherdesk");
        await until(
          async () =>
            (await row.getByText("Added", { exact: true }).count()) === 1,
          "the row saying Added before anything is read again",
        );
        await expectSettled(() => page.getByText("Connecting…").count()).toBe(
          0,
        );
        server.reads.release();
        server.reads = null;
        await still(page);
        await expectSettled(() =>
          row.getByText("Added", { exact: true }).count(),
        ).toBe(1);
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Browse apps: a refused Connect goes back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, BROWSE);
      try {
        server.refuse = "Apps can't be added here right now.";
        await page
          .getByRole("button", { name: "Connect Weather Desk" })
          .click();
        await until(
          async () =>
            (await alerts(page)).includes(
              "Apps can't be added here right now.",
            ),
          "the server's sentence",
        );
        expect(await disabled(page, "button", "Connect Weather Desk")).toBe(
          false,
        );
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test.skipIf(!timings)(
      `timed against a slow server (1500 ms write, 1500 ms read), in ${engine}`,
      async () => {
        const said: Record<string, number> = {};
        const slow = async (
          where: { path: string; ready: string },
          name: string,
          run: (page: Page) => Promise<number>,
        ) => {
          const { server, page } = await open(engine, where);
          try {
            server.latency = 1500;
            said[name] = Math.round(await run(page));
          } finally {
            server.releaseAll();
            await page.close();
          }
        };
        await slow(
          PEOPLE,
          "People: Lee's switch free while Sam's waits",
          (page) =>
            pressUntil(
              page,
              { switchOf: "Admin: sam@acme.test" },
              {
                switchOf: "Admin: lee@acme.test",
                checked: false,
                disabled: false,
              },
            ),
        );
        await slow(SHARED_USE, "Shared account: Approving… shown", (page) =>
          pressUntil(
            page,
            { button: "Approve", nth: 0 },
            { button: "Approving…", count: 1 },
          ),
        );
        await slow(
          SHARED_USE,
          "Shared account: approved request off the list",
          (page) =>
            pressUntil(
              page,
              { button: "Approve", nth: 0 },
              { text: "Helpdesk wants", present: false },
              8_000,
            ),
        );
        await slow(BROWSE, "Browse apps: row says Added", (page) =>
          pressUntil(
            page,
            { button: "Connect Weather Desk" },
            { text: "Added", present: true },
            8_000,
          ),
        );
        console.log(`[timings] ${engine} (ms):`, JSON.stringify(said));
      },
      120_000,
    );

    test.skipIf(!process.env.OPENBOT_APP_SHOTS)(
      `screenshots idle, waiting and refused, light and dark, in ${engine}`,
      async () => {
        for (const theme of THEMES) {
          const shot = async (
            where: { path: string; ready: string },
            name: string,
            press: (page: Page) => Promise<void>,
            refuse?: string,
          ) => {
            const { server, page } = await open(engine, where, theme);
            try {
              await shoot(page, `${name}-idle-${engine}-${theme}`);
              server.writes = deferred();
              if (refuse) server.refuse = refuse;
              await press(page);
              await shoot(page, `${name}-waiting-${engine}-${theme}`);
              server.writes.release();
              if (refuse)
                await until(
                  async () => (await alerts(page)).length > 0,
                  "a refusal",
                ).catch(() => undefined);
              await still(page);
              await shoot(
                page,
                `${name}-${refuse ? "refused" : "answered"}-${engine}-${theme}`,
              );
            } finally {
              server.releaseAll();
              await page.close();
            }
          };
          await shot(PEOPLE, "people", (page) =>
            page.getByRole("switch", { name: "Admin: sam@acme.test" }).click(),
          );
          await shot(
            PEOPLE,
            "people-refusal",
            (page) =>
              page
                .getByRole("switch", { name: "Admin: sam@acme.test" })
                .click(),
            REFUSED,
          );
          await shot(MEMBERS, "members", async (page) => {
            await page
              .getByRole("button", { name: "Change role for Sam Ortiz" })
              .click();
            await page.getByRole("menuitem", { name: "Admin" }).click();
          });
          await shot(SHARED_USE, "shared-use", (page) =>
            requestRow(page, "Helpdesk")
              .getByRole("button", { name: "Approve" })
              .click(),
          );
          await shot(
            SHARED_USE,
            "shared-use-refusal",
            (page) =>
              requestRow(page, "Helpdesk")
                .getByRole("button", { name: "Approve" })
                .click(),
            "That request has already been decided.",
          );
          await shot(BROWSE, "browse-apps", (page) =>
            page.getByRole("button", { name: "Connect Weather Desk" }).click(),
          );
        }
      },
      240_000,
    );
  }
});
