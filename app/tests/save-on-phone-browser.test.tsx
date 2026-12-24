import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserContext, Download, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Download on an iPhone or iPad hands the file to the share sheet; on a computer it downloads.
 *
 * FOUND IN DOGFOODING (2026-12-13): in OpenBot opened from an iPhone's Home Screen, Download on a
 * PDF a Bot made opened the PDF in place of the app, full screen, with no Back, no Done and no
 * Share; the only way out was to close the app. WebKit ignores `download` in a Home Screen web app
 * (WebKit bug 236943). Now every download link in the app, ours and Streamdown's, goes to
 * `navigator.share` with the file on an iPhone or iPad (`lib/save-on-phone.ts`), as iOS saves a
 * file: Save to Files, AirDrop, Mail.
 *
 * In a real browser, through the real card, the Bot's markdown and the app's root listener
 * (save-on-phone.fixture.tsx), with the file served as the server serves an attachment:
 *
 * - From the Home Screen (an iPhone's user agent, touch, `navigator.standalone`), the Bot's PDF, the
 *   table's CSV and the code block's file each reach the share sheet whole, by name and type; the
 *   app stays where it was, nothing is downloaded and no window opens.
 * - When the press has run out by the time the file is read, the notice says it is ready and its
 *   Save opens the sheet.
 * - On a computer the same Download is a download, under the file's own name, even where the
 *   browser has a share sheet.
 *
 * The share sheet is iOS's, which no test browser has: the page's `navigator.share` and
 * `navigator.canShare` are the ones iOS Safari gives (WebKit's), refusing a share without a person's
 * press as WebKit does (`navigator.userActivation`), and recording what they were handed.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/save-on-phone-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the card on a phone, the notice, and the card on a computer,
 * as save-on-phone-<step>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const PDF = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "save-on-phone.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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

let script: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** A file the share sheet was handed: its name, type, size and first bytes. */
type Shared = { name: string; type: string; size: number; head: string };

type Opened = {
  context: BrowserContext;
  page: Page;
  shared: Shared[];
  downloads: Download[];
  /** Pages opened beside the app's. */
  opened: string[];
};

/**
 * The page, from an iPhone's Home Screen or on a computer. Both have a share sheet, as Safari on an
 * iPhone and Chrome on a Mac or Windows do; only the phone should be handed the file.
 */
async function open(
  browser: Browser,
  device: "phone" | "computer",
  theme: "light" | "dark" = "light",
): Promise<Opened> {
  const context = await browser.newContext({
    ...(device === "phone"
      ? {
          viewport: { width: 390, height: 844 },
          userAgent: IPHONE,
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
        }
      : { viewport: { width: 1280, height: 800 } }),
    colorScheme: theme,
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  const shared: Shared[] = [];
  await context.exposeBinding("__shared", (_source, files: Shared[]) => {
    shared.push(...files);
  });
  await context.addInitScript((homeScreen: boolean) => {
    if (homeScreen) {
      // What Safari tells a page opened from the Home Screen.
      Object.defineProperty(Navigator.prototype, "standalone", {
        configurable: true,
        get: () => true,
      });
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query: string) =>
        /display-mode:\s*standalone/.test(query)
          ? matchMedia("all")
          : matchMedia(query);
    }
    /*
     * Each press of a download link, once every listener in the page has had it: whether the
     * browser was stopped from following it (`defaultPrevented`). On the window, which a click
     * reaches after the document.
     */
    const presses: boolean[] = [];
    (window as unknown as { __downloadPresses: boolean[] }).__downloadPresses =
      presses;
    window.addEventListener("click", (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest("a[download]")
      )
        presses.push(event.defaultPrevented);
    });
    // The share sheet as WebKit's Web Share gives it: files are shareable, a share needs a
    // person's press (refused with NotAllowedError without one), and it answers once handed over.
    const page = window as unknown as {
      __shared: (files: unknown[]) => Promise<void>;
      __pressRunsOut?: boolean;
    };
    Object.defineProperty(Navigator.prototype, "canShare", {
      configurable: true,
      value: (data?: { files?: unknown[] }) =>
        Array.isArray(data?.files) &&
        data.files.length > 0 &&
        data.files.every((file) => file instanceof File),
    });
    Object.defineProperty(Navigator.prototype, "share", {
      configurable: true,
      value: async (data: { files?: File[] }) => {
        if (page.__pressRunsOut || !navigator.userActivation.isActive) {
          page.__pressRunsOut = false;
          throw new DOMException(
            "The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.",
            "NotAllowedError",
          );
        }
        const files = data.files ?? [];
        await page.__shared(
          await Promise.all(
            files.map(async (file) => ({
              name: file.name,
              type: file.type,
              size: file.size,
              head: (await file.text()).slice(0, 8),
            })),
          ),
        );
      },
    });
  }, device === "phone");
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/save-on-phone.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // The Bot's file, as the server serves an attachment that isn't a picture: a download.
    if (/\/attachments\/att_report$/.test(url.pathname))
      return route.fulfill({
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition":
            "attachment; filename=\"Quarterly report.pdf\"; filename*=UTF-8''Quarterly%20report.pdf",
          "x-content-type-options": "nosniff",
        },
        body: PDF,
      });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/save-on-phone.js"></script></body></html>`,
    });
  });
  const downloads: Download[] = [];
  const opened: string[] = [];
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => console.error(error));
  page.on("download", (download) => downloads.push(download));
  context.on("page", (other) => {
    if (other !== page) opened.push(other.url() || "about:blank");
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .getByRole("figure", { name: "File from the Bot: Quarterly report.pdf" })
    .waitFor();
  await styled(page);
  return { context, page, shared, downloads, opened };
}

/** Styled for everything now on the page, so a screenshot is the app as it looks. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
}

async function shoot(page: Page, step: string) {
  if (!shots) return;
  await styled(page);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `save-on-phone-${step}.png`) });
}

const download = (page: Page) =>
  page.getByRole("button", { name: "Download Quarterly report.pdf" });

describe.skipIf(!asked)("Download on a phone and on a computer", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`from an iPhone's Home Screen, the Bot's PDF goes to the share sheet and the app stays, in ${name}`, async () => {
      const { context, page, shared, downloads, opened } = await open(
        browser(),
        "phone",
      );
      try {
        await shoot(page, `phone-card-${name}`);
        await download(page).click();
        await expectSettled(() => shared.length).toBe(1);
        expect(shared).toEqual([
          {
            name: "Quarterly report.pdf",
            type: "application/pdf",
            size: PDF.length,
            head: PDF.slice(0, 8),
          },
        ]);
        // The app is where it was: no file over it, no download, no window beside it.
        expect(page.url()).toBe(`${ORIGIN}/`);
        expect(downloads).toEqual([]);
        expect(opened).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`from an iPhone's Home Screen, a table's CSV and a code block's file go to the share sheet, in ${name}`, async () => {
      const { context, page, shared, downloads, opened } = await open(
        browser(),
        "phone",
      );
      try {
        // A file the page makes itself, by our own table's Download.
        await page.getByRole("button", { name: "Download table" }).click();
        await page.getByRole("button", { name: "CSV" }).click();
        await expectSettled(() => shared.length).toBe(1);
        expect(shared[0]).toMatchObject({ name: "table.csv" });
        expect(shared[0]?.type.startsWith("text/csv")).toBe(true);

        // And by Streamdown's own Download on a code block, which this app didn't write.
        await page.getByRole("button", { name: "Download file" }).click();
        await expectSettled(() => shared.length).toBe(2);
        expect(shared[1]?.name.endsWith(".py")).toBe(true);
        expect(shared[1]?.head).toBe('print("h');

        expect(page.url()).toBe(`${ORIGIN}/`);
        expect(downloads).toEqual([]);
        expect(opened).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`when the press runs out while the file is read, the notice's Save opens the share sheet, in ${name}`, async () => {
      const { context, page, shared, downloads } = await open(
        browser(),
        "phone",
      );
      try {
        await page.evaluate(() => {
          (window as unknown as { __pressRunsOut: boolean }).__pressRunsOut =
            true;
        });
        await download(page).click();
        // The notice's own press: the only Save on the page.
        const save = page.getByRole("button", { name: "Save", exact: true });
        await save.waitFor();
        await shoot(page, `phone-ready-${name}`);
        expect(shared).toEqual([]);
        await save.click();
        await expectSettled(() => shared.length).toBe(1);
        expect(shared[0]).toMatchObject({
          name: "Quarterly report.pdf",
          type: "application/pdf",
        });
        expect(page.url()).toBe(`${ORIGIN}/`);
        expect(downloads).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`on a computer, Download downloads the file under its own name and shares nothing, in ${name}`, async () => {
      const { context, page, shared, downloads, opened } = await open(
        browser(),
        "computer",
      );
      try {
        await shoot(page, `computer-card-${name}`);
        await download(page).click();
        if (name === "chromium") {
          await expectSettled(() => downloads.length).toBe(1);
          expect(downloads[0]?.suggestedFilename()).toBe(
            "Quarterly report.pdf",
          );
        }
        /*
         * Playwright's headless WebKit saves nothing from a click on a download link (as in
         * bot-file-links-browser.test.tsx), so there the press is held to what is left to it: the
         * link, not the share sheet, and the page kept.
         */
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { __downloadPresses: boolean[] })
                .__downloadPresses,
          ),
        ).toEqual([false]);
        expect(page.url()).toBe(`${ORIGIN}/`);
        expect(shared).toEqual([]);
        expect(opened).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
});
