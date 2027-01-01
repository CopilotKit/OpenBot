import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot just made, in the whole app against a stand-in server (redesign-new-bot.fixture.tsx) that
 * offers the new design and keeps the person's own order, in a real Chromium:
 *
 * - made with New Bot, it is in the rail at once, after the Bots the person placed and ahead of the
 *   older ones nobody placed (the server's order), with no reload;
 * - made by a Bot tool, which the app hears of only as the server's `bots` hint on the socket, it is
 *   in the rail too, in the same place;
 * - its first chat arrives without the page standing still on New Bot (a view transition the browser
 *   gave up on, with a TimeoutError), and five seconds on, where it used to turn grey, the heading and
 *   the rows keep their resting colour at full opacity, and the rows can be pressed.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-new-bot-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the moment the first chat is drawn and five seconds
 * later, light and dark, on a desktop and a phone.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "redesign-new-bot.fixture.tsx")],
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
let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

type Theme = "light" | "dark";
type Opened = { page: Page; errors: string[] };

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

async function open(theme: Theme): Promise<Opened> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({ viewport: DESKTOP, colorScheme: theme });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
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
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  // The person's three Bots, in their own order.
  await page.waitForFunction(
    () => document.querySelectorAll("[data-bot-row]").length === 3,
  );
  await styled(page);
  return { page, errors };
}

/** Style the page for every class drawn so far. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

const railBots = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-bot-row]")].map(
      (row) => row.dataset.botRow,
    ),
  );

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/**
 * How the first view's heading and first row show now: their colour beside the colour they rest in
 * (`--foreground`, the design's ink), and the opacity and filter every box around them adds up to.
 */
function looks(page: Page) {
  return page.evaluate(() => {
    const view = document.querySelector(".first-greeting");
    const ink = document.createElement("span");
    ink.style.color = "var(--foreground)";
    view?.append(ink);
    const resting = getComputedStyle(ink).color;
    ink.remove();
    const shown = (element: Element | null | undefined) => {
      if (!element) return null;
      let opacity = 1;
      const filters: string[] = [];
      for (let at: Element | null = element; at; at = at.parentElement) {
        const style = getComputedStyle(at);
        opacity *= Number(style.opacity);
        if (style.filter !== "none") filters.push(style.filter);
      }
      return {
        inResting: getComputedStyle(element).color === resting,
        opacity: Math.round(opacity * 100) / 100,
        filters,
      };
    };
    return {
      heading: shown(view?.querySelector("h2")),
      row: shown(view?.querySelector(".first-greeting-rows > button > span")),
      birth: document.documentElement.dataset.birth ?? null,
    };
  });
}

const AT_REST = { inResting: true, opacity: 1, filters: [] };

/**
 * Five seconds past the first chat being drawn: where it used to turn grey, a second after Chrome
 * gave up on the orb's flight (its limit is four). The time itself is what is tested.
 */
const fiveSecondsOn = (page: Page) => page.waitForTimeout(5_000);

/** New Bot from the rail: name it Quill and make it. */
async function makeQuill(page: Page, phone = false) {
  await page.locator("#addBot").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Quill");
  if (phone) await page.setViewportSize(PHONE);
  await styled(page);
  await dialog.getByRole("button", { name: "Create Bot" }).click();
  await page.locator(".first-greeting").waitFor();
  await styled(page);
}

describe.skipIf(!asked)("a Bot just made", () => {
  test("made with New Bot, it is in the rail at once and its first chat keeps its resting look", async () => {
    const { page, errors } = await open("light");
    try {
      await makeQuill(page);
      // After the Bots the person placed, ahead of the older one nobody placed: no reload.
      await expectSettled(() => railBots(page)).toEqual([
        "atlas",
        "juniper",
        "quill",
        "ledger",
      ]);
      await page.waitForURL(`${ORIGIN}/channel/main-quill`);
      await still(page);
      await shoot(page, "made-desktop-light");
      await fiveSecondsOn(page);
      await shoot(page, "made-5s-desktop-light");
      await expectSettled(() => looks(page)).toEqual({
        heading: AT_REST,
        row: AT_REST,
        birth: null,
      });
      // The rows are there to be pressed.
      const rows = page.locator(".first-greeting-rows > button");
      await expectSettled(() => rows.count()).toBeGreaterThan(0);
      await expectSettled(() =>
        page.locator(".first-greeting-rows > button:disabled").count(),
      ).toBe(0);
      // Nothing went wrong on the way: no transition the browser had to give up on.
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("made by a Bot tool, it is in the rail in the same place, with no reload", async () => {
    const { page, errors } = await open("light");
    try {
      // The server makes it and says `bots` on the person's socket; nothing else tells the app.
      await page.evaluate(() =>
        (window as unknown as { toolMakes(name: string): string }).toolMakes(
          "Harbor",
        ),
      );
      await expectSettled(() => railBots(page)).toEqual([
        "atlas",
        "juniper",
        "harbor",
        "ledger",
      ]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);

  if (shots)
    for (const [theme, phone] of [
      ["dark", false],
      ["light", true],
      ["dark", true],
    ] as const)
      test(`shots: made, and five seconds on, ${theme}${phone ? " on a phone" : ""}`, async () => {
        const { page } = await open(theme);
        const name = `${phone ? "phone" : "desktop"}-${theme}`;
        try {
          await makeQuill(page, phone);
          await still(page);
          await shoot(page, `made-${name}`);
          await fiveSecondsOn(page);
          await shoot(page, `made-5s-${name}`);
          await expectSettled(() => looks(page)).toEqual({
            heading: AT_REST,
            row: AT_REST,
            birth: null,
          });
        } finally {
          await page.close();
        }
      }, 120_000);
});
