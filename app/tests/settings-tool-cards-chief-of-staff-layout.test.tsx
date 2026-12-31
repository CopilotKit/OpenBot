import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import {
  CHIEF_OF_STAFF_CALLS,
  chiefOfStaffWaitingRequests,
} from "./settings-tool-cards-chief-of-staff.calls";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * `manage_chief_of_staff`'s cards hold their layout in a conversation and read as the screens they
 * come from, in light and dark, wide and at a phone's width, in Chromium and WebKit.
 *
 * Two kinds of page (settings-tool-cards-chief-of-staff.fixture.tsx): a conversation with the reads
 * (its status, what it closed, its instructions), and one with the changes (set up, which Bots it
 * covers, new instructions waiting for approval and once saved, a refusal); and each read card beside
 * its screen, the Chief of Staff's page and its Instructions page, from the same answers.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-chief-of-staff-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each page is saved as <page>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

/** What the API answers for one read the page makes, or undefined. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
  return undefined;
}

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
    target: "browser",
    plugins: [marksPlugin],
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
let script = "";

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("settings-tool-cards-chief-of-staff.fixture.tsx");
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

type Scene = {
  name: string;
  path: string;
  ready: (page: Page) => Promise<unknown>;
};

const SCENES: Scene[] = [
  {
    name: "cos-reads",
    path: "/conversation/reads",
    ready: async (page) => {
      await page.getByText("Raised 1, held back 2").waitFor();
      await page.locator("[data-slot=instructions-text]").waitFor();
    },
  },
  {
    name: "cos-changes",
    path: "/conversation/changes",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.locator("[data-slot=instructions-diff]").first().waitFor();
    },
  },
  {
    name: "cos-beside-screens",
    path: "/beside",
    ready: async (page) => {
      await page.locator("[data-row=coverage-row]").first().waitFor();
      await page.getByText("History").last().waitFor();
      await page.locator("[data-row=held-back-row]").first().waitFor();
      await page.locator("[data-row=instructions-version]").first().waitFor();
    },
  },
];

async function open(
  scene: Scene,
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
        requests: chiefOfStaffWaitingRequests(),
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
  await page.goto(`${ORIGIN}${scene.path}`);
  await scene.ready(page);
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong: sideways scroll, a control cut off, words spilling out of a card. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-settings-card], [data-slot=decision-card]",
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
    /*
     * FOUND IN THE FUSED END-TO-END CHECK: at 390 the change card cut its title off with an ellipsis
     * ("Change which Bots your Chief of St…"), and the title is the whole of what the card did. A
     * card's title is never cut short: it wraps.
     */
    const titlesCut = [
      ...document.querySelectorAll("[data-settings-card] figcaption p"),
    ]
      .filter((title) => title.scrollWidth > title.clientWidth + 1)
      .map((title) => title.textContent?.trim() ?? "");
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      spilling: [...new Set(spilling)],
      titlesCut,
    };
  });
}

/** Each pair's rows by title on the card and on the screen, and whether they sit side by side. */
function pairs(page: Page) {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<
      string,
      { card: string[]; screen: string[]; side: boolean }
    > = {};
    for (const pair of document.querySelectorAll("[data-pair]")) {
      const card = pair.querySelector('[data-side="card"]');
      const screen = pair.querySelector('[data-side="screen"]');
      const cardBox = card?.getBoundingClientRect();
      const screenBox = screen?.getBoundingClientRect();
      out[pair.getAttribute("data-pair") ?? ""] = {
        card: [
          ...(card?.querySelectorAll(
            "[data-own] [data-slot=item-title] > span:first-child",
          ) ?? []),
        ].map(words),
        screen: [
          ...(screen?.querySelectorAll(
            "[data-row=coverage-row] [data-slot=item-title], [data-row=held-back-row] [data-slot=item-title], [data-row=instructions-version] [data-slot=item-title]",
          ) ?? []),
        ].map(words),
        side:
          cardBox !== undefined &&
          screenBox !== undefined &&
          Math.abs(cardBox.top - screenBox.top) < 4 &&
          cardBox.right <= screenBox.left,
      };
    }
    return out;
  });
}

/** The waiting approvals' titles: what the change does, as a person would say it. */
const APPROVAL_TITLES: Record<string, string[]> = {
  reads: [],
  changes: ["Change what matters to you in your checks across Bots"],
};

describe.skipIf(!asked)(
  "the Chief of Staff's cards, and the screens they read as",
  () => {
    for (const scene of SCENES)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${scene.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
              // A conversation is looked at whole.
              const page = await open(scene, engine, theme, {
                ...size,
                height: 3600,
              });
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `${scene.name}-${engine}-${theme}-${size.width}.png`,
                    ),
                    fullPage: true,
                  });
                }
                expect(await measured(page)).toEqual({
                  sideways: false,
                  cut: [],
                  spilling: [],
                  titlesCut: [],
                });
                if (scene.path === "/beside") {
                  const drawn = await pairs(page);
                  expect(Object.keys(drawn)).toEqual(["page", "instructions"]);
                  for (const pair of Object.values(drawn))
                    expect(pair.side).toBe(size.width >= 1024);
                  // Every Bot, held-back item and version a card lists, its screen lists too. What
                  // it raised is on the Tasks tab, not the Activity screen.
                  for (const title of [
                    "Sales",
                    "Finance",
                    "Q4 pipeline closed above target",
                  ]) {
                    expect(drawn.page?.card).toContain(title);
                    expect(drawn.page?.screen.join(" ")).toContain(title);
                  }
                  for (const title of ["Version 3", "Version 1"]) {
                    expect(drawn.instructions?.card).toContain(title);
                    expect(drawn.instructions?.screen.join(" ")).toContain(
                      title,
                    );
                  }
                  return;
                }
                const key = scene.path.split("/").pop() ?? "";
                const calls = CHIEF_OF_STAFF_CALLS.filter(
                  (call) => call.scene === key,
                );
                // Each call that ran or was refused is its own card.
                await expectSettled(() =>
                  page.locator("[data-settings-card]").count(),
                ).toBe(calls.filter((call) => call.state !== "waiting").length);
                const waiting = page.getByRole("region", {
                  name: "Waiting for your approval",
                });
                await expectSettled(() =>
                  waiting
                    .locator(
                      "[data-slot=decision-card] figcaption > div > p:first-child",
                    )
                    .allTextContents(),
                ).toEqual(APPROVAL_TITLES[key] ?? []);
                // Each card that ran opens its screen with the link every settings card uses.
                const links = await screenLinkLooks(
                  page,
                  "[data-settings-card]",
                );
                expect(links.length).toBeGreaterThan(0);
                for (const link of links)
                  expect(link).toMatchObject({
                    underlined: false,
                    chevron: true,
                    primary: true,
                    weight: "500",
                  });
              } finally {
                await page.close();
              }
            }, 90_000);
  },
);
