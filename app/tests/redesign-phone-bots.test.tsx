import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { stepRequest } from "../src/lib/sidebar-layout/rail-order";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The phone's Bots list, in the whole app against a stand-in server (redesign-phone-bots.fixture.tsx)
 * that offers the new design and keeps the person's own order, at a phone's size, in a real Chromium
 * and WebKit:
 *
 * - the Bots tab's panel lists the person's Bots in their order;
 * - Alt+Down on a Bot's grip moves it with the request the order's rules make, keeps focus on its
 *   grip and says so;
 * - a Bot dragged by its grip lands where it was dropped, as on the rail;
 * - a Bot carried out of its group onto Ungroup in the tab bar leaves the group;
 * - the rows draw the design's glyphs: the grip, the pin and New group;
 * - pressing a Bot opens its chat;
 * - "Subthreads for" a Bot opens its subthreads in the panel, with the way back to Bots.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-phone-bots.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the list, light and dark.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const IDS = ["atlas", "juniper", "ledger", "scout", "harbor", "quill"];
const SHELL = join(APP, "src", "components", "redesign-shell");

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "redesign-phone-bots.fixture.tsx")],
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
      {
        // The tab bar isn't built: the Bots tab opens in the frame where the rails' toggle sits.
        name: "bots-tab",
        setup(build) {
          build.onResolve({ filter: /^\.\/rails-toggle$/ }, () => ({
            path: "rails-toggle",
            namespace: "bots-tab",
          }));
          build.onLoad({ filter: /.*/, namespace: "bots-tab" }, () => ({
            contents: [
              `export { useShellHotkeys } from ${JSON.stringify(join(SHELL, "rails-toggle.tsx"))};`,
              `export { PhoneBotsTab as RailsToggle } from ${JSON.stringify(join(import.meta.dir, "redesign-phone-bots.fixture.tsx"))};`,
            ].join("\n"),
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

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] ?? id);
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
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

/** The app at a phone's size (the design's 390 by 844), with the Bots tab's panel open. */
async function open(engine: Engine, theme: Theme, path = "/"): Promise<Page> {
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
    viewport: { width: 390, height: 844 },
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

/** Wait for the list's six Bots and their grips, style the page for every class drawn, and settle. */
async function ready(page: Page) {
  // Each Bot has its grip once the person's own order has loaded.
  await page.waitForFunction(
    () => document.querySelectorAll(".phone-bots [data-grip]").length === 6,
  );
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

const order = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(".phone-bots [data-bot-row]"),
    ].map((row) => row.dataset.botRow),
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

/** The class of each part of the list that draws `name` where it can be seen. */
const namesDrawn = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      [...document.querySelectorAll<HTMLElement>(".phone-bots *")]
        .filter(
          (el) =>
            [...el.childNodes].some(
              (node) =>
                node.nodeType === Node.TEXT_NODE &&
                node.textContent?.trim() === name,
            ) &&
            el.checkVisibility({ opacityProperty: true }) &&
            el.getBoundingClientRect().width > 0,
        )
        .map(
          (el) =>
            el.closest("button")?.className ||
            el.className ||
            el.tagName.toLowerCase(),
        ),
    name,
  );

const list = (page: Page) => page.locator(".phone-bots");
const grip = (page: Page, id: string) =>
  page.locator(`.phone-bots [data-bot-row="${id}"] [data-grip]`);

describe.skipIf(!asked)("the phone's Bots list", () => {
  for (const engine of ["chromium", "webkit"] as const) {
    test(`lists the person's Bots in their order, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        expect(await order(page)).toEqual(IDS);
        await expectSettled(() =>
          page.locator(".side-panel[data-full-screen]").count(),
        ).toBe(1);
        // Each Bot: its grip, the press that opens it, and its subthreads.
        for (const id of IDS)
          await expectSettled(() =>
            page
              .locator(`.phone-bots [data-bot-row="${id}"] button`)
              .evaluateAll((buttons) =>
                buttons.map(
                  (button) =>
                    button.getAttribute("aria-haspopup") ??
                    (button.hasAttribute("data-bot-press") ? "open" : "other"),
                ),
              ),
          ).toEqual(["menu", "open", "other"]);
        // Juniper asks something and Ledger has unread: each says so on its row.
        for (const id of ["juniper", "ledger"])
          await expectSettled(() =>
            page
              .locator(`.phone-bots [data-bot-row="${id}"] [data-bot-press]`)
              .getAttribute("aria-description"),
          ).toBeTruthy();
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`draws the design's glyphs: the grip, the pin and New group, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        // The six-dot grip on every row, the design's pin on the pinned Bot only (Harbor).
        await expectSettled(() =>
          list(page).locator("[data-grip] .icon-grip-vertical").count(),
        ).toBe(IDS.length);
        await expectSettled(() =>
          list(page)
            .locator("[data-bot-row] .icon-pin-02")
            .evaluateAll((pins) =>
              pins.map((pin) =>
                pin
                  .closest<HTMLElement>("[data-bot-row]")
                  ?.getAttribute("data-bot-row"),
              ),
            ),
        ).toEqual(["harbor"]);
        // The head's New group is the folder with a plus.
        await expectSettled(() =>
          page
            .locator(".side-panel-head")
            .getByRole("button", { name: "New group" })
            .locator(".icon-folder-add")
            .count(),
        ).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a Bot carried out of its group onto Ungroup in the tab bar leaves the group, in ${engine}`, async () => {
      const page = await open(engine, "light", "/?grouped");
      try {
        await ready(page);
        const ungroup = page.locator(".side-panel [data-phone-ungroup]");
        // At rest the tabs show and Ungroup doesn't.
        await expectSettled(() => ungroup.isVisible()).toBe(false);
        // The group's heading names it once.
        expect(await namesDrawn(page, "Research")).toEqual([
          "rail-group-toggle",
        ]);
        const box = await steadyBox(grip(page, "atlas"));
        if (!box) throw new Error("no grip");
        const x = box.x + box.width / 2;
        await page.mouse.move(x, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(x, box.y + box.height / 2 + 40, { steps: 8 });
        // Lifted out of a group: the tab bar offers Ungroup in place of its tabs.
        await ungroup.and(page.locator("[data-offered]")).waitFor();
        const target = await steadyBox(ungroup);
        if (!target) throw new Error("no Ungroup");
        await page.mouse.move(x, target.y + target.height / 2, { steps: 16 });
        await ungroup.and(page.locator("[data-over]")).waitFor();
        // And still once while one of its Bots is carried.
        expect(await namesDrawn(page, "Research")).toEqual([
          "rail-group-toggle",
        ]);
        if (shots && engine === "chromium") {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, "phone-bots-ungroup.png"),
          });
        }
        await page.mouse.up();
        await expectSettled(() => sent(page)).toContainEqual({
          method: "PUT",
          path: "/api/v2/organizations/org_acme/bot-order/bots/atlas",
          body: { groupId: null, before: null },
        });
        // The tabs come back.
        await ungroup.and(page.locator("[data-offered]")).waitFor({
          state: "detached",
        });
        await expectSettled(() => ungroup.isVisible()).toBe(false);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`Alt+Down on a grip moves the Bot, keeps focus on it and says so, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        const before = {
          entries: IDS.map((botId) => ({
            kind: "bot" as const,
            bot: { botId, pinned: botId === "harbor", placed: true },
          })),
        };
        await grip(page, "atlas").focus();
        await page.keyboard.press("Alt+ArrowDown");
        await page.waitForFunction(
          () => (window as unknown as { sent: unknown[] }).sent.length > 0,
        );
        const [put] = await sent(page);
        expect(put?.method).toBe("PUT");
        expect(put?.path).toEndWith("/bot-order/bots/atlas");
        expect(put?.body).toEqual(
          stepRequest(before, "atlas", 1, true) as unknown,
        );
        await page.waitForFunction(
          () =>
            document
              .querySelectorAll(".phone-bots [data-bot-row]")[1]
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
        await expectSettled(() =>
          page.evaluate(
            () =>
              document.activeElement?.matches("[data-grip]") &&
              (document.activeElement.closest("[data-bot-row]") as HTMLElement)
                .dataset.botRow,
          ),
        ).toBe("atlas");
        await expectSettled(() =>
          page.locator("[data-shell-announcer]").textContent(),
        ).toContain("Atlas");
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a Bot dragged by its grip lands where it was dropped, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        const box = await steadyBox(grip(page, "atlas"));
        if (!box) throw new Error("no grip");
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        // Two rows of 70px down, past Ledger's middle: Atlas lands after Ledger.
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 70, { steps: 12 });
        await page.mouse.move(x, y + 150, { steps: 12 });
        // The carried row marks its place once the drag has settled on one.
        await page.locator("[data-placing]").waitFor({ state: "attached" });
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
              .querySelectorAll(".phone-bots [data-bot-row]")[2]
              ?.getAttribute("data-bot-row") === "atlas",
        );
        await expectSettled(() =>
          list(page).locator("[data-reordering]").count(),
        ).toBe(0);
        // The drop's own click never opens the grip's menu.
        await expectSettled(() => page.getByRole("menu").count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`pressing a Bot opens its chat, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        await list(page)
          .getByRole("button", { name: "Scout", exact: true })
          .click();
        // A Bot opens to its main chat with the person.
        await page.waitForURL(`${ORIGIN}/channel/main-scout`);
        await expectSettled(() =>
          page.locator(".side-panel[data-full-screen]").count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`"Subthreads for" a Bot opens its subthreads, with the way back, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await ready(page);
        await page
          .locator('[data-bot-row="ledger"] .phone-bot-subthreads')
          .click();
        // The Subthreads, on Ledger: its title is the chooser, showing Ledger.
        await expectSettled(() =>
          page.locator("#side-panel-title [data-choose-scope]").textContent(),
        ).toBe("Ledger");
        await expectSettled(() =>
          page.locator(".side-panel[data-full-screen]").count(),
        ).toBe(1);
        await expectSettled(() => list(page).count()).toBe(0);
        await page.getByRole("button", { name: "Back" }).click();
        await expectSettled(() =>
          page.locator(".phone-bots [data-bot-row]").count(),
        ).toBe(6);
      } finally {
        await page.close();
      }
    }, 120_000);
  }

  test.skipIf(!shots)(
    "saves the list, light and dark",
    async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await open("chromium", theme);
        try {
          await ready(page);
          await still(page);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `phone-bots-${theme}.png`),
            });
          }
        } finally {
          await page.close();
        }
      }
    },
    240_000,
  );
});
