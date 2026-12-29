import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * In OpenBot Desktop on macOS, the window's top row moves the window whatever the app has laid over
 * the whole window: a table full screen, a dialog, a sheet. The controls in that row stay controls.
 *
 * Reported on 2026-12-11 (#openbot-dogfooding): "it's impossible to move the window on mac while a
 * table is in expanded view". Desktop's macOS page script (`OVERLAY_TITLE_BAR_PAGE` in the desktop's
 * main.rs) lent the window's drag mark only to presses inside the shell (`sidebar-wrapper`). A table
 * full screen, a dialog and a sheet are drawn over the whole window, outside the shell, so a press on
 * them never reached the shell's strip, and nothing in them carried a mark: no part of the window
 * moved it. The fix is one rule for every view over the shell, not a mark on each: the top 48px
 * (`TITLE_BAR`), where the window's buttons sit, moves the window from anything but a control, as a
 * Mac window's title bar does, and as Electron's drag regions do whatever a page draws over them.
 *
 * Rendered in a real browser with the app's own shell, table, dialog and sheet
 * (window-drag-over-overlays.fixture.tsx) and the desktop's own script, read from its source. Whether
 * a press drags is Tauri's own rule (tauri 2.12, window/scripts/drag.js `isDragRegion`), as
 * sidebar-window-buttons.test.tsx copies it, read from a listener on the document, where Tauri's own
 * listens, so whatever the desktop's script does before it on the way down is seen as Tauri sees it.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/window-drag-over-overlays.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves each view, with the window's buttons drawn where macOS puts
 * them, as window-drag-<engine>-<theme>-<view>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

/** Where macOS draws the window's buttons over the page, as measured in OpenBot Desktop on macOS 26. */
const WINDOW_BUTTONS = { left: 19, top: 21, right: 81, bottom: 37 };
/** The window's title bar row the desktop's script makes a handle over anything laid over the shell. */
const TITLE_BAR = 48;

const VIEWS = ["table", "dialog", "sheet"] as const;
type View = (typeof VIEWS)[number];
/** What each view is, found by its role and name: the table full screen, the dialog, the sheet. */
const OPEN_VIEW: Record<View, { role: "dialog"; name: string }> = {
  table: { role: "dialog", name: "View fullscreen" },
  dialog: { role: "dialog", name: "Rename this conversation" },
  sheet: { role: "dialog", name: "Details" },
};

/** The desktop's macOS page script, read from its source, as the shell evaluates it in the page. */
const overlayScript = (() => {
  const source = readFileSync(
    join(APP, "..", "desktop", "src-tauri", "src", "main.rs"),
    "utf8",
  );
  const found = source.match(
    /const OVERLAY_TITLE_BAR_PAGE: &str = r#"([\s\S]*?)"#;/,
  );
  if (!found?.[1]) throw new Error("OVERLAY_TITLE_BAR_PAGE is not in main.rs");
  return found[1];
})();

let files: Map<string, { type: string; body: Blob }>;
let css = "";
const engines: [string, Browser][] = [];

async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "window-drag-over-overlays.fixture.tsx"),
    ],
    target: "browser",
    naming: { entry: "fixture.[ext]", asset: "[name].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const out = new Map<string, { type: string; body: Blob }>();
  for (const output of built.outputs)
    out.set(`/${basename(output.path)}`, { type: output.type, body: output });
  return out;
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

beforeAll(async () => {
  if (!asked) return;
  files = await bundle();
  // Every class the shell, the table and the views over it can draw, read from their source.
  const sources = [
    ...["ui", "layout"].flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => `components/${dir}/${file}`),
    ),
    "lib/markdown.tsx",
    "lib/markdown-table.tsx",
    "../tests/window-drag-over-overlays.fixture.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`]+/),
  );
  css = await stylesheet([...new Set(sources)].sort());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The view open over the shell, in a window marked as the macOS desktop marks it. */
async function open(
  browser: Browser,
  view: View,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 640 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" data-desktop-titlebar="overlay"><head><meta charset="utf-8"><style>${css}</style><link rel="stylesheet" href="/fixture.css"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      });
    const file = files.get(path);
    if (file)
      return file.body
        .arrayBuffer()
        .then((body) =>
          route.fulfill({ contentType: file.type, body: Buffer.from(body) }),
        );
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/?over=${view}&theme=${theme}`);
  await page.locator('[data-streamdown="table"] td').last().waitFor();
  if (view === "table") {
    await page.locator('[data-streamdown="table"] td').first().hover();
    await page.getByTitle("View fullscreen").first().click();
  }
  const { role, name } = OPEN_VIEW[view];
  await page.getByRole(role, { name }).waitFor();
  await page.mouse.move(500, 400);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const motion of document.getAnimations()) motion.finish();
  });
  await page.evaluate(overlayScript);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(0))),
  );
  return page;
}

/**
 * What pressing across the window's title bar row does, with the desktop's macOS script running.
 * Each press is a real mousedown and mouseup at that point, dispatched on what is drawn there.
 *
 * `dead` lists every point that neither moves the window nor reaches a control; `controls` every
 * control pressed there; `below` what a press under the row, on the view, does.
 */
async function titleBar(page: Page) {
  return page.evaluate(
    ({ area, row }) => {
      const DRAG = "data-tauri-drag-region";
      const CLICKABLE = new Set([
        "A",
        "BUTTON",
        "INPUT",
        "SELECT",
        "TEXTAREA",
        "LABEL",
        "SUMMARY",
      ]);
      const ROLES = new Set([
        "button",
        "link",
        "menuitem",
        "tab",
        "checkbox",
        "radio",
        "switch",
        "option",
      ]);
      const clickable = (el: HTMLElement) =>
        CLICKABLE.has(el.tagName) ||
        (el.hasAttribute("contenteditable") &&
          el.getAttribute("contenteditable") !== "false") ||
        (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1") ||
        ROLES.has(el.getAttribute("role") ?? "");
      // Tauri's `isDragRegion`, walking the pressed element's path as its listener does.
      const tauri = (path: readonly (EventTarget | undefined)[]) => {
        for (const el of path) {
          if (!(el instanceof HTMLElement)) continue;
          const attr = el.getAttribute(DRAG);
          if (clickable(el) && attr === null) return "control";
          if (attr === null) continue;
          if (attr === "false") return "dead";
          if (attr === "deep") return "drag";
          if (attr === "" || attr === "true")
            return el === path[0] ? "drag" : "dead";
        }
        return "dead";
      };
      const marks = document.querySelectorAll(`[${DRAG}]`).length;
      let seen = "dead";
      const listen = (event: MouseEvent) => {
        seen = tauri(event.composedPath());
      };
      document.addEventListener("mousedown", listen);
      const press = (target: Element, x: number, y: number) => {
        seen = "dead";
        const init = {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: x,
          clientY: y,
          button: 0,
          detail: 1,
        };
        target.dispatchEvent(new MouseEvent("mousedown", init));
        target.dispatchEvent(new MouseEvent("mouseup", init));
        // Nothing the press was lent is left behind.
        if (document.querySelectorAll(`[${DRAG}]`).length !== marks)
          return "left a mark";
        return seen;
      };

      const dead: string[] = [];
      const controls = new Set<string>();
      for (let y = 2; y < row; y += 6) {
        for (let x = 2; x < window.innerWidth - 2; x += 8) {
          if (
            x >= area.left &&
            x <= area.right &&
            y >= area.top &&
            y <= area.bottom
          )
            continue;
          const target = document.elementFromPoint(x, y);
          if (!target) continue;
          const did = press(target, x, y);
          if (did === "drag") continue;
          const name =
            target.closest("button, a")?.getAttribute("title") ??
            target.closest("button, a")?.getAttribute("aria-label") ??
            target.getAttribute("data-slot") ??
            target.className;
          if (did === "control") controls.add(String(name));
          else
            dead.push(
              `${Math.round(x)},${y} ${did} ${target.tagName.toLowerCase()} ${String(name).slice(0, 40)}`,
            );
        }
      }

      // Under the row, on the middle of the view: never lent the mark, so it does what it always did.
      const x = window.innerWidth / 2;
      const y = window.innerHeight / 2;
      const under = document.elementFromPoint(x, y);
      let below = "not drawn";
      if (under) {
        const before = under.hasAttribute(DRAG);
        let lent = false;
        document.addEventListener(
          "mousedown",
          () => {
            lent = !before && under.hasAttribute(DRAG);
          },
          { once: true },
        );
        press(under, x, y);
        below = lent ? "lent the mark" : "as before";
      }
      document.removeEventListener("mousedown", listen);
      return { dead, controls: [...controls].sort(), below };
    },
    { area: WINDOW_BUTTONS, row: TITLE_BAR },
  );
}

/** The window's buttons drawn where macOS puts them, since a browser draws none of its own. */
async function drawButtons(page: Page) {
  await page.evaluate((area) => {
    const row = document.createElement("div");
    Object.assign(row.style, {
      position: "fixed",
      left: `${area.left}px`,
      top: `${area.top}px`,
      width: `${area.right - area.left}px`,
      height: `${area.bottom - area.top}px`,
      display: "flex",
      gap: "8px",
      alignItems: "center",
      padding: "0 2px",
      zIndex: "2147483647",
      pointerEvents: "none",
    });
    for (const color of ["#ff5f57", "#febc2e", "#28c840"]) {
      const dot = document.createElement("span");
      Object.assign(dot.style, {
        width: "12px",
        height: "12px",
        borderRadius: "50%",
        background: color,
        boxShadow: "inset 0 0 0 0.5px rgb(0 0 0 / 0.2)",
      });
      row.append(dot);
    }
    document.body.append(row);
  }, WINDOW_BUTTONS);
}

describe.skipIf(!asked)("the window's top row over a view", () => {
  for (const view of VIEWS) {
    test(`${view}: in the macOS desktop, the window's top row moves the window, its controls stay controls`, async () => {
      for (const [engine, browser] of engines) {
        const page = await open(browser, view);
        try {
          const found = await titleBar(page);
          expect({ engine, dead: found.dead, below: found.below }).toEqual({
            engine,
            dead: [],
            below: "as before",
          });
          // The view is still open: nothing in its top row closed it.
          const { role, name } = OPEN_VIEW[view];
          await expectSettled(() =>
            page.getByRole(role, { name }).count(),
          ).toBe(1);
          if (view === "table")
            expect({ engine, controls: found.controls }).toEqual({
              engine,
              controls: ["Copy table", "Download table", "Exit fullscreen"],
            });
        } finally {
          await page.close();
        }
      }
    }, 120_000);
  }

  test("the table full screen: its buttons in the window's top row still do what they say", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "table");
      try {
        await page.getByTitle("Exit fullscreen").click();
        await page
          .getByRole("dialog", { name: "View fullscreen" })
          .waitFor({ state: "detached" });
        await expectSettled(async () => ({
          engine,
          open: await page.getByRole("dialog").count(),
        })).toEqual({ engine, open: 0 });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test.skipIf(!shots)(
    "each view, light and dark, with the window's buttons",
    async () => {
      mkdirSync(shots as string, { recursive: true });
      for (const [engine, browser] of engines)
        for (const theme of ["light", "dark"] as const)
          for (const view of VIEWS) {
            const page = await open(browser, view, theme);
            try {
              await drawButtons(page);
              await page.screenshot({
                path: join(
                  shots as string,
                  `window-drag-${engine}-${theme}-${view}.png`,
                ),
              });
            } finally {
              await page.close();
            }
          }
    },
    180_000,
  );
});
