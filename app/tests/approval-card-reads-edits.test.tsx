import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import {
  DOCS_LAYOUT,
  DOCS_PAGE_BREAK,
  SHEETS_RULE,
} from "./approval-edit-payloads";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * An approval card for an app's edits says what each edit changes, and why it asks in the app's own
 * terms: in a real browser, in the app's stylesheet, light and dark, at a laptop's width and a
 * phone's.
 *
 * Found in the parity runs on staging (2026-12-04, build staging-20261205-79):
 *  - PX-22: two Google Docs "Update existing document" cards showed "fontSize … spaceAbove …
 *    pageBreakBefore", the raw edit, and "Version: 20261125_00".
 *  - PX-28: a Google Sheets "Mutate conditional format rules" card showed a column of bare numbers.
 *  - PX-22, PX-28, PX-52: each said "The app marks this as deleting or overwriting something" while
 *    the Bot edited the file it had just made.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-card-reads-edits.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. OPENBOT_APP_SHOTS=<dir> saves each state.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    // The transcript the app draws, from the conversation the test serves.
    entrypoints: [
      join(import.meta.dir, "approval-answered-layout.fixture.tsx"),
    ],
    target: "browser",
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

const call = (id: string, name: string, args: object) => ({
  id: `a-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});

const DOCS = "mcp__composio-googledocs__GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT";
const SHEETS =
  "mcp__composio-googlesheets__GOOGLESHEETS_MUTATE_CONDITIONAL_FORMAT_RULES";

const MESSAGES = [
  {
    id: "u1",
    role: "user",
    content:
      "Write the IC memo as a Google Doc, two pages, and build the 15-week cash forecast in a sheet.",
  },
  call("docs-1", DOCS, DOCS_LAYOUT),
  call("docs-2", DOCS, DOCS_PAGE_BREAK),
  call("sheets-1", SHEETS, SHEETS_RULE),
];

/** What the server now says for a tool its app marks destructive (DESTRUCTIVE_REASON). */
const REASON =
  "The app says this can change or remove what's already there, so you're asked first.";

const pending = (
  id: string,
  toolCallId: string,
  toolRef: string,
  args: object,
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-05T07:39:10.030Z",
  action: {
    botId: "parity-test",
    toolRef,
    effect: "write",
    scope: toolRef.split("/")[0],
    threadId: "thread-1",
    toolCallId,
    args,
    target: {},
    policy: { behaviour: "ask", source: "safety", reason: REASON },
  },
});

const REQUESTS = [
  pending(
    "approval-docs-1",
    "docs-1",
    "composio-googledocs/GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT",
    DOCS_LAYOUT,
  ),
  pending(
    "approval-docs-2",
    "docs-2",
    "composio-googledocs/GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT",
    DOCS_PAGE_BREAK,
  ),
  pending(
    "approval-sheets",
    "sheets-1",
    "composio-googlesheets/GOOGLESHEETS_MUTATE_CONDITIONAL_FORMAT_RULES",
    SHEETS_RULE,
  ),
];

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
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/answered.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/conversation.json")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(MESSAGES),
      });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const read = approvalInboxResponse(path, {
        enabled: true,
        requests: REQUESTS,
      });
      if (read)
        return route.fulfill({
          status: read.status,
          contentType: "application/json",
          body: await read.text(),
        });
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/answered.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  return page;
}

async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (
        animation.effect?.getComputedTiming().iterations !==
        Number.POSITIVE_INFINITY
      )
        animation.finish();
  });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

const cards = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

/** A card's labelled lines, as the person reads them: "Edit docs" beside what it says. */
const lines = (page: Page, card: number) =>
  cards(page)
    .nth(card)
    .locator('[data-slot="action-details"] dl > div')
    .evaluateAll((rows) =>
      rows.map((row) => ({
        label: row.querySelector("dt")?.textContent ?? "",
        value: (row.querySelector("dd") as HTMLElement | null)?.innerText ?? "",
      })),
    );

const WINDOWS = [
  { width: 1440, height: 1600 },
  { width: 390, height: 2600 },
];

describe.skipIf(!asked)("an approval card for an app's edits", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS) {
        const name = `${engine}-${theme}-${window.width}`;

        test(`says what each edit changes, and why it asks, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            await cards(page).nth(2).waitFor({ timeout: 15_000 });
            await styled(page);
            await shoot(page, `card-reads-edits-${name}`);

            const layout = await lines(page, 0);
            const pageBreak = await lines(page, 1);
            const rule = await lines(page, 2);

            // Each edit by what it changes, one line per kind with a count, never the raw edit.
            expect(layout).toEqual([
              {
                label: "Document ID",
                value: "1RHt2H1aVSlEglFiCokHc1tYq9Dp65Y31uCnQ-WF7YCg",
              },
              {
                label: "Edit docs",
                value: [
                  "Update text style: font size (7 times)",
                  "Update paragraph style: line spacing, space above, space below",
                  "Update paragraph style: space above (5 times)",
                ].join("\n"),
              },
            ]);
            expect(pageBreak.at(-1)).toEqual({
              label: "Edit docs",
              value: "Update paragraph style: page break before, space above",
            });
            // A rule by its settings' names.
            expect(rule.map((line) => line.label)).toEqual([
              "Sheet ID",
              "Spreadsheet ID",
              "Rule",
              "Operation",
            ]);
            expect(rule[2]?.value).toContain(
              "Boolean rule: format (text format, background color), condition (custom formula, values)",
            );

            for (let card = 0; card < 3; card++) {
              const text = (await cards(page).nth(card).innerText()) ?? "";
              // Why it asks, as the app said it, and nothing about deleting.
              expect(text).toContain(REASON);
              expect(text).not.toMatch(/delet|overwrit/i);
              expect(text).not.toContain("…");
              expect(text).not.toMatch(/pageBreakBefore|spaceAbove|fontSize/);
              expect(text).not.toContain("Version");
              expect(text).not.toContain('{"');
            }

            // Nothing scrolls sideways, and no line runs out of its card.
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const overflow = await cards(page).evaluateAll(
              (all) =>
                all.flatMap((card) =>
                  [...card.querySelectorAll("dd")].filter(
                    (line) => line.scrollWidth > line.clientWidth + 1,
                  ),
                ).length,
            );
            expect(overflow).toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});
