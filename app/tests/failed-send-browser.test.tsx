import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { SEND_FILE_CONTENTS_TOOL } from "@openbot/shared/send-file";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { KITE_FILE } from "./failed-send-folds.data";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A file a Bot tried to send that never arrived, in a real browser: folded into the one line of the
 * Bot's work as its issues, with the file that did arrive the only card in view, in both themes at a
 * phone's width and a desktop's. FOUND IN DOGFOODING: a Bot sent a picture before it was written and
 * then by an absolute path, and the two misses stood as amber and red lines right above the picture
 * that arrived. See failed-send-folds.test.tsx.
 *
 * Drawn from the real transcript, the app's own renderers and its stylesheet, with the conversation
 * read the way a reload reads it. The server is played here: the picture is a real PNG, served at
 * the conversation's attachment address as the server serves one.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/failed-send-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page, folded and opened, is saved there.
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
const WIDTHS = [390, 1000] as const;
const THEMES = ["light", "dark"] as const;
const FILE_READ = /^\/api\/v2\/organizations\/[^/]+\/attachments\/([^/]+)$/;
// The command that didn't work is not counted as run (`countedSteps`).
const WORK = "Read 1 file, ran 2 commands and tried to send 2 files";
const CARD = `figure[aria-label="File from the Bot: ${KITE_FILE.name}"]`;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "failed-send-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const browsers = new Map<string, Browser>();
let script: string;
let png: Buffer;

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
  // The picture, as a real PNG the card loads.
  const painter = browsers.values().next().value as Browser;
  const page = await painter.newPage({ viewport: { width: 640, height: 640 } });
  await page.setContent(
    `<body style="margin:0;width:100vw;height:100vh;background:linear-gradient(#bfe3ff,#fde7b0)"><div style="position:absolute;left:30%;top:20%;width:30%;height:34%;background:#7c3aed;transform:rotate(40deg)"></div></body>`,
  );
  png = await page.screenshot({ type: "png" });
  await page.close();
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  width: number,
  tool?: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 1100 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    const read = FILE_READ.exec(path);
    if (read?.[1] === KITE_FILE.attachmentId)
      return route.fulfill({
        status: 200,
        headers: { "content-type": "image/png" },
        body: route.request().method() === "HEAD" ? "" : png,
      });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${tool ? `?tool=${tool}` : ""}`);
  await page.locator(CARD).waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Styled again for what was drawn since, a line opened.
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe.skipIf(!asked)("a file a Bot tried to send that never arrived", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        for (const tool of [undefined, SEND_FILE_CONTENTS_TOOL])
          test(`is a row of the Bot's one line of work, and only the file that arrived is in view, in ${engine}, ${theme}, at ${width}px${tool ? ", sent by its contents" : ""}`, async () => {
            const page = await open(engine, theme, width, tool);
            const name = `failed-send-${tool ? "contents-" : ""}${engine}-${theme}-${width}`;
            try {
              await shoot(page, `${name}-folded`);
              // No miss stands as a line of its own.
              await expectSettled(() =>
                page.getByText("Didn't send a file").count(),
              ).toBe(0);
              await expectSettled(() =>
                page.getByText("Blocked: Send a file").count(),
              ).toBe(0);
              await expectSettled(() =>
                page.getByText("There's no file at", { exact: false }).count(),
              ).toBe(0);
              // The one line of work, then the file. The Bot got past every miss (it wrote the
              // file and sent it), so the line counts none of them (`recoveredSteps`).
              const line = page.getByText(WORK, { exact: true });
              await line.waitFor();
              await expectSettled(() =>
                page.getByText(/^\d+ issues?$/).count(),
              ).toBe(0);
              const words = (await page.locator("body").innerText()).replace(
                /\s+/g,
                " ",
              );
              expect(words).toContain(
                `I'll draw this myself as an illustration. ${WORK} `,
              );
              expect(words).toContain(`${WORK} ${KITE_FILE.name}`);
              // The line and the card sit in the chat column, nothing wider than the page.
              const overflow = await page.evaluate(
                () =>
                  document.documentElement.scrollWidth >
                  document.documentElement.clientWidth,
              );
              expect(overflow).toBe(false);

              // Opened, each miss is a row: what was tried, at what, and why nothing arrived.
              await line.click();
              const steps = page.getByRole("list", { name: "Tool steps" });
              await steps.waitFor();
              await expectSettled(() =>
                steps.getByText("Send a file").count(),
              ).toBe(2);
              await expectSettled(() =>
                steps.getByText("Blocked").count(),
              ).toBe(tool ? 2 : 1);
              await shoot(page, `${name}-opened`);
              // Each row fits its line at a phone's width: the reason is cut, not wrapped wide.
              const widest = await steps.evaluate(
                (list) => list.scrollWidth - list.clientWidth,
              );
              expect(widest).toBeLessThanOrEqual(1);
            } finally {
              await page.close();
            }
          }, 60_000);
});
