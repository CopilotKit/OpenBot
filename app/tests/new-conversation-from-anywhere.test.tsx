import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { addStyle } from "./page-style";
import { test } from "./renderer-crash";

/**
 * New conversation opens a new conversation from every page on the strip.
 *
 * REPORTED (2026-12-08, Chrome): on Skills, open Chats on the strip and press New conversation.
 * The address became /channel/new, but the Skills page stayed on screen, ten seconds later too.
 *
 * Every page the strip opens is checked the same way, and home: open the page, open Chats, press
 * New conversation, and the new conversation's To: line is what the page shows, at the address
 * it names. As Claude's, ChatGPT's and Gemini's New chat does from anywhere in the app.
 *
 * The whole app, as main.tsx mounts it on app/src/routeTree.gen.ts, against a stand-in server
 * (new-conversation-from-anywhere.fixture.tsx), in a real Chromium.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/new-conversation-from-anywhere.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each case is saved as new-conversation-from-<page>.png.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "new-conversation-from-anywhere.fixture.tsx"),
    ],
    target: "browser",
    // An optional map renderer a library loads only when asked to draw a map; not installed.
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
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

/**
 * How late each page's code arrives the first time it is asked for: well past the router's pending
 * wait (a second), as a slow connection or a busy computer makes it.
 */
const PAGE_CODE_MS = 4_000;

/**
 * How soon after the press the page that was left must be gone: the router's pending wait, and
 * time to draw.
 */
const LEFT_WITHIN_MS = 2_500;

let script: string;
let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
}

async function open(path: string): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript((ms) => {
    (window as unknown as { slowPageCodeMs: number }).slowPageCodeMs = ms;
  }, PAGE_CODE_MS);
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

/** A section on the strip, by the name written under its icon. */
function stripItem(page: Page, name: string) {
  return page
    .locator("[data-slot=strip-item]")
    .filter({
      has: page.locator("[data-slot=strip-label]", {
        hasText: new RegExp(`^${name}$`),
      }),
    })
    .first();
}

/** Every page the strip opens, and home, with the heading it shows before the press. */
const PAGES = [
  { from: "/", name: "home" },
  { from: "/bots", name: "Bots", heading: "Bots" },
  { from: "/routines", name: "Routines", heading: "Routines" },
  { from: "/memory", name: "Memory", heading: "Memory" },
  { from: "/skills", name: "Skills", heading: "Plugins" },
  { from: "/artifacts", name: "Artifacts", heading: "Artifacts" },
  { from: "/connections", name: "Connectors", heading: "Plugins" },
] as const;

describe.concurrent.skipIf(!asked)("New conversation from every page", () => {
  endWaitsAfterAll();
  for (const { from, name, ...rest } of PAGES) {
    const heading = "heading" in rest ? rest.heading : undefined;
    test(`from ${name} (${from}), Chats then New conversation opens a new conversation`, async () => {
      const page = await open(from);
      try {
        const chats = stripItem(page, "Chats");
        // The app's own code is late the first time too.
        await chats.waitFor({ timeout: PAGE_CODE_MS * 3 });
        if (heading)
          await page
            .locator("main h1", { hasText: new RegExp(`^${heading}$`) })
            .first()
            .waitFor();
        await style(page);
        await still(page);
        // The Conversations panel, where New conversation is: open on home already, and on every
        // other page opened by Chats beside the page, which it leaves alone.
        const create = page
          .locator('[data-slot="section-panel"]')
          .locator('a[aria-label="New conversation"]');
        if (!(await create.isVisible())) await chats.click();
        await create.waitFor();
        expect(new URL(page.url()).pathname).toBe(from);
        /*
         * As a person presses it: the pointer reaches it first, which asks the router to load the
         * new conversation ahead of the press. Its code is still seconds away when the press comes.
         */
        await create.hover();
        // The page being left, marked so its going can be seen whatever it draws.
        await page.evaluate(() =>
          document
            .querySelector(".page-arrival > *")
            ?.setAttribute("data-page-left", ""),
        );
        await expectSettled(() =>
          page.locator("[data-page-left]").count(),
        ).toBe(1);
        await create.click();
        await page.waitForURL(`${ORIGIN}/channel/new`);
        /*
         * The page that was left is gone within the router's pending wait, though the new
         * conversation's code is still on its way: the page panel says the page is opening.
         */
        // clock: the check itself: it shows within LEFT_WITHIN_MS.
        await page
          .locator("[data-page-left]")
          .waitFor({ state: "detached", timeout: LEFT_WITHIN_MS });
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await style(page);
          await page.screenshot({
            path: join(shots, `new-conversation-from-${name}-opening.png`),
          });
        }
        await expectSettled(
          async () =>
            (await page.locator('[data-slot="page-pending"]').count()) +
            (await page.locator('[data-slot="conversation-header"]').count()),
        ).toBe(1);
        // Then the new conversation is what the page shows: its To: line, and nothing of the page before.
        await page
          .locator('[data-slot="conversation-header"]')
          .waitFor({ timeout: PAGE_CODE_MS + 3_000 });
        await expectSettled(() =>
          page.locator('[data-slot="page-pending"]').count(),
        ).toBe(0);
        if (heading)
          await expectSettled(() =>
            page
              .locator("main h1", { hasText: new RegExp(`^${heading}$`) })
              .count(),
          ).toBe(0);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await style(page);
          await still(page);
          await page.screenshot({
            path: join(shots, `new-conversation-from-${name}.png`),
          });
        }
      } catch (failed) {
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await style(page);
          await page.screenshot({
            path: join(shots, `new-conversation-from-${name}-failed.png`),
          });
        }
        const unanswered = await page.evaluate(
          () => (window as unknown as { unanswered: string[] }).unanswered,
        );
        console.error(`unanswered from ${from}:`, unanswered);
        throw failed;
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});

test.skipIf(!asked)(
  "the Plugins toolbar stays steady without replaying the page entrance when switching tabs",
  async () => {
    const page = await open("/skills");
    try {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const skillsSearch = page.getByRole("searchbox", {
        name: "Search skills",
      });
      const appsSearch = page.getByRole("searchbox", {
        name: "Search connectors",
      });
      const tabs = page.getByRole("tablist", { name: "Plugins" });
      const apps = page.getByRole("tab", { name: "Connectors", exact: true });
      const measure = async (search: typeof skillsSearch) => {
        const heading = page.getByRole("heading", {
          name: "Plugins",
          level: 1,
        });
        await heading.waitFor();
        await style(page);
        const box = await steadyBox(heading);
        return {
          heading: box && { x: box.x, y: box.y, height: box.height },
          search: await steadyBox(search),
          tabs: await steadyBox(tabs),
          gutter: await heading.evaluate((element) => {
            for (
              let ancestor = element.parentElement;
              ancestor;
              ancestor = ancestor.parentElement
            ) {
              const css = getComputedStyle(ancestor);
              if (css.overflowY === "auto") return css.scrollbarGutter;
            }
            return null;
          }),
        };
      };

      await skillsSearch.fill("notion");
      const skills = await measure(skillsSearch);
      const arrival = await page.locator(".page-arrival").elementHandle();
      await apps.click();
      await page
        .getByRole("tab", { name: "Connectors", selected: true })
        .waitFor();
      expect(await arrival.evaluate((element) => element.isConnected)).toBe(
        true,
      );
      await expectSettled(() => appsSearch.inputValue()).toBe("");
      await appsSearch.fill("notion");
      expect(skills.heading).not.toBeNull();
      expect(skills.search).not.toBeNull();
      expect(skills.gutter).toBe("stable both-edges");
      expect(skills.tabs?.x ?? 0).toBeGreaterThan(skills.heading?.x ?? 0);
      expect(await measure(appsSearch)).toEqual(skills);

      await tabs.getByRole("tab", { name: "Skills", exact: true }).click();
      await tabs.getByRole("tab", { name: "Skills", selected: true }).waitFor();
      expect(await arrival.evaluate((element) => element.isConnected)).toBe(
        true,
      );
    } finally {
      await page.close();
    }
  },
  60_000,
);

/*
 * REPORTED (2026-12-29, OpenBot Desktop): Plugins opened on Skills, with Connectors second, and
 * nobody thinks of a skill as a plugin. Plugins opens on Connectors, which comes first. Skills is
 * one press away at its own address, and reload, back and forward keep the tab the person is on.
 */
test.skipIf(!asked)(
  "Plugins opens on Connectors, and Skills keeps its address through reload, back and forward",
  async () => {
    const page = await open("/bots");
    try {
      const plugins = page
        .getByRole("navigation", { name: "Sections" })
        .getByRole("link", { name: "Plugins", exact: true });
      const tabs = page
        .getByRole("tablist", { name: "Plugins" })
        .getByRole("tab");
      /** The page at `path` is up: its tab the selected one, one title, Plugins lit on the strip. */
      const on = async (path: string, tab: string) => {
        await page.waitForURL(`${ORIGIN}${path}`);
        await page
          .getByRole("tab", { name: tab, exact: true, selected: true })
          .waitFor();
        await page
          .getByRole("heading", { name: "Plugins", level: 1, exact: true })
          .waitFor();
        await expectSettled(() => tabs.allTextContents()).toEqual([
          "Connectors",
          "Skills",
        ]);
        await expectSettled(() => plugins.getAttribute("aria-current")).toBe(
          "page",
        );
      };

      await plugins.click({ timeout: PAGE_CODE_MS * 3 });
      await on("/connections", "Connectors");
      await tabs.nth(1).click();
      await on("/skills", "Skills");
      await page.reload({ waitUntil: "domcontentloaded" });
      await on("/skills", "Skills");
      await page.goBack();
      await on("/connections", "Connectors");
      await page.goForward();
      await on("/skills", "Skills");
      // Pressed again from Skills, it still means Plugins as a whole.
      await plugins.click();
      await on("/connections", "Connectors");
    } finally {
      await page.close();
    }
  },
  60_000,
);
