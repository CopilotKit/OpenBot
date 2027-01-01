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
 * Report a bug, in a real browser, in light and in dark, at a desktop window's width and a phone's.
 *
 * Asked for on a dogfood of my.open.bot: a simple way to report a bug, with a couple of text fields
 * and a screenshot or a file, the logs pulled in by the server behind the scenes. A report goes to
 * CopilotKit and nowhere else, and OpenBot keeps no list of them. This drives the real screens with
 * the fixture playing the server to the API spec: the form, a file added and a refused one, and the
 * report sent to CopilotKit with its issue. The form is held against a screen the app already had,
 * drawn the same way, so it reads as the app: the title, the column and the form's card sit where
 * adding a credential has them. Nothing scrolls sideways, at either width. Where bug reporting is
 * switched off, a failed page and a conversation offer no Report a bug.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bug-reports-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as bug-reports-<step>-<engine>-<width>-<theme>.png.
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
const WIDTHS = [1440, 390];
const THEMES = ["light", "dark"] as const;

const NOTE =
  "OpenBot adds the technical details itself, such as its version and recent errors. None of your messages are sent.";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bug-reports-layout.fixture.tsx")],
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
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page, with its motion finished. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

/** The fixture at `path`, `width` wide, in `theme`. */
async function open(
  engine: string,
  width: number,
  theme: (typeof THEMES)[number],
  path: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  // The app's own face (app/src/styles.css): the page is measured in the type it ships with.
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/bug-reports.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/bug-reports.js"></script></body></html>`,
    });
  });
  await page.goto(
    `${ORIGIN}${path}${path.includes("?") ? "&" : "?"}theme=${theme}`,
  );
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  await style(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `bug-reports-${step}-${name}.png`),
    fullPage: true,
  });
}

/** Where the page's frame puts things: the title, the column, and the form's card if there is one. */
function frame(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
      };
    };
    const title = document.querySelector("[data-slot=page-title]");
    return {
      title: box(title),
      titleSize: title ? getComputedStyle(title).fontSize : null,
      card: box(document.querySelector("form > div.rounded-lg")),
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** What the page says once a report is sent. */
const SENT = "Sent to OpenBot by CopilotKit";

/** A file to add, made in the test. */
const picked = (name: string, mimeType: string, bytes: number) => ({
  name,
  mimeType,
  buffer: Buffer.alloc(bytes, 1),
});

describe.skipIf(!asked)("Report a bug, in a real browser", () => {
  for (const engine of engines) {
    for (const source of ["stopped", "response"] as const) {
      test(`a ${source} chat report identifies its message in ${engine}`, async () => {
        const page = await open(engine, 390, "light", "/channel/report-review");
        try {
          if (source === "stopped") {
            const notice = page.getByTestId("transcript-stopped");
            await notice
              .getByRole("button", { name: "Continue", exact: true })
              .waitFor();
            await notice.getByRole("button", { name: "Report a bug" }).click();
          } else {
            await page
              .getByRole("button", { name: "Response options" })
              .click();
            await page
              .getByRole("menuitem", {
                name: "Report a problem with this response",
              })
              .click();
          }
          await page.getByText("View error details").click();
          const details = await page.locator("details pre").innerText();
          expect(details).toContain("Thread: thread-report-review");
          expect(details).toContain(
            source === "response" ? "Message: reply-1" : "Message: request-2",
          );
          expect(details).not.toContain("planning meeting");
          await page.getByRole("button", { name: "Send report" }).click();
          await page.getByText(SENT, { exact: true }).waitFor();
        } finally {
          await page.close();
        }
      }, 30000);
    }
    test(`with bug reporting off, a conversation offers no Report a bug in ${engine}`, async () => {
      const page = await open(
        engine,
        390,
        "light",
        "/channel/report-review?bugReports=off",
      );
      try {
        const notice = page.getByTestId("transcript-stopped");
        await notice
          .getByRole("button", { name: "Continue", exact: true })
          .waitFor();
        await expectSettled(() =>
          notice.getByRole("button", { name: "Report a bug" }).count(),
        ).toBe(0);
        // The response's options menu held only Report a problem, so it goes too.
        await expectSettled(() =>
          page.getByRole("button", { name: "Response options" }).count(),
        ).toBe(0);
        await shoot(page, "off-conversation", `${engine}-390-light`);
      } finally {
        await page.close();
      }
    }, 30_000);
    test(`with bug reporting off, a failed page offers no Report a bug in ${engine}`, async () => {
      const page = await open(
        engine,
        390,
        "light",
        "/channel/c_8f2a1d?bugReports=off",
      );
      try {
        await page.getByLabel("Error details").waitFor();
        await page.getByRole("button", { name: "Reload" }).waitFor();
        await expectSettled(() =>
          page.getByRole("button", { name: "Report a bug" }).count(),
        ).toBe(0);
        await shoot(page, "off-failed-page", `${engine}-390-light`);
      } finally {
        await page.close();
      }
    }, 30_000);
    test(`a failed page carries its details into a report in ${engine}`, async () => {
      const page = await open(
        engine,
        390,
        "light",
        "/channel/c_8f2a1d?private=value",
      );
      try {
        const details = await page.getByLabel("Error details").textContent();
        await page.getByRole("button", { name: "Report a bug" }).click();
        await page.getByText("View error details").click();
        await expectSettled(() =>
          page.locator("details pre").textContent(),
        ).toBe(details);
        expect(page.url()).not.toContain("private");
        await page.getByRole("button", { name: "Send report" }).click();
        await page.getByText(SENT, { exact: true }).waitFor();
      } finally {
        await page.close();
      }
    }, 30_000);
  }
  for (const engine of engines)
    for (const width of WIDTHS)
      for (const theme of THEMES) {
        const name = `${engine}-${width}-${theme}`;

        /*
         * FOUND ON A DOGFOOD OF 1.2.14: a reply's Report a problem opened a screen with only Send
         * report, and the person had to leave it by the sidebar, losing their place. Each assistant
         * opens its report over the chat, closed by its X or Cancel, and leaves the person at the
         * reply. Here Back, Cancel and Send each go back to the conversation, at the reply.
         */
        test(`a reply's report has a way back, and every way back lands on the reply, in ${name}`, async () => {
          const page = await open(engine, width, theme, "/channel/report-long");
          const REPLY = "answer-3";
          const reply = page.locator(`[data-message-id="${REPLY}"]`);
          /** The reply on screen, under the conversation's top, as the person left it. */
          const replyInView = (shown: boolean) =>
            page.waitForFunction(
              ([id, wanted]) => {
                const row = document.querySelector(`[data-message-id="${id}"]`);
                if (!row) return false;
                const box = row.getBoundingClientRect();
                return (
                  (box.bottom > 0 && box.top < window.innerHeight) === wanted
                );
              },
              [REPLY, shown] as const,
            );
          const openReport = async () => {
            await reply.scrollIntoViewIfNeeded();
            await reply
              .getByRole("button", { name: "Response options" })
              .click();
            await page
              .getByRole("menuitem", {
                name: "Report a problem with this response",
              })
              .click();
            await page
              .getByRole("heading", { name: "Report a bug" })
              .waitFor({ timeout: 15_000 });
          };
          const backAtTheReply = async () => {
            await page.waitForURL(
              (url) =>
                url.pathname === "/channel/report-long" &&
                url.hash === `#message-${REPLY}`,
            );
            await reply.waitFor();
            // The conversation lands on it a frame after it has opened at its end.
            await replyInView(true);
          };
          try {
            await reply.waitFor({ timeout: 15_000 });
            // Styled, so the conversation scrolls in its own pane, as the app draws it.
            await style(page);
            // It opens at its end, with the reply well above it.
            await replyInView(false);

            await openReport();
            await shoot(page, "from-reply", name);
            await expectSettled(() =>
              page.getByRole("button", { name: "Cancel" }).count(),
            ).toBe(1);
            await page.getByRole("button", { name: "Cancel" }).click();
            await backAtTheReply();
            await shoot(page, "cancel-back-at-reply", name);

            await openReport();
            await page
              .getByRole("button", { name: "Conversation", exact: true })
              .click();
            await backAtTheReply();

            await openReport();
            await page.getByRole("button", { name: "Send report" }).click();
            await backAtTheReply();
            await page.getByText(SENT, { exact: true }).waitFor();
            await page
              .getByText(
                "The OpenBot team will look into it. Its reference is FOR-123.",
                { exact: true },
              )
              .waitFor();
            await shoot(page, "sent-back-at-reply", name);
            expect((await frame(page)).sideways).toBe(false);
          } finally {
            await page.close();
          }
        }, 120_000);

        test(`the form sits where adding a credential's does, takes a file, refuses one, and says the report is saved, in ${name}`, async () => {
          const before = await open(
            engine,
            width,
            theme,
            "/admin/credentials/new",
          );
          let credentialFrame: Awaited<ReturnType<typeof frame>>;
          try {
            await before
              .getByRole("button", { name: "Save credential" })
              .waitFor({ timeout: 15_000 });
            await shoot(before, "compare-add-credential", name);
            credentialFrame = await frame(before);
          } finally {
            await before.close();
          }

          const page = await open(engine, width, theme, "/report-a-bug");
          try {
            await page.getByText(NOTE, { exact: true }).waitFor({
              timeout: 15_000,
            });
            await shoot(page, "form", name);
            const reportFrame = await frame(page);
            /*
             * The same frame: the title on the same edge, as big, and the form's card in the same
             * column. Adding a credential has a Back bar above its title, which Report a bug, opened
             * from the menu, has none of, so only the title's edge is held, not its height.
             */
            expect(reportFrame.title?.left).toBe(credentialFrame.title?.left);
            expect(reportFrame.titleSize).toBe(credentialFrame.titleSize);
            expect(reportFrame.card?.left).toBe(credentialFrame.card?.left);
            expect(reportFrame.card?.width).toBe(credentialFrame.card?.width);
            expect(reportFrame.sideways).toBe(false);

            const files = page.getByLabel("Add a screenshot or file");
            await files.setInputFiles([
              picked("conversation-stuck.png", "image/png", 482_304),
              picked("openbot-troubleshooting.log", "text/plain", 18_944),
            ]);
            await page.getByText("conversation-stuck.png").waitFor();
            await files.setInputFiles([
              picked("screen-recording.mov", "video/quicktime", 2_000),
            ]);
            await page
              .getByText(
                "screen-recording.mov can't be added. Add an image, a PDF or a text file.",
                { exact: true },
              )
              .waitFor();
            await page
              .getByLabel("What went wrong")
              .fill(
                "My Bot stopped halfway through drafting the email to the Northwind team.",
              );
            await page
              .getByLabel("What did you expect")
              .fill("The whole email, ready for me to send.");
            await shoot(page, "form-filled", name);
            expect((await frame(page)).sideways).toBe(false);

            await page.getByRole("button", { name: "Send report" }).click();
            await page
              .getByText(SENT, { exact: true })
              .waitFor({ timeout: 15_000 });
            await page
              .getByText(
                "The OpenBot team will look into it. Its reference is FOR-123.",
                { exact: true },
              )
              .waitFor();
            // OpenBot keeps no list of reports, so nothing offers one.
            await expectSettled(() =>
              page.getByText("Your bug reports", { exact: false }).count(),
            ).toBe(0);
            await shoot(page, "sent", name);
            expect((await frame(page)).sideways).toBe(false);
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});
