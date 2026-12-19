import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { appBody } from "./apps-api";
import { browserBuild } from "./browser-bundle";

/**
 * The lines above the composer that say what a conversation allows, in a real browser.
 *
 * FROM DOGFOODING, 2026-12-02: "these notifications should get an x to dismiss button." Each line
 * now has an X after Turn off. It hides the line and keeps the action allowed; the hidden lines
 * fold into one quiet line with Show, the way back to Turn off. conversation-allowances.test.tsx
 * holds the behaviour; this presses the X with a real mouse in the app's stylesheet and checks each
 * line keeps to one row, with the X the same height as Turn off and inside the line's box, in a wide
 * window and a phone-width one, light and dark. And that a reload keeps the line hidden while no
 * Turn off reaches the server.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-allowances-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as allowances-<step>-<engine>-<theme>-<width>.png.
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
const GRANTS = "/api/v2/organizations/default/people/me/conversation-grants";

const grant = (id: string, toolRef: string, scope: string) => ({
  id,
  threadId: "thread-1",
  botId: "assistant",
  toolRef,
  effect: "write",
  scope,
  kind: "sending",
  createdAt: "2026-12-02T10:00:00.000Z",
});
const GRANTED = [
  grant("grant-slack", "composio-slack/SLACK_SEND_MESSAGE", "composio-slack"),
  grant("grant-gmail", "composio-gmail/GMAIL_SEND_EMAIL", "composio-gmail"),
  // An app added by its address, named by the apps list as it was named, never by its key.
  grant("grant-mac", "claude-on-ben-s-mac/run_command", "claude-on-ben-s-mac"),
];
const APPS = "/api/v2/organizations/default/apps";
const ADDED = {
  apps: [
    appBody({
      id: "claude-on-ben-s-mac",
      title: "Claude on Ben's Mac",
      url: "https://mcp.example.com/mcp",
      provenance: "custom",
      tools: [{ name: "run_command" }],
    }),
  ],
  nextCursor: null,
};

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "conversation-allowances-layout.fixture.tsx"),
    ],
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  // With no transitions: a button's colours would otherwise ease in from the browser's own once
  // the sheet lands, and a picture taken then shows every ghost button outlined.
  await page.addStyleTag({
    content: `${await stylesheet([...new Set(classes)])}\n*, *::before, *::after { transition: none !important; }`,
  });
}

/** The conversation with its three lines, served as the API answers; every Turn off is counted. */
async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<{ page: Page; revoked: string[]; reload: () => Promise<void> }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const revoked: string[] = [];
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === GRANTS)
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ conversationGrants: GRANTED, nextCursor: null }),
      });
    if (path === APPS)
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(ADDED),
      });
    if (path.startsWith(`${GRANTS}/`) && request.method() === "DELETE") {
      revoked.push(decodeURIComponent(path.split("/").pop() ?? ""));
      return route.fulfill({ status: 204 });
    }
    // Nothing else on the side reaches a server here.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    });
  });
  const load = async () => {
    await page.goto(`${ORIGIN}/?theme=${theme}`);
    await page
      .getByRole("region", { name: "Allowed in this conversation" })
      .waitFor({ timeout: 15_000 });
    await style(page);
    await page.evaluate(() => document.fonts.ready);
  };
  await load();
  return { page, revoked, reload: load };
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // The transcript fades in: bring it to its end, so the picture shows it as a person sees it.
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
  await page.screenshot({
    path: join(shots, `allowances-${step}-${name}.png`),
  });
}

/** How every line in the section is drawn: one row each, its buttons inside its box. */
function linesOf(page: Page) {
  return page
    .getByRole("region", { name: "Allowed in this conversation" })
    .evaluate((section) => {
      const box = (element: Element) => element.getBoundingClientRect();
      const lines = [...section.children].filter(
        (child) => child.tagName === "DIV",
      );
      return {
        lines: lines.map((line) => {
          const text = line.querySelector("p") as HTMLElement;
          const buttons = [...line.querySelectorAll("button")];
          const middle = (element: Element) =>
            box(element).top + box(element).height / 2;
          return {
            text: text.textContent ?? "",
            whole: text.scrollWidth <= text.clientWidth,
            oneRow: buttons.every(
              (button) => Math.abs(middle(button) - middle(text)) <= 1,
            ),
            inside: buttons.every(
              (button) =>
                box(button).right <= box(line).right &&
                box(button).left >= box(text).right,
            ),
            heights: [...new Set(buttons.map((b) => box(b).height))],
            height: box(line).height,
          };
        }),
        sideways: document.documentElement.scrollWidth > innerWidth,
      };
    });
}

describe.skipIf(!asked)("Hiding an allowed action's line", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`the X hides the line, keeps it allowed and stays hidden after a reload, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const { page, revoked, reload } = await open(engine, theme, window);
          const name = `${engine}-${theme}-${window.width}`;
          try {
            await shoot(page, "before", name);
            const before = await linesOf(page);
            expect(before.sideways).toBe(false);
            expect(before.lines).toHaveLength(3);
            await page
              .getByRole("button", {
                name: "Turn off: Run command on Claude on Ben's Mac",
              })
              .waitFor();
            await shoot(page, "named", name);
            for (const line of before.lines) {
              expect(line.oneRow).toBe(true);
              expect(line.inside).toBe(true);
              // The X is as tall as Turn off beside it.
              expect(line.heights).toHaveLength(1);
            }

            await page
              .getByRole("button", { name: "Hide: Send message on Slack" })
              .click();
            await page
              .getByRole("button", { name: "Show the hidden action" })
              .waitFor();
            await page
              .getByRole("button", { name: "Hide: Send email on Gmail" })
              .click();
            await page
              .getByRole("button", { name: "Show the 2 hidden actions" })
              .waitFor();
            await style(page);
            await shoot(page, "after", name);
            const after = await linesOf(page);
            expect(after.sideways).toBe(false);
            expect(after.lines.map((line) => line.text)).toEqual([
              expect.stringContaining("is allowed in this conversation."),
              "2 more actions are allowed here.",
            ]);
            for (const line of after.lines) {
              expect(line.oneRow).toBe(true);
              expect(line.inside).toBe(true);
            }
            // The quiet line is as tall as the line above it, and read whole even on a phone.
            expect(after.lines[1]?.height).toBe(after.lines[0]?.height);
            expect(after.lines[1]?.whole).toBe(true);

            await reload();
            await expectSettled(() =>
              page
                .getByRole("button", { name: "Show the 2 hidden actions" })
                .isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              page
                .getByRole("button", {
                  name: "Turn off: Send message on Slack",
                })
                .count(),
            ).toBe(0);
            expect(revoked).toEqual([]);

            // Show brings them back, each with Turn off.
            await page
              .getByRole("button", { name: "Show the 2 hidden actions" })
              .click();
            await page
              .getByRole("button", { name: "Turn off: Send message on Slack" })
              .waitFor();
            expect(revoked).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);
});
