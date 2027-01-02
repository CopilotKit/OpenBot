import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { stepRequest } from "../src/lib/sidebar-layout/rail-order";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style, styler } from "./page-style";
import { test } from "./renderer-crash";

const restyle = styler({ settle: "still" });

/**
 * The new design's Bot rail, in the whole app against a stand-in server (redesign-rail.fixture.tsx)
 * that offers the new design and keeps the person's own order, in a real Chromium and WebKit:
 *
 * - it sits at the design's measured places, with names hidden and shown (the design's rail and wide
 *   scenes: six Bots, a 1440 by 900 window);
 * - the open destination is said with aria-current, and choosing a Bot opens it;
 * - Alt+Down moves a Bot with the request the order's rules make, keeps focus on it and says so;
 * - a Bot dragged with the mouse lands where it was dropped, and a drag cancelled with Escape changes
 *   nothing.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-rail.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the rail, light and dark, on a desktop and a phone.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";
const IDS = ["atlas", "juniper", "ledger", "scout", "harbor", "quill"];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "redesign-rail.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (asked) script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  theme: Theme,
  width = 1440,
  path = "/",
  height = width < 768 ? 844 : 900,
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport: { width, height },
    colorScheme: theme,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

/** Style the page for every class drawn so far, then wait for the rail's six Bots to settle. */
async function ready(page: Page, rows = 6) {
  await page.waitForFunction(
    (n) => document.querySelectorAll("[data-bot-row]").length === n,
    rows,
  );
  await style(page);
  await still(page);
}

const order = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-bot-row]")].map(
      (row) => row.dataset.botRow,
    ),
  );
const sent = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          sent: { method: string; path: string; body: unknown }[];
        }
      ).sent,
  );

type Box = { x: number; y: number; w: number; h: number };
async function boxes(
  page: Page,
  selectors: string[],
): Promise<Record<string, Box | null>> {
  return page.evaluate((all) => {
    const out: Record<string, Box | null> = {};
    for (const selector of all) {
      const element = document.querySelector(selector);
      const r = element?.getBoundingClientRect();
      out[selector] = r
        ? {
            x: Math.round(r.x),
            y: Math.round(r.y),
            w: Math.round(r.width),
            h: Math.round(r.height),
          }
        : null;
    }
    return out;
  }, selectors);
}

/** The design's measurements, at 1440 by 900 with six Bots (its rail and wide scenes). */
const MEASURED: Record<"rail" | "wide", Record<string, Box>> = {
  rail: {
    ".bot-rail": { x: 0, y: 0, w: 66, h: 900 },
    "#hub": { x: 8, y: 6, w: 50, h: 44 },
    "#railInbox": { x: 8, y: 58, w: 50, h: 44 },
    "[data-bot-row]": { x: 8, y: 107, w: 50, h: 50 },
    "[data-bot-row] .bot-orb": { x: 19, y: 118, w: 28, h: 28 },
    "#botNamesButton": { x: 8, y: 419, w: 50, h: 50 },
    "#addBot": { x: 8, y: 471, w: 50, h: 50 },
    ".rail-bottom": { x: 0, y: 738, w: 66, h: 162 },
    ".rail-usage": { x: 8, y: 743, w: 50, h: 44 },
    ".rail-gear": { x: 8, y: 795, w: 50, h: 44 },
    "#railAccount": { x: 8, y: 847, w: 50, h: 44 },
  },
  wide: {
    ".bot-rail": { x: 0, y: 0, w: 248, h: 900 },
    "#hub": { x: 8, y: 6, w: 232, h: 44 },
    "#railInbox": { x: 8, y: 58, w: 232, h: 44 },
    "[data-bot-row]": { x: 8, y: 110, w: 232, h: 44 },
    "[data-bot-row] .bot-orb": { x: 19, y: 118, w: 28, h: 28 },
    ".rail-actions-bar": { x: 8, y: 422, w: 232, h: 44 },
    "#botNamesButton": { x: 8, y: 419, w: 50, h: 50 },
    "#addBot": { x: 8, y: 474, w: 232, h: 44 },
    ".rail-bottom": { x: 0, y: 738, w: 248, h: 162 },
    ".rail-usage": { x: 8, y: 743, w: 232, h: 44 },
    ".rail-gear": { x: 8, y: 795, w: 232, h: 44 },
    "#railAccount": { x: 8, y: 847, w: 232, h: 44 },
  },
};

function near(got: Record<string, Box | null>, want: Record<string, Box>) {
  const off: string[] = [];
  for (const [selector, box] of Object.entries(want)) {
    const at = got[selector];
    if (!at) off.push(`${selector}: missing`);
    else if (
      (["x", "y", "w", "h"] as const).some((k) => Math.abs(at[k] - box[k]) > 1)
    )
      off.push(`${selector}: ${JSON.stringify(at)} not ${JSON.stringify(box)}`);
  }
  return off;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `rail-${name}.png`) });
}

const atlas = '[data-bot-row="atlas"]';

describe.skipIf(!asked)("the Bot rail", () => {
  for (const engine of ["chromium", "webkit"] as const) {
    test(`sits at the design's places with names hidden and shown, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        const account = page.getByRole("button", {
          name: "Dana Fresh, Acme",
          exact: true,
        });
        // Decorative initials aren't part of the label a person can speak to activate the button.
        await expectSettled(() => account.innerText()).toBe("");
        expect(
          near(await boxes(page, Object.keys(MEASURED.rail)), MEASURED.rail),
        ).toEqual([]);
        await page.getByRole("button", { name: "Show bot names" }).click();
        await page.waitForSelector(".redesign-shell[data-names-open]");
        await still(page);
        // Both name and organization stay separate words, even when read as one label.
        await expectSettled(() => account.textContent()).toBe(
          "Dana Fresh Acme",
        );
        expect(
          near(await boxes(page, Object.keys(MEASURED.wide)), MEASURED.wide),
        ).toEqual([]);
        await expectSettled(() =>
          page
            .getByRole("button", { name: "Collapse bot rail" })
            .getAttribute("aria-expanded"),
        ).toBe("true");
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * A short window shows whole orbs and scrolls the rest, with the fade that says there's more: in
     * a window 460 high the list's box cut an orb in half above Show bot names (the new design's
     * end-to-end run, in WebKit, 1 Jan 2027). 537 is a height no row pitch divides.
     */
    for (const height of [460, 537])
      test(`in a window ${height} high shows whole orbs and scrolls to every Bot, with names hidden and shown, in ${engine}`, async () => {
        const page = await open(engine, "light", 1440, "/", height);
        try {
          await ready(page);
          for (const names of [false, true]) {
            if (names) {
              await page
                .getByRole("button", { name: "Show bot names" })
                .click();
              await page.waitForSelector(".redesign-shell[data-names-open]");
              await still(page);
            }
            // At rest: every row is whole inside the list's box or wholly beyond it.
            const rest = await page.evaluate(() => {
              const list = document.querySelector<HTMLElement>(".rail-list");
              if (!list) return null;
              const box = list.getBoundingClientRect();
              const rows = [
                ...list.querySelectorAll<HTMLElement>("[data-bot-row]"),
              ].map((row) => {
                const r = row.getBoundingClientRect();
                return {
                  id: row.dataset.botRow,
                  shown: r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5,
                  beyond:
                    r.top >= box.bottom - 0.5 || r.bottom <= box.top + 0.5,
                };
              });
              return {
                cut: rows
                  .filter((row) => !row.shown && !row.beyond)
                  .map((row) => row.id),
                beyond: rows.filter((row) => row.beyond).length,
                moreBelow: list.hasAttribute("data-more-below"),
              };
            });
            expect(rest).toEqual({
              cut: [],
              beyond: expect.any(Number),
              moreBelow: true,
            });
            expect(rest?.beyond).toBeGreaterThan(0);
            // The rest is a scroll away: the last Bot comes wholly into the list's box.
            await page.evaluate(() => {
              const list = document.querySelector<HTMLElement>(".rail-list");
              if (list) list.scrollTop = list.scrollHeight;
            });
            await expectSettled(() =>
              page.evaluate(() => {
                const list = document.querySelector(".rail-list");
                const last = [
                  ...document.querySelectorAll("[data-bot-row]"),
                ].at(-1);
                if (!list || !last) return false;
                const box = list.getBoundingClientRect();
                const r = last.getBoundingClientRect();
                return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
              }),
            ).toBe(true);
            await shoot(page, `short-${height}-${names ? "wide" : "compact"}`);
            await page.evaluate(() => {
              const list = document.querySelector<HTMLElement>(".rail-list");
              if (list) list.scrollTop = 0;
            });
          }
        } finally {
          await page.close();
        }
      }, 120_000);

    test(`says the open destination with aria-current, and a Bot opens its chat, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        const rail = page.getByRole("navigation", { name: "Bots" });
        await expectSettled(() =>
          rail.getByRole("link", { name: "Home" }).getAttribute("aria-current"),
        ).toBe("page");
        await expectSettled(() => rail.locator("[aria-pressed]").count()).toBe(
          0,
        );
        // Signals: Juniper asks something, Ledger has unread.
        await expectSettled(() =>
          page
            .locator('[data-bot-row="juniper"]')
            .getAttribute("aria-description"),
        ).toBeTruthy();
        await expectSettled(() =>
          page
            .locator('[data-bot-row="ledger"]')
            .getAttribute("aria-description"),
        ).toBeTruthy();
        // Pin Bot is on the Bot itself, even when the Bot settings panel is closed.
        await rail.getByRole("button", { name: "Scout" }).press("Shift+F10");
        const pin = page.getByRole("menuitem", { name: "Pin Bot" });
        await pin.waitFor();
        await page.keyboard.press("Escape");
        await pin.waitFor({ state: "hidden" });
        // A Bot opens to its main chat with you.
        await rail.getByRole("button", { name: "Scout" }).click();
        // Its main chat, the one conversation with it from every app.
        await page.waitForURL(`${ORIGIN}/channel/main-scout`);
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-bot-row="scout"]')
              ?.getAttribute("aria-current") === "page",
        );
        await expectSettled(() =>
          rail.getByRole("link", { name: "Home" }).getAttribute("aria-current"),
        ).toBeNull();
        await expectSettled(() =>
          rail.locator('[aria-current="page"]').count(),
        ).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

    for (const phone of [false, true])
      test(`a thousand Bots keep their group, keyboard order and drag targets with only nearby orbs drawn, ${phone ? "phone" : "desktop"}, in ${engine}`, async () => {
        const page = await open(engine, "light", phone ? 390 : 1440, "/?many");
        try {
          const list = page.locator(phone ? ".phone-bots" : ".rail-list");
          const row = (id: string) => list.locator(`[data-bot-row="${id}"]`);
          const art = (id: string) => row(id).locator(".bot-orb");
          if (phone) {
            const tab = page.locator('[data-phone-tab="bots"]');
            await tab.waitFor();
            await style(page);
            await still(page);
            await tab.click();
          }
          await row("studio1000").waitFor({ state: "attached" });
          await style(page);
          await still(page);
          await art("atlas").waitFor();
          if (!phone) {
            await shoot(page, `many-${engine}-compact`);
            await row("atlas").focus();
            await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
            await expectSettled(() =>
              list.locator("[data-bot-row]:focus").getAttribute("data-bot-row"),
            ).toBe("juniper");
            await expectSettled(() =>
              page
                .locator('[data-slot="tooltip-content"][data-open]')
                .allTextContents(),
            ).toContain("Juniper");
            await page
              .getByRole("button", { name: "Show bot names", exact: true })
              .click();
            await still(page);
          }
          const group = list.getByRole("button", {
            name: "Research",
            exact: true,
          });
          await group.click();
          await row("atlas").waitFor({ state: "hidden" });
          await group.click();
          await art("atlas").waitFor();
          await still(page);
          await shoot(
            page,
            `many-${engine}-${phone ? "phone" : "desktop"}-top`,
          );

          const last = row("studio1000");
          // A scrollbar jump can reveal an orb one frame before its drawing is ready. That
          // first frame must still show the Bot's color, even in the names-hidden rail.
          const filled = await last
            .locator(".rail-orb")
            .evaluate(
              (slot) =>
                slot.childElementCount > 0 ||
                getComputedStyle(slot).backgroundColor !== "rgba(0, 0, 0, 0)",
            );
          expect(filled).toBe(true);
          await last.scrollIntoViewIfNeeded();
          await art("studio1000").waitFor();
          await still(page);
          await shoot(
            page,
            `many-${engine}-${phone ? "phone" : "desktop"}-end`,
          );
          // At rest the screenful at the end has its drawings, those at the top have been released.
          const drawn = await list.locator(".bot-orb").count();
          expect(drawn).toBeLessThan(80);
          await expectSettled(() => art("atlas").count()).toBe(0);
          const handle = phone ? last.locator("[data-grip]") : last;
          await handle.focus();
          await page.keyboard.press("Alt+ArrowUp");
          await expectSettled(() =>
            list
              .locator("[data-bot-row]")
              .nth(998)
              .getAttribute("data-bot-row"),
          ).toBe("studio1000");
          await expectSettled(() =>
            handle.evaluate((el) => el === document.activeElement),
          ).toBe(true);
          await page.keyboard.press("Shift+F10");
          await page.getByRole("menu").waitFor();
          await page.keyboard.press("Escape");
          await expectSettled(() =>
            handle.evaluate((el) => el === document.activeElement),
          ).toBe(true);

          // Reorder again by dragging from the middle of the viewport.
          const source = row("studio995");
          const box = await steadyBox(
            source.locator(phone ? "[data-grip]" : ".rail-orb"),
          );
          if (!box) throw new Error("missing drag target");
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          await page.mouse.move(x, y);
          await page.mouse.down();
          // Aim below the middle. The orb's center is a different action, making a group.
          await page.mouse.move(x, y + (phone ? 155 : 120), { steps: 18 });
          await source.and(page.locator("[data-lifting]")).waitFor();
          await still(page);
          await page.mouse.up();
          await expectSettled(() =>
            list
              .locator("[data-bot-row]")
              .nth(996)
              .getAttribute("data-bot-row"),
          ).toBe("studio995");

          // Scroll back to the beginning. Both groups of drawings follow the viewport.
          await still(page);
          await row("atlas").scrollIntoViewIfNeeded();
          await art("atlas").waitFor();
          await expectSettled(() => art("studio1000").count()).toBe(0);
        } finally {
          await page.close();
        }
      }, 120_000);

    test(`Alt+Down moves a Bot, keeps focus on it and says so, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        const before = {
          entries: IDS.map((botId) => ({
            kind: "bot" as const,
            bot: { botId, pinned: false, placed: true },
          })),
        };
        await page.locator(atlas).focus();
        await page.keyboard.press("Alt+ArrowDown");
        await page.waitForFunction(
          () => (window as unknown as { sent: unknown[] }).sent.length > 0,
        );
        const [put] = await sent(page);
        expect(put?.method).toBe("PUT");
        expect(put?.path).toEndWith("/bot-order/bots/atlas");
        expect(put?.body).toEqual(
          stepRequest(before, "atlas", 1, false) as unknown,
        );
        await page.waitForFunction(
          () =>
            document
              .querySelectorAll("[data-bot-row]")[1]
              ?.getAttribute("data-bot-row") === "atlas",
        );
        expect(await order(page)).toEqual([
          "juniper",
          "atlas",
          "ledger",
          "scout",
          "harbor",
          "quill",
        ]);
        expect(
          await page.evaluate(
            () =>
              (document.activeElement as HTMLElement | null)?.dataset.botRow,
          ),
        ).toBe("atlas");
        await expectSettled(() =>
          page.locator("[data-shell-announcer]").textContent(),
        ).toContain("Atlas");
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a mouse drag reorders, and Escape cancels a drag with nothing changed, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        const orb = await steadyBox(page.locator(`${atlas} .rail-orb`));
        if (!orb) throw new Error("no orb");
        const x = orb.x + orb.width / 2;
        const y = orb.y + orb.height / 2;

        // Lifted and carried two rows down, then Escape: no request, the same order.
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 60, { steps: 12 });
        await page.mouse.move(x, y + 112, { steps: 12 });
        await expectSettled(() =>
          page.locator("[data-reordering]").count(),
        ).toBe(1);
        await still(page);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await still(page);
        expect(await sent(page)).toEqual([]);
        expect(await order(page)).toEqual(IDS);
        await expectSettled(() =>
          page.locator("[data-reordering]").count(),
        ).toBe(0);

        // Drop at Ledger's bottom edge, clear of its group preview even
        // after a slow pass through the middle has activated it.
        const ledger = await steadyBox(page.locator('[data-bot-row="ledger"]'));
        if (!ledger) throw new Error("no Ledger row");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 60, { steps: 12 });
        await page.mouse.move(x, ledger.y + ledger.height - 1, { steps: 12 });
        await still(page);
        await page.mouse.up();
        await page.waitForFunction(
          () => (window as unknown as { sent: unknown[] }).sent.length > 0,
        );
        const [put] = await sent(page);
        expect(put?.method).toBe("PUT");
        expect(put?.path).toEndWith("/bot-order/bots/atlas");
        await page.waitForFunction(
          () =>
            document
              .querySelectorAll("[data-bot-row]")[2]
              ?.getAttribute("data-bot-row") === "atlas",
        );
        expect(await order(page)).toEqual([
          "juniper",
          "ledger",
          "atlas",
          "scout",
          "harbor",
          "quill",
        ]);
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * The account menu is the design's account panel (`accountPanel`, its profile scene): 264px
     * wide, nothing in it cut or wrapped, in this order. FOUND ON STAGING: it took the rail button's
     * width, so the email and the organization were cut and Account access and OpenBot for Business
     * wrapped; it had no Switch organization line; Account access opened Where you're signed in;
     * and it called the person's own organization "Personal" where Settings said "Dana Fresh's
     * organization". As there, Dana works in their own organization, on OpenBot Cloud.
     */
    for (const theme of ["light", "dark"] as const)
      test(`the account menu is the design's panel, with one organization name, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, 1440, "/?in=own");
        try {
          await ready(page);
          const openMenu = async () => {
            await page.locator("#railAccount").click();
            await page.locator(".rail-account-menu").waitFor();
            await restyle(page);
          };
          await openMenu();
          await shoot(page, `account-menu-${theme}`);
          const drawn = await page.evaluate(() => {
            const menu = document.querySelector(".rail-account-menu");
            return {
              width: Math.round(menu?.getBoundingClientRect().width ?? 0),
              rows: [...(menu?.querySelectorAll("[data-row]") ?? [])].map(
                (row) => ({
                  row: row.getAttribute("data-row"),
                  height: Math.round(row.getBoundingClientRect().height),
                  // Cut: the row, or a line in it, holds more than it shows.
                  cut: [row, ...row.querySelectorAll("b, em")].some(
                    (part) => part.scrollWidth > part.clientWidth + 0.5,
                  ),
                }),
              ),
              organization: menu?.querySelector("[data-row=organization] b")
                ?.textContent,
              under: menu?.querySelector("[data-row=organization] em")
                ?.textContent,
            };
          });
          expect(drawn.width).toBe(264);
          expect(drawn.rows.map((row) => row.row)).toEqual([
            "profile",
            "organization",
            "account-access",
            "business",
            "settings",
            "sign-out",
          ]);
          expect(drawn.rows.filter((row) => row.cut)).toEqual([]);
          // A one-line row is the design's 38px: none wraps.
          expect(
            drawn.rows
              .filter(
                (row) => row.row !== "profile" && row.row !== "organization",
              )
              .map((row) => row.height),
          ).toEqual([38, 38, 38, 38]);
          expect(drawn.organization).toBe("Personal");
          expect(drawn.under).toBe("Switch organization");

          // Account access opens the Account access page.
          await page
            .locator(".rail-account-menu [data-row=account-access]")
            .click();
          await page.waitForURL(`${ORIGIN}/settings/account-access`);
          await expectSettled(() =>
            page.getByRole("heading", { name: "Account access" }).isVisible(),
          ).toBe(true);
          // Settings names the organization as the menu does.
          await expectSettled(() =>
            page.locator(".settings-nav-label").allTextContents(),
          ).toContain("Personal");
          await expectSettled(() =>
            page.getByText("Dana Fresh's organization").count(),
          ).toBe(0);

          // Switch organization opens its page, where choosing Acme switches and lands at home.
          await openMenu();
          await page
            .locator(".rail-account-menu [data-row=organization]")
            .click();
          await page.waitForURL(`${ORIGIN}/settings/organizations`);
          await expectSettled(() =>
            page
              .locator("[data-organization-id=org_acme]")
              .getAttribute("aria-current"),
          ).toBe("true");
          await page.locator("[data-organization-id=org_other]").click();
          await page.waitForURL(`${ORIGIN}/`);
          await expectSettled(async () =>
            (await sent(page)).filter(
              (one) => one.path === "/api/auth/organization/set-active",
            ),
          ).toEqual([
            {
              method: "POST",
              path: "/api/auth/organization/set-active",
              body: { organizationId: "org_other" },
            },
          ]);
          await expectSettled(() =>
            page.locator("#railAccount").getAttribute("aria-label"),
          ).toBe("Dana Fresh, Acme");
        } finally {
          await page.close();
        }
      }, 120_000);

    /*
     * An invitation's link, opened cold in a new tab. FOUND ON STAGING (261): signed in, the page
     * still said "or sign in to see your invitations", as it only ever drew the signed-out answer.
     * Signed in, it offers only what applies to the person signed in, and never a way to sign in.
     */
    const anySignIn = (page: Page) => page.getByText(/sign in/i).count();
    /** The page's heading, or where the page is and what it says instead. */
    const headed = async (page: Page, name: string) => {
      try {
        await page.getByRole("heading", { name }).waitFor({ timeout: 30_000 });
      } catch (error) {
        const said = await page.evaluate(() => ({
          at: location.href,
          text: document.body.innerText.slice(0, 600),
          root: document.getElementById("root")?.innerHTML.slice(0, 600),
          unanswered: (window as unknown as { unanswered?: unknown })
            .unanswered,
          asked: (window as unknown as { asked?: unknown }).asked,
        }));
        throw new Error(`no heading "${name}": ${JSON.stringify(said)}`, {
          cause: error,
        });
      }
    };

    test(`an invitation's link, signed in with the invitation waiting: Accept or Decline, and Accept lands in it, in ${engine}`, async () => {
      const page = await open(
        engine,
        "light",
        1440,
        "/accept-invite?ticket=T1&organization=org_north",
      );
      try {
        await headed(page, "Join Northwind");
        await restyle(page);
        await shoot(page, "invite-signed-in");
        await expectSettled(() =>
          page
            .getByRole("button", { name: "Decline invitation to Northwind" })
            .isVisible(),
        ).toBe(true);
        await expectSettled(() => anySignIn(page)).toBe(0);
        await page
          .getByRole("button", { name: "Accept invitation to Northwind" })
          .click();
        await page.waitForURL(`${ORIGIN}/`);
        await expectSettled(async () =>
          (await sent(page)).map((one) => `${one.method} ${one.path}`),
        ).toEqual([
          "POST /api/v2/people/me/invitations/inv_north/accept",
          "POST /api/auth/organization/set-active",
        ]);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`an invitation's link, signed in as another account: Switch account, no sign-in, in ${engine}`, async () => {
      const page = await open(
        engine,
        "light",
        1440,
        "/accept-invite?ticket=T2&organization=org_elsewhere",
      );
      try {
        await headed(page, "This invitation isn't for this account");
        await expectSettled(() =>
          page.getByRole("button", { name: "Switch account" }).isVisible(),
        ).toBe(true);
        await expectSettled(() =>
          page.getByRole("link", { name: "Your invitations" }).isVisible(),
        ).toBe(true);
        await expectSettled(() =>
          page.getByRole("button", { name: /^Accept/ }).count(),
        ).toBe(0);
        await expectSettled(() => anySignIn(page)).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`an invitation's link missing its code, signed in: your invitations, no sign-in, in ${engine}`, async () => {
      const page = await open(engine, "light", 1440, "/accept-invite");
      try {
        await headed(page, "Couldn't open the invitation");
        await restyle(page);
        await shoot(page, "invite-no-code-signed-in");
        await expectSettled(() =>
          page.getByRole("link", { name: "Your invitations" }).isVisible(),
        ).toBe(true);
        await expectSettled(() => anySignIn(page)).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`an invitation's link, signed out: the way in, and nothing to answer, in ${engine}`, async () => {
      const page = await open(
        engine,
        "light",
        1440,
        "/accept-invite?ticket=T3&organization=org_north&as=out",
      );
      try {
        await headed(page, "Couldn't open the invitation");
        await expectSettled(() =>
          page.getByText("Sign in to see your invitations.").isVisible(),
        ).toBe(true);
        await expectSettled(() =>
          page.getByRole("link", { name: /^Open / }).getAttribute("href"),
        ).toBe("/");
        await expectSettled(() =>
          page
            .getByRole("button", { name: /^(Accept|Decline|Switch)/ })
            .count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);
  }

  test.skipIf(!shots)(
    "saves the rail, light and dark, desktop and phone",
    async () => {
      for (const theme of ["light", "dark"] as const)
        for (const width of [1440, 390]) {
          const page = await open("chromium", theme, width);
          try {
            // On a phone the rails wait behind the page's own button, which isn't built yet.
            if (width < 768) {
              await page.waitForSelector(".redesign-shell");
              await still(page);
              await shoot(page, `${theme}-phone`);
              continue;
            }
            await ready(page);
            await shoot(page, `${theme}-desktop`);
            await page.getByRole("button", { name: "Show bot names" }).click();
            await page.waitForSelector(".redesign-shell[data-names-open]");
            await still(page);
            await shoot(page, `${theme}-desktop-names`);
            await page
              .getByRole("button", { name: "Collapse bot rail" })
              .click();
          } finally {
            await page.close();
          }
        }
    },
    240_000,
  );
});
