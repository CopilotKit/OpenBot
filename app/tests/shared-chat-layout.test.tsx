import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A shared conversation holds the design's measurements in the new design (the design's `team`
 * scene and its stylesheet), in light and dark, wide and at a phone's width.
 *
 * Drawn in a real browser from the app's own components (shared-chat-layout.fixture.tsx): the
 * heading, the transcript and message box columns, another person's messages under their face and
 * name, the reader's sent bubble, a file row, the line saying which Bot is answering whom, and an
 * empty conversation's start.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/shared-chat-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * screen is saved as shared-<scene>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };
const SCENES = ["team", "asked", "empty"] as const;
/** What each scene has drawn once it is ready. */
const READY: Record<(typeof SCENES)[number], string> = {
  team: "[data-slot=answering-line]",
  asked: "[aria-label='Pending requests'] h3",
  empty: "[data-slot=group-start]",
};
type Scene = (typeof SCENES)[number];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "shared-chat-layout.fixture.tsx")],
    target: "browser",
    /*
     * The decision dock reaches the brand marks, which Vite gathers with `import.meta.glob`; this
     * bundler has no such thing, so a row here draws no mark, as shared-own-apps-browser does.
     */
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
const css = new Map<string, string>();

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
  scene: Scene,
  engine: string,
  theme: Theme,
  window: Window,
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
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/scene/${scene}`);
  await page.locator(READY[scene]).waitFor();
  const key = `${scene}-${window.width}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

/** An element's box and the type it draws. */
async function look(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        height: round(rect.height),
        width: round(rect.width),
        left: round(rect.left),
        // The width inside its padding: the column its contents get.
        inner: round(
          rect.width -
            Number.parseFloat(style.paddingLeft) -
            Number.parseFloat(style.paddingRight),
        ),
        size: style.fontSize,
        weight: style.fontWeight,
        line: Number.parseFloat(style.lineHeight),
        padding: `${style.paddingTop} ${style.paddingLeft}`,
        radius: Number.parseFloat(style.borderTopLeftRadius),
      };
    });
}

/** Where an element is on the page, to the tenth of a pixel. */
async function place(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        x: round(rect.x),
        y: round(rect.y),
        w: round(rect.width),
        h: round(rect.height),
      };
    });
}

describe.skipIf(!asked)("a shared conversation in the new design", () => {
  for (const scene of SCENES)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const page = await open(scene, engine, theme, size);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `shared-${scene}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });

              // #pageHeading: 15px at 610 on 22.5px; 16px on 20.8px on a phone.
              const heading = await look(page, "#pageHeading");
              expect([heading.size, heading.weight]).toEqual([
                phone ? "16px" : "15px",
                "610",
              ]);
              expect(heading.line).toBeCloseTo(phone ? 20.8 : 22.5, 1);

              /*
               * .cHead (geometry "multi" and "takeover"): the rails toggle 16px in and 12px down,
               * 32px square, then #location (here Back to its Bot) 6px after it, at 54px and in line
               * with it. On a phone the 44px toggle is 8px in and 5px down, and #location starts at
               * 52px. The title is never drawn under the toggle.
               */
              const toggle = await place(page, ".shell-rails-toggle");
              expect(toggle).toEqual(
                phone
                  ? { x: 8, y: 5, w: 44, h: 44 }
                  : { x: 16, y: 12, w: 32, h: 32 },
              );
              const back = await place(page, "[aria-label='Back to Courier']");
              expect([back.x, back.y, back.h]).toEqual(
                phone ? [52, 5, 44] : [54, 12, 32],
              );
              const title = await place(page, "#pageHeading");
              expect(title.x).toBeGreaterThanOrEqual(toggle.x + toggle.w);

              // .mainReply: the transcript 688px wide; 18px off each edge on a phone.
              const transcript = await look(page, "[data-transcript-column]");
              expect(transcript.inner).toBe(phone ? 354 : 688);
              // #composeStack: the box's column 896px wide; 12px off each edge on a phone.
              const box = await look(page, "[data-slot=composer-column]");
              expect(box.inner).toBe(phone ? 366 : 896);

              // #composer: the design's glass box, as a conversation with one Bot has it. One row,
              // 54px tall with 28px corners, the column's full 896px; a phone's two rows, 103px, 26px.
              const glass = await look(
                page,
                "[data-slot=composer][data-glass]",
              );
              expect([glass.width, glass.height, glass.radius]).toEqual(
                phone ? [366, 103, 26] : [896, 54, 28],
              );
              // #attach then #tagBot at the bar's start: + 34px, 12px in from the box's edge, and @
              // 29px a pixel after it; each 44px on a phone.
              const plus = await look(
                page,
                "[data-glass] [data-slot=composer-attach]",
              );
              const mention = await look(
                page,
                "[data-glass] [data-slot=composer-mention]",
              );
              expect([plus.width, mention.width]).toEqual(
                phone ? [44, 44] : [34, 29],
              );
              if (!phone) {
                expect(plus.left - glass.left).toBe(12);
                expect(mention.left - plus.left).toBe(35);
              }

              if (scene === "asked") {
                // #requestDock: the question Courier asked me, above the box in its column, its
                // choices to press; and the box is a message to the group, not its answer.
                const dock = await look(
                  page,
                  "[aria-label='Pending requests']",
                );
                expect(dock.width).toBe(phone ? 366 : 896);
                await page
                  .getByRole("button", { name: "My address" })
                  .waitFor();
                await page
                  .getByRole("textbox", { name: "Message the group" })
                  .waitFor();
                return;
              }

              if (scene === "empty") {
                // .groupStart: 15px muted words under the Bots' 28px orbs.
                const start = await look(page, "[data-slot=group-start] p");
                expect(start.size).toBe("15px");
                const orb = await look(
                  page,
                  "[data-slot=group-start-orbs] > span",
                );
                expect(orb.height).toBe(28);
                return;
              }

              // #log .speaker: 13.5px at 560; .personFace 25px, 10px at 550.
              const speaker = await look(page, "[data-slot=speaker]");
              expect([speaker.size, speaker.weight]).toEqual(["13.5px", "560"]);
              const face = await look(
                page,
                "[data-slot=speaker] [data-slot=person-face]",
              );
              expect([face.width, face.height, face.size, face.weight]).toEqual(
                [25, 25, "10px", "550"],
              );
              // #log: 15.5px on 1.62; 16px on 1.55 on a phone.
              const words = await look(page, "[data-slot=person-message] p");
              expect(words.size).toBe(phone ? "16px" : "15.5px");
              expect(words.line).toBeCloseTo(phone ? 24.8 : 25.11, 1);

              // .tagText, for a person (morgan) and a Bot (atlas) mentioned in Ines's words: 24px
              // tall, 3px 4px inside, a 16px mark then the name, 14px at 545. Its line is the bottom
              // of the mark, set 3px below the words' line (vertical-align: -3px), so the chip's
              // centre sits on their cap height: the mark's bottom 3px under the words' baseline.
              for (const who of ["morgan", "atlas"]) {
                const chip = `[data-slot=person-message] [data-mention=${who}]`;
                const box = await look(page, chip);
                expect([box.height, box.padding, box.size]).toEqual([
                  24,
                  "3px 4px",
                  "14px",
                ]);
                const name = await look(page, `${chip} b`);
                expect(name.weight).toBe("545");
                const placed = await page
                  .locator(chip)
                  .first()
                  .evaluate((element) => {
                    const mark = element.firstElementChild as Element;
                    // A zero-sized inline block sits with its bottom on the words' baseline.
                    const probe = document.createElement("span");
                    probe.style.cssText =
                      "display:inline-block;width:0;height:0;vertical-align:baseline";
                    element.after(probe);
                    const markBox = mark.getBoundingClientRect();
                    const baseline = probe.getBoundingClientRect().bottom;
                    probe.remove();
                    return {
                      mark: [
                        Math.round(markBox.width),
                        Math.round(markBox.height),
                      ],
                      below: Math.round((markBox.bottom - baseline) * 10) / 10,
                    };
                  });
                expect(placed.mark).toEqual([16, 16]);
                expect(placed.below).toBeCloseTo(3, 0);
                // Filled in both schemes (mention-chip.css), never a bare name on the page.
                const fill = await page
                  .locator(chip)
                  .first()
                  .evaluate(
                    (element) => getComputedStyle(element).backgroundColor,
                  );
                expect(fill).not.toBe("rgba(0, 0, 0, 0)");
              }

              // .replyBubble: 24px corners, 11px by 17px, 15.5px on 24.49px; 22px, 10px by 15px,
              // 16px on 23.84px on a phone.
              const bubble = await look(page, "[data-slot=sent-message] > div");
              expect(bubble.radius).toBe(phone ? 22 : 24);
              expect(bubble.padding).toBe(phone ? "10px 15px" : "11px 17px");
              expect(bubble.size).toBe(phone ? "16px" : "15.5px");
              expect(bubble.line).toBeCloseTo(phone ? 23.84 : 24.49, 1);

              // .messageFile: at most 315px wide, 3px corners.
              const file = await look(page, "[data-slot=message-file]");
              expect(file.width).toBeLessThanOrEqual(315);
              expect(file.radius).toBe(3);

              // Who is driving, in #driverBar's look: 38px tall, 44px on a phone, 14px words.
              const answering = await look(page, "[data-slot=answering-line]");
              expect(answering.height).toBe(phone ? 44 : 38);
              const said = await look(page, "[data-slot=answering-line] > div");
              expect(said.size).toBe("14px");

              // Mention someone opens the @ list, people first, as typing @ does.
              await page
                .getByRole("button", { name: "Mention someone" })
                .click();
              const options = page
                .getByRole("listbox", { name: "@ suggestions" })
                .getByRole("option");
              await options.first().waitFor();
              const offered = await options.allTextContents();
              expect(
                offered.map((name) =>
                  name.includes("Ines Duarte")
                    ? "person"
                    : /Courier|Atlas/.test(name)
                      ? "bot"
                      : name,
                ),
              ).toEqual(["person", "bot", "bot"]);
            } finally {
              await page.close();
            }
          }, 60_000);
});
