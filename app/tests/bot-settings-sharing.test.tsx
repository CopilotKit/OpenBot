import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * Bot settings' Sharing page in the new design, in a real Chromium, light and dark, on a computer's
 * screen and a phone's (bot-settings-sharing.fixture.tsx, against a stand-in server that keeps what
 * is written).
 *
 * Every control today's Sharing has is on the page exactly once, each in the design's rows: who can
 * use it, People and teams, Copy link, Share conversations, Shared with (the owner, Change owner,
 * each person's and team's role and taking it away, adding people and teams), Check someone's access
 * and Assigned to. None of today's sections is mounted under the design's rows: the page once drew
 * them a second time below (Shared with's "Only the owner" under "Only you", the people publishing
 * reaches beside People and teams). And each control does what it says through the server's API.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-settings-sharing.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the page in each case.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://openbot.test";

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [marksPlugin],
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

/** This page's fixture, and Bot settings' whole panel (bot-settings-panel.fixture.tsx). */
let sharingScript: string;
let panelScript: string;

/**
 * Chromium, and WebKit too where OPENBOT_APP_ENGINES names both ("chromium,webkit"): the file opens
 * its own browsers, so CI's one run per engine runs it once.
 */
type Engine = "chromium" | "webkit";
const ENGINES: Engine[] = asked
  ? [...selectedEngines(process.env.OPENBOT_APP_ENGINES)]
  : [];
const browsers = new Map<Engine, Browser>();

beforeAll(async () => {
  if (!asked) return;
  [sharingScript, panelScript] = await Promise.all([
    bundle("bot-settings-sharing.fixture.tsx"),
    bundle("bot-settings-panel.fixture.tsx"),
  ]);
  const playwright = await import("playwright-core");
  for (const engine of ENGINES)
    browsers.set(
      engine,
      engine === "chromium"
        ? await playwright.chromium.launch({ channel: "chromium" })
        : await playwright.webkit.launch(),
    );
});

afterAll(async () => {
  await Promise.all([...browsers.values()].map((one) => one.close()));
}, BROWSER_TEARDOWN_MS);

type Theme = "light" | "dark";

async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
  script = sharingScript,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  // The page is plain http, where neither engine offers a clipboard: the fixture gives it one.
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-12-31T12:00:00Z"));
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Chromium's keep the names they had; WebKit's say so.
  const engine = page.context().browser()?.browserType().name();
  const suffix = engine && engine !== "chromium" ? `-${engine}` : "";
  await page.screenshot({ path: join(shots, `${name}${suffix}.png`) });
}

/** What the page has written to the server, by method and path. */
const sent = (page: Page) =>
  page.evaluate(() =>
    window.sharingWrites.map((one) => ({
      method: one.method,
      path: one.path,
      body: one.body,
    })),
  );

/** Shows a part of the page, scrolled to the top of the panel, and styled for what it draws. */
async function reach(page: Page, part: Locator) {
  await part.evaluate((one) => one.scrollIntoView({ block: "start" }));
  await style(page);
}

/**
 * Picks `option` in `menu`, the app's Select: it opens, the option is pressed, and its list closes
 * (the menu itself may go with its row, as Remove access takes it).
 */
async function choose(page: Page, menu: Locator, option: string) {
  await menu.click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expectSettled(() => page.getByRole("listbox").count()).toBe(0);
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

describe.skipIf(!asked)("Bot settings' Sharing page", () => {
  for (const engine of ENGINES)
    for (const theme of ["light", "dark"] as const)
      for (const [device, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const) {
        test(`${engine}, ${device}, ${theme}: every control once, in the design's rows, each through the server`, async () => {
          const page = await open(engine, theme, viewport);
          try {
            await page.locator("#open-sharing").waitFor();
            await style(page);
            await page.locator("#open-sharing").click();
            const sharing = page.locator('.bot-settings[data-page="sharing"]');
            await sharing
              .getByRole("combobox", { name: "Role for Ana Ruiz" })
              .waitFor();
            await sharing
              .getByRole("button", { name: "Remove Sales" })
              .waitFor();
            await style(page);
            await save(page, `sharing-top-${device}-${theme}`);

            // Each control once, found by its role and name.
            const once: Locator[] = [
              sharing.getByRole("button", { name: /^Only you/ }),
              sharing.getByRole("button", { name: /^People and teams/ }),
              sharing.getByRole("button", { name: /^Everyone in Acme/ }),
              sharing.getByRole("button", { name: /^Copy link/ }),
              sharing.getByRole("switch", { name: "Share conversations" }),
              sharing.getByRole("combobox", {
                name: "Who can see conversations",
              }),
              sharing.getByRole("combobox", {
                name: "Level for everyone with access",
              }),
              sharing.getByRole("heading", { name: "Shared with" }),
              sharing.getByRole("button", { name: /^Change owner/ }),
              sharing.getByRole("combobox", { name: "Role for Ana Ruiz" }),
              sharing.getByRole("combobox", { name: "Role for Sales" }),
              sharing.getByRole("combobox", { name: "Share as" }),
              sharing.getByRole("combobox", { name: "Add people or teams" }),
              sharing.getByRole("combobox", { name: "Add a team" }),
              sharing.getByRole("heading", { name: "Check someone's access" }),
              sharing.getByRole("combobox", { name: "Name or email" }),
              sharing.getByRole("heading", { name: "Assigned to" }),
              sharing.getByRole("button", { name: "Remove Sales" }),
              sharing.getByRole("button", {
                name: /^Assign to a team or everyone/,
              }),
            ];
            for (const control of once)
              await expectSettled(() => control.count()).toBe(1);
            // Each menu is the app's Select, as tall as the design's 44px rows in every engine: a
            // native select is about 22px in Safari, whatever its height says.
            const menus = sharing.locator(
              ".bot-settings-select [role=combobox]",
            );
            // Who sees conversations and what they can do, two people's roles, and Share as.
            await expectSettled(() => menus.count()).toBe(5);
            await expectSettled(() =>
              menus.evaluateAll((all) =>
                all
                  .filter(
                    (one) =>
                      one.tagName !== "BUTTON" ||
                      Math.round(one.getBoundingClientRect().height) < 44,
                  )
                  .map((one) => one.outerHTML.slice(0, 120)),
              ),
            ).toEqual([]);
            // Removing a person's access is their role menu's last choice, once each, in the app's
            // list, not the system's.
            const role = sharing.getByRole("combobox", {
              name: "Role for Ana Ruiz",
            });
            // Opened once to style what its list draws, then again to see it placed as the app
            // places it, with the app's whole stylesheet already on the page.
            const list = page.getByRole("listbox");
            await role.click();
            await list.waitFor();
            await style(page);
            await page.keyboard.press("Escape");
            await expectSettled(() => list.count()).toBe(0);
            await role.click();
            await expectSettled(() =>
              list
                .getByRole("option")
                .evaluateAll((all) => all.map((one) => one.textContent)),
            ).toEqual(["User", "Bot admin", "Remove access"]);
            await style(page);
            await save(page, `sharing-menu-open-${device}-${theme}`);
            await page.keyboard.press("Escape");
            await expectSettled(() => list.count()).toBe(0);
            await expectSettled(() => role.getAttribute("aria-expanded")).toBe(
              "false",
            );

            // Nothing of today's page under the design's rows: no section, no Item, no card of rows,
            // and not its Published section.
            await expectSettled(() =>
              sharing
                .locator(
                  '[data-slot="page-section"], [data-slot="item"], [data-slot="page-rows"]',
                )
                .count(),
            ).toBe(0);
            await expectSettled(() =>
              sharing.getByRole("heading", { name: "Published" }).count(),
            ).toBe(0);
            // Nothing runs past the panel.
            const spill = await sharing.evaluate((root) => {
              const body = root
                .closest("#side-panel-body")
                ?.getBoundingClientRect();
              if (!body) return ["no panel body"];
              return [...root.querySelectorAll("*")]
                .filter((one) => {
                  const box = one.getBoundingClientRect();
                  return (
                    box.width > 0 &&
                    getComputedStyle(one).clipPath === "none" &&
                    getComputedStyle(one).clip === "auto" &&
                    (box.left < body.left - 1 || box.right > body.right + 1)
                  );
                })
                .map((one) => one.outerHTML.slice(0, 120));
            });
            expect(spill).toEqual([]);

            await reach(
              page,
              sharing.getByRole("heading", { name: "Shared with" }),
            );
            await save(page, `sharing-shared-with-${device}-${theme}`);
            await reach(
              page,
              sharing.getByRole("heading", { name: "Assigned to" }),
            );
            await save(page, `sharing-assigned-${device}-${theme}`);

            // A role changed, a team's access taken away, a person added: each written, then read back.
            await choose(page, role, "Bot admin");
            await expectSettled(() => role.textContent()).toBe("Bot admin");
            await choose(
              page,
              sharing.getByRole("combobox", { name: "Role for Sales" }),
              "Remove access",
            );
            await expectSettled(() =>
              sharing.getByRole("combobox", { name: "Role for Sales" }).count(),
            ).toBe(0);
            await sharing
              .getByRole("combobox", { name: "Add people or teams" })
              .fill("bo");
            await page.getByRole("option", { name: /Bo Lind/ }).click();
            await expectSettled(() =>
              sharing
                .getByRole("combobox", { name: "Role for Bo Lind" })
                .count(),
            ).toBe(1);

            // Check someone's access: the ways the Bot reaches Ana, and the result.
            await sharing
              .getByRole("combobox", { name: "Name or email" })
              .fill("ana");
            await page.getByRole("option", { name: /Ana Ruiz/ }).click();
            await expectSettled(() =>
              sharing
                .locator("[data-check-access] section [data-static]")
                .count(),
            ).toBe(2);

            // Change owner: Lee becomes the owner, and Dana stays on as a Bot admin.
            await sharing
              .getByRole("button", { name: /^Change owner/ })
              .click();
            await sharing
              .getByRole("combobox", { name: "New owner's name or email" })
              .fill("lee");
            await page.getByRole("option", { name: /Lee Park/ }).click();
            await sharing.getByRole("button", { name: "Make owner" }).click();
            await expectSettled(() =>
              sharing
                .getByRole("combobox", { name: "Role for Dana Fresh" })
                .textContent(),
            ).toBe("Bot admin");

            // Assigned to: Sales taken off, everyone assigned.
            await sharing.getByRole("button", { name: "Remove Sales" }).click();
            await expectSettled(() =>
              sharing.getByRole("button", { name: "Remove Sales" }).count(),
            ).toBe(0);
            await sharing
              .getByRole("button", { name: /^Assign to a team or everyone/ })
              .click();
            await choose(
              page,
              sharing.getByRole("combobox", { name: "Assign to" }),
              "Everyone in the organization",
            );
            await sharing.getByRole("button", { name: "Assign" }).click();
            await expectSettled(() =>
              sharing
                .getByRole("button", {
                  name: "Remove Everyone in the organization",
                })
                .count(),
            ).toBe(1);

            // Share conversations off; the Bot open to everyone in the organization; its link copied.
            const share = sharing.getByRole("switch", {
              name: "Share conversations",
            });
            await share.click();
            await expectSettled(() => share.getAttribute("aria-checked")).toBe(
              "false",
            );
            const everyone = sharing.getByRole("button", {
              name: /^Everyone in Acme/,
            });
            await everyone.click();
            await expectSettled(() =>
              everyone.getAttribute("aria-pressed"),
            ).toBe("true");
            await sharing.getByRole("button", { name: /^Copy link/ }).click();
            await expectSettled(() =>
              page.evaluate(() => navigator.clipboard.readText()),
            ).toContain("growth");

            const writes = (await sent(page)).map(
              (one) => `${one.method} ${one.path}`,
            );
            expect(writes).toEqual([
              "PUT /bots/growth/access/grants/user/ana",
              "DELETE /bots/growth/access/grants/team/team-sales",
              "PUT /bots/growth/access/grants/user/bo",
              "PUT /bots/growth/access/owner",
              "DELETE /team-bots/growth/group-assignments/team%3Ateam-sales",
              "PUT /team-bots/growth/group-assignments/*",
              expect.stringMatching(/^(PUT|PATCH) \/bots\/growth\/sharing$/),
              expect.stringMatching(/^(PUT|PATCH) \/bots\/growth$/),
            ]);
            await reach(
              page,
              sharing.getByRole("heading", { name: "Shared with" }),
            );
            await save(page, `sharing-after-${device}-${theme}`);
          } finally {
            await page.context().close();
          }
        }, 120_000);
      }
});

/** The roles a person acts through, as Playwright's accessibility snapshot names them. */
const CONTROL =
  /^\s*- (button|link|switch|combobox|checkbox|radio|textbox|tab|menuitem)(?: "((?:[^"\\]|\\.)*)")?/;
const ROLES = [
  "button",
  "link",
  "switch",
  "combobox",
  "checkbox",
  "radio",
  "textbox",
  "tab",
  "menuitem",
] as const;

/**
 * What a page offers twice: two controls with the same role and name. A page of the panel that
 * mounts today's section under the design's rows draws its controls again, so this finds that on
 * any page, not only Sharing. A list's rows may each have the same action (each task's Open and
 * Stop) only where each says which row it is for: its row's name is in its own name ("Open Draft
 * the pricing page copy"), as a screen reader's list of buttons or a spoken "click Open" needs.
 */
async function twice(body: Locator): Promise<string[]> {
  const seen = new Map<string, number>();
  for (const role of ROLES)
    for (const control of await body.getByRole(role).all()) {
      const said = (await control.ariaSnapshot()).split("\n")[0] ?? "";
      const match = said.match(CONTROL);
      if (!match) continue;
      const key = `${match[1]} "${match[2] ?? ""}"`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  return [...seen].filter(([, count]) => count > 1).map(([key]) => key);
}

/** The pages Bot settings opens from its first page, as the design names their rows. */
const PAGES = [
  "Setup",
  "Skills",
  "Plugins",
  "Memory",
  "Activity",
  "Approvals",
  "Sharing",
  "Notifications",
  "Artifacts",
];

describe.skipIf(!asked)("Bot settings' pages", () => {
  test("no page offers a control twice", async () => {
    const page = await open("chromium", "light", DESKTOP, panelScript);
    try {
      await page.locator("#open-bot-settings").waitFor();
      await page.locator("#open-bot-settings").click();
      await page.getByRole("button", { name: /^Explore Bots/ }).waitFor();
      const body = page.locator("#side-panel-body");
      const found: Record<string, string[]> = {};
      for (const name of PAGES) {
        await page
          .getByRole("button", { name: new RegExp(`^${name}`) })
          .first()
          .click();
        await page.locator(".bot-settings[data-page]").waitFor();
        // Styled as the app is: what the panel's stylesheet hides is not offered.
        await style(page);
        const repeated = await twice(body);
        if (repeated.length > 0) found[name] = repeated;
        await page.getByRole("button", { name: "Back" }).click();
        await page.getByRole("button", { name: /^Explore Bots/ }).waitFor();
      }
      expect(found).toEqual({});
    } finally {
      await page.context().close();
    }
  }, 120_000);
});
