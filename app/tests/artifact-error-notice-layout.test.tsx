import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * The artifact error notice fits a conversation's column, at a phone's width and a desktop's, in
 * light and in dark: nothing in it runs wider than the column, however long the stack's lines or
 * the artifact's title, and each state (details open, a failed send, a sent one) stays inside it.
 *
 * Rendered in a real Chromium with the app's stylesheet, under one of the app's own cards (the
 * Record card) for comparison.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-error-notice-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves each as artifact-error-notice-<theme>-<width>.png.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [360, 720];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "artifact-error-notice-layout.fixture.tsx"),
    ],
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

let browser: Browser | undefined;
let script = "";
if (asked) {
  script = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ headless: true });
}

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** The column at `width` in `theme`, styled, with each notice pressed into its state. */
async function open(width: number, theme: "light" | "dark"): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: Math.max(width, 360), height: 1200 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const face = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/notice.js"></script></body></html>`,
      });
    if (path === "/notice.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(face, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?width=${width}`);
  await page.locator("[data-notice=sent]").waitFor();
  await page
    .locator("[data-notice=details]")
    .getByRole("button", { name: "Show details" })
    .click();
  await page
    .locator("[data-notice=failed]")
    .getByRole("button", { name: "Try fixing" })
    .click();
  await page
    .locator("[data-notice=sent]")
    .getByRole("button", { name: "Try fixing" })
    .click();
  await page.locator("[data-notice=failed] [role=alert]").waitFor();
  await page.locator("[data-notice=sent] [role=status]").waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  return page;
}

describe.skipIf(!asked)(
  "the artifact error notice in a conversation's column",
  () => {
    for (const width of WIDTHS)
      for (const theme of ["light", "dark"] as const)
        test(`at ${width}px, ${theme}: every state stays inside the column`, async () => {
          const page = await open(width, theme);
          try {
            const measured = await page.evaluate(() => {
              const column = document.querySelector("[data-column]");
              const right = column?.getBoundingClientRect().right ?? 0;
              return [...document.querySelectorAll("[data-notice]")].map(
                (notice) => {
                  const card = notice.firstElementChild as HTMLElement;
                  return {
                    notice: notice.getAttribute("data-notice"),
                    overflows: card.getBoundingClientRect().right > right - 15,
                    scrolls: card.scrollWidth > card.clientWidth,
                  };
                },
              );
            });
            for (const each of measured)
              expect(each).toEqual({
                notice: each.notice,
                overflows: false,
                scrolls: false,
              });
            if (shots) {
              mkdirSync(shots, { recursive: true });
              const column = page.locator("[data-column]");
              await column.screenshot({
                path: join(
                  shots,
                  `artifact-error-notice-${theme}-${width}.png`,
                ),
              });
            }
          } finally {
            await page.close();
          }
        }, 60_000);
  },
);
