import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContext,
  Download,
  Locator,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * VIEW AND DOWNLOAD, ON A PHONE AND ON A COMPUTER.
 *
 * ASKED FOR IN DOGFOODING (2026-12-14): on a phone's browser, and on a computer, a file in a
 * conversation should have a way to view it and a way to download it, and Download on an iPhone must
 * keep opening the share sheet. The leaders' shape: the file is a card with View and Download, and
 * View opens the file over the conversation (the whole screen on a phone, a dialog on a computer) with
 * its name, its Download and a Close along the top (`components/channels/file-viewer.tsx`).
 *
 * In a real browser, through the real cards and the app's root listener for downloads
 * (file-viewer.fixture.tsx), with each file served as the server serves an attachment:
 *
 * - From an iPhone's Home Screen, View on the Bot's PDF takes the whole screen and draws its pages
 *   (PDF.js, in its worker); the viewer's Download hands the PDF to the share sheet and the app
 *   stays; Close puts the person back on the card. A CSV opens as a table, a Python file as code, and
 *   a Word document says it has no preview, with its Download.
 * - On a computer, View is a dialog over the conversation, not the whole window; the viewer's
 *   Download is a download under the file's own name; Escape closes it.
 *
 * The share sheet is iOS's, which no test browser has: `navigator.share` and `navigator.canShare`
 * are the ones iOS Safari gives (as in save-on-phone-browser.test.tsx), recording what they're handed.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/file-viewer-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the cards and each viewer, in light and dark, as
 * file-viewer-<step>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

/**
 * A real two-page PDF, as a Bot's report is: a coloured title bar, words in Helvetica (one of PDF's
 * standard fonts, which a Bot's PDF library leaves out of the file) and a bar chart.
 */
function reportPdf(): string {
  const pages = [
    [
      "0.15 0.35 0.75 rg 54 700 504 48 re f",
      "BT /F1 24 Tf 1 1 1 rg 70 716 Td (Quarterly report) Tj ET",
      "BT /F1 13 Tf 0.1 0.1 0.1 rg 54 660 Td 20 TL (Revenue grew 18% on the quarter, led by the North region.) Tj T* (Churn fell to 2.1%, its lowest in two years.) Tj ET",
      "0.15 0.35 0.75 rg 80 420 60 160 re f 170 420 60 120 re f 260 420 60 200 re f 350 420 60 90 re f",
      "BT /F1 11 Tf 0.3 0.3 0.3 rg 86 400 Td (North) Tj 90 0 Td (South) Tj 90 0 Td (East) Tj 90 0 Td (West) Tj ET",
    ],
    [
      "BT /F1 20 Tf 0.1 0.1 0.1 rg 54 720 Td (Next quarter) Tj ET",
      "BT /F1 13 Tf 0.1 0.1 0.1 rg 54 680 Td 20 TL (Open two offices and hire a sales lead for the East.) Tj ET",
    ],
  ].map((lines) => lines.join("\n"));
  const objects: string[] = [];
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((content, index) => {
    objects[4 + index * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`;
    objects[5 + index * 2] =
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++)
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

const PDF = reportPdf();
const CSV =
  "Region,Revenue,Change\nNorth,$1.2M,+18%\nSouth,$0.9M,+6%\nEast,$0.4M,-3%\nWest,$0.7M,+11%\n";
const PYTHON =
  'def forecast(revenue, growth):\n    """Next quarter\'s revenue."""\n    return revenue * (1 + growth)\n\nprint(forecast(1.2, 0.18))\n';
/** A plain text file, as a Bot sends its notes: no language, so its code block has no label. */
const NOTES = "Venue notes\nLisbon, 40 seats.\n";
const CHART = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><rect width="480" height="300" fill="#f8fafc"/><rect x="40" y="120" width="70" height="150" fill="#2563eb"/><rect x="150" y="160" width="70" height="110" fill="#2563eb"/><rect x="260" y="60" width="70" height="210" fill="#2563eb"/><rect x="370" y="190" width="70" height="80" fill="#2563eb"/></svg>`;

/** Each file as the server serves an attachment: a picture to open in place, the rest to download. */
const SERVED: Record<string, { type: string; name: string; body: string }> = {
  att_report: {
    type: "application/pdf",
    name: "Quarterly report.pdf",
    body: PDF,
  },
  att_sales: { type: "text/csv", name: "sales.csv", body: CSV },
  att_script: { type: "text/x-python", name: "forecast.py", body: PYTHON },
  att_notes: { type: "text/plain", name: "venue-notes.txt", body: NOTES },
  att_brief: {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    name: "Launch brief.docx",
    body: "PK\u0003\u0004 not a real document",
  },
  att_chart: { type: "image/svg+xml", name: "Revenue chart.svg", body: CHART },
};

async function bundle(entry: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [entry],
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
let worker: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  [script, worker] = await Promise.all([
    bundle(join(import.meta.dir, "file-viewer.fixture.tsx")),
    bundle(join(APP, "src", "components", "channels", "pdf-worker.ts")),
  ]);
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
  /** Whether PDF.js's worker was started. */
  workerStarted: () => boolean;
};

/**
 * The built-in functions Safari 16.0 lacks that PDF.js's legacy build calls (older-safari-build.test.ts
 * lets them through because that build puts them in place itself). Taken away, in the page and in the
 * worker, before anything runs, to prove it does.
 */
const NEWER_THAN_SAFARI_16 = [
  "Promise.withResolvers",
  "Promise.try",
  "URL.parse",
  "Uint8Array.fromBase64",
  "AbortSignal.any",
];
const TAKE_AWAY_NEWER = `for (const name of ${JSON.stringify(NEWER_THAN_SAFARI_16)}) { const [owner, method] = name.split("."); if (globalThis[owner]) delete globalThis[owner][method]; }\n`;

/** The page, from an iPhone's Home Screen or on a computer, in light or dark. */
async function open(
  browser: Browser,
  device: "phone" | "computer",
  theme: "light" | "dark" = "light",
  /** As Safari 16.0 is, without the built-ins in `NEWER_THAN_SAFARI_16`. */
  safari16 = false,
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
      : { viewport: { width: 1440, height: 900 } }),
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
    // The share sheet as WebKit's Web Share gives it (save-on-phone-browser.test.tsx).
    const page = window as unknown as {
      __shared: (files: unknown[]) => Promise<void>;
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
        if (!navigator.userActivation.isActive)
          throw new DOMException("Not allowed", "NotAllowedError");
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
  if (safari16) await context.addInitScript({ content: TAKE_AWAY_NEWER });
  let started = false;
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/file-viewer.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // PDF.js's worker, where the page's `new URL("./pdf-worker.ts", import.meta.url)` points.
    if (url.pathname.endsWith("/pdf-worker.ts")) {
      started = true;
      return route.fulfill({
        contentType: "text/javascript",
        body: safari16 ? TAKE_AWAY_NEWER + worker : worker,
      });
    }
    const id = /\/attachments\/(att_[a-z]+)$/.exec(url.pathname)?.[1];
    const file = id ? SERVED[id] : undefined;
    if (file) {
      const picture = file.type.startsWith("image/");
      return route.fulfill({
        status: 200,
        headers: {
          "content-type": file.type,
          "content-disposition": `${picture ? "inline" : "attachment"}; filename="${file.name}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          "x-content-type-options": "nosniff",
          "content-length": String(file.body.length),
        },
        body: file.body,
      });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/file-viewer.js"></script></body></html>`,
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
  return {
    context,
    page,
    shared,
    downloads,
    opened,
    workerStarted: () => started,
  };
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
  await page.screenshot({ path: join(shots, `file-viewer-${step}.png`) });
}

const viewer = (page: Page, name: string) => page.getByRole("dialog", { name });

/**
 * How far a file's first line sits below where its card's padding ends, in pixels: 0 or less when
 * the line starts right under the padding. Found on the real server (14 Dec): a .txt opened with an
 * empty band about 50px tall above its first line, the code block's header row with no language in
 * it, under the viewer's own header that already names the file.
 */
function firstLineGap(dialog: Locator): Promise<number> {
  return dialog.evaluate((element) => {
    const card = element.querySelector<HTMLElement>(
      '[data-streamdown="code-block"]',
    );
    const body = element.querySelector<HTMLElement>(
      '[data-streamdown="code-block-body"]',
    );
    const line = element.querySelector<HTMLElement>("pre code > span");
    if (!card || !body || !line) return Number.POSITIVE_INFINITY;
    const px = (value: string) => Number.parseFloat(value) || 0;
    const cardStyle = getComputedStyle(card);
    const bodyStyle = getComputedStyle(body);
    const padding =
      px(cardStyle.borderTopWidth) +
      px(cardStyle.paddingTop) +
      px(bodyStyle.borderTopWidth) +
      px(bodyStyle.paddingTop);
    const gap =
      line.getBoundingClientRect().top - card.getBoundingClientRect().top;
    // A pixel's give for borders drawn at half a pixel and rounding.
    return Math.round(gap - padding - 1);
  });
}

/**
 * Whether a page of the PDF is on the screen as drawn: the title bar's blue where it is on the page,
 * and white paper beside it. Read from a screenshot of the page, as a person sees it, since PDF.js may
 * draw from its worker where the page can't read the canvas back.
 */
async function drawnInColour(
  page: Page,
  sheet: Locator,
): Promise<true | string> {
  const shot = (await sheet.screenshot()).toString("base64");
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return "no canvas to read the shot with";
    context.drawImage(image, 0, 0);
    // By the width alone: a sheet taller than the viewer is cut off at the bottom of the shot.
    const at = (across: number, down: number) =>
      context.getImageData(
        Math.round(canvas.width * (across / 612)),
        Math.round(canvas.width * (down / 612)),
        1,
        1,
      ).data;
    // The title bar: 54..558 across and 44..92 down a 612x792 page; the paper beside it is white.
    const [red, green, blue] = at(300, 68);
    const [paperRed, paperGreen, paperBlue] = at(590, 68);
    const drawn =
      blue > 150 &&
      red < 100 &&
      green < 140 &&
      Math.min(paperRed, paperGreen, paperBlue) > 240;
    // Said in full when it isn't, so a failure shows what was on the screen.
    return drawn
      ? true
      : `bar ${red},${green},${blue}; paper ${paperRed},${paperGreen},${paperBlue}; ${canvas.width}x${canvas.height}`;
  }, shot);
}

describe.skipIf(!asked)("View and Download a file", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`from an iPhone's Home Screen, View shows the PDF's pages full screen, its Download opens the share sheet, and Close goes back, in ${name}`, async () => {
      const { context, page, shared, downloads, opened, workerStarted } =
        await open(browser(), "phone");
      try {
        await shoot(page, `phone-cards-${name}`);
        const view = page.getByRole("button", {
          name: "View Quarterly report.pdf",
        });
        await view.click();
        const dialog = viewer(page, "Quarterly report.pdf");
        await dialog.waitFor();
        const first = dialog.getByRole("img", {
          name: "Page 1 of 2, Quarterly report.pdf",
        });
        await first.waitFor();
        // Styled for the viewer now it is open, and settled at the width that gives its pages.
        await styled(page);
        await still(page);
        // The whole screen, as a file opened in a phone's own apps is.
        const box = await dialog.boundingBox();
        expect(box).toEqual({ x: 0, y: 0, width: 390, height: 844 });
        await first.and(page.locator("[data-drawn]")).waitFor();
        expect(await drawnInColour(page, first)).toBe(true);
        await expectSettled(() =>
          dialog
            .getByRole("img", { name: "Page 2 of 2, Quarterly report.pdf" })
            .count(),
        ).toBe(1);
        // Read in PDF.js's own worker, off the page's thread.
        expect(workerStarted()).toBe(true);
        await shoot(page, `phone-pdf-${name}`);

        // The viewer's Download is the share sheet, as the card's is, and the viewer stays.
        await dialog
          .getByRole("button", { name: "Download Quarterly report.pdf" })
          .click();
        await expectSettled(() => shared.length).toBe(1);
        expect(shared[0]).toEqual({
          name: "Quarterly report.pdf",
          type: "application/pdf",
          size: PDF.length,
          head: PDF.slice(0, 8),
        });
        // at once: the viewer is still open the moment the share sheet has the file.
        expect(await dialog.isVisible()).toBe(true);

        await dialog.getByRole("button", { name: "Close" }).click();
        await dialog.waitFor({ state: "hidden" });
        await expectSettled(() =>
          view.evaluate((button) => button === document.activeElement),
        ).toBe(true);
        expect(page.url()).toBe(`${ORIGIN}/`);
        expect(downloads).toEqual([]);
        expect(opened).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`on a phone, a CSV opens as a table, a Python file as code, and a Word document says it has no preview, in ${name}`, async () => {
      const { context, page } = await open(browser(), "phone", "dark");
      try {
        await page.getByRole("button", { name: "View sales.csv" }).click();
        const sales = viewer(page, "sales.csv");
        const table = sales.getByRole("table", { name: "sales.csv" });
        await table.waitFor();
        // Styled for the viewer now it is open, so its Close is where a person would press it.
        await styled(page);
        await expectSettled(() =>
          table.getByRole("columnheader").allTextContents(),
        ).toEqual(["Region", "Revenue", "Change"]);
        await expectSettled(() => table.getByRole("row").count()).toBe(5);
        await shoot(page, `phone-csv-dark-${name}`);
        await sales.getByRole("button", { name: "Close" }).click();
        await sales.waitFor({ state: "hidden" });

        await page.getByRole("button", { name: "View forecast.py" }).click();
        const code = viewer(page, "forecast.py");
        await code.locator("pre", { hasText: "def forecast" }).waitFor();
        await styled(page);
        // Labelled with its language or not, a file's code starts at the top of its card.
        await expectSettled(() => firstLineGap(code)).toBeLessThanOrEqual(0);
        await shoot(page, `phone-code-dark-${name}`);
        await code.getByRole("button", { name: "Close" }).click();
        await code.waitFor({ state: "hidden" });

        await page
          .getByRole("button", { name: "View Launch brief.docx" })
          .click();
        const brief = viewer(page, "Launch brief.docx");
        await brief.locator('[data-no-preview="kind"]').waitFor();
        await styled(page);
        await expectSettled(() =>
          brief
            .getByRole("button", { name: "Download Launch brief.docx" })
            .isVisible(),
        ).toBe(true);
        await shoot(page, `phone-docx-dark-${name}`);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`on a computer, View is a dialog over the conversation, its Download downloads, and Escape closes it, in ${name}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const { context, page, shared, downloads } = await open(
          browser(),
          "computer",
          theme,
        );
        try {
          if (theme === "light") await shoot(page, `computer-cards-${name}`);
          await page
            .getByRole("button", { name: "View Quarterly report.pdf" })
            .click();
          const dialog = viewer(page, "Quarterly report.pdf");
          await dialog.waitFor();
          const first = dialog.getByRole("img", {
            name: "Page 1 of 2, Quarterly report.pdf",
          });
          await first.waitFor();
          await styled(page);
          await still(page);
          const box = await dialog.boundingBox();
          // Over the conversation, not the whole window.
          expect(box?.width).toBeLessThan(1440);
          expect(box?.height).toBeLessThan(900);
          expect(box?.x).toBeGreaterThan(0);
          await first.and(page.locator("[data-drawn]")).waitFor();
          expect(await drawnInColour(page, first)).toBe(true);
          await shoot(page, `computer-pdf-${theme}-${name}`);

          if (theme === "light") {
            await dialog
              .getByRole("button", { name: "Download Quarterly report.pdf" })
              .click();
            if (name === "chromium") {
              await expectSettled(() => downloads.length).toBe(1);
              expect(downloads[0]?.suggestedFilename()).toBe(
                "Quarterly report.pdf",
              );
            }
            // Playwright's headless WebKit saves nothing from a download link: held to the link
            // being followed, not shared (as in save-on-phone-browser.test.tsx).
            expect(
              await page.evaluate(
                () =>
                  (window as unknown as { __downloadPresses: boolean[] })
                    .__downloadPresses,
              ),
            ).toEqual([false]);
            expect(shared).toEqual([]);
          }

          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });

          if (theme === "light") {
            await page
              .getByRole("button", { name: "View Revenue chart.svg" })
              .click();
            const chart = viewer(page, "Revenue chart.svg");
            await chart
              .getByRole("img", { name: "Revenue chart.svg" })
              .waitFor();
            await styled(page);
            await shoot(page, `computer-image-${name}`);
            await page.keyboard.press("Escape");
            await chart.waitFor({ state: "hidden" });
          }
        } finally {
          await context.close();
        }
      }
    }, 90_000);

    test(`a plain text file starts at the top of its card, with no empty band above it, on a phone and a computer, in ${name}`, async () => {
      for (const device of ["phone", "computer"] as const)
        for (const theme of ["light", "dark"] as const) {
          const { context, page } = await open(browser(), device, theme);
          try {
            await page
              .getByRole("button", { name: "View venue-notes.txt" })
              .click();
            const notes = viewer(page, "venue-notes.txt");
            await notes.locator("pre", { hasText: "Venue notes" }).waitFor();
            await styled(page);
            await still(page);
            await expectSettled(() => firstLineGap(notes)).toBeLessThanOrEqual(
              0,
            );
            await shoot(
              page,
              `${device}-text-${theme}-${name}-${device === "phone" ? 390 : 1440}`,
            );
          } finally {
            await context.close();
          }
        }
    }, 90_000);

    test(`in a browser without Safari 16.0's missing built-ins, the PDF still draws, in ${name}`, async () => {
      const { context, page, workerStarted } = await open(
        browser(),
        "phone",
        "light",
        true,
      );
      try {
        // Taken away until PDF.js loads, which happens only when somebody opens a PDF.
        expect(await page.evaluate(() => typeof Promise.withResolvers)).toBe(
          "undefined",
        );
        await page
          .getByRole("button", { name: "View Quarterly report.pdf" })
          .click();
        const dialog = viewer(page, "Quarterly report.pdf");
        const first = dialog.getByRole("img", {
          name: "Page 1 of 2, Quarterly report.pdf",
        });
        await first.waitFor();
        await styled(page);
        await still(page);
        await first.and(page.locator("[data-drawn]")).waitFor();
        expect(await drawnInColour(page, first)).toBe(true);
        expect(workerStarted()).toBe(true);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
});
