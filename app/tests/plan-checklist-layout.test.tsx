import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's plan in a finished turn, in a real browser: open while the Bot waits on the person's reply,
 * all done once it has given its final answer.
 *
 * The parity runs against ChatGPT (11 Dec 2026) found the last tick of a plan sent on its own, just
 * before the answer, cost a model call each time; the app now draws a job over on the Bot's final
 * answer as done (plan-turns.ts, `tickedOnAnswer`). A turn that ends asking the person in plain words
 * is not over, and keeps its open steps open. Both are drawn here through the transcript the app
 * draws, in the app's stylesheet, light and dark, at a laptop's width and a phone's: the checklist's
 * count and each step's state, and nothing scrolling sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/plan-checklist-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as plan-<state>-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "plan-checklist-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Window = { width: number; height: number };
type State = "asking" | "answered" | "cancelled";

/** The app's stylesheet for every class now on the page, and its fonts. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
}

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  state: State,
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
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/plan.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/plan.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?state=${state}`);
  await page
    .getByRole("region", { name: "Conversation" })
    .waitFor({ timeout: 15_000 });
  await style(page);
  // A finished turn's work, plan and all, is folded into one line: opened, to look at the plan.
  const plan = page.locator('[data-slot="plan"]').first();
  if (!(await plan.isVisible())) {
    await page.locator('[data-slot="worked-for"] summary').first().click();
    await plan.waitFor({ state: "visible", timeout: 15_000 });
    await style(page);
  }
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/** Each step's state, as the checklist says it to a screen reader. */
function stepStates(page: Page) {
  return page.$$eval('[data-slot="plan"] li', (items) =>
    items.map((item) => item.querySelector(".sr-only")?.textContent ?? ""),
  );
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const EXPECTED: Record<State, { count: string; states: string[] }> = {
  asking: {
    count: "1 of 4 done",
    states: [", done", ", in progress", ", not started", ", not started"],
  },
  answered: {
    count: "4 of 4 done",
    states: [", done", ", done", ", done", ", done"],
  },
  // A step the Bot didn't do stays not done once it has answered; the open ones show done.
  cancelled: {
    count: "3 of 4 done",
    states: [", done", ", done", ", done", ", not done"],
  },
};

describe.skipIf(!asked)("a Bot's plan in a finished turn", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS)
        for (const state of ["asking", "answered", "cancelled"] as const) {
          const name = `${state}-${engine}-${theme}-${window.width}`;
          const drawn = {
            asking: "open while the Bot waits on the person",
            answered: "done after the final answer",
            cancelled:
              "done after the final answer, but for a step it didn't do",
          }[state];
          test(`is drawn ${drawn}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, state);
            try {
              await shoot(page, `plan-${name}`);
              const plans = page.locator('[data-slot="plan"]');
              await expectSettled(() => plans.count()).toBe(1);
              await expectSettled(() => plans.first().textContent()).toContain(
                EXPECTED[state].count,
              );
              await expectSettled(() => stepStates(page)).toEqual(
                EXPECTED[state].states,
              );
              await expectSettled(() =>
                page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});
