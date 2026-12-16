import { afterAll, describe, expect } from "bun:test";
import { BOT_TEMPLATES } from "@openbot/shared/bot-templates";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The New Bot sheet's headings stay where they are while what is under them scrolls.
 *
 * The sheet's title ("New Bot") and each step's own heading ("Connect a custom agent", "Where can it
 * be reached?") sit above the part that scrolls, as every leading dialog does, and only the step's
 * content moves: the list of agent frameworks, the address, the first step's fields. FOUND IN
 * DOGFOODING (15 Dec 2026): the whole sheet scrolled as one, so scrolling the list of frameworks took
 * both titles off the top and left a person in a list with no heading.
 *
 * Measured as a person sees it, in a real browser, light and dark, on a laptop and on a phone: every
 * heading in the sheet keeps its place after the step is scrolled to its end, nothing covers it, and
 * the list did scroll under it.
 *
 * Every way through the sheet is walked, since every way to add a Bot or connect an agent ends in it
 * (the Bots page, Templates, a template's Use template, a new conversation, the sidebar, the old
 * `/agents?new`): a blank Bot; one filled in from a template, to the view that says it's ready; a
 * deployment where no Bot can run here, whose first step leads straight to the frameworks; and the
 * address, for an AG-UI agent, for one the server couldn't reach, and for Mastra. ASKED IN
 * DOGFOODING (15 Dec 2026), after the fix: "is this also the case for the new agent page?"
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/new-bot-pinned-header-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each state is saved as <state>-<engine>-<theme>-<width>.png.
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
const THEMES = ["light", "dark"] as const;
/** A laptop and a phone, each short enough that the list of frameworks scrolls. */
const WINDOWS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    // The New Bot sheet, as the long-instructions test draws it, opened with ?screen=new-bot.
    entrypoints: [
      join(import.meta.dir, "bot-long-instructions-layout.fixture.tsx"),
    ],
    target: "browser",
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

/** Style what is on the page now, as the app's build would have, and wait until it is still. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  /** More of the fixture's address: `&template=<id>`, `&builtin=0`. */
  more = "",
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?screen=new-bot${more}`, {
    waitUntil: "domcontentloaded",
  });
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

/**
 * Where each heading in the sheet is, and whether the whole of it can be seen: inside the window,
 * inside every box around it that clips what overflows it, and on top at its middle, so nothing that
 * scrolled is painted over it.
 */
function headings(
  page: Page,
  within: Locator = page.getByRole("dialog"),
): Promise<{ top: number; seen: boolean }[]> {
  return within.getByRole("heading").evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      let seen =
        box.width > 0 &&
        box.height > 0 &&
        box.top >= 0 &&
        box.left >= 0 &&
        box.bottom <= innerHeight &&
        box.right <= innerWidth;
      for (
        let parent = element.parentElement;
        seen && parent;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        if (style.overflowY === "visible" && style.overflowX === "visible")
          continue;
        const clip = parent.getBoundingClientRect();
        seen =
          box.top >= clip.top - 0.5 &&
          box.bottom <= clip.bottom + 0.5 &&
          box.left >= clip.left - 0.5 &&
          box.right <= clip.right + 0.5;
      }
      if (seen) {
        const top = document.elementFromPoint(
          box.left + Math.min(8, box.width / 2),
          box.top + box.height / 2,
        );
        seen = !!top && element.contains(top);
      }
      return { top: Math.round(box.top), seen };
    }),
  );
}

/** Scroll whatever scrolls in the sheet to its end, as a person does down a long list. */
async function scrollToEnd(page: Page): Promise<number> {
  const moved = await page.getByRole("dialog").evaluate((dialog) => {
    let most = 0;
    for (const element of [dialog, ...dialog.querySelectorAll("*")]) {
      if (
        element instanceof HTMLElement &&
        ["auto", "scroll"].includes(getComputedStyle(element).overflowY) &&
        element.scrollHeight > element.clientHeight
      ) {
        element.scrollTop = element.scrollHeight;
        most = Math.max(most, element.scrollTop);
      }
    }
    return most;
  });
  await still(page);
  return moved;
}

/** Every heading in the sheet is where it was before the scroll, and can be seen whole. */
async function expectPinned(page: Page, before: { top: number }[]) {
  const after = await headings(page);
  expect(after.length).toBe(before.length);
  expect(after.length).toBeGreaterThan(0);
  for (const [index, heading] of after.entries()) {
    expect(heading.seen).toBe(true);
    expect(Math.abs(heading.top - (before[index]?.top ?? -1))).toBeLessThan(1);
  }
}

describe.skipIf(!asked)(
  "New Bot keeps its headings in place while its steps scroll",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS) {
          const at = `${engine}-${theme}-${window.width}`;

          test(`the title and each step's heading stay put, and only the step scrolls, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window);
            const name = page.getByLabel("Name", { exact: true });
            await name.waitFor();
            await name.fill("Expense Review");
            await styled(page);

            // The first step: its fields scroll under the title.
            const first = await headings(page);
            expect(first.every((heading) => heading.seen)).toBe(true);
            await scrollToEnd(page);
            await shoot(page, `first-scrolled-${at}.png`);
            await expectPinned(page, first);

            // The frameworks: a long list under two headings, the sheet's and the step's.
            const card = page.getByRole("button", {
              name: /^Bring your own agent/,
            });
            await card.scrollIntoViewIfNeeded();
            await card.click();
            await page.getByRole("button", { name: /^LangChain/ }).waitFor();
            await styled(page);
            await shoot(page, `frameworks-top-${at}.png`);
            const listed = await headings(page);
            expect(listed.length).toBe(2);
            expect(listed.every((heading) => heading.seen)).toBe(true);
            const firstOption = await firstListed(page);
            const scrolled = await scrollToEnd(page);
            await shoot(page, `frameworks-scrolled-${at}.png`);
            // The list did scroll, under headings that didn't move.
            expect(scrolled).toBeGreaterThan(0);
            expect(await firstListedTop(page, firstOption)).toBeLessThan(
              firstOption.top,
            );
            await expectPinned(page, listed);

            // The address: its fields scroll under the headings too.
            await page.getByRole("button", { name: /^LangChain/ }).click();
            await page.getByLabel("Agent address").waitFor();
            await stepStaysPinned(page, `address-scrolled-${at}.png`, 2);

            // An address that can't be reached: the server's reason under it, the headings in place.
            await page
              .getByLabel("Agent address")
              .fill("https://agent.example.com/ag-ui");
            await page
              .getByRole("dialog")
              .locator("button[type=submit]")
              .click();
            await page
              .getByRole("dialog")
              .locator("input[aria-invalid=true]")
              .waitFor();
            await stepStaysPinned(page, `address-unreachable-${at}.png`, 2);

            // Back to the list, and on to Mastra's address, which asks for its server instead.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Mastra/ }).click();
            await page.getByLabel("Agent address").waitFor();
            await stepStaysPinned(page, `address-mastra-${at}.png`, 2);
            await page.close();
          }, 90_000);

          test(`a New Bot from a template keeps its title while its long instructions scroll, then says it's ready, in ${engine}, ${theme}, ${window.width}px`, async () => {
            // Use template on a template's details opens the sheet filled in from it.
            const page = await open(
              engine,
              theme,
              window,
              `&template=${LONGEST_TEMPLATE.id}`,
            );
            await page.getByLabel("Name", { exact: true }).waitFor();
            await stepStaysPinned(
              page,
              `template-first-scrolled-${at}.png`,
              undefined,
              true,
            );

            // Create: the sheet says the Bot is ready, its heading whole and on top.
            await page
              .getByRole("dialog")
              .locator("button[type=submit]")
              .click();
            const ready = page.getByRole("dialog").getByRole("status");
            await ready.getByRole("heading").waitFor();
            await styled(page);
            await shoot(page, `created-${at}.png`);
            const said = await headings(page, ready);
            expect(said.length).toBe(1);
            expect(said.every((heading) => heading.seen)).toBe(true);
            await page.close();
          }, 90_000);

          test(`where no Bot can run here, the first step leads straight to the frameworks under pinned headings, in ${engine}, ${theme}, ${window.width}px`, async () => {
            // An admin hasn't enabled Bots that run here, so every new Bot is a custom agent.
            const page = await open(engine, theme, window, "&builtin=0");
            const name = page.getByLabel("Name", { exact: true });
            await name.waitFor();
            await name.fill("Expense Review");
            await stepStaysPinned(page, `custom-only-first-scrolled-${at}.png`);

            await page
              .getByRole("dialog")
              .locator("button[type=submit]")
              .click();
            await page.getByRole("button", { name: /^LangChain/ }).waitFor();
            await stepStaysPinned(
              page,
              `custom-only-frameworks-scrolled-${at}.png`,
              2,
              true,
            );
            await page.close();
          }, 90_000);
        }
  },
);

/** The template with the longest instructions: its first step scrolls furthest under the title. */
const LONGEST_TEMPLATE = [...BOT_TEMPLATES].sort(
  (a, b) => b.instructions.length - a.instructions.length,
)[0] as (typeof BOT_TEMPLATES)[number];

/**
 * The step on screen keeps every heading in place, whole and on top, once it is scrolled to its end:
 * `count` headings when given, and with `scrolls` the step must really have scrolled.
 */
async function stepStaysPinned(
  page: Page,
  file: string,
  count?: number,
  scrolls = false,
) {
  await styled(page);
  const before = await headings(page);
  if (count !== undefined) expect(before.length).toBe(count);
  expect(before.every((heading) => heading.seen)).toBe(true);
  const moved = await scrollToEnd(page);
  await shoot(page, file);
  if (scrolls) expect(moved).toBeGreaterThan(0);
  await expectPinned(page, before);
}

/** The first framework in the list, by its place among the sheet's buttons, and where it is. */
async function firstListed(
  page: Page,
): Promise<{ index: number; top: number }> {
  const buttons: Locator = page.getByRole("dialog").getByRole("button");
  const tops = await buttons.evaluateAll((elements) =>
    elements.map((element) => ({
      top: element.getBoundingClientRect().top,
      inFooter: !!element.closest("[data-slot=sheet-footer]"),
    })),
  );
  const index = tops.findIndex((button) => !button.inFooter);
  return { index, top: tops[index]?.top ?? 0 };
}

async function firstListedTop(
  page: Page,
  first: { index: number },
): Promise<number> {
  return page
    .getByRole("dialog")
    .getByRole("button")
    .nth(first.index)
    .evaluate((element) => element.getBoundingClientRect().top);
}
