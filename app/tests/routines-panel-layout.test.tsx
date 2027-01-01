import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { addStyle } from "./page-style";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

/**
 * Today's Routines address in the new design, in a real Chromium, light and dark, on a computer's
 * screen and a phone's: `/routines` opened from outside opens Home with Routines for all Bots in the
 * side panel and the address becomes Home's; the Routines page's controls are there, with no routine
 * yet: the sentence box and its three examples, stacked in the narrow panel, each the box's full width
 * and one under another. Workspace's Routines row opens the same panel.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/routines-panel-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each step.
 */
setDefaultTimeout(60_000);

const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "routines-panel-layout.fixture.tsx")],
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
let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await still(page);
}

type Theme = "light" | "dark";

async function open(
  theme: Theme,
  viewport: { width: number; height: number },
  address: string,
): Promise<Page> {
  if (!browser) {
    const playwright = await import("playwright-core");
    browser = await playwright.chromium.launch({ channel: "chromium" });
  }
  const page = await browser.newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // A stated moment, so nothing drawn depends on when the test runs (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(new Date("2026-12-31T12:00:00Z"));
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
  await page.goto(`${ORIGIN}${address}`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The sentence box's and each example's box, in the panel. */
async function boxes(page: Page) {
  return page
    .locator('[data-plan-view="all-routines"]')
    .evaluate((view) => {
      const rect = (element: Element | null) => {
        const box = element?.getBoundingClientRect();
        return box
          ? { x: box.x, y: box.y, w: box.width, h: box.height }
          : null;
      };
      return {
        composer: rect(view.querySelector('[data-slot="composer"]')),
        examples: [
          ...view.querySelectorAll('[data-slot="routine-examples"] > *'),
        ].map((example) => rect(example)),
      };
    });
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

describe.skipIf(!asked)("Today's Routines address in the side panel", () => {
  for (const theme of ["light", "dark"] as const)
    for (const [device, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const)
      test(`${device}, ${theme}: /routines opens Routines for all Bots over Home, its examples stacked`, async () => {
        const page = await open(theme, viewport, "/routines");
        try {
          const panel = page.locator("#side-panel");
          const view = panel.locator('[data-plan-view="all-routines"]');
          await view
            .getByRole("button", { name: /^Keep an eye on my inbox/ })
            .waitFor();
          await style(page);
          // Over Home, and the address is Home's, so a reload doesn't open it again.
          await expectSettled(() => new URL(page.url()).pathname).toBe("/");
          const drawn = await boxes(page);
          expect(drawn.composer).not.toBeNull();
          expect(drawn.examples).toHaveLength(3);
          // One under another, each the box's full width and starting at its edge.
          for (const [at, example] of drawn.examples.entries()) {
            if (!example || !drawn.composer) throw new Error("not drawn");
            near(example.x, drawn.composer.x);
            near(example.w, drawn.composer.w);
            const above = at === 0 ? drawn.composer : drawn.examples[at - 1];
            if (!above) throw new Error("not drawn");
            expect(example.y).toBeGreaterThanOrEqual(above.y + above.h);
          }
          await save(page, `routines-address-${device}-${theme}`);
        } catch (error) {
          // What was drawn when it failed, for whoever reads the failure.
          await style(page).catch(() => undefined);
          await save(page, `failed-routines-address-${device}-${theme}`);
          throw error;
        } finally {
          await page.close();
        }
      });

  test("Workspace's Routines row opens the same panel", async () => {
    const page = await open("light", DESKTOP, "/");
    try {
      await page.getByRole("button", { name: "Workspace" }).click();
      await page.getByRole("link", { name: /Routines/ }).click();
      await page
        .locator('#side-panel [data-plan-view="all-routines"]')
        .getByRole("button", { name: /^Keep an eye on my inbox/ })
        .waitFor();
      await style(page);
      await expectSettled(() => new URL(page.url()).pathname).toBe("/");
      await save(page, "routines-from-workspace-desktop-light");
    } finally {
      await page.close();
    }
  });
});
