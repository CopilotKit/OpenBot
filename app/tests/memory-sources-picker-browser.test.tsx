import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Add source on a Bot's Memory page, picking what to read from a long list, in a real browser.
 *
 * Seen by Nathan on 2026-12-09: "What to read" was a plain select of every read action the Bot's
 * apps hold, hundreds of them by their vendor names ("GitHub: Actions download step logs for
 * workflow run job"), one flat list with no search that ran off the screen. "I wouldn't know what
 * to pick out of the list without reading documentation." It is now a list to search, grouped by
 * app, each source by a readable name over a line saying what it brings into memory, and the list
 * scrolls inside its popup, which stays on the screen, wide and on a phone.
 *
 * Drawn from memory-sources-picker.fixture.tsx, the server answered at the API's address.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/memory-sources-picker-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI's WebKit job runs
 * it. With OPENBOT_APP_SHOTS=<dir> each screen is saved as <prefix>-<view>-<engine>-<theme>-<width>.png,
 * the prefix OPENBOT_APP_SHOT_PREFIX or memory-sources.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = asked
  ? [...selectedEngines(process.env.OPENBOT_APP_ENGINES)]
  : [];
const shots = process.env.OPENBOT_APP_SHOTS;
const prefix = process.env.OPENBOT_APP_SHOT_PREFIX ?? "memory-sources";

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const SIZES = { 1440: 900, 390: 844 } as const;
type Width = keyof typeof SIZES;
type Theme = "light" | "dark";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "memory-sources-picker.fixture.tsx")],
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

/**
 * The classes of the screen and of what it opens, read from source: a popup's classes are drawn
 * only once it is open. The picker's own file is read where there is one.
 */
const SOURCES = [
  "components/ui/button.tsx",
  "components/ui/combobox.tsx",
  "components/ui/select.tsx",
  "components/ui/dialog.tsx",
  "components/ui/field.tsx",
  "components/ui/input.tsx",
  "components/ui/input-group.tsx",
  "components/ui/empty.tsx",
  "components/ui/item.tsx",
  "components/layout/page-parts.tsx",
  "components/layout/page-shell.tsx",
  "components/memory/sources.tsx",
  "components/memory/source-picker.tsx",
]
  .map((file) => join(APP, "src", file))
  .filter(existsSync)
  .flatMap((file) => readFileSync(file, "utf8").split(/[\s"'`{}]+/));

const browsers = new Map<string, Browser>();
let script: string;
let css: string | undefined;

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

/** The Memory page of a Bot whose apps offer `tools` ("long", "real" or "none"), drawn and styled. */
async function open(
  engine: string,
  theme: Theme,
  width: Width,
  tools: "long" | "real" | "none",
): Promise<Page> {
  let browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  // WebKit now and then takes its whole browser down with a renderer: the next case starts a new one.
  if (!browser.isConnected()) {
    const playwright = await import("playwright-core");
    const type: BrowserType = playwright[engine as "chromium" | "webkit"];
    browser = await type.launch(
      engine === "chromium" ? { channel: "chromium" } : {},
    );
    browsers.set(engine, browser);
  }
  const page = await browser.newPage({
    viewport: { width, height: SIZES[width] },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?tools=${tools}`);
  await page.getByText("Receipts in Gmail").waitFor({ timeout: 15_000 });
  if (!css) {
    const drawn = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    css = await stylesheet([...new Set([...drawn, ...SOURCES])]);
  }
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

async function shoot(page: Page, view: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `${prefix}-${view}-${name}.png`),
    animations: "disabled",
  });
}

/** Opens Add source; the field is ready once the Bot's sources are read. */
async function addSource(page: Page) {
  await page.getByRole("button", { name: "Add source" }).first().click();
  await page.getByRole("dialog").waitFor();
  const field = page.getByRole("combobox", { name: "What to read" });
  await field.waitFor();
  await page.waitForFunction(
    () =>
      !document
        .querySelector('[role="dialog"] [role="combobox"]')
        ?.hasAttribute("disabled"),
  );
  await still(page);
  return field;
}

/** Where the open list and its popup sit, against the window. */
function listBox() {
  const list = document.querySelector('[role="listbox"]') as HTMLElement | null;
  if (!list) return null;
  const popup =
    (list.closest(
      "[data-slot=combobox-content], [data-slot=select-content]",
    ) as HTMLElement | null) ?? list;
  const box = popup.getBoundingClientRect();
  return {
    top: box.top,
    bottom: box.bottom,
    left: box.left,
    right: box.right,
    width: innerWidth,
    height: innerHeight,
    scrolls: list.scrollHeight > list.clientHeight,
    // Scrolls inside the list itself, not by the page.
    listBottom: list.getBoundingClientRect().bottom,
  };
}

/** The open list's app headings and, under each, its sources' names. */
function shown() {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[role="listbox"] [role="group"]',
    ),
  ].map((group) => ({
    app:
      document.getElementById(group.getAttribute("aria-labelledby") ?? "")
        ?.textContent ?? null,
    sources: [...group.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (option) =>
        document.getElementById(option.getAttribute("aria-labelledby") ?? "")
          ?.textContent ?? null,
    ),
  }));
}

const CASES = (["light", "dark"] as const).flatMap((theme) =>
  ([1440, 390] as const).map((width) => ({ theme, width })),
);

describe.skipIf(!asked)("picking what a Bot reads into memory", () => {
  for (const engine of engines)
    for (const { theme, width } of CASES)
      test(`from 300 sources, the list is searchable, grouped by app, and scrolls inside a popup on the screen, in ${engine} ${theme} at ${width}px`, async () => {
        const page = await open(engine, theme, width, "long");
        const name = `${engine}-${theme}-${width}`;
        try {
          const field = await addSource(page);
          await shoot(page, "dialog", name);
          await field.click();
          await page.getByRole("listbox").waitFor();
          await still(page);
          await shoot(page, "list", name);

          // On the screen, the list scrolling inside it, never past the window's edge.
          const box = await page.evaluate(listBox);
          expect(box).not.toBeNull();
          if (!box) return;
          expect(box.scrolls).toBe(true);
          expect(box.top).toBeGreaterThanOrEqual(0);
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.bottom).toBeLessThanOrEqual(box.height);
          expect(box.right).toBeLessThanOrEqual(box.width);
          expect(box.listBottom).toBeLessThanOrEqual(box.height);

          // A search inside it, which the keyboard is already in.
          const search = page.getByRole("combobox", { name: "Search sources" });
          await expectSettled(() => search.isVisible()).toBe(true);
          await page.keyboard.type("linear");
          await page.waitForFunction(
            () =>
              document.querySelectorAll('[role="listbox"] [role="option"]')
                .length === 20,
          );
          const linear = await page.evaluate(shown);
          expect(linear.map((group) => group.app)).toEqual(["Linear"]);
          expect(linear[0]?.sources[0]).toBe("Records list 01");

          // Chosen by the keyboard: the field and the source's name say what it is.
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Enter");
          await page.getByRole("listbox").waitFor({ state: "detached" });
          await expectSettled(() => field.textContent()).toContain(
            "Linear: Records list 01",
          );
          await expectSettled(() =>
            page.getByLabel("Source name").inputValue(),
          ).toBe("Linear: Records list 01");
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    for (const { theme, width } of CASES)
      test(`a Bot's own sources read by name and what each brings in, and the one chosen is explained, in ${engine} ${theme} at ${width}px`, async () => {
        const page = await open(engine, theme, width, "real");
        const name = `${engine}-${theme}-${width}`;
        try {
          const field = await addSource(page);
          await field.click();
          await page.getByRole("listbox").waitFor();
          await still(page);
          await shoot(page, "real-list", name);
          expect(
            (await page.evaluate(shown)).map((group) => group.app),
          ).toEqual([
            "GitHub",
            "Gmail",
            "Google Calendar",
            "Linear",
            "Notion",
            "Slack",
          ]);
          // By what a source brings in, across apps.
          await page.keyboard.type("assigned to you");
          await page.waitForFunction(
            () =>
              document.querySelectorAll('[role="listbox"] [role="option"]')
                .length === 2,
          );
          expect(await page.evaluate(shown)).toEqual([
            { app: "GitHub", sources: ["Issues assigned to you"] },
            { app: "Linear", sources: ["Issues assigned to you"] },
          ]);
          // GitHub's, the first: named by its own name, described by what it brings in.
          const github = page
            .getByRole("option", { name: "Issues assigned to you" })
            .first();
          await expectSettled(() =>
            github.getAttribute("aria-describedby"),
          ).toBeTruthy();
          await github.click();
          await page.getByRole("listbox").waitFor({ state: "detached" });
          await page
            .getByText("Open issues assigned to you, across your repositories.")
            .waitFor();
          await still(page);
          await shoot(page, "chosen", name);
          const fits = await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          );
          expect(fits).toBe(true);
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    for (const { theme, width } of CASES)
      test(`a Bot with no app to read from is told how to give it one, in ${engine} ${theme} at ${width}px`, async () => {
        const page = await open(engine, theme, width, "none");
        try {
          await page
            .getByRole("button", { name: "Add source" })
            .first()
            .click();
          await page.getByRole("dialog").waitFor();
          const apps = page.getByRole("button", { name: "Open Connectors" });
          await apps.waitFor();
          await expectSettled(() => apps.getAttribute("href")).toBe(
            "/bots/expenses/apps",
          );
          await expectSettled(() =>
            page.getByRole("combobox", { name: "What to read" }).count(),
          ).toBe(0);
          await still(page);
          await shoot(page, "empty", `${engine}-${theme}-${width}`);
        } finally {
          await page.close();
        }
      }, 60_000);
});
