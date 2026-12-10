import {
  CHIEF_OF_STAFF_SCHEDULES,
  scheduleChoiceLabel,
} from "@openbot/shared/chief-of-staff-schedule";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The Chief of Staff's screens and the card `suggest_next_step` draws, laid out in a real browser:
 * the card beside the Needs you row it matches, in a conversation column at its narrowest (340px)
 * and wider (640px), and the screens (setup and the page with their Schedule section, setup while an
 * admin has Proactivity off, its instructions, the Notifications row before and after setup, and a
 * covered Bot's proactive check, which looks on the Chief of Staff's schedule, beside the same check
 * while its Bot reaches the person directly, and New routine's Only tell you for each of those
 * Bots) on a phone (390px) and a desktop window (1440px).
 * Nothing runs past its column, its card or the window, and each screen's control for how often is
 * there by its role and name: the Select, or the Change link in its place.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/chief-of-staff-layout.test.tsx
 *
 * Chromium alone unless OPENBOT_APP_ENGINES names WebKit too, as CI's WebKit job has it. With
 * OPENBOT_APP_SHOTS=<dir> it also saves every screen, light and dark, at each width, as
 * <engine>-<theme>-<width>-<screen>.png (the column as <engine>-<theme>-<width>-column.png), and the
 * page with its schedule picker open as `page-picker`.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
// CI's cross-browser list runs this file once per engine (browser-engines.ts).
// Not asked, the tests are still listed, as skipped.
const engines = asked
  ? [...selectedEngines(process.env.OPENBOT_APP_ENGINES)]
  : ["chromium"];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const COLUMN_WIDTHS = [340, 640] as const;
/** A phone and a desktop window. */
const PAGE_WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;

type Screen = {
  /** What says the screen has loaded. */
  ready: string;
  /** What must be on it, by role and name, at every width. */
  check: (page: Page) => Promise<void>;
};

const visible = async (page: Page, role: "combobox" | "button", name: string) =>
  expect(await page.getByRole(role, { name, exact: true }).isVisible()).toBe(
    true,
  );
const absent = async (page: Page, role: "combobox" | "button", name: string) =>
  expect(await page.getByRole(role, { name, exact: true }).count()).toBe(0);

const SCREENS: Record<string, Screen> = {
  setup: {
    ready: "New Bots you start using join switched on.",
    check: async (page) => {
      await visible(page, "combobox", "How often it looks");
      expect(
        await page
          .getByRole("combobox", { name: "How often it looks" })
          .textContent(),
      ).toBe("Every 4 hours");
    },
  },
  "setup-off": {
    ready: "Your admin turned off proactivity for you.",
    check: async (page) => {
      await visible(page, "combobox", "How often it looks");
      expect(
        await page
          .getByRole("combobox", { name: "How often it looks" })
          .isDisabled(),
      ).toBe(true);
    },
  },
  page: {
    ready: "What it closed",
    check: async (page) => {
      await visible(page, "combobox", "How often it looks");
      expect(await page.getByText("Next look", { exact: true }).count()).toBe(
        1,
      );
      // Pause, its Bot, and a switch for each app it reads, each there by name.
      await visible(page, "combobox", "Which Bot is your Chief of Staff");
      for (const name of [
        "Pause your Chief of Staff",
        "Read Gmail",
        "Read Google Drive",
        "Read Notion",
        "Read Slack",
      ])
        expect(
          await page.getByRole("switch", { name, exact: true }).isVisible(),
        ).toBe(true);
      /*
       * Each new row is one of the list's rows: its words start where How often it looks does. Pause
       * and the Bot chooser once took a data-slot of their own and sat indented under the others.
       */
      const left = (text: string) =>
        page.evaluate((said) => {
          const title = [
            ...document.querySelectorAll<HTMLElement>(
              '[data-slot="item-title"]',
            ),
          ].find((element) => element.textContent?.trim() === said);
          return title ? Math.round(title.getBoundingClientRect().left) : null;
        }, text);
      const edge = await left("How often it looks");
      expect(edge).not.toBeNull();
      for (const title of ["Pause", "Which Bot is your Chief of Staff"])
        expect(await left(title)).toBe(edge);
    },
  },
  instructions: {
    ready: "History",
    check: async () => {},
  },
  notifications: {
    ready: "Set up a Chief of Staff",
    check: async () => {},
  },
  "notifications-set-up": {
    ready: "Covers 3 Bots. Looks every hour.",
    check: async (page) => {
      const row = page.locator("[data-chief-of-staff-row]");
      expect(await row.getAttribute("href")).toBe("/settings/chief-of-staff");
      // A row of the list: its words start where the section's title does, as every row's do.
      const lefts = await page.evaluate(() =>
        [
          document.querySelector('[data-slot="page-section-title"]'),
          document.querySelector(
            '[data-chief-of-staff-row] [data-slot="item-title"]',
          ),
        ].map((element) =>
          element ? Math.round(element.getBoundingClientRect().left) : null,
        ),
      );
      expect(lefts.every((left) => left !== null)).toBe(true);
      expect(Math.abs((lefts[1] ?? 0) - (lefts[0] ?? 0))).toBeLessThanOrEqual(
        1,
      );
    },
  },
  "check-in-follows": {
    ready: "Remove proactive check",
    check: async (page) => {
      await visible(page, "button", "Change");
      expect(
        await page.getByRole("button", { name: "Change" }).getAttribute("href"),
      ).toBe("/settings/chief-of-staff");
      await absent(page, "combobox", "How often");
      /*
       * Its row is one of the page's rows: its words start where Run now's do. It once took a
       * data-slot of its own, lost the row's place in the list and sat indented under the others.
       */
      const left = (text: string) =>
        page.evaluate((said) => {
          const title = [
            ...document.querySelectorAll<HTMLElement>(
              '[data-slot="item-title"]',
            ),
          ].find((element) => element.textContent?.trim() === said);
          return title ? Math.round(title.getBoundingClientRect().left) : null;
        }, text);
      expect(await left("How often")).toBe(await left("Run now"));
    },
  },
  "new-routine-follows": {
    ready: "Create routine",
    check: async (page) => {
      await page.getByRole("button", { name: "Change" }).waitFor();
      expect(
        await page.getByRole("button", { name: "Change" }).getAttribute("href"),
      ).toBe("/settings/chief-of-staff");
      await absent(page, "combobox", "How often");
    },
  },
  "new-routine-own": {
    ready: "Create routine",
    check: async (page) => {
      await visible(page, "combobox", "How often");
      await absent(page, "button", "Change");
    },
  },
  "check-in-own": {
    ready: "Remove proactive check",
    check: async (page) => {
      await visible(page, "combobox", "How often");
      await absent(page, "button", "Change");
    },
  },
};

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "chief-of-staff-layout.fixture.tsx")],
    target: "browser",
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
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium, webkit } = await import("playwright-core");
  const opened: [string, Browser][] = [];
  try {
    await launchBrowserEngines(
      { chromium, webkit },
      process.env.OPENBOT_APP_ENGINES,
      opened,
    );
  } finally {
    for (const [engine, browser] of opened) browsers.set(engine, browser);
  }
});

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

/** `view` drawn and styled, in a window `windowWidth` wide; `ready` is text that says it has loaded. */
async function open(
  engine: string,
  view: string,
  windowWidth: number,
  ready: string,
  theme: "light" | "dark" = "light",
  columnWidth = 420,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: windowWidth, height: 1200 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}&width=${columnWidth}`);
  await page.getByText(ready).first().waitFor();
  // Let every read land and the page settle before the classes are gathered.
  await still(page);
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const primitives = [
    "button.tsx",
    "badge.tsx",
    "switch.tsx",
    "select.tsx",
    "alert.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", "components", "ui", file), "utf8").split(
      /[\s"'`]+/,
    ),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set([...classes, ...primitives])]),
  });
  await page.evaluate(() => document.fonts.ready);
  /*
   * The stylesheet lands after the page drew, so every control with a transition (a switch's
   * knob, a button's color) moves from the browser's own look to the app's. WebKit's screenshot
   * caught them halfway, a blue link-colored Change and a grey switch, so they are let finish.
   */
  await still(page);
  return page;
}

/** Whether anything in `selector` runs past its own box or the window. */
async function overflowing(page: Page, selector: string) {
  return page.evaluate((within) => {
    const box = document.querySelector(within) as HTMLElement | null;
    if (!box) return ["missing"];
    const edge = box.getBoundingClientRect();
    return [...box.querySelectorAll<HTMLElement>("*")]
      .filter((element) => {
        const own = element.getBoundingClientRect();
        if (own.width === 0 || own.height === 0) return false;
        return own.right > edge.right + 1 || own.left < edge.left - 1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
  }, selector);
}

/**
 * Anything drawn past the window's right or left edge. The shapes inside an SVG are left to the SVG,
 * which clips them to its own box: a Bot's avatar paints blurred shapes larger than it.
 */
async function pastTheWindow(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => {
        if ((element as unknown as SVGElement).ownerSVGElement) return false;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        return box.right > width + 1 || box.left < -1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
    return {
      scrolls: document.documentElement.scrollWidth > width,
      out,
    };
  });
}

const shot = (engine: string, theme: string, width: number, screen: string) =>
  shots ? join(shots, `${engine}-${theme}-${width}-${screen}.png`) : undefined;

for (const engine of engines)
  describe.skipIf(!asked)(`the Chief of Staff, laid out in ${engine}`, () => {
    for (const width of COLUMN_WIDTHS)
      test(`at ${width}px, the card and the row it matches stay in the column`, async () => {
        for (const theme of shots ? THEMES : (["light"] as const)) {
          const page = await open(
            engine,
            "column",
            width + 40,
            "Work on it",
            theme,
            width,
          );
          try {
            expect(await overflowing(page, '[data-slot="cos-column"]')).toEqual(
              [],
            );
            // Every state, each in place of the buttons it replaced.
            for (const said of [
              "Started. Any change asks you first.",
              "Hidden. It won't be raised again for 30 days.",
              "Cleared. This no longer needs you.",
              "You asked it to work on",
            ])
              await page.getByText(said).waitFor();
            /*
             * NOTHING IN THE PERSON'S NAME THEY DIDN'T TYPE (David, 2026-12-08): the first look is
             * the Bot's own message and its cards, and Work on it opens with the item as the app's
             * chip.
             */
            expect(
              await page.locator('[data-slot="live-check-in"]').count(),
            ).toBe(0);
            expect(
              await page
                .locator('[data-slot="turn-origin"][data-kind="item"]')
                .count(),
            ).toBe(1);
            // The row, and the two cards raised from the same two Bots.
            expect(await page.getByText("From Sales, Support").count()).toBe(3);
            const path = shot(engine, theme, width, "column");
            if (path) {
              mkdirSync(dirname(path), { recursive: true });
              await page.locator('[data-slot="cos-column"]').screenshot({
                path,
                animations: "disabled",
              });
            }
          } finally {
            await page.close();
          }
        }
      }, 120_000);

    for (const [name, screen] of Object.entries(SCREENS))
      test(`the ${name} screen fits a phone and a desktop window, its controls there by name`, async () => {
        for (const width of PAGE_WIDTHS)
          for (const theme of shots ? THEMES : (["light"] as const)) {
            const page = await open(engine, name, width, screen.ready, theme);
            try {
              const drawn = await pastTheWindow(page);
              expect({ width, theme, ...drawn }).toEqual({
                width,
                theme,
                scrolls: false,
                out: [],
              });
              await screen.check(page);
              const path = shot(engine, theme, width, name);
              if (path) {
                mkdirSync(dirname(path), { recursive: true });
                await page.screenshot({
                  path,
                  fullPage: true,
                  animations: "disabled",
                });
              }
              // The page's schedule picker, opened once: its four choices, inside the window.
              if (name === "page") {
                await page
                  .getByRole("combobox", { name: "How often it looks" })
                  .click();
                // Waited for: the list opens with a short animation. The default is marked in the list.
                for (const choice of CHIEF_OF_STAFF_SCHEDULES.map((schedule) =>
                  scheduleChoiceLabel(schedule.minutes),
                ))
                  await page
                    .getByRole("option", { name: choice, exact: true })
                    .waitFor({ state: "visible", timeout: 5_000 });
                await still(page);
                expect((await pastTheWindow(page)).out).toEqual([]);
                const picker = shot(engine, theme, width, "page-picker");
                if (picker)
                  await page.screenshot({
                    path: picker,
                    animations: "disabled",
                  });
              }
            } finally {
              await page.close();
            }
          }
      }, 240_000);
  });
