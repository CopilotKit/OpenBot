import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { addStyle } from "./page-style";
import { test } from "./renderer-crash";
import { cutRowWords } from "./row-words";

/**
 * Checks across Bots and Morning brief, under Settings → Notifications in the new design, laid out
 * in a real browser on a phone (390px) and a desktop window (1440px): Notifications' first group,
 * Checks across Bots set up and not set up yet, and each of its screens. Nothing runs past the
 * window, every row of a section lines up in its list, a row's words are never cut short, and each
 * screen's controls are there by role and name.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium bun test app/tests/checks-across-bots-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves every screen, light and dark, at each width, as
 * <engine>-<theme>-<width>-<screen>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = asked
  ? [...selectedEngines(process.env.OPENBOT_APP_ENGINES)]
  : ["chromium"];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** A phone and a desktop window. */
const PAGE_WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;

type Screen = {
  /** What says the screen has loaded. */
  ready: string;
  /** What must be on it, by role and name. */
  controls: [
    role: "switch" | "button" | "combobox" | "textbox" | "link",
    name: string,
  ][];
};

const SCREENS: Record<string, Screen> = {
  notifications: {
    ready: "Checks across Bots",
    controls: [
      ["switch", "Proactivity for all your Bots"],
      ["link", "Morning brief"],
      ["link", "Checks across Bots"],
    ],
  },
  checks: {
    ready: "Pause checks across Bots",
    controls: [
      ["switch", "Pause checks across Bots"],
      ["link", "Frequency"],
      ["link", "Morning brief"],
      ["link", "Wakes when"],
      ["link", "Bots"],
      ["link", "Connections"],
      ["link", "What matters to you"],
      ["link", "What it has learned"],
      ["link", "Recent checks"],
      ["link", "Held back"],
    ],
  },
  "checks-new": {
    ready: "Not set up yet",
    controls: [
      ["button", "Set up"],
      ["link", "Frequency"],
      ["link", "Bots"],
    ],
  },
  frequency: {
    ready: "Every hour",
    controls: [
      ["button", "Every hour"],
      ["button", "Once a day"],
    ],
  },
  bots: {
    ready: "Recruiting Coordinator for Europe",
    controls: [
      ["switch", "Include Sales"],
      ["switch", "Include Recruiting Coordinator for Europe"],
    ],
  },
  connections: {
    ready: "Google Calendar",
    controls: [
      ["switch", "Read Gmail"],
      ["link", "Manage connectors"],
    ],
  },
  instructions: {
    ready: "Previous versions",
    controls: [
      ["textbox", "What should reach you?"],
      ["button", "Save"],
      ["button", "Reset to default"],
    ],
  },
  activity: {
    ready: "Q4 pipeline closed",
    controls: [
      ["button", "Check now"],
      ["combobox", "Whose checks"],
    ],
  },
  brief: {
    ready: "Last brief",
    controls: [
      ["switch", "Morning brief"],
      ["link", "Checks across Bots"],
    ],
  },
};

/**
 * Every row of a section that is out of place, by its title: a list (`PageRows`) starts where the
 * section's title does, and each row's first mark (its icon, or its words) starts there too, as the
 * new design's flat rows do (no card, no inset); a row outside a list starts where the title does; a
 * row's words never run under its own actions.
 */
const rowsOffTheColumn = (page: Page) =>
  page.evaluate(() => {
    const off: string[] = [];
    if (!document.documentElement.hasAttribute("data-redesign"))
      off.push("not drawn in the new design");
    for (const section of document.querySelectorAll("section")) {
      const title = section.querySelector('[data-slot="page-section-title"]');
      if (!title) continue;
      const left = title.getBoundingClientRect().left;
      for (const content of section.querySelectorAll(
        '[data-slot="item-content"]',
      )) {
        const row = content.parentElement;
        const first = row?.firstElementChild ?? content;
        if (content.closest("section") !== section) continue;
        const at = first.getBoundingClientRect().left;
        const name =
          content.querySelector('[data-slot="item-title"]')?.textContent ?? "?";
        const list = content.closest('[data-slot="page-rows"]');
        if (list) {
          const edge = list.getBoundingClientRect().left;
          if (Math.abs(edge - left) > 1)
            off.push(`${name}: its list ${Math.round(edge - left)}px`);
          if (Math.abs(at - edge) > 1)
            off.push(`${name}: ${Math.round(at - edge)}px inside its list`);
          const border = getComputedStyle(list).borderTopWidth;
          if (border !== "0px") off.push(`${name}: its list has a border`);
        } else if (Math.abs(at - left) > 1)
          off.push(`${name}: ${Math.round(at - left)}px`);
        const actions = content
          .closest('[data-slot="item"]')
          ?.querySelector('[data-slot="item-actions"]');
        if (actions) {
          const words = content.getBoundingClientRect();
          const controls = actions.getBoundingClientRect();
          const sameLine =
            words.top < controls.bottom && controls.top < words.bottom;
          if (sameLine && words.right > controls.left + 1)
            off.push(`${name}: under its actions`);
        }
      }
    }
    return off;
  });

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "checks-across-bots-layout.fixture.tsx"),
    ],
    target: "browser",
    plugins: [marksPlugin],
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
}, BROWSER_TEARDOWN_MS);

/** `view` drawn and styled, in a window `width` wide; `ready` is text that says it has loaded. */
async function open(
  engine: string,
  view: string,
  width: number,
  ready: string,
  theme: "light" | "dark",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 1200 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  // The fixture's times are made from the page's clock: a stated noon, so every run draws the same.
  await page.clock.setFixedTime(new Date("2026-12-31T12:00:00.000Z"));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}`);
  await page.getByText(ready).first().waitFor();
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
  await addStyle(
    page,
    await stylesheet([...new Set([...classes, ...primitives])]),
  );
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Anything drawn past the window's right or left edge, an SVG's own shapes left to the SVG. */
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
    return { scrolls: document.documentElement.scrollWidth > width, out };
  });
}

const shot = (engine: string, theme: string, width: number, screen: string) =>
  shots ? join(shots, `${engine}-${theme}-${width}-${screen}.png`) : undefined;

for (const engine of engines)
  describe.concurrent.skipIf(!asked)(
    `Checks across Bots, laid out in ${engine}`,
    () => {
      endWaitsAfterAll();
      for (const [name, screen] of Object.entries(SCREENS))
        test(`the ${name} screen fits a phone and a desktop window, its controls there by name`, async () => {
          for (const width of PAGE_WIDTHS)
            for (const theme of shots ? THEMES : (["light"] as const)) {
              const page = await open(engine, name, width, screen.ready, theme);
              try {
                expect({
                  width,
                  theme,
                  ...(await pastTheWindow(page)),
                }).toEqual({
                  width,
                  theme,
                  scrolls: false,
                  out: [],
                });
                for (const [role, label] of screen.controls)
                  await expectSettled(() =>
                    page
                      // A row that opens a screen is named by its title and the answer under it.
                      .getByRole(role, {
                        name: role === "link" ? new RegExp(`^${label}`) : label,
                        exact: role !== "link",
                      })
                      .first()
                      .isVisible(),
                  ).toBe(true);
                expect(await rowsOffTheColumn(page)).toEqual([]);
                expect({ width, cut: await cutRowWords(page) }).toEqual({
                  width,
                  cut: [],
                });
                const path = shot(engine, theme, width, name);
                if (path) {
                  mkdirSync(dirname(path), { recursive: true });
                  await page.screenshot({
                    path,
                    fullPage: true,
                    animations: "disabled",
                  });
                }
              } finally {
                await page.close();
              }
            }
        }, 240_000);
    },
  );
