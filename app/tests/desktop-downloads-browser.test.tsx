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
 * Every Download in OpenBot Desktop is read by the page and saved by the desktop app.
 *
 * FOUND IN DOGFOODING (2026-12-15): in OpenBot Desktop 1.2.23 on a Mac, Download on a picture a Bot
 * made said "Couldn't download a-clean-linkedin-infographic-in.png. Try again in a moment.", while
 * the same picture showed in its card. The link was left to the window's web view, which hands the
 * address to WebKit's own downloader: a process of its own that fetches the file again, outside the
 * page, and never says why it gave up. It also saved a server's refusal (a 401, a 404) under the
 * file's name and called it downloaded. Now every download link in the app, ours and Streamdown's,
 * and every file the app makes itself, goes through one listener (`lib/downloads.ts`): in OpenBot
 * Desktop the page reads the file the way it read it to show it and hands the bytes to the desktop
 * (`save_download`), which writes them into Downloads and answers with Show in Finder.
 *
 * In a real browser, through the real cards, the Bot's markdown and the app's root listener
 * (desktop-downloads.fixture.tsx), with each file served as the server serves it, in a window that
 * has OpenBot Desktop's `__TAURI_INTERNALS__` (its `invoke`, with Tauri's refusal for a command an
 * older desktop app doesn't have):
 *
 * - Each Download (the picture's, the sent file's, the link in the Bot's words, the table's CSV,
 *   the code block's, the diff's and the artifact's file) hands the desktop the file whole, under
 *   its own name; the web view downloads nothing; the notice's Show in Finder asks for that file.
 * - A file the server refuses is said as an error and never handed over.
 * - A desktop app from before `save_download` still gets the file, as a download, as it did before.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/desktop-downloads-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the answer and the notices, as
 * desktop-downloads-<step>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
// A real picture (one pixel), whose bytes no text decoding would keep: it must arrive as it is.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const PDF = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n";
const NOTES = "Notes from Monday\n";
const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xe9, 0x01]);

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "desktop-downloads.fixture.tsx")],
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

/** A command the page asked of the desktop, and for `save_download` the file it handed over. */
type Asked = {
  command: string;
  args?: Record<string, unknown>;
  saved?: { name: string; bytes: number[] };
};

type Opened = {
  context: BrowserContext;
  page: Page;
  asked: Asked[];
  downloads: Download[];
};

/**
 * The page in a window dressed as OpenBot Desktop's: `__TAURI_INTERNALS__` with Tauri's `invoke`
 * (command, args, options). `save_download` answers as the desktop's does (`downloads::Told`), once
 * it has the file; `show_download` answers once shown. A desktop app from before `save_download`
 * (`older`) refuses it as Tauri refuses a command it doesn't have (tauri/src/ipc/authority.rs).
 */
async function open(
  browser: Browser,
  { older = false, refuse = false } = {},
): Promise<Opened> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  const asked: Asked[] = [];
  await context.exposeBinding("__asked", (_source, one: Asked) => {
    asked.push(one);
  });
  await context.addInitScript((olderDesktop: boolean) => {
    const page = window as unknown as {
      __asked: (one: unknown) => Promise<void>;
    };
    let callbacks = 0;
    let saved = 0;
    (
      window as unknown as { __TAURI_INTERNALS__: unknown }
    ).__TAURI_INTERNALS__ = {
      transformCallback: () => {
        callbacks += 1;
        return callbacks;
      },
      unregisterCallback: () => {},
      invoke: async (
        command: string,
        args?: Record<string, unknown>,
        _options?: unknown,
      ) => {
        const name = command.split("|").pop() ?? command;
        if (name === "save_download" && !olderDesktop) {
          const data = String(args?.data ?? "");
          const bytes = [...atob(data)].map((each) => each.charCodeAt(0));
          await page.__asked({
            command: name,
            saved: { name: String(args?.name), bytes },
          });
          saved += 1;
          return {
            id: saved,
            fileName: String(args?.name),
            folder: "Downloads",
            saved: true,
            system: "macos",
          };
        }
        await page.__asked({ command: name, args });
        if (name === "show_download") return null;
        throw `openbot-desktop.${name} not allowed. Command not found`;
      },
    };
  }, older);
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/desktop-downloads.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // A picture, as the server serves one: in place, private, never cached without asking.
    if (/\/attachments\/att_picture$/.test(url.pathname))
      return refuse && route.request().resourceType() !== "image"
        ? route.fulfill({
            status: 404,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "Not found",
              status: 404,
              detail: "That file is gone.",
            }),
          })
        : route.fulfill({
            status: 200,
            headers: {
              "content-type": "image/png",
              "content-disposition":
                'inline; filename="a-clean-linkedin-infographic-in.png"',
              "cache-control": "private, no-cache",
              etag: '"picture-1"',
              "x-content-type-options": "nosniff",
            },
            body: PNG,
          });
    // A file that isn't a picture: a download.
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
    if (/\/attachments\/att_notes$/.test(url.pathname))
      return route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition":
            "attachment; filename=\"Meeting notes.txt\"; filename*=UTF-8''Meeting%20notes.txt",
        },
        body: NOTES,
      });
    if (url.pathname === "/api/artifact-exports/exp_1/download")
      return route.fulfill({
        status: 200,
        headers: {
          "content-type":
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "content-disposition": 'attachment; filename="Launch plan.docx"',
        },
        body: DOCX,
      });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/desktop-downloads.js"></script></body></html>`,
    });
  });
  const downloads: Download[] = [];
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => console.error(error));
  page.on("download", (download) => downloads.push(download));
  await page.goto(`${ORIGIN}/`);
  await page
    .getByRole("figure", { name: "File from the Bot: Quarterly report.pdf" })
    .waitFor();
  await styled(page);
  return { context, page, asked, downloads };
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

/** A notice of the error kind: the toast's own state, not its words. */
const ERROR_NOTICE = '[data-slot="toast"][data-type="error"]';

async function shoot(page: Page, step: string) {
  if (!shots) return;
  await styled(page);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `desktop-downloads-${step}.png`) });
}

const bytesOf = (text: string | Buffer) => [...Buffer.from(text)];

/** The files the desktop was handed to save, in order. */
const savedFiles = (asked: Asked[]) =>
  asked.flatMap((one) => (one.saved ? [one.saved] : []));

describe.skipIf(!asked)("Download in OpenBot Desktop", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`every Download hands the desktop the file whole, and Show in Finder asks for it, in ${name}`, async () => {
      const { context, page, asked, downloads } = await open(browser());
      try {
        await shoot(page, `answer-${name}`);
        const presses: [() => Promise<void>, string, number[]][] = [
          [
            () =>
              page
                .getByRole("button", {
                  name: "Download a-clean-linkedin-infographic-in.png",
                })
                .click(),
            "a-clean-linkedin-infographic-in.png",
            [...PNG],
          ],
          [
            () =>
              page
                .getByRole("button", { name: "Download Quarterly report.pdf" })
                .click(),
            "Quarterly report.pdf",
            bytesOf(PDF),
          ],
          [
            () => page.getByRole("link", { name: "the notes" }).click(),
            "Meeting notes.txt",
            bytesOf(NOTES),
          ],
          [
            async () => {
              await page
                .getByRole("button", { name: "Download table" })
                .click();
              // The menu's own classes, which weren't on the page when it was styled.
              await styled(page);
              await page.getByRole("button", { name: "CSV" }).click();
            },
            "table.csv",
            [],
          ],
          [
            () =>
              page
                .getByRole("button", { name: "Download file" })
                .first()
                .click(),
            "",
            bytesOf('print("hello")\n'),
          ],
          [
            () =>
              page
                .getByRole("button", { name: "Download plan.md.diff" })
                .click(),
            "plan.md.diff",
            [],
          ],
          [
            () =>
              page
                .getByRole("button", { name: "Download Launch plan.docx" })
                .click(),
            "Launch plan.docx",
            [...DOCX],
          ],
        ];
        for (const [index, [press, fileName, bytes]] of presses.entries()) {
          await press();
          await expectSettled(() => savedFiles(asked).length).toBe(index + 1);
          const saved = savedFiles(asked)[index];
          if (fileName) expect(saved?.name).toBe(fileName);
          if (bytes.length > 0) expect(saved?.bytes).toEqual(bytes);
        }
        const [, , , csv, code, diff] = savedFiles(asked);
        expect(code?.name.endsWith(".py")).toBe(true);
        expect(Buffer.from(csv?.bytes ?? []).toString("utf8")).toContain(
          "North",
        );
        expect(Buffer.from(diff?.bytes ?? []).toString("utf8")).toContain(
          "+Ship on Monday",
        );
        // The web view downloaded nothing, and nothing was refused.
        expect(downloads).toEqual([]);
        // at once: every press has had its answer from the desktop, which comes after any error.
        expect(await page.locator(ERROR_NOTICE).count()).toBe(0);

        // The newest notice, in front, is the last file's: its Show in Finder asks for that file.
        const show = page
          .getByRole("dialog")
          .filter({ hasText: "Launch plan.docx" })
          .getByRole("button", { name: "Show in Finder" });
        await show.waitFor();
        await shoot(page, `saved-${name}`);
        await show.click();
        await expectSettled(
          () => asked.filter((one) => one.command === "show_download").length,
        ).toBe(1);
        expect(
          asked.find((one) => one.command === "show_download")?.args,
        ).toEqual({ id: presses.length });
      } finally {
        await context.close();
      }
    }, 90_000);

    test(`a file the server refuses is said as an error and never saved, in ${name}`, async () => {
      const { context, page, asked, downloads } = await open(browser(), {
        refuse: true,
      });
      try {
        await page
          .getByRole("button", {
            name: "Download a-clean-linkedin-infographic-in.png",
          })
          .click();
        await page.locator(ERROR_NOTICE).waitFor();
        await shoot(page, `refused-${name}`);
        expect(savedFiles(asked)).toEqual([]);
        expect(downloads).toEqual([]);
        // at once: the error notice is the press's last step, so a Show in Finder would be up too.
        expect(
          await page.getByRole("button", { name: "Show in Finder" }).count(),
        ).toBe(0);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`a desktop app from before still gets the file as a download, in ${name}`, async () => {
      const { context, page, asked, downloads } = await open(browser(), {
        older: true,
      });
      try {
        await page
          .getByRole("button", { name: "Download Quarterly report.pdf" })
          .click();
        await expectSettled(
          () => asked.filter((one) => one.command === "save_download").length,
        ).toBe(1);
        // Playwright's headless WebKit saves nothing from a click on a download link.
        if (name === "chromium") {
          await expectSettled(() => downloads.length).toBe(1);
          expect(downloads[0]?.suggestedFilename()).toBe(
            "Quarterly report.pdf",
          );
          expect(readFileSync((await downloads[0]?.path()) ?? "", "utf8")).toBe(
            PDF,
          );
          // at once: the download is the press's last step, so an error it said would be up by now.
          expect(await page.locator(ERROR_NOTICE).count()).toBe(0);
        }
      } finally {
        await context.close();
      }
    }, 60_000);
  }
});
