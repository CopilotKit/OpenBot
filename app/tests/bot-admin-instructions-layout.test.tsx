import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { getGetModelCatalogueResponseMock } from "@/lib/api/generated/models/models.msw";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { CALLS, waitingRequests } from "./bot-admin-instructions-cards.calls";
import {
  DEAL_DESK,
  FOLDER,
  MODELS,
  skillFile,
} from "./bot-admin-instructions-layout.api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Bot Admin's Instructions & skills tab, its Allowed models, and the cards of their tools
 * (`edit_bot_determined_file`, `set_bot_models`) hold their layout, in light and dark, wide and at a
 * phone's width, in Chromium and WebKit.
 *
 * Drawn in a real browser in the app's real frame (bot-admin-instructions-layout.fixture.tsx): the
 * tab with INSTRUCTIONS.md, a SKILL.md, a two-page PDF and a script, a shared skill being edited and
 * a new skill being written; the Model section with Allowed models open; and the cards waiting,
 * done, read and refused.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-instructions-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <screen>-<engine>-<theme>-<width>.png.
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
const BOT = `${ORGANIZATION}/bots/${DEAL_DESK.id}`;

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana@northwind.example",
};

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return { ...deploymentBody(), botAdmin: true };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === BOT) return { bot: DEAL_DESK };
  if (path === `${BOT}/determined`) return FOLDER;
  if (path === `${BOT}/models`) return MODELS;
  if (path === `${ORGANIZATION}/model-catalogue`)
    return getGetModelCatalogueResponseMock();
  return undefined;
}

async function bundle(entry: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [entry],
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
let worker: string;

beforeAll(async () => {
  if (!asked) return;
  [script, worker] = await Promise.all([
    bundle(join(import.meta.dir, "bot-admin-instructions-layout.fixture.tsx")),
    // PDF.js's worker, where the page's `new URL("./pdf-worker.ts", import.meta.url)` points.
    bundle(join(APP, "src", "components", "channels", "pdf-worker.ts")),
  ]);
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

const FILE = (path: string) =>
  `/bots/${DEAL_DESK.id}/instructions?file=${encodeURIComponent(path)}`;
const tree = (page: Page) =>
  page.getByRole("navigation", { name: "Instructions and skills" });
const article = (page: Page, shape: string) =>
  page.locator(`article[data-determined-file="${shape}"]`);

type Screen = {
  name: string;
  path: string;
  /** Waits for the screen, and does what it shows (opens a dialog, starts an edit). */
  ready: (page: Page) => Promise<unknown>;
  cards?: boolean;
};

const SCREENS: Screen[] = [
  {
    name: "tab-instructions",
    path: FILE("determined/INSTRUCTIONS.md"),
    ready: (page) =>
      article(page, "instructions").locator("h1, h2, ul").first().waitFor(),
  },
  {
    name: "tab-instructions-editing",
    path: FILE("determined/INSTRUCTIONS.md"),
    ready: async (page) => {
      const file = article(page, "instructions");
      await file.getByRole("button", { name: "Edit" }).click();
      await file.getByRole("textbox").waitFor();
    },
  },
  {
    name: "tab-skill-md",
    path: FILE("determined/skills/contracts-redline-review/SKILL.md"),
    ready: (page) =>
      article(page, "text").getByRole("button", { name: "Edit" }).waitFor(),
  },
  {
    name: "tab-shared-skill-editing",
    path: FILE("determined/skills/contracts-redline-review/SKILL.md"),
    ready: async (page) => {
      const file = article(page, "text");
      await file.getByRole("button", { name: "Edit" }).click();
      await file.locator("[data-copy-notice]").waitFor();
    },
  },
  {
    name: "tab-pdf",
    path: FILE("determined/skills/contracts-redline-review/msa-2026.pdf"),
    ready: (page) =>
      article(page, "pdf")
        .locator("canvas, img")
        .first()
        .waitFor({ timeout: 20_000 }),
  },
  {
    name: "tab-script",
    path: FILE(
      "determined/skills/contracts-redline-review/scripts/indemnity.ts",
    ),
    ready: (page) =>
      article(page, "text").getByRole("button", { name: "Edit" }).waitFor(),
  },
  {
    name: "tab-new-skill",
    path: FILE("determined/INSTRUCTIONS.md"),
    ready: async (page) => {
      await tree(page)
        .getByRole("button", { name: /New skill/ })
        .click();
      await page.getByRole("form", { name: "New skill" }).waitFor();
    },
  },
  {
    name: "allowed-models",
    path: "/screens/models",
    ready: async (page) => {
      await page
        .locator("[data-slot=item]")
        .filter({ hasText: "Allowed models" })
        .click();
      await page
        .locator("[data-bot-allowed-models] [data-model]")
        .first()
        .waitFor();
    },
  },
  {
    name: "cards-files",
    path: "/conversation/files",
    cards: true,
    ready: (page) =>
      page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor(),
  },
  {
    name: "cards-models",
    path: "/conversation/models",
    cards: true,
    ready: (page) =>
      page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor(),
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
    if (path.endsWith("/pdf-worker.ts"))
      return route.fulfill({ contentType: "text/javascript", body: worker });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const file = /\/determined\/skills\/([^/]+)\/file$/.exec(path);
      if (file) {
        const body = skillFile(
          decodeURIComponent(file[1] ?? ""),
          url.searchParams.get("path") ?? "",
        );
        return body === undefined
          ? route.fulfill({ status: 404, json: { detail: "Not found." } })
          : route.fulfill({
              contentType: "application/octet-stream",
              body: Buffer.from(body),
            });
      }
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
  // The stylesheet first, so a press in `ready` lands where a person would press.
  await page.waitForLoadState("domcontentloaded");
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

/** What a person would see wrong: sideways scroll, a control cut off, a card's contents spilling. */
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
    const cut = [
      ...document.querySelectorAll(
        "main button, main a, main input, main textarea",
      ),
    ]
      .filter(shown)
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const spilling: string[] = [];
    for (const box of document.querySelectorAll(
      "[data-settings-card], [data-slot=decision-card], article[data-determined-file], [data-bot-allowed-models]",
    )) {
      const outer = box.getBoundingClientRect();
      for (const child of box.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (
          child.matches(
            "input[aria-hidden=true], input[type=checkbox], input[type=radio]",
          )
        )
          continue;
        // Inside something that scrolls sideways or clips (a code block's long lines): seen by scrolling it.
        let clipped = false;
        for (
          let up = child.parentElement;
          up && up !== box;
          up = up.parentElement
        )
          if (getComputedStyle(up).overflowX !== "visible") clipped = true;
        if (clipped) continue;
        if (rect.right > outer.right + 0.5 || rect.left < outer.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) || child.tagName,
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
  });
}

describe.skipIf(!asked)(
  "Bot Admin's Instructions & skills, Allowed models and their cards",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${screen.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
              const window = screen.cards ? { ...size, height: 4200 } : size;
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
                  // The open file or the dialog whole, which a phone's window cuts off.
                  const part = page
                    .locator("article[data-determined-file], [role=dialog]")
                    .first();
                  if (!screen.cards && (await part.count()) > 0)
                    await part.screenshot({
                      path: join(
                        shots,
                        `${screen.name}-${engine}-${theme}-${size.width}-part.png`,
                      ),
                    });
                }
                expect(await measured(page)).toEqual({
                  sideways: false,
                  cut: [],
                  spilling: [],
                });
                if (screen.cards) {
                  const scene = screen.path.split("/").pop() ?? "";
                  const calls = CALLS.filter((call) => call.scene === scene);
                  // Every call that ran or was refused is a card; every waiting one an approval.
                  await expectSettled(() =>
                    page.locator("[data-settings-card]").count(),
                  ).toBeGreaterThanOrEqual(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
                }
              } finally {
                await page.close();
              }
            }, 60_000);
  },
);
