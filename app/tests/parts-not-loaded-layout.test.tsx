import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The note above an answer the Bot gave without parts that didn't load, in a real browser.
 *
 * A run goes on without an optional part of its Bot that failed to load or took too long, and says
 * which (`openbot.parts-not-loaded`); the conversation draws OpenBot's note above the answer, with the
 * screens that set the parts up, as Claude Code says an MCP server failed to connect and goes on.
 * parts-not-loaded-notice.test.tsx holds the behaviour; this is how it looks, in the app's stylesheet:
 * the app's outlined notice, as wide as the answer's column and starting where it starts, above it,
 * its words whole and its buttons inside it on a phone, and nothing sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/parts-not-loaded-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as parts-not-loaded-<case>-<engine>-<theme>-<width>.png,
 * before it is checked, so a failing look is there to see. The cases: three parts, two with a screen
 * to open, one part that took too long, one named in the plural, and a connector named.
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
const ANSWER = /^Here is what I can tell/;
/** Each note the fixture can draw (`?case=`): its words and its buttons. */
const CASES = {
  several: {
    words:
      "The Bot went on without its connectors, its skills and some of its tools, because they didn't load. It tries again with your next message. If this keeps happening, check the connection in Connectors.",
    buttons: ["Open Connectors", "Open Skills"],
  },
  one: {
    words:
      "The Bot went on without your memory, because it took too long to load. It tries again with your next message, so there's nothing you need to do.",
    buttons: ["Open Memory"],
  },
  skills: {
    words:
      "The Bot went on without its skills, because they didn't load. It tries again with your next message, so there's nothing you need to do.",
    buttons: ["Open Skills"],
  },
  named: {
    words:
      "The Bot couldn't reach Notion, so it went on without it. It tries again with your next message. If this keeps happening, check the connection in Connectors.",
    buttons: ["Open Connectors"],
  },
} as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "parts-not-loaded-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  kind: keyof typeof CASES,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}&case=${kind}`);
  await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-slot="message-arriving"]')].every(
      (row) => getComputedStyle(row).opacity === "1",
    ),
  );
  return page;
}

describe.skipIf(!asked)(
  "The note above an answer given without parts of the Bot",
  () => {
    for (const kind of Object.keys(CASES) as (keyof typeof CASES)[])
      for (const engine of engines)
        for (const theme of ["light", "dark"] as const)
          for (const window of [
            { width: 1000, height: 760 },
            { width: 360, height: 760 },
            { width: 320, height: 640 },
          ])
            test(`${kind}: is the app's notice, above the answer and as wide as its column, with its buttons inside it, in ${engine}, ${theme}, ${window.width}px`, async () => {
              const page = await open(engine, theme, window, kind);
              try {
                const note = page.locator('[data-row="parts-not-loaded"]');
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `parts-not-loaded-${kind}-${engine}-${theme}-${window.width}.png`,
                    ),
                  });
                }
                await expectSettled(() => note.count()).toBe(1);
                await expectSettled(() =>
                  note.locator('[data-slot="item-description"]').textContent(),
                ).toBe(CASES[kind].words);
                await expectSettled(() =>
                  note.getByRole("link").allTextContents(),
                ).toEqual([...CASES[kind].buttons]);
                const drawn = await note.evaluate((element) => {
                  const box = element.getBoundingClientRect();
                  const look = getComputedStyle(element);
                  const answer = [...document.querySelectorAll("p")].find((p) =>
                    p.textContent?.startsWith("Here is what I can tell"),
                  );
                  const below = answer?.getBoundingClientRect();
                  const words = element.querySelector(
                    '[data-slot="item-description"]',
                  );
                  const buttonsInside = [
                    ...element.querySelectorAll("a"),
                  ].every((link) => {
                    const at = link.getBoundingClientRect();
                    return at.left >= box.left && at.right <= box.right;
                  });
                  return {
                    above: below !== undefined && box.bottom <= below.top,
                    left: below ? Math.abs(box.left - below.left) <= 1 : false,
                    fits: box.left >= 0 && box.right <= innerWidth,
                    sideways: document.documentElement.scrollWidth > innerWidth,
                    outlined: look.borderTopStyle === "solid",
                    wordsWhole: words
                      ? words.scrollHeight <= words.clientHeight + 1
                      : false,
                    buttonsInside,
                  };
                });
                expect(drawn).toEqual({
                  above: true,
                  left: true,
                  fits: true,
                  sideways: false,
                  outlined: true,
                  wordsWhole: true,
                  buttonsInside: true,
                });
              } finally {
                await page.close();
              }
            }, 90_000);
  },
);
