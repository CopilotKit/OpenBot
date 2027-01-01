import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { headOverlaps } from "./head-overlaps";
import { still } from "./page-still";
import geometry from "./redesign-shell-geometry.json";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * The new design's frame in a real Chromium and WebKit, light and dark: the rails toggle, Mod+B and
 * focus mode, the rails over the page on a phone, and the side panel beside the page or over it,
 * with its Back, its grip and where focus goes, each held to the design's measurements
 * (redesign-shell-geometry.json). And the switch: without the new design on the server, the app
 * draws today's frame and lists no new shortcut.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-shell.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the panel in each case.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "redesign-shell.fixture.tsx")],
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
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far, sheets and tooltips included. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  path: string,
  theme: Theme,
  viewport: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport,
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
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const NARROW = { width: 1000, height: 800 };
const PHONE = { width: 390, height: 844 };

/** An element's box and the computed values the design measures. */
async function measure(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const css = getComputedStyle(element);
      return {
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        size: Number.parseFloat(css.fontSize),
        weight: Number(css.fontWeight),
        padTop: Number.parseFloat(css.paddingTop),
        padLeft: Number.parseFloat(css.paddingLeft),
        padRight: Number.parseFloat(css.paddingRight),
        gap: Number.parseFloat(css.columnGap),
      };
    });
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

/**
 * Whether the panel is what a person sees at its title, and not something over it (the sheet's
 * blurred backdrop once drew over the panel, and every box still measured right).
 */
async function panelOnTop(page: Page) {
  const top = await page.locator("#side-panel-title").evaluate((title) => {
    const box = title.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + 4, box.y + box.height / 2);
    return !!hit && !!document.getElementById("side-panel")?.contains(hit);
  });
  expect(top).toBe(true);
}

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/**
 * The page's main landmarks as drawn, read in the page: how many, whether one is inside another,
 * whether it is exposed to a screen reader, and, when it isn't, whether a named modal dialog is what
 * hides it.
 */
function landmarks() {
  const mains = [...document.querySelectorAll("main, [role=main]")];
  const main = mains[0];
  const hidden = !!main?.closest("[inert], [aria-hidden=true]");
  const modal = document.querySelector<HTMLElement>(
    "[role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true]",
  );
  const named = !!(
    modal?.getAttribute("aria-label")?.trim() ||
    modal
      ?.getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .some((id) => document.getElementById(id)?.textContent?.trim())
  );
  return {
    mains: mains.length,
    nested: mains.some((one) =>
      mains.some((other) => other !== one && one.contains(other)),
    ),
    exposed: !!main && !hidden,
    underModal: !!main && hidden && !!modal && !modal.contains(main),
    modalNamed: named,
  };
}

const toggle = (page: Page) => page.locator("#shell-rails-toggle");
const isMac = (page: Page) =>
  page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
async function press(page: Page, keys: string) {
  const mod = (await isMac(page)) ? "Meta" : "Control";
  await page.keyboard.press(keys.replace("Mod", mod));
}

const HEAD_SIZES = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];

/**
 * Every page with a head of its own, and what shows once it is drawn. A head added to the app is
 * added here; another region's heads (the Settings frame's, a panel's) use `headOverlaps` with their
 * own `scope`. An address the design draws as a panel over another page names that panel's `scope`
 * and its title, so the head checked is the one the address opens.
 */
const HEADS: {
  name: string;
  path: string;
  ready: string;
  scope?: string;
  titles?: string;
}[] = [
  { name: "inbox", path: "/inbox", ready: ".shell-main h1, .shell-main h2" },
  {
    name: "chat",
    path: "/channel/main-ledger",
    ready: "[data-slot=main-chat-heading]",
  },
  {
    name: "subthread",
    path: "/channel/sub-speed",
    ready: "[data-slot=subthread-heading]",
  },
  {
    name: "shared chat",
    path: "/group/group-parity",
    ready: "[data-slot=conversation-header] >> text=Parity test G",
  },
  {
    name: "new chat",
    path: "/channel/new?agent=ledger",
    ready: "[data-slot=conversation-header]",
  },
  {
    name: "home",
    path: "/",
    ready: ".shell-main [data-slot=composer], .shell-main h1",
  },
  /*
   * The new design has no Bots page: /bots opens Explore Bots over Home (bots-address.tsx), so the
   * head here is that panel's.
   */
  {
    name: "explore bots",
    path: "/bots",
    ready: "#side-panel-title:has-text('Explore Bots')",
    scope: "#side-panel",
    titles: "#side-panel-title",
  },
  { name: "skills", path: "/skills", ready: "[data-slot=page-title]" },
  { name: "routines", path: "/routines", ready: ".shell-main h1" },
  { name: "settings", path: "/settings", ready: "[data-slot=page-title]" },
];

describe.skipIf(!asked)("the new design's frame", () => {
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of ["light", "dark"] as const) {
      test(`desktop: the toggle, Mod+B, focus mode and the side panel with its Back and grip, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, "/", theme, DESKTOP);
        try {
          await page.locator("#open-panel").waitFor();
          await style(page);
          const want = geometry.desktop;

          // The toggle: 32px, at y 12, 16px into the page column.
          const main = await measure(page, ".shell-main");
          const button = await measure(page, "#shell-rails-toggle");
          near(button.x - main.x, want.toggle.fromMainLeft);
          near(button.y, want.toggle.y);
          near(button.w, want.toggle.w);
          near(button.h, want.toggle.h);
          await expectSettled(() =>
            toggle(page).getAttribute("aria-expanded"),
          ).toBe("true");
          await expectSettled(() =>
            toggle(page).getAttribute("aria-label"),
          ).toBe("Hide subthreads");

          // Mod+B hides the list and keeps the Bot rail.
          // The list's wrapper draws no box of its own, so it is its `hidden` that says.
          const listHidden = () =>
            page
              .locator("#shell-subthreads")
              .evaluate((el) => (el as HTMLElement).hidden);
          await press(page, "Mod+b");
          expect(await listHidden()).toBe(true);
          expect(
            await page
              .locator("#shell-rails")
              .evaluate((el) => getComputedStyle(el).display),
          ).toBe("flex");
          await expectSettled(() =>
            toggle(page).getAttribute("aria-expanded"),
          ).toBe("false");
          await expectSettled(() =>
            toggle(page).getAttribute("aria-label"),
          ).toBe("Show subthreads");
          await press(page, "Mod+b");
          expect(await listHidden()).toBe(false);

          // Shift+Mod+B: focus mode hides both; again brings them back.
          const railsDisplay = () =>
            page
              .locator("#shell-rails")
              .evaluate((el) => getComputedStyle(el).display);
          await press(page, "Shift+Mod+b");
          expect(await railsDisplay()).toBe("none");
          await expectSettled(() =>
            toggle(page).getAttribute("aria-label"),
          ).toBe("Exit focus mode");
          await press(page, "Shift+Mod+b");
          expect(await railsDisplay()).toBe("flex");
          await expectSettled(() =>
            toggle(page).getAttribute("aria-expanded"),
          ).toBe("true");

          // The panel beside the page.
          await page.locator("#open-panel").click();
          const panel = page.getByRole(want.panel.role as "complementary", {
            name: "Bot settings",
          });
          await panel.waitFor();
          await style(page);
          const box = await measure(page, "#side-panel");
          near(box.x, want.panel.x);
          near(box.w, want.panel.w);
          const head = await measure(page, ".side-panel-head");
          near(head.h, want.head.h);
          near(head.padLeft, want.head.padLeft);
          near(head.padRight, want.head.padRight);
          const title = await measure(page, "#side-panel-title");
          near(title.size, want.title.size);
          expect(title.weight).toBe(want.title.weight);
          const row = await measure(page, "#row-Setup");
          near(row.size, want.row.size);
          near(row.padTop, want.row.padTop);
          near(row.padLeft, want.row.padLeft);
          near(row.gap, want.row.gap);
          // The title has focus, so a screen reader starts at the panel's name.
          expect(await page.evaluate(() => document.activeElement?.id)).toBe(
            "side-panel-title",
          );
          await expectSettled(() =>
            panel.getByRole("button", { name: "Back" }).count(),
          ).toBe(0);
          await panelOnTop(page);
          await save(page, `panel-desktop-${theme}-${engine}`);

          // A panel opened from inside it has Back, which returns to it with focus where it was.
          await page.locator("#row-skills").click();
          await page.getByRole("complementary", { name: "Skills" }).waitFor();
          const back = page.getByRole("button", { name: "Back" });
          await expectSettled(() => back.getAttribute("data-panel-back")).toBe(
            "",
          );
          await back.click();
          await page
            .getByRole("complementary", { name: "Bot settings" })
            .waitFor();
          expect(await page.evaluate(() => document.activeElement?.id)).toBe(
            "row-skills",
          );

          // The grip: a click makes it 48% of the window, ← and → move 32px, a click again goes back.
          const grip = page.getByRole("button", { name: "Toggle wider panel" });
          await grip.click();
          near(
            (await measure(page, "#side-panel")).w,
            DESKTOP.width * geometry.grip.wide,
          );
          await grip.press("ArrowRight");
          near(
            (await measure(page, "#side-panel")).w,
            DESKTOP.width * geometry.grip.wide - geometry.grip.step,
          );
          await grip.click();
          near((await measure(page, "#side-panel")).w, want.panel.w);

          // Escape closes it, and focus goes back to what opened it.
          await page.locator("#side-panel-title").focus();
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "detached" });
          await page.waitForFunction(
            () => document.activeElement?.id === "open-panel",
          );
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`below 1,120px the panel is a dialog over the page, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, "/", theme, NARROW);
        try {
          await page.locator("#open-panel").waitFor();
          await style(page);
          await page.locator("#open-panel").click();
          const panel = page.getByRole("dialog", { name: "Bot settings" });
          await panel.waitFor();
          await style(page);
          await expectSettled(() => panel.getAttribute("aria-modal")).toBe(
            "true",
          );
          const box = await measure(page, "#side-panel");
          near(box.w, geometry.compactPanel.w);
          near(box.x, NARROW.width - geometry.compactPanel.w);
          await panelOnTop(page);
          await save(page, `panel-narrow-${theme}-${engine}`);
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "detached" });
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`phone: the toggle opens the rails over an inert page, and the panel fills the screen, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, "/", theme, PHONE);
        try {
          await page.locator("#open-panel").waitFor();
          await style(page);
          const want = geometry.phone;
          const button = await measure(page, "#shell-rails-toggle");
          near(button.x, want.toggle.x);
          near(button.y, want.toggle.y);
          near(button.w, want.toggle.w);
          near(button.h, want.toggle.h);
          await expectSettled(() =>
            toggle(page).getAttribute("aria-label"),
          ).toBe("Bots");
          await expectSettled(() =>
            page.locator("#shell-rails").isHidden(),
          ).toBe(true);

          await toggle(page).click();
          await page.locator("#shell-rails[data-overlay]").waitFor();
          expect(
            await page
              .locator(".shell-main")
              .evaluate((el) => (el as HTMLElement).inert),
          ).toBe(true);
          await page.keyboard.press("Escape");
          await page.locator("#shell-rails").waitFor({ state: "hidden" });
          expect(
            await page
              .locator(".shell-main")
              .evaluate((el) => (el as HTMLElement).inert),
          ).toBe(false);

          await page.locator("#open-panel").click();
          const panel = page.getByRole(want.panel.role as "dialog", {
            name: "Bot settings",
          });
          await panel.waitFor();
          await style(page);
          const box = await measure(page, "#side-panel");
          near(box.x, want.panel.x);
          near(box.w, want.panel.w);
          const head = await measure(page, ".side-panel-head");
          near(head.h, want.head.h);
          near(head.padLeft, want.head.padLeft);
          const title = await measure(page, "#side-panel-title");
          near(title.x, want.title.x);
          near(title.size, want.title.size);
          const row = await measure(page, "#row-Setup");
          near(row.size, want.row.size);
          await panelOnTop(page);
          await save(page, `panel-phone-${theme}-${engine}`);
        } finally {
          await page.close();
        }
      }, 120_000);
    }

  /*
   * No button of a page's head over its title, on every page that has one, as the app draws it. The
   * rails toggle was drawn over the frame's corner, on top of the chat's title ("ock AG-UI speed
   * test"), with the subthreads shown and hidden alike; the design draws it in the head's row.
   */
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of ["light", "dark"] as const)
      for (const size of HEAD_SIZES)
        test(`no head's button covers its title, at ${size.width}px, in ${engine}, ${theme}`, async () => {
          const found: string[] = [];
          for (const head of HEADS) {
            const page = await open(
              engine,
              `${head.path}${head.path.includes("?") ? "&" : "?"}frame=app`,
              theme,
              size,
            );
            try {
              await page
                .locator(head.ready)
                .first()
                .waitFor({ timeout: 15_000 })
                .catch(async () => {
                  // What the page drew instead, and what it asked the stand-in server for in vain.
                  const drawn = await page.evaluate(() => ({
                    head: document
                      .querySelector(".shell-main")
                      ?.textContent?.slice(0, 300),
                    errors: (window as unknown as { appErrors: unknown[] })
                      .appErrors,
                  }));
                  throw new Error(
                    `${head.name} never drew ${head.ready}: ${JSON.stringify(drawn)}`,
                  );
                });
              await style(page);
              // With the subthreads shown, and hidden: the overlap was in both.
              for (const rails of ["shown", "hidden"] as const) {
                if (rails === "hidden") {
                  /*
                   * A phone's rails open over the page; Settings draws no toggle; a panel drawn as a
                   * sheet over the page (Explore Bots below the widest frame) leaves the toggle
                   * under its overlay, out of reach.
                   */
                  if (
                    size.width < 800 ||
                    !(await toggle(page).isVisible()) ||
                    (await page
                      .locator("[data-slot=sheet-overlay]")
                      .isVisible())
                  )
                    break;
                  await toggle(page).click();
                  await still(page);
                }
                found.push(
                  ...(
                    await headOverlaps(page, {
                      ...(head.scope ? { scope: head.scope } : {}),
                      ...(head.titles ? { titles: head.titles } : {}),
                    })
                  ).map((one) => `${head.name} (subthreads ${rails}): ${one}`),
                );
                await save(
                  page,
                  `heads-${head.name.replaceAll(" ", "-")}-${rails}-${size.width}-${theme}-${engine}`,
                );
              }
            } finally {
              await page.close();
            }
          }
          expect(found).toEqual([]);
        }, 240_000);

  /*
   * One main landmark on every page, in both designs: the content column, never nested, never the
   * rails, a panel or the phone's tab bar. The new design's frame drew none, so a screen reader's
   * "main" jump found nothing (WCAG 1.3.1, ARIA landmarks: one main per page). A page whose
   * address opens a panel (Bots, Routines) keeps Home's main under it; on a phone the panel is a
   * modal sheet, so the main is there, hidden behind a named modal dialog, as the APG's modal
   * dialog pattern has it.
   */
  for (const redesign of [true, false])
    for (const size of [HEAD_SIZES[0], PHONE])
      test(`every page has exactly one main landmark, ${redesign ? "new design" : "today's design"}, at ${size.width}px, in chromium`, async () => {
        const found: string[] = [];
        for (const path of [...HEADS.map((head) => head.path), "/admin"]) {
          const page = await open(
            "chromium",
            `${path}${path.includes("?") ? "&" : "?"}frame=app${redesign ? "" : "&redesign=0"}`,
            "light",
            size,
          );
          try {
            // The app's frame, either design's, then the page in it once every read is answered:
            // a page's own main, nested, is drawn by then.
            await page
              .locator(".redesign-shell, [data-slot=sidebar-wrapper]")
              .first()
              .waitFor();
            await still(page);
            // at once: the page is still, and what it drew is the finding, with its page named.
            const drawn = await page.evaluate(landmarks);
            const fine =
              drawn.mains === 1 &&
              !drawn.nested &&
              // Under a modal sheet (a phone's panel over Home), the page's main stays, hidden
              // from a screen reader behind a named modal dialog.
              (drawn.exposed || (drawn.underModal && drawn.modalNamed));
            if (!fine) found.push(`${path}: ${JSON.stringify(drawn)}`);
          } finally {
            await page.close();
          }
        }
        expect(found).toEqual([]);
      }, 600_000);

  for (const engine of ["chromium", "webkit"] as const)
    test(`the switch: without the new design the app draws today's frame and lists no focus mode; with it, the new frame, in ${engine}`, async () => {
      const off = await open(
        engine,
        "/settings?frame=app&redesign=0",
        "light",
        DESKTOP,
      );
      try {
        await off.locator('[data-hotkey="command-menu"]').waitFor();
        await expectSettled(() =>
          off.locator('[data-hotkey="focus-mode"]').count(),
        ).toBe(0);
        expect(
          await off.evaluate(
            () => "redesign" in document.documentElement.dataset,
          ),
        ).toBe(false);
        await off.goto(`${ORIGIN}/bots?frame=app&redesign=0`);
        await off.locator("[data-slot=strip-item]").first().waitFor();
        await expectSettled(() => off.locator(".redesign-shell").count()).toBe(
          0,
        );
      } finally {
        await off.close();
      }
      // The new design lists the shortcuts in Help, not General.
      const on = await open(
        engine,
        "/settings/help?frame=app",
        "light",
        DESKTOP,
      );
      try {
        await on.locator('[data-hotkey="focus-mode"]').waitFor();
        await on.goto(`${ORIGIN}/bots?frame=app`);
        await on.locator(".redesign-shell").waitFor();
        expect(
          await on.evaluate(
            () => "redesign" in document.documentElement.dataset,
          ),
        ).toBe(true);
        await expectSettled(() =>
          on.locator("[data-slot=strip-item]").count(),
        ).toBe(0);
      } finally {
        await on.close();
      }
    }, 120_000);
});
