import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { CALLS, waitingRequests } from "./settings-tool-cards-github.calls";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The GitHub code tools' cards (`get_code_from_github`, `save_code_to_github`) hold their layout in
 * a conversation, in light and dark, wide and at a phone's width, in Chromium and WebKit: saves
 * waiting on the person (one replacing a branch's history, one making a branch and opening a pull
 * request), running, saved and refused, and a pull request and a large repository brought onto the
 * Bot's computer. Long branch names, file paths and diff lines stay inside the card: the diff scrolls
 * sideways in its own box, never the page.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-github-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each conversation is saved as <scene>-<engine>-<theme>-<width>.png, and each card on its own as
 * <scene>-<engine>-<theme>-<width>-card<n>.png.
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
const ORGANIZATION = "/api/v2/organizations/default";

const WIDE = { width: 1440, height: 3600 };
const PHONE = { width: 390, height: 3600 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};

function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === "/api/v2/people/me/organizations")
    return {
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "admin",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-github.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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

/** Each scene's waiting approvals, by title, and a link that says the scene is drawn whole. */
const SCENES: Record<string, { titles: string[]; link: string }> = {
  save: {
    titles: [
      "Save code to dana/route-planner on GitHub, replacing its history",
      "Save code to dana/fix-eta-rounding on GitHub",
    ],
    link: "#231 Don't count drive time for an empty route",
  },
  get: { titles: [], link: "northwind/monorepo on GitHub" },
  beside: {
    titles: [],
    link: "#231 Don't count drive time for an empty route",
  },
};

const CARDS = "[data-slot=bot-card], [data-settings-card]";

const css = new Map<string, string>();

async function open(
  scene: string,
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
    if (path.startsWith("/api/")) {
      const approvals = approvalInboxResponse(path, {
        requests: scene === "save" ? waitingRequests() : [],
      });
      if (approvals)
        return route.fulfill({
          contentType: "application/json",
          body: await approvals.text(),
        });
      const body = answer(path);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/conversation/${scene}`);
  if (SCENES[scene]?.titles.length)
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .first()
      .waitFor();
  await page
    .getByRole("link", { name: SCENES[scene]?.link ?? "" })
    .first()
    .waitFor();
  const key = `${scene}-${window.width}`;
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

/** What a person would see wrong: sideways scroll, a control cut off, words past a card's edge. */
async function measured(page: Page, cards: string) {
  return page.evaluate((selector) => {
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
      // A link inside a diff's sideways scroll is clipped by its box, which is held to the card.
      .filter((control) => !control.closest(".overflow-x-auto"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      `${selector}, [data-slot=decision-card]`,
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        if (child.parentElement?.closest("svg")) continue;
        // A diff's long lines scroll sideways inside their own box: that box is what must fit.
        if (child.parentElement?.closest(".overflow-x-auto")) continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      spilling: [...new Set(spilling)],
    };
  }, cards);
}

describe.skipIf(!asked)("the GitHub code cards", () => {
  for (const scene of Object.keys(SCENES))
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const page = await open(scene, engine, theme, size);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                const name = `${scene}-${engine}-${theme}-${size.width}`;
                await page.screenshot({ path: join(shots, `${name}.png`) });
                // The conversation opens at its end: a window tall enough for all of it, to look at.
                await page.setViewportSize({ width: size.width, height: 9000 });
                await still(page);
                // In parts a person can read, top to bottom.
                for (let part = 0; part * 1500 < 9000; part += 1)
                  await page.screenshot({
                    path: join(shots, `${name}-part${part}.png`),
                    clip: {
                      x: 0,
                      y: part * 1500,
                      width: size.width,
                      height: 1500,
                    },
                  });
                await page.setViewportSize(size);
                await still(page);
              }
              expect(await measured(page, CARDS)).toEqual({
                sideways: false,
                cut: [],
                spilling: [],
              });
              const calls =
                scene === "beside"
                  ? []
                  : CALLS.filter((call) => call.scene === scene);
              // Each call that runs, ran, was refused or failed is drawn as its own card.
              await expectSettled(() =>
                page
                  .locator(CARDS)
                  .filter({ hasNot: page.locator("[data-slot=decision-card]") })
                  .count(),
              ).toBeGreaterThanOrEqual(
                calls.filter((call) => call.state !== "waiting").length,
              );
              // Each waiting save's approval card is titled with where it saves, and the overwrite.
              await expectSettled(() =>
                page
                  .getByRole("region", { name: "Waiting for your approval" })
                  .locator(
                    "[data-slot=decision-card] figcaption > div > p:first-child",
                  )
                  .allTextContents(),
              ).toEqual(SCENES[scene]?.titles ?? []);
              // Every link to GitHub opens it in the person's browser, never inside OpenBot.
              const links = await page
                .locator("[data-github-link]")
                .evaluateAll((anchors) =>
                  anchors.map((anchor) => ({
                    github: (anchor.getAttribute("href") ?? "").startsWith(
                      "https://github.com/",
                    ),
                    blank: anchor.getAttribute("target") === "_blank",
                  })),
                );
              expect(links.length).toBeGreaterThan(0);
              for (const link of links)
                expect(link).toEqual({ github: true, blank: true });
            } finally {
              await page.close();
            }
          }, 60_000);
});
