import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { CONVERSATION_CALLS } from "./settings-tool-cards-conversations.calls";

/**
 * `manage_conversation`'s card holds its layout in a conversation, and reads as the conversation
 * list it changes, in light and dark, wide and at a phone's width, in Chromium and WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-conversations.fixture.tsx),
 * beside the app's own sidebar listing the conversations as the scene leaves them: the list and a
 * pin, a rename waiting, made and refused, a delete waiting, made and refused, and a group's people
 * with someone added, someone taken out and a leave refused.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-conversations-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit (one browser at a time on a shared
 * machine). With OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-conversations.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Screen = { name: string; path: string; ready: string };

const SCREENS: Screen[] = [
  {
    name: "conversations-list",
    path: "/conversation/conversations-list",
    ready: "In your list",
  },
  {
    name: "conversations-rename",
    path: "/conversation/conversations-rename",
    ready: "In your list",
  },
  {
    name: "conversations-delete",
    path: "/conversation/conversations-delete",
    ready: 'Deleted "Launch plan with the field team"',
  },
  {
    name: "conversations-group",
    path: "/conversation/conversations-group",
    ready: "Who's in it now",
  },
  {
    name: "conversations-archive",
    path: "/conversation/conversations-archive",
    ready: "Your pins now",
  },
  {
    name: "conversations-driver",
    path: "/conversation/conversations-driver",
    ready: "Who drives it now",
  },
];

const css = new Map<string, string>();

async function open(
  screen: Screen,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The page plays the server itself; anything it lets through is not served.
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${screen.path}`);
  if (
    CONVERSATION_CALLS.some(
      (call) => call.scene === screen.name && call.state === "waiting",
    )
  )
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .first()
      .waitFor();
  await page.getByText(screen.ready, { exact: true }).first().waitFor();
  const key = `${screen.name}-${window.width}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong: sideways scroll, a control cut off, words under a badge, a spill. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const badge = actions.getBoundingClientRect();
      if (badge.width === 0) continue;
      const apart =
        words.right <= badge.left + 0.5 ||
        badge.right <= words.left + 0.5 ||
        words.bottom <= badge.top + 0.5 ||
        badge.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    // Every card's contents stay inside the card.
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-slot=admin-change-card], [data-slot=decision-card], [data-settings-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    // A card's title cut off by an ellipsis it wasn't meant to have.
    const clipped = [
      ...document.querySelectorAll(
        "[data-slot=admin-change-card] figcaption p, [data-settings-card] figcaption p",
      ),
    ]
      .filter((text) => text.scrollWidth > text.clientWidth + 1)
      .filter((text) => getComputedStyle(text).textOverflow !== "ellipsis")
      .map((text) => text.textContent?.trim() ?? "");
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      spilling: [...new Set(spilling)],
      clipped,
    };
  });
}

describe.skipIf(!asked)(
  "manage_conversation's card and the conversation list it changes",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${screen.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
              // A conversation is looked at whole.
              const window = { ...size, height: 4200 };
              const page = await open(screen, engine, theme, window);
              try {
                if (shots) {
                  mkdirSync(join(shots, "cards"), { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `${screen.name}-${engine}-${theme}-${size.width}.png`,
                    ),
                  });
                  // Each card on its own too, at its real size.
                  const cards = page.locator(
                    "[data-slot=decision-card], [data-slot=admin-change-card], [data-settings-card]",
                  );
                  const count = await cards.count();
                  for (let index = 0; index < count; index += 1)
                    await cards.nth(index).screenshot({
                      path: join(
                        shots,
                        "cards",
                        `${screen.name}-${engine}-${theme}-${size.width}-${index + 1}.png`,
                      ),
                    });
                }
                expect(await measured(page)).toEqual({
                  sideways: false,
                  cut: [],
                  overlapping: [],
                  spilling: [],
                  clipped: [],
                });
                const calls = CONVERSATION_CALLS.filter(
                  (call) => call.scene === screen.name,
                );
                // Each call that isn't waiting is drawn as its own card, in the transcript.
                await expectSettled(() =>
                  page
                    .locator(
                      "[data-slot=admin-change-card], [data-settings-card]",
                    )
                    .count(),
                ).toBe(calls.filter((call) => call.state !== "waiting").length);
                // A waiting call's approval card draws the tool's own rows, with its before and after.
                const waiting = page.getByRole("region", {
                  name: "Waiting for your approval",
                });
                const waits = calls.filter((call) => call.state === "waiting");
                await expectSettled(() => waiting.count()).toBe(waits.length);
                if (waits.length > 0)
                  await expectSettled(() =>
                    waiting.getByTestId("before-after").count(),
                  ).toBeGreaterThan(0);
                // A refusal says why, in the server's words.
                for (const call of calls.filter(
                  (one) => one.state === "refused",
                ))
                  await page
                    .getByText(call.result?.replace(/^Refused\. /, "") ?? "")
                    .waitFor();
              } finally {
                await page.close();
              }
            }, 60_000);
  },
);
