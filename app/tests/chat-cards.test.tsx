import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * The cards in a conversation are drawn as the design's long chat example draws them (Figma, UI Kit
 * "Chat", its example), from the scheme's tokens and the primitives' own sizes:
 *
 * - a card a Bot draws is the card's surface with 12px corners, 20px in, its title 14px semibold
 *   with a 12px line under it and no rule between the heading and the body, 16px above the body;
 *   its badge is the app's 20px Badge, a progress bar 8px and round under 12px words;
 * - a task the Bot started is the design's horizontal card: its state on a 44px tile and as a
 *   badge, its title 14px semibold, Go to thread a 40px button under the words;
 * - an app to connect is the same card, its mark on a 44px tile and Connect at the row's end;
 * - the starter tasks above the box are 32px pills in 14px words;
 * - a person's file is a 240px bubble in the person's own `secondary`, with the card's corners.
 *
 * Rendered in a real browser, because what a style comes to is the browser's to decide: the real
 * components on a page of their own (chat-cards.fixture.tsx), answered at the API's addresses, and
 * the stylesheet Tailwind's build of the app's own stylesheet for the page's classes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/chat-cards.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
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
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "chat-cards.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The chat loads a map library only when a Bot draws a map. Nothing here does.
    external: ["maplibre-gl"],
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

/**
 * Styles every class the page carries now, and two probes of the scheme's fills that the readings
 * compare colors against.
 */
async function style(page: Page) {
  const classes = await page.evaluate(() => {
    for (const fill of ["bg-secondary", "bg-muted", "bg-card"]) {
      const probe = document.createElement("div");
      probe.className = fill;
      probe.dataset.probe = fill;
      document.body.append(probe);
    }
    return [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]);
  });
  // CopilotKit's stylesheet, as main.tsx loads it: before the app's, so the app's classes win.
  await page.addStyleTag({
    content: readFileSync(
      Bun.resolveSync("@copilotkit/react-core/v2/styles.css", APP),
      "utf8",
    ),
  });
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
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
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

/** A page at `path`, served the bundled fixture; every API answer is the fixture's own. */
async function open(engine: string, path: string): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`${engine} did not launch`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    // The stylesheet comes after the first paint, and the box's border eases to its color: with
    // less motion asked for, it is there when it is read.
    reducedMotion: "reduce",
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/") || url.pathname.includes("."))
      return route.fulfill({ status: 404, json: { error: "not found" } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

describe.skipIf(!asked)("The cards in a conversation", () => {
  for (const engine of engines)
    test(`are drawn as the design's chat example, in ${engine}`, async () => {
      const page = await open(engine, "/");
      try {
        await page
          .locator('[data-part="files"] [title]')
          .first()
          .waitFor({ timeout: 20_000 });
        await page.locator("[data-app-access][data-state]").first().waitFor();
        await page.getByText("Needs you").waitFor();
        await page.getByRole("button", { name: "Chart Hacker News" }).waitFor();
        await style(page);
        const read = await page.evaluate(() => {
          const one = (selector: string, within: ParentNode = document) => {
            const found = within.querySelector(selector);
            if (!found) throw new Error(`no ${selector}`);
            return found as HTMLElement;
          };
          const part = (name: string) => one(`[data-part="${name}"]`);
          const fill = (name: string) =>
            getComputedStyle(one(`[data-probe="${name}"]`)).backgroundColor;
          const box = (element: Element) => element.getBoundingClientRect();
          const css = (element: Element) => getComputedStyle(element);

          const frame = one('[data-slot="gallery-frame"]', part("showRecord"));
          const heading = one("figcaption", frame);
          const title = one("p", heading);
          const caption = one("p + p", heading);
          const body = heading.nextElementSibling as HTMLElement;
          const progress = part("showProgress");
          const bar = one("li .rounded-full", progress);
          const label = one("li span", progress);

          const needs = one('[data-slot="task-card"]', part("task-needs"));
          const tile = needs.querySelector("span[aria-hidden]") as HTMLElement;
          const goTo = [...needs.querySelectorAll("a")].find((link) =>
            link.textContent?.includes("Go to thread"),
          );
          const state = [...needs.querySelectorAll('[data-slot="badge"]')].find(
            (badge) => badge.textContent === "Needs you",
          );
          if (!goTo) throw new Error("no Go to thread");

          const app = one("[data-app-access]", part("app-to-connect"));
          const mark = app.firstElementChild as HTMLElement;
          const name = one("p", app);
          const connect = one("button", app);

          const pills = [...part("suggestions").querySelectorAll("button")];
          const file = one('[data-part="files"] li > div');

          return {
            frame: {
              corner: css(frame).borderTopLeftRadius,
              inset: css(frame).paddingTop,
              card: css(frame).backgroundColor === fill("bg-card"),
              rule: css(heading).borderBottomWidth,
              title: [css(title).fontSize, css(title).fontWeight],
              caption: css(caption).fontSize,
              captionGap: Math.round(box(caption).top - box(title).bottom),
              bodyGap: Math.round(box(body).top - box(heading).bottom),
              // The record's status: the app's Badge, where it was a hand-drawn span.
              badge: Math.round(
                box(one("figcaption > div:last-child > *", frame)).height,
              ),
            },
            progress: {
              bar: Math.round(box(bar).height),
              round: css(bar).borderTopLeftRadius !== "0px",
              words: css(label).fontSize,
            },
            task: {
              corner: css(needs).borderTopLeftRadius,
              inset: css(needs).paddingTop,
              tile: Math.round(box(tile).width),
              title: [
                css(one("p", needs)).fontSize,
                css(one("p", needs)).fontWeight,
              ],
              // Its state is a badge, absent where the state was a line of words.
              badge: state ? Math.round(box(state).height) : null,
              button: Math.round(box(goTo).height),
            },
            app: {
              tile: Math.round(box(mark).width),
              title: css(name).fontWeight,
              // Connect sits on the row with the mark, not on a line under it.
              inRow:
                box(connect).top < box(mark).bottom &&
                box(connect).bottom > box(mark).top,
            },
            pills: pills.map((pill) => [
              Math.round(box(pill).height),
              css(pill).fontSize,
            ]),
            file: {
              width: Math.round(box(file).width),
              secondary: css(file).backgroundColor === fill("bg-secondary"),
              corner: css(file).borderTopLeftRadius,
            },
          };
        });
        expect(read).toEqual({
          frame: {
            corner: "12px",
            inset: "20px",
            card: true,
            rule: "0px",
            title: ["14px", "600"],
            caption: "12px",
            captionGap: 2,
            bodyGap: 16,
            badge: 20,
          },
          progress: { bar: 8, round: true, words: "12px" },
          task: {
            corner: "12px",
            inset: "20px",
            tile: 44,
            title: ["14px", "600"],
            badge: 20,
            button: 40,
          },
          app: { tile: 44, title: "600", inRow: true },
          pills: read.pills.map(() => [32, "14px"]),
          file: { width: 240, secondary: true, corner: "12px" },
        });
        expect(read.pills.length).toBeGreaterThan(0);
      } finally {
        await page.close();
      }
    }, 90_000);
});
