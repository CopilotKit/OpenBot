import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Who is in a shared conversation, in the new design, in a real browser, in light and dark, wide and
 * on a phone: the People panel, its Remove, Leave, Make owner and Add someone dialogs, and the
 * "N people · M Bots" line. Drawn from shared-people-panel-layout.fixture.tsx, styled by the app's
 * stylesheet, and held to the design's measures: a person's face is 25px round, a row at least 50px,
 * the form dialog 430px wide on a wide screen and a sheet at the bottom edge on a phone, and every
 * control 44px under a phone's finger. Nothing scrolls sideways and no words are cut off.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/shared-people-panel-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as people-<screen>-<engine>-<theme>-<width>.png.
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
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const PHONE = 820;

/** What is pressed to open each screen; the panel itself needs nothing. */
const SCREENS = {
  panel: null,
  remove: "Remove Samantha Ortiz-Villanueva",
  leave: "Leave this conversation",
  owner: { name: "Make owner", row: "Marcus Lee" },
  // After the hand-over: the confirmation pressed, Marcus marked the owner.
  handed: { name: "Make owner", row: "Marcus Lee" },
  add: "Add someone",
  // Opened from elsewhere: a one-Bot chat's Start a group, a row's Leave and Delete for everyone.
  start: "Start a group",
  rowLeave: "Leave conversation",
  deleteAll: "Delete for everyone",
} as const;
type Screen = keyof typeof SCREENS;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "shared-people-panel-layout.fixture.tsx"),
    ],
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  screen: Screen,
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? await engine.launch({ channel: "chromium" })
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
      body: `<!doctype html><html lang="en" data-redesign class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.getByRole("list", { name: "People" }).waitFor();
  const press = SCREENS[screen];
  if (press) {
    await (typeof press === "string"
      ? page.getByRole("button", { name: press })
      : // Every Make owner is named the same: the one on Marcus's row.
        page
          .getByRole("listitem")
          .filter({ hasText: press.row })
          .getByRole("button", { name: press.name, exact: true })
    ).click();
    await page.getByRole("dialog").waitFor();
    // The picker's people arrive after it opens: the stylesheet is built for what is on the page.
    if (screen === "add" || screen === "start")
      await page
        .getByRole("checkbox", { name: "Dana Whitfield" })
        .waitFor({ state: "attached" });
    // Delete for everyone names who loses it once it has read them.
    if (screen === "deleteAll")
      await page
        .getByRole("dialog")
        .getByText(/lose it too/)
        .waitFor();
  }
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // One is ticked, to show the picked fill and Add turned on.
  if (screen === "add" || screen === "start")
    await page.getByRole("checkbox", { name: "Dana Whitfield" }).click();
  // And a Bot, for Start group's two groups both picked.
  if (screen === "start")
    await page.getByRole("checkbox", { name: "Quill" }).click();
  // The hand-over confirmed: the dialog gone, Marcus marked the owner.
  if (screen === "handed") {
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Make owner", exact: true })
      .click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page
      .getByRole("listitem")
      .filter({ hasText: "Marcus Lee" })
      .getByText("Owner", { exact: true })
      .waitFor();
  }
  await still(page);
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

/** What the page shows, measured: the boxes the design sets, and anything cut off or sideways. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const cut = (root: Element | null) =>
      [...(root?.querySelectorAll("*") ?? [])]
        .filter(
          (element) =>
            !element.classList.contains("sr-only") &&
            element.scrollWidth > element.clientWidth + 1 &&
            getComputedStyle(element).overflowX !== "visible",
        )
        .map(
          (element) =>
            `${element.tagName} ${element.scrollWidth}/${element.clientWidth}`,
        );
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          }
        : null;
    };
    const face = document.querySelector('[data-slot="person-face"]');
    const rows = [...document.querySelectorAll("[data-person-id]")];
    const dialog = document.querySelector('[role="dialog"]');
    const panel = document.querySelector('[data-slot="shared-people"]');
    // A picker's tickbox sits in a row that ticks it whole, so its own size is not the target.
    const smallest = (root: Element | null, which = "button") =>
      Math.min(
        ...[...(root?.querySelectorAll(which) ?? [])]
          .filter((button) => getComputedStyle(button).display !== "none")
          .map((button) => {
            const rect = button.getBoundingClientRect();
            return Math.min(rect.width, rect.height);
          }),
      );
    return {
      face: face
        ? {
            ...box(face),
            radius: getComputedStyle(face).borderRadius,
          }
        : null,
      rowHeights: rows.map((row) => row.getBoundingClientRect().height),
      dialog: box(dialog),
      panelCut: cut(panel),
      dialogCut: cut(dialog),
      smallestPanelButton: smallest(panel),
      smallestDialogButton: dialog
        ? smallest(dialog, '[data-slot="dialog-footer"] button')
        : null,
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      window: { width: innerWidth, height: innerHeight },
    };
  });
}

describe.skipIf(!asked)(
  "who is in a shared conversation, in the new design",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          for (const screen of Object.keys(SCREENS) as Screen[]) {
            test(`${screen} in ${engine}, ${theme}, ${window.width}px`, async () => {
              const page = await open(engine, theme, window, screen);
              const seen = await measure(page);
              await shoot(
                page,
                `people-${screen}-${engine}-${theme}-${window.width}.png`,
              );
              const phone = window.width <= PHONE;
              expect(seen.sideways).toBe(false);
              expect(seen.face).toMatchObject({ width: 25, height: 25 });
              // Round: a corner at least half its side (Tailwind's rounded-full is an infinite one).
              expect(
                Number.parseFloat(seen.face?.radius ?? "0"),
              ).toBeGreaterThanOrEqual(12.5);
              for (const height of seen.rowHeights)
                expect(height).toBeGreaterThanOrEqual(50);
              expect(seen.panelCut).toEqual([]);
              if (phone)
                expect(seen.smallestPanelButton).toBeGreaterThanOrEqual(44);
              if (screen === "handed")
                await expectSettled(() =>
                  page
                    .locator('[data-person-id="marcus"]')
                    .getAttribute("data-owner"),
                ).toBe("");
              if (screen !== "panel" && screen !== "handed") {
                const dialog = seen.dialog;
                if (!dialog) throw new Error("no dialog");
                expect(seen.dialogCut).toEqual([]);
                expect(dialog.left).toBeGreaterThanOrEqual(0);
                expect(dialog.right).toBeLessThanOrEqual(seen.window.width);
                expect(dialog.top).toBeGreaterThanOrEqual(0);
                if (phone) {
                  // A sheet from the bottom edge, the window's width.
                  expect(dialog.width).toBe(seen.window.width);
                  expect(Math.round(dialog.bottom)).toBe(seen.window.height);
                  expect(seen.smallestDialogButton).toBeGreaterThanOrEqual(44);
                } else {
                  expect(dialog.width).toBe(430);
                  expect(dialog.bottom).toBeLessThanOrEqual(seen.window.height);
                }
              }
              await page.close();
            }, 60_000);
          }
  },
);
