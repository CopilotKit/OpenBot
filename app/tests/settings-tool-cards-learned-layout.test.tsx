import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import { CALLS, waitingRequests } from "./settings-tool-cards-learned.calls";

/**
 * Bot Admin's learned-skill cards hold their layout in a conversation and read as the learned/
 * folder they match, in light and dark, wide and at a phone's width, in Chromium and WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-learned.fixture.tsx): a
 * learned skill's edit waiting with its diff, then done, and one refused; a learned skill's forget
 * waiting, then done. Beside them, the learned/ folder itself. Each card stays inside the
 * conversation's column, and opens its screen with the link every settings card uses.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-learned-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <screen>-<engine>-<theme>-<width>.png, and each card on its own.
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
const LEARNED = `${ORGANIZATION}/bots/bot-dealdesk/learned`;

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const MAYA = {
  id: "maya",
  name: "Maya Chen",
  email: "maya.chen@northwind.example",
};

const SCORE = {
  name: "Score deal risk",
  description: "Use before a pipeline review to rank open deals by risk.",
  scope: "global",
  source: {
    revision: "17",
    approvedAt: "2026-12-09T10:00:00.000Z",
    approvedBy: { id: "maya", name: "Maya Chen" },
    editedAt: "2026-12-12T15:30:00.000Z",
    editedBy: { id: "dev", name: "Dev Patel" },
  },
};

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return { ...deploymentBody(), botAdmin: true };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...MAYA, role: "member" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === LEARNED)
    return {
      globalReadable: true,
      global: [
        {
          ...SCORE,
          files: [
            { path: "SKILL.md", binary: false },
            { path: "score_deal_risk.ts", binary: false },
          ],
        },
      ],
      personal: [],
    };
  if (path === `${LEARNED}/global/Score deal risk`)
    return {
      ...SCORE,
      files: [
        {
          path: "SKILL.md",
          text: "Use before a pipeline review to rank open deals by risk.\n\n1. Run `score_deal_risk.ts` on each open deal.\n2. Explain the top 3 drivers for any deal above 60.",
        },
        {
          path: "score_deal_risk.ts",
          text: "export function scoreDealRisk(deal: Deal): number {\n  return deal.daysInStage > 30 ? 25 : 0;\n}",
        },
      ],
    };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-learned.fixture.tsx"),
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

type Screen = {
  name: string;
  path: string;
  ready: (page: Page) => Promise<unknown>;
  /** A card scene, held to the layout; otherwise the screen the cards match, only looked at. */
  cards?: boolean;
};

const conversation = (scene: string, last: string): Screen => ({
  name: `cards-${scene}`,
  path: `/conversation/${scene}`,
  cards: true,
  ready: async (page) => {
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .first()
      .waitFor();
    await page.getByText(last).first().waitFor();
  },
});

const SCREENS: Screen[] = [
  conversation("edit", "can't be emptied"),
  conversation("forget", "Forgotten"),
  {
    name: "screen-learned",
    path: "/bots/bot-dealdesk/skills",
    ready: (page) =>
      page.getByText("Explain the top 3 drivers").first().waitFor(),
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
    const path = decodeURIComponent(url.pathname);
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

/**
 * What a person would see wrong: sideways scroll, a control cut off, a card's contents spilling out
 * of it, or a card wider than the conversation's column. A diff's own lines scroll inside it.
 */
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
      .filter((control) => !control.matches("input[aria-hidden=true]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const cards = [...document.querySelectorAll("[data-settings-card]")];
    const spilling: string[] = [];
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        // A diff's lines scroll sideways inside its frame, as code does.
        if (child.closest("pre, [data-streamdown=code-block-body]")) continue;
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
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
      spilling: [...new Set(spilling)],
      outside,
    };
  });
}

describe.skipIf(!asked)(
  "the learned-skill cards and the learned/ folder they match",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test.skipIf(!screen.cards && !shots)(
              `${screen.name} in ${engine}, ${theme}, ${size.width}px`,
              async () => {
                const window = screen.cards ? { ...size, height: 3200 } : size;
                const page = await open(screen, engine, theme, window);
                try {
                  if (shots) {
                    mkdirSync(shots, { recursive: true });
                    await page.screenshot({
                      path: join(
                        shots,
                        `${screen.name}-${engine}-${theme}-${size.width}.png`,
                      ),
                    });
                    const cards = page.locator(
                      "[data-settings-card], [data-learned-approval]",
                    );
                    const count = await cards.count();
                    for (let index = 0; index < count; index++)
                      await cards.nth(index).screenshot({
                        path: join(
                          shots,
                          `${screen.name}-card${index + 1}-${engine}-${theme}-${size.width}.png`,
                        ),
                      });
                  }
                  if (!screen.cards) return;
                  expect(await measured(page)).toEqual({
                    sideways: false,
                    cut: [],
                    spilling: [],
                    outside: [],
                  });
                  const scene = screen.path.split("/").pop();
                  const calls = CALLS.filter((call) => call.scene === scene);
                  await expectSettled(() =>
                    page.locator("[data-settings-card]").count(),
                  ).toBe(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
                  const waiting = calls.filter(
                    (call) => call.state === "waiting",
                  ).length;
                  await expectSettled(() =>
                    page.locator("[data-learned-approval]").count(),
                  ).toBe(waiting);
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
              },
              60_000,
            );
  },
);
