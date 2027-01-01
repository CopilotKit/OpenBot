import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { botFinish } from "@/lib/finish";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's finish changed by asking a Bot, drawn as it is in a conversation, in a real browser: the
 * approval card while it waits, and the call's card once it ran, was refused or still runs
 * (bot-finish-card.fixture.tsx).
 *
 * What it holds: a finish is shown as the Bot's orb in the finish before and the one after, each
 * named as the picker names it ("Cobalt", "Onyx"), never as the stored key; a Bot nobody chose a
 * finish for is drawn in its seed's, and says it was automatic; the orbs stand in for the finish's
 * row, and the change's other rows stay under them; a refused change draws no orb; a call still
 * running draws the finish it asks for. In the app's stylesheet, light and dark, at a laptop's width
 * and a phone's: nothing scrolls sideways and every card is whole inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-finish-card.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each is saved as bot-finish-<engine>-<theme>-<width>.png.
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

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-finish-card.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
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
let script = "";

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
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="finish-done"] [data-settings-card]')
    .waitFor({ timeout: 15_000 });
  await page
    .locator('[data-part="approval-finish"] [data-slot="decision-card"]')
    .waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

type Face = {
  side: string;
  finish: string;
  name: string;
  /** The orb drawn, and whether one of its two paints is showing. */
  orb: string;
  shown: boolean;
};

type Drawn = {
  faces: Face[];
  rows: string[];
  text: string;
  inside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const box = part.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        faces: [...part.querySelectorAll("[data-finish-face]")].map((face) => {
          const orb = face.querySelector("[data-finish-orb]");
          return {
            side: face.getAttribute("data-finish-face") ?? "",
            finish: face.getAttribute("data-finish") ?? "",
            name: face.getAttribute("aria-label") ?? "",
            orb: orb?.getAttribute("data-finish-orb") ?? "",
            shown: [...(orb?.querySelectorAll("svg") ?? [])].some(
              (svg) => svg.getBoundingClientRect().width > 0,
            ),
          };
        }),
        rows: [...part.querySelectorAll("[data-setting]")].map(
          (row) => row.getAttribute("data-setting") ?? "",
        ),
        text: (part.textContent ?? "").replace(/\s+/g, " ").trim(),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("a Bot's finish, changed by asking a Bot", () => {
  // Scout has no finish of its own: it is drawn in the one its seed gives.
  const scoutsOwn = botFinish("scout", null).finish;
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`is shown as the Bot's orb before and after, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `bot-finish-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const cards = await read(page);
            for (const card of Object.values(cards))
              expect(card.inside).toBe(true);

            // Waiting on the person: Scout as its seed draws it, then in Gold, as a proposal.
            const waiting = cards["approval-finish"];
            expect(waiting?.faces).toEqual([
              {
                side: "before",
                finish: scoutsOwn.name,
                name: `Before: ${scoutsOwn.label}`,
                orb: scoutsOwn.name,
                shown: true,
              },
              {
                side: "after",
                finish: "gold",
                name: "Will be: Gold",
                orb: "gold",
                shown: true,
              },
            ]);
            expect(waiting?.text).toContain("Before, automatic");
            expect(waiting?.text).toContain('Draw "Scout" in Gold.');
            // The orbs say it: no row of words for the finish.
            expect(waiting?.rows).toEqual([]);

            // Changed: Cobalt to Onyx, by the names the picker uses, never the stored keys.
            const done = cards["finish-done"];
            expect(done?.faces.map((face) => [face.side, face.name])).toEqual([
              ["before", "Before: Cobalt"],
              ["after", "Now: Onyx"],
            ]);
            expect(done?.rows).toEqual([]);
            expect(done?.text).toContain("Changed");
            expect(done?.text).not.toContain("black");

            // A finish and a name in one change: the orbs, and the name's row under them.
            const both = cards["finish-and-name-done"];
            expect(both?.faces.map((face) => [face.side, face.finish])).toEqual(
              [
                ["before", scoutsOwn.name],
                ["after", "white"],
              ],
            );
            expect(both?.rows).toEqual(["Name"]);

            // Still running: the finish it asks for; what it was isn't known until it answers.
            expect(
              cards["finish-running"]?.faces.map((face) => face.name),
            ).toEqual(["Will be: Azure"]);

            // Refused: nothing changed, so no orb.
            const refused = cards["finish-refused"];
            expect(refused?.faces).toEqual([]);
            expect(refused?.text).toContain("You can't manage this Bot.");
          } finally {
            await page.close();
          }
        }, 90_000);
});
