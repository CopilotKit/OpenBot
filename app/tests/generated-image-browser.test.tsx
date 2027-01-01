import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { PICTURES, SIZES } from "./generated-image-browser.data";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The picture card a Bot's `generate_image` call draws, in a real browser, beside the card a file the
 * Bot sent already draws: the same corners, border and fill, the picture loaded and opening full
 * size, every state fitting the chat column at a phone's width and a desktop's, in both themes.
 *
 * Drawn from the real transcript, the app's own renderers and its stylesheet, with a conversation
 * read the way a reload reads it. The server is played here: each picture is a real PNG, served at
 * the conversation's attachment address as the server serves one.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/generated-image-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the page, each card, the lightbox and the paint-in are saved there.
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
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const WIDTHS = [390, 1000] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const FILE_READ = /^\/api\/v2\/organizations\/[^/]+\/attachments\/([^/]+)$/;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "generated-image-browser.fixture.tsx")],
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

/*
 * The pictures, as real PNGs: each one drawn by the browser at its own size and saved as a
 * screenshot, so the card loads, measures and opens a real image of that shape.
 */
const ART: Record<keyof typeof PICTURES, string> = {
  logo: `<div style="position:absolute;inset:0;background:linear-gradient(#0f4c4c,#2f8f86 55%,#f3e6c8 55%)"></div>
    <div style="position:absolute;left:50%;top:43%;width:46%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;background:repeating-linear-gradient(#f6d58a 0 7%,transparent 7% 10%)"></div>
    <div style="position:absolute;left:-10%;right:-10%;top:52%;height:40%;border-radius:50% 50% 0 0;background:#1f6f68"></div>
    <div style="position:absolute;left:30%;right:-30%;top:60%;height:40%;border-radius:50% 50% 0 0;background:#145552"></div>
    <div style="position:absolute;left:0;right:0;bottom:9%;text-align:center;font:700 9vw Georgia,serif;letter-spacing:.08em;color:#f3e6c8">OFFSITE 2026</div>`,
  banner: `<div style="position:absolute;inset:0;background:linear-gradient(#0f4c4c,#2f8f86 62%,#f3e6c8 62%)"></div>
    <div style="position:absolute;left:22%;top:52%;width:22%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;background:repeating-linear-gradient(#f6d58a 0 7%,transparent 7% 10%)"></div>
    <div style="position:absolute;left:-10%;right:30%;top:58%;height:50%;border-radius:50% 50% 0 0;background:#1f6f68"></div>
    <div style="position:absolute;left:35%;right:-15%;top:66%;height:50%;border-radius:50% 50% 0 0;background:#145552"></div>
    <div style="position:absolute;right:6%;top:24%;text-align:right;font:700 7vw Georgia,serif;letter-spacing:.08em;color:#f3e6c8">OFFSITE<br>2026</div>`,
  poster: `<div style="position:absolute;inset:0;background:linear-gradient(#123f45,#2f8f86 58%,#f3e6c8 58%)"></div>
    <div style="position:absolute;left:50%;top:40%;width:58%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;background:repeating-linear-gradient(#f6a86b 0 7%,transparent 7% 10%)"></div>
    <div style="position:absolute;left:-20%;right:10%;top:50%;height:35%;border-radius:50% 50% 0 0;background:#1f6f68"></div>
    <div style="position:absolute;left:25%;right:-25%;top:57%;height:35%;border-radius:50% 50% 0 0;background:#145552"></div>
    <div style="position:absolute;left:0;right:0;top:6%;text-align:center;font:700 14vw Georgia,serif;letter-spacing:.06em;color:#f3e6c8">OFFSITE</div>`,
  chart: `<div style="position:absolute;inset:0;background:#fff;font:600 28px system-ui;color:#222;padding:48px">Q3 revenue
    <div style="position:absolute;left:80px;right:60px;bottom:80px;top:150px;display:flex;align-items:flex-end;gap:60px;border-bottom:3px solid #bbb">
    <div style="flex:1;height:55%;background:#6366f1;border-radius:8px 8px 0 0"></div>
    <div style="flex:1;height:72%;background:#6366f1;border-radius:8px 8px 0 0"></div>
    <div style="flex:1;height:90%;background:#6366f1;border-radius:8px 8px 0 0"></div></div></div>`,
};

const browsers = new Map<string, Browser>();
const pngs = new Map<string, Buffer>();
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
  const painter = browsers.values().next().value as Browser;
  for (const [key, picture] of Object.entries(PICTURES)) {
    const page = await painter.newPage({
      viewport: { width: picture.width, height: picture.height },
    });
    await page.setContent(
      `<body style="margin:0;position:relative;width:100vw;height:100vh;overflow:hidden">${ART[key as keyof typeof PICTURES]}</body>`,
    );
    pngs.set(picture.id, await page.screenshot({ type: "png" }));
    await page.close();
  }
  // Each size: a cream ground, a teal edge on all four sides and an orange sun in the middle, so a
  // picture cut, squashed or pushed off-centre shows in a screenshot.
  for (const size of Object.values(SIZES)) {
    const page = await painter.newPage({
      viewport: { width: size.width, height: size.height },
    });
    await page.setContent(
      `<body style="margin:0;position:relative;width:100vw;height:100vh;overflow:hidden;background:#f3e6c8;box-shadow:inset 0 0 0 max(2px,6vmin) #145552"><div style="position:absolute;left:50%;top:50%;width:50vmin;height:50vmin;transform:translate(-50%,-50%);border-radius:50%;background:#e8782a"></div></body>`,
    );
    pngs.set(size.id, await page.screenshot({ type: "png" }));
    await page.close();
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Every class now on the page. */
function classesOn(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
}

/** Styled for everything now on the page, as the app's build styles it. */
async function style(page: Page) {
  await page.addStyleTag({ content: await stylesheet(await classesOn(page)) });
  await page.evaluate(() => document.fonts.ready);
}

/**
 * Every class the card's source names, in any state. The paint-in is drawn before anything could be
 * read off the page, so its stylesheet is built from the source, as Tailwind builds the app's.
 */
function cardClasses(): string[] {
  const source = readFileSync(
    join(APP, "src", "components", "channels", "generated-image-card.tsx"),
    "utf8",
  );
  return [...new Set(source.match(/[A-Za-z0-9_:./[\]()%-]+/g) ?? [])];
}

/**
 * What the browser's console said failed to draw on each page. FOUND BY THE END-TO-END TEST: while a
 * call's arguments streamed, every draw of the card being made threw "is not iterable" and the
 * transcript logged "[gallery] a component failed to render generate_image". Every page here must
 * end with nothing in it.
 */
const cardFailures = new WeakMap<Page, string[]>();

async function open(
  engine: string,
  theme: Theme,
  width: number,
  options: {
    only?: string;
    motion?: "reduce" | "no-preference";
    /** A stylesheet in the page from the start, so a paint-in is styled from its first frame. */
    css?: string;
    /** What on the page says it has drawn; the card being made unless said. */
    ready?: string;
    /** The window's height, when the conversation is taller than the default's. */
    height?: number;
  } = {},
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    // Tall enough that the whole conversation is in view, and no control over the cards.
    viewport: { width, height: options.height ?? (options.only ? 900 : 3200) },
    colorScheme: theme,
    reducedMotion: options.motion ?? "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  // Every card that failed to draw, as the transcript reports it in the browser's console.
  const failed: string[] = [];
  cardFailures.set(page, failed);
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /failed to render|not iterable/.test(message.text())
    )
      failed.push(message.text());
  });
  page.on("pageerror", (error) => {
    if (/not iterable/.test(String(error))) failed.push(String(error));
  });
  // How the card being made looks the moment it is put on the page, before anything moves.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const card = document.querySelector(
        'figure[aria-label="Making the image"]',
      );
      if (!card) return;
      observer.disconnect();
      (window as { firstLook?: string }).firstLook =
        `${getComputedStyle(card).borderTopStyle} ${card.querySelector(".image-painting") ? "painting" : "placeholder"}`;
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // A stored picture, as the server serves an attachment: its type, and its bytes.
    const read = FILE_READ.exec(path);
    const png = read ? pngs.get(read[1] ?? "") : undefined;
    if (png)
      return route.fulfill({
        status: 200,
        headers: { "content-type": "image/png" },
        body: route.request().method() === "HEAD" ? "" : png,
      });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${options.css ? `<style>${options.css}</style>` : ""}</head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${options.only ? `?only=${options.only}` : ""}`);
  await page
    .locator(options.ready ?? 'figure[aria-label="Making the image"]')
    .waitFor({ timeout: 15_000 });
  if (!options.css) await style(page);
  return page;
}

const LOGO = `figure[aria-label="Picture from the Bot: ${PICTURES.logo.name}"]`;
const BANNER = `figure[aria-label="Picture from the Bot: ${PICTURES.banner.name}"]`;
const SENT = `figure[aria-label="File from the Bot: ${PICTURES.chart.name}"]`;
const MAKING = 'figure[aria-label="Making the image"]';
const VERIFY = '[role="note"][aria-label="The image model needs verification"]';
const REFUSED = '[role="note"][aria-label="The image model turned this down"]';
const FAILED = '[role="note"][aria-label="Couldn\'t make the image"]';
const LIMIT = '[role="note"][aria-label="Image limit reached"]';

describe.skipIf(!asked)("a picture a Bot made, in the conversation", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`every state reads as the app's own card and fits the column, in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width);
          try {
            // Both pictures loaded, at their own shape.
            for (const card of [LOGO, BANNER]) {
              const img = page.locator(`${card} img`);
              await img.waitFor();
              await page.waitForFunction((selector) => {
                const element = document.querySelector(
                  selector,
                ) as HTMLImageElement | null;
                return (
                  element?.complete === true &&
                  element.naturalWidth > 0 &&
                  getComputedStyle(element).opacity === "1"
                );
              }, `${card} img`);
            }
            await still(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `conversation-${engine}-${theme}-${width}.png`,
                ),
                fullPage: true,
              });
              for (const [name, selector] of [
                ["sent-file", SENT],
                ["made-first", LOGO],
                ["made-landscape", BANNER],
                ["needs-verification", VERIFY],
                ["refused", REFUSED],
                ["failed", FAILED],
                ["limit-reached", LIMIT],
                ["making", MAKING],
              ] as const) {
                const card = page.locator(selector);
                await card.scrollIntoViewIfNeeded();
                await card.screenshot({
                  path: join(shots, `${name}-${engine}-${theme}-${width}.png`),
                });
              }
            }

            const box = (selector: string) =>
              page.locator(selector).evaluate((element) => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                return {
                  left: rect.left,
                  right: rect.right,
                  width: rect.width,
                  height: rect.height,
                  radius: style.borderTopLeftRadius,
                  border: style.borderTopColor,
                  fill: style.backgroundColor,
                };
              });
            const sent = await box(SENT);
            const logo = await box(LOGO);
            const banner = await box(BANNER);
            const making = await box(MAKING);
            // The sent file's card, to the corner, the border and the fill.
            for (const card of [logo, banner, making]) {
              expect(card.radius).toBe(sent.radius);
              expect(card.border).toBe(sent.border);
              expect(card.fill).toBe(sent.fill);
            }
            await expectSettled(() =>
              page.locator(LIMIT).textContent(),
            ).toContain("It resets tomorrow at");
            for (const selector of [VERIFY, REFUSED, FAILED, LIMIT]) {
              const note = await box(selector);
              expect(note.radius).toBe(sent.radius);
              expect(note.fill).toBe(sent.fill);
              expect(note.right).toBeLessThanOrEqual(width);
            }
            // As wide as a sent file's card, never wider than the window.
            expect(Math.round(logo.width)).toBe(Math.round(sent.width));
            expect(logo.right).toBeLessThanOrEqual(width);
            // The portrait being made is narrower, so it never stands taller than the column allows.
            expect(making.width).toBeLessThan(logo.width + 0.5);
            const placeholder = await page
              .locator(`${MAKING} [style*="aspect-ratio"]`)
              .evaluate((element) => element.getBoundingClientRect());
            expect(placeholder.height / placeholder.width).toBeCloseTo(1.5, 1);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);

            // The first picture names the others, once; the second doesn't.
            await expectSettled(() =>
              page.locator(LOGO).textContent(),
            ).toContain(
              "You can also ask for Nano Banana 2 or Grok Imagine by name.",
            );
            await expectSettled(() =>
              page.locator(BANNER).textContent(),
            ).not.toContain("You can also ask for");
            await expectSettled(() =>
              page.locator(LOGO).textContent(),
            ).toContain("GPT Image 2 · 1024 × 1024");

            // Download saves the stored picture under its name.
            const download = page.locator(
              `${LOGO} a[aria-label="Download ${PICTURES.logo.name}"]`,
            );
            await expectSettled(() => download.getAttribute("download")).toBe(
              PICTURES.logo.name,
            );
            await expectSettled(() => download.getAttribute("href")).toMatch(
              new RegExp(`/attachments/${PICTURES.logo.id}$`),
            );
            await expectSettled(() =>
              page.locator(`${VERIFY} a`).getAttribute("href"),
            ).toBe("https://platform.openai.com/settings/organization/general");

            // A click opens it full screen, in the lightbox the person's own pictures use.
            await page
              .locator(
                `${LOGO} button[aria-label="Open ${PICTURES.logo.name}"]`,
              )
              .click();
            const dialog = page.getByRole("dialog");
            await dialog.waitFor();
            // The lightbox's own classes arrive with it.
            await style(page);
            const full = dialog.locator("img");
            await full.waitFor();
            await page.waitForFunction(() => {
              const element = document.querySelector(
                '[role="dialog"] img',
              ) as HTMLImageElement | null;
              return element?.complete && element.naturalWidth > 0;
            });
            await still(page);
            if (shots)
              await page.screenshot({
                path: join(shots, `lightbox-${engine}-${theme}-${width}.png`),
              });
            const fullBox = await full.boundingBox();
            expect(fullBox?.width ?? 0).toBeGreaterThan(logo.width * 0.9);
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "detached" });
            expect(cardFailures.get(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 120_000);

  for (const engine of engines)
    for (const theme of THEMES)
      test(`a picture being made paints in, frame first, in ${engine}, ${theme}`, async () => {
        // The page's own classes, read once drawn still, and every class the card can take.
        const first = await open(engine, theme, 390, { only: "making" });
        const css = await stylesheet([
          ...(await classesOn(first)),
          ...cardClasses(),
        ]);
        await first.close();
        const page = await open(engine, theme, 390, {
          only: "making",
          motion: "no-preference",
          css,
        });
        try {
          const card = page.locator(MAKING);
          // Each frame's look, from the first: the frame dashed, then filled, then drawn.
          const looks: string[] = [];
          for (let frame = 0; frame < 6; frame += 1) {
            const look = await card.evaluate(
              (element) =>
                `${getComputedStyle(element).borderTopStyle} ${element.querySelector(".image-painting") ? "painting" : "placeholder"}`,
            );
            looks.push(look);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await card.screenshot({
                path: join(
                  shots,
                  `making-paint-${frame}-${engine}-${theme}.png`,
                ),
                animations: "allow",
              });
            }
            await page.waitForTimeout(120);
          }
          // Drawn as an outline first, and as the card with the light moving across it in the end.
          expect(
            await page.evaluate(
              () => (window as { firstLook?: string }).firstLook,
            ),
          ).toBe("dashed placeholder");
          expect(looks.at(-1)).toBe("solid painting");
          if (shots)
            await card.screenshot({
              path: join(shots, `making-painted-${engine}-${theme}.png`),
            });
          await expectSettled(() => card.textContent()).toContain(
            "Making the image",
          );
          await expectSettled(() => card.textContent()).toContain(
            "A tall poster for the offsite's evening",
          );
          await expectSettled(() => card.getAttribute("aria-busy")).toBe(
            "true",
          );
          expect(cardFailures.get(page)).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`a picture being made draws from arguments still arriving, square until its shape is whole, in ${engine}`, async () => {
      const page = await open(engine, "light", 390, { only: "streaming" });
      try {
        const shape = () =>
          page
            .locator(`${MAKING} [style*="aspect-ratio"]`)
            .evaluate((element) => (element as HTMLElement).style.aspectRatio);
        // Nothing yet, half the prompt, the prompt and "po", then "portr": square all the while.
        expect(await shape()).toBe("1 / 1");
        for (let piece = 1; piece <= 3; piece += 1) {
          await page.evaluate(() =>
            (window as { nextPiece?: () => void }).nextPiece?.(),
          );
          await still(page);
          expect(await shape()).toBe("1 / 1");
          await expectSettled(() => page.locator(MAKING).count()).toBe(1);
        }
        // The whole word: the card takes the portrait's shape.
        await page.evaluate(() =>
          (window as { nextPiece?: () => void }).nextPiece?.(),
        );
        await page.waitForFunction(
          (selector) =>
            (
              document.querySelector(
                `${selector} [style*="aspect-ratio"]`,
              ) as HTMLElement | null
            )?.style.aspectRatio === "2 / 3",
          MAKING,
        );
        await expectSettled(() => page.locator(MAKING).textContent()).toContain(
          "A tall poster for the offsite's evening",
        );
        await expectSettled(() => page.getByText(/Couldn't show/).count()).toBe(
          0,
        );
        expect(cardFailures.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * FOUND BY THE END-TO-END TEST: in a group, a Bot's picture was a sent file's card, small and
   * letterboxed under "WebP image · 1.6 MB". The real GroupChat, as its API answers it, draws the
   * reply's picture as the picture card: across the card at its own shape, its size read from the
   * picture since the server gives none, opening full size.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`a Bot's picture in a group is the picture card, in ${engine}, ${theme}, at ${width}px`, async () => {
          const POSTER = `figure[aria-label="Picture from the Bot: ${PICTURES.poster.name}"]`;
          const page = await open(engine, theme, width, {
            only: "group",
            ready: POSTER,
          });
          try {
            await page.waitForFunction((selector) => {
              const element = document.querySelector(
                `${selector} img`,
              ) as HTMLImageElement | null;
              return (
                element?.complete === true &&
                element.naturalWidth > 0 &&
                getComputedStyle(element).opacity === "1"
              );
            }, POSTER);
            await style(page);
            await still(page);
            const card = page.locator(POSTER);
            // Its size, from the picture itself.
            await expectSettled(() => card.textContent()).toContain(
              "PNG image · 1024 × 1536",
            );
            // The picture fills the card's width at its own shape: nothing letterboxed beside it.
            const fit = await card.evaluate((figure) => {
              const img = figure.querySelector("img") as HTMLImageElement;
              const box = img.getBoundingClientRect();
              return {
                card: figure.getBoundingClientRect().width,
                img: box.width,
                ratio: box.height / box.width,
              };
            });
            expect(Math.abs(fit.img - (fit.card - 2))).toBeLessThan(1.5);
            expect(fit.ratio).toBeCloseTo(1.5, 1);
            // Inside the Bot's reply, in the same lightbox, with Download.
            await expectSettled(() =>
              page
                .locator(`[data-speaker="general-assistant"] ${POSTER}`)
                .count(),
            ).toBe(1);
            await expectSettled(() =>
              card
                .locator(`a[aria-label="Download ${PICTURES.poster.name}"]`)
                .getAttribute("download"),
            ).toBe(PICTURES.poster.name);
            await expectSettled(() =>
              page.locator('figure[aria-label^="File from the Bot"]').count(),
            ).toBe(0);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `group-${engine}-${theme}-${width}.png`),
              });
              await page
                .locator('[data-speaker="general-assistant"]')
                .screenshot({
                  path: join(
                    shots,
                    `group-reply-${engine}-${theme}-${width}.png`,
                  ),
                });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            expect(cardFailures.get(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

  /*
   * FOUND IN USE: a 64 × 64 picture imported from ChatGPT was drawn at its own 64 pixels in the top
   * left corner of an empty grey square the width of the card, while a sent file's card scaled the
   * same PNG to fit. Every picture, tiny to huge, very wide to very tall, with its size given or read
   * once it loads, fills its frame, centred, and the card fits the column with its caption whole.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of [320, ...WIDTHS])
        test(`a picture of any size or shape fills its frame, centred, in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width, {
            only: "sizes",
            ready: `figure[aria-label="Picture from the Bot: ${SIZES.tiny.name}"]`,
            // Every card in view at once, so each is measured and seen where it is drawn.
            height: 6000,
          });
          try {
            const count = Object.keys(SIZES).length;
            await page.waitForFunction(
              (expected) => {
                const images = [
                  ...document.querySelectorAll(
                    'figure[data-generated-image="made"] img',
                  ),
                ] as HTMLImageElement[];
                return (
                  images.length === expected &&
                  images.every(
                    (image) =>
                      image.complete &&
                      image.naturalWidth > 0 &&
                      getComputedStyle(image).opacity === "1",
                  )
                );
              },
              count,
              { timeout: 15_000 },
            );
            await style(page);
            await still(page);
            const cards = await page.evaluate(() =>
              [
                ...document.querySelectorAll(
                  'figure[data-generated-image="made"]',
                ),
              ].map((figure) => {
                const image = figure.querySelector("img") as HTMLImageElement;
                const frame = (
                  figure.firstElementChild as HTMLElement
                ).getBoundingClientRect();
                const box = image.getBoundingClientRect();
                // The picture as the browser draws it inside the img: `object-fit: contain`, centred.
                const scale = Math.min(
                  box.width / image.naturalWidth,
                  box.height / image.naturalHeight,
                );
                const download = (
                  figure.querySelector(
                    'a[aria-label^="Download"]',
                  ) as HTMLElement
                ).getBoundingClientRect();
                const card = figure.getBoundingClientRect();
                return {
                  name: figure.getAttribute("aria-label"),
                  natural: [image.naturalWidth, image.naturalHeight],
                  fit: getComputedStyle(image).objectFit,
                  frame: {
                    width: frame.width,
                    height: frame.height,
                    x: frame.left + frame.width / 2,
                    y: frame.top + frame.height / 2,
                  },
                  drawn: {
                    width: image.naturalWidth * scale,
                    height: image.naturalHeight * scale,
                    x: box.left + box.width / 2,
                    y: box.top + box.height / 2,
                  },
                  card: { left: card.left, right: card.right },
                  download: { left: download.left, right: download.right },
                  // The caption's lines that are cut short with "…" rather than shown whole.
                  cut: [...figure.querySelectorAll("figcaption .truncate")]
                    .filter((line) => line.scrollWidth > line.clientWidth + 1)
                    .map((line) => line.textContent),
                };
              }),
            );
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `sizes-${engine}-${theme}-${width}.png`),
                fullPage: true,
              });
              for (const size of Object.values(SIZES)) {
                await page
                  .locator(
                    `figure[aria-label="Picture from the Bot: ${size.name}"]`,
                  )
                  .screenshot({
                    path: join(
                      shots,
                      `size-${size.name.replace(".png", "")}-${engine}-${theme}-${width}.png`,
                    ),
                  });
              }
            }
            expect(cards.length).toBe(count);
            for (const card of cards) {
              const size = Object.values(SIZES).find(
                (each) => card.name === `Picture from the Bot: ${each.name}`,
              );
              const label = `${card.name} at ${width}px`;
              if (!size) throw new Error(`no size for ${label}`);
              // The real picture, at its own size.
              expect(card.natural, label).toEqual([size.width, size.height]);
              expect(card.fit, label).toBe("contain");
              // Centred in its frame.
              expect(Math.abs(card.drawn.x - card.frame.x), label).toBeLessThan(
                1,
              );
              expect(Math.abs(card.drawn.y - card.frame.y), label).toBeLessThan(
                1,
              );
              // Scaled to the frame: edge to edge across its width, or top to bottom.
              const across = card.drawn.width / card.frame.width;
              const down = card.drawn.height / card.frame.height;
              expect(Math.max(across, down), label).toBeGreaterThan(0.99);
              // No empty frame: the frame is the picture's shape, unless the picture is too tall for
              // the narrowest card a caption fits in (18rem), and then the frame is that card's at
              // the tallest a picture stands (28rem), the picture top to bottom in it.
              const ratio = size.width / size.height;
              const frameRatio = card.frame.width / card.frame.height;
              if (Math.abs(frameRatio - ratio) > 0.02) {
                expect(ratio, label).toBeLessThan(18 / 28);
                expect(Math.abs(frameRatio - 18 / 28), label).toBeLessThan(
                  0.01,
                );
              } else {
                expect(
                  Math.abs(card.drawn.width - card.frame.width),
                  label,
                ).toBeLessThan(1.5);
              }
              expect(
                Math.abs(card.drawn.height - card.frame.height),
                label,
              ).toBeLessThan(1.5);
              // Never taller than a picture may stand in the column (28rem).
              expect(card.frame.height, label).toBeLessThan(448.5);
              // The card and its Download button in the window.
              expect(card.card.right, label).toBeLessThanOrEqual(width);
              expect(card.download.left, label).toBeGreaterThanOrEqual(
                card.card.left,
              );
              expect(card.download.right, label).toBeLessThanOrEqual(
                card.card.right,
              );
              // What it is, the model and the size read whole, the narrowest card included.
              expect(card.cut, label).toEqual([]);
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            expect(cardFailures.get(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

  /*
   * FOUND BY THE END-TO-END TEST: with no image model, the card's way to fix it read "Open 127.0.0.1"
   * and opened OpenBot's own settings in a new tab. It says what to do, and opens the page in place.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`no image model offers to connect one and opens the settings in place, in ${engine}, ${theme}, at ${width}px`, async () => {
          const NOTE = '[role="note"][aria-label="No image model to use"]';
          const page = await open(engine, theme, width, {
            only: "no-model",
            ready: NOTE,
          });
          try {
            await still(page);
            const fix = page.locator(NOTE).getByRole("button");
            await expectSettled(() => fix.textContent()).toBe(
              "Connect an image model",
            );
            // Never named by its address.
            await expectSettled(() =>
              page.locator(NOTE).textContent(),
            ).not.toContain(new URL(page.url()).host);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.locator(NOTE).screenshot({
                path: join(shots, `no-model-${engine}-${theme}-${width}.png`),
              });
            }
            const tabs = page.context().pages().length;
            await fix.click();
            await page.waitForFunction(
              () =>
                (window as { appPath?: () => string }).appPath?.() ===
                "/settings/ai-providers",
              undefined,
            );
            // In place: no new tab, and the page was not loaded again.
            expect(page.context().pages().length).toBe(tabs);
            expect(new URL(page.url()).pathname).toBe("/");
            expect(cardFailures.get(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

  /*
   * FOUND BY THE END-TO-END TEST: a picture the Stock Picture Agent made when the General Assistant
   * asked sat under the asked Bot's words at the column's edge, outside its block. Its edge is the
   * words' edge now, inside that Bot's answer.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`a picture another Bot made when asked sits inside its answer, in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width, {
            only: "handoff",
            ready: LOGO,
          });
          try {
            await page.waitForFunction((selector) => {
              const element = document.querySelector(
                `${selector} img`,
              ) as HTMLImageElement | null;
              return element?.complete === true && element.naturalWidth > 0;
            }, LOGO);
            await style(page);
            await still(page);
            const edges = await page.evaluate((selector) => {
              const card = document.querySelector(selector) as HTMLElement;
              const words = document.querySelector(
                '[data-speaker="stock-picture-agent"] [data-slot="message-content"]',
              ) as HTMLElement;
              return {
                card: card.getBoundingClientRect().left,
                words: words.getBoundingClientRect().left,
              };
            }, LOGO);
            expect(Math.abs(edges.card - edges.words)).toBeLessThan(1);
            await expectSettled(() =>
              page
                .locator(`[data-answer-from="stock-picture-agent"] ${LOGO}`)
                .count(),
            ).toBe(1);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `handoff-${engine}-${theme}-${width}.png`),
              });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            expect(cardFailures.get(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
});
