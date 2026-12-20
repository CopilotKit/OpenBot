import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { approvalInboxResponse } from "./approvals-api";
import { botAppPath, botAppResponse } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import {
  CALLS,
  waitingRequests,
} from "./settings-tool-cards-event-wake-ups.calls";
import { browserBuild } from "./browser-bundle";

/**
 * `manage_event_wake_ups`'s cards, and the card for an app on a shared account with its owner's
 * Request approval, hold their layout in a conversation, in light and dark, wide and at a phone's
 * width, in Chromium and WebKit: nothing scrolls sideways, no control is cut off, no row's words run
 * under its switch or badge, every card stays inside the conversation's column, and each card that
 * ran opens Proactivity with the link every settings card uses.
 *
 * Drawn in a real browser (settings-tool-cards-event-wake-ups.fixture.tsx), each in the app's own
 * transcript. The screens they match (the Bot's Proactivity tab and Add event) are drawn by
 * proactivity-page-layout.test.tsx, whose screenshots sit beside these.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-event-wake-ups-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each conversation is saved as <name>-<engine>-<theme>-<width>.png, and each card on its own.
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

/** Gmail on the organization's one shared account, reaching more people than an admin approved. */
const SHARED_GMAIL = appAccess({
  state: "shared_not_approved",
  account: "shared",
  accountHolder: null,
  connectedAt: "2026-12-01T09:00:00.000Z",
});

const SHARED_USE = {
  apps: [
    {
      serverId: "composio-gmail",
      title: "Gmail",
      approval: { audience: "owner", outsideInput: false, members: [] },
      needed: { audience: "team", outsideInput: false, members: [] },
      covered: false,
    },
  ],
  pending: [],
};

/** What the API answers for one read, or undefined for an address these conversations never ask. */
async function answer(path: string): Promise<unknown> {
  if (path === `${ORGANIZATION}/deployment`)
    return deploymentBody({ generativeUi: true });
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "member" as never,
      }),
      openbotVersion: "v1.4.0",
    };
  if (path === `${ORGANIZATION}/bots/bot-scout`)
    return { bot: { id: "bot-scout", name: "Scout", mine: true } };
  if (path === botAppPath("bot-scout", "composio-gmail"))
    return botAppResponse(SHARED_GMAIL).json();
  if (path === `${ORGANIZATION}/bots/bot-scout/shared-use`) return SHARED_USE;
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-event-wake-ups.fixture.tsx"),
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
  const name =
    (id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]) ?? id;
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

type Screen = {
  name: string;
  path: string;
  ready: (page: Page) => Promise<unknown>;
};

const SCREENS: Screen[] = [
  {
    name: "cards-wake-ups",
    path: "/conversation/wake-ups",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor();
      await page.getByText("Event removed").first().waitFor();
    },
  },
  {
    name: "cards-shared-account",
    path: "/conversation/shared-account",
    ready: (page) =>
      page
        .getByRole("button", { name: "Request approval for Gmail" })
        .waitFor(),
  },
];

const css = new Map<string, string>();

async function open(
  screen: Screen,
  engine: string,
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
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
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const approvals = approvalInboxResponse(path, {
        requests: waitingRequests(),
      });
      if (approvals)
        return route.fulfill({
          contentType: "application/json",
          body: await approvals.text(),
        });
      const body = await answer(path);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${screen.path}`);
  await screen.ready(page);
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

/** What a person would see wrong: sideways scroll, a control cut off, words under a switch or badge, a card's contents spilling out of it, or a card wider than the conversation's column. */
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
      .filter((control) => !control.matches("input[aria-hidden=true]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      if (buttons.width === 0) continue;
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    const spilling: string[] = [];
    const cards = [...document.querySelectorAll("[data-settings-card]")];
    for (const card of cards) {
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
    const outside = cards.flatMap((card) => {
      const column = card.closest("[data-transcript-column]");
      if (!column) return [card.textContent?.trim().slice(0, 40) ?? "card"];
      const box = column.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      return rect.left < box.left - 0.5 || rect.right > box.right + 0.5
        ? [card.textContent?.trim().slice(0, 40) ?? "card"]
        : [];
    });
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      spilling: [...new Set(spilling)],
      outside,
    };
  });
}

describe.skipIf(!asked)(
  "the event wake-up cards and the shared account's Request approval",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${screen.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
              const page = await open(screen, engine, theme, {
                ...size,
                height: 3600,
              });
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `${screen.name}-${engine}-${theme}-${size.width}.png`,
                    ),
                  });
                  const cards = page.locator("[data-settings-card]");
                  const count = await cards.count();
                  for (let index = 0; index < count; index++)
                    await cards.nth(index).screenshot({
                      path: join(
                        shots,
                        `${screen.name}-card${index + 1}-${engine}-${theme}-${size.width}.png`,
                      ),
                    });
                }
                expect(await measured(page)).toEqual({
                  sideways: false,
                  cut: [],
                  overlapping: [],
                  spilling: [],
                  outside: [],
                });
                if (screen.name !== "cards-wake-ups") return;
                // Each call that ran, was refused or broke is its own card; the waiting one is the
                // approval card, with the tool's own body.
                await expectSettled(() =>
                  page.locator("[data-settings-card]").count(),
                ).toBe(CALLS.filter((call) => call.state !== "waiting").length);
                await expectSettled(() =>
                  page.locator("[data-event-wake-ups-approval]").count(),
                ).toBe(CALLS.filter((call) => call.state === "waiting").length);
                const links = await screenLinkLooks(page);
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
            }, 60_000);
  },
);
