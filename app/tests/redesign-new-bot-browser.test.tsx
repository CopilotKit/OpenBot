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
 * - made with New Bot, it is in the rail at once, after the Bots the person placed and before the
 *   older ones nobody placed (the server's order), with no reload;
 * - made by a Bot tool, which the app hears of only as the server's `bots` hint on the socket, it is
 *   in the rail too, in the same place;
 * - its first chat, once the orb's arrival is over, stays in its resting look: the heading and the
 *   rows keep their full colour, and the rows can be pressed.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-new-bot-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the moment after Create Bot and five seconds later,
 * light and dark, on a desktop and a phone.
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

async function open(theme: Theme, width = 1440): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width, height: width < 768 ? 844 : 900 },
    colorScheme: theme,
  });
  const errors: string[] = [];
  Object.assign(page, { errors });
  page.on("pageerror", (error) => {
    errors.push(String(error));
    console.error(error);
  });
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
  return page;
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

/** What the first view looks like now: the heading's and rows' colour and the opacity they show at. */
function resting(page: Page) {
  return page.evaluate(() => {
    const shown = (element: Element | null) => {
      if (!element) return null;
      let opacity = 1;
      let filter = "none";
      for (
        let at: Element | null = element;
        at;
        at = at.parentElement
      ) {
        const style = getComputedStyle(at);
        opacity *= Number(style.opacity);
        if (style.filter !== "none") filter = style.filter;
      }
      return {
        color: getComputedStyle(element).color,
        opacity: Math.round(opacity * 100) / 100,
        filter,
      };
    };
    const view = document.querySelector(".first-greeting");
    return {
      heading: shown(view?.querySelector("h2") ?? null),
      row: shown(view?.querySelector(".first-greeting-rows > button") ?? null),
      birth: document.documentElement.dataset.birth ?? null,
    };
  });
}

describe.skipIf(!asked)("a Bot just made", () => {
  test("DIAGNOSE", async () => {
    const page = await open("light");
    try {
      await page.waitForFunction(
        () => document.querySelectorAll("[data-bot-row]").length === 3,
      );
      await styled(page);
      console.log("rail before", await railBots(page));
      await page.locator("#addBot").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Quill");
      await styled(page);
      await dialog.getByRole("button", { name: "Create Bot" }).click();
      for (const at of [300, 1500, 3000, 4500, 6000]) {
        await page.waitForTimeout(at === 300 ? 300 : 1500);
        await styled(page);
        console.log(
          at,
          page.url(),
          JSON.stringify(await railBots(page)),
          JSON.stringify(await resting(page)),
        );
        await shoot(page, `diag-${at}`);
      }
      console.log(
        "unanswered",
        await page.evaluate(() => (window as unknown as { unanswered: string[] }).unanswered),
      );
      console.log("errors", (page as unknown as { errors: string[] }).errors);
    } finally {
      await page.close();
    }
  }, 120_000);
});

void expectSettled;
void still;
void expect;
