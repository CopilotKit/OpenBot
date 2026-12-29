import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { parse } from "yaml";
import type {
  BrowserConsoleMessage,
  BrowserNetworkRequest,
  BrowserNetworkRequestDetail,
} from "@/lib/api/generated/model";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * Developer tools in a Bot's browser, drawn by a real browser: the panel under the Bot's screen fits the window with
 * the page above it, nothing in it runs off its side, and the Bot's page is still a screen to work in, in a window of
 * any width, light and dark.
 *
 * The real `ComputerView`, opened full size, with the app's stylesheet, served the spec's own examples for the log.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-browser-dev-tools-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds the engine Safari and the Mac window draw with. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as dev-tools-<state>-<engine>-<theme>-<width>.png; `before` is the same
 * window from an OpenBot that keeps no log, which is the window as it was.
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
const BOT = "reports";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
/** OpenBot Desktop's window as it opens, a wide window, and a phone. */
const WINDOWS = [
  { width: 1280, height: 800 },
  { width: 1000, height: 800 },
  { width: 390, height: 844 },
] as const;
type Window = (typeof WINDOWS)[number];

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Example = { value: unknown };
const spec = parse(
  readFileSync(join(APP, "..", "api", "openapi.yaml"), "utf8"),
) as { components: { examples: Record<string, Example> } };
function example<T>(name: string): T {
  const found = spec.components.examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${name} example`);
  return structuredClone(found) as T;
}

const TAB = "tab_1";
/** The Bot driving, on the page the spec's examples come from. */
const DRIVING: BotBrowserApiState = {
  open: true,
  tabs: [
    {
      id: TAB,
      url: "https://app.example.com/reports",
      title: "Reports",
      active: true,
    },
  ],
  recorder: {
    connected: false,
    phase: "idle",
    actions: 0,
    narration: "external",
  },
  mine: false,
  recordingIsMine: false,
} as BotBrowserApiState;

/** The spec's examples, with a warning, an info line and a long error beside them, as a real page writes. */
function consoleLog(): BrowserConsoleMessage[] {
  const [first, ...rest] = example<{ messages: BrowserConsoleMessage[] }>(
    "BotBrowserConsoleExample",
  ).messages;
  return [
    ...(first ? [first] : []),
    {
      id: "con_41a",
      tabId: TAB,
      at: "2026-12-11T17:02:53.500Z",
      level: "warning",
      text: "[Deprecation] Synchronous XMLHttpRequest on the main thread is deprecated because of its detrimental effects to the end user's experience.",
      url: "https://app.example.com/assets/vendor.js",
      line: 44,
    },
    {
      id: "con_41b",
      tabId: TAB,
      at: "2026-12-11T17:02:53.700Z",
      level: "info",
      text: "Report filters restored from the address",
    },
    ...rest,
    {
      id: "con_43",
      tabId: TAB,
      at: "2026-12-11T17:02:55.000Z",
      level: "error",
      text: "Uncaught (in promise) Error: summary unavailable\n    at loadSummary (https://app.example.com/assets/app.js:1290:15)\n    at async Promise.all (index 2)",
      url: "https://app.example.com/assets/app.js",
      line: 1290,
    },
    {
      id: "con_44",
      tabId: TAB,
      at: "2026-12-11T17:02:55.100Z",
      level: "debug",
      text: "render took 18ms",
    },
  ];
}

function networkLog(): BrowserNetworkRequest[] {
  const requests = example<{ requests: BrowserNetworkRequest[] }>(
    "BotBrowserNetworkExample",
  ).requests;
  return [
    ...requests.slice(0, 1),
    {
      id: "net_120",
      tabId: TAB,
      at: "2026-12-11T17:02:53.010Z",
      method: "GET",
      url: "https://app.example.com/assets/app.js?v=4f1c2a",
      resourceType: "script",
      status: 200,
      mimeType: "text/javascript",
      size: 412_880,
      durationMs: 1340.2,
      failure: null,
    },
    {
      id: "net_125",
      tabId: TAB,
      at: "2026-12-11T17:02:53.400Z",
      method: "GET",
      url: "https://fonts.example-cdn.com/inter-var.woff2",
      resourceType: "font",
      status: null,
      failure: "net::ERR_NAME_NOT_RESOLVED",
    },
    ...requests.slice(1),
    {
      id: "net_140",
      tabId: TAB,
      at: "2026-12-11T17:02:54.200Z",
      method: "POST",
      url: "https://api.example.com/v1/reports/export?format=csv&range=last-30-days&include=summary,lines,attachments",
      resourceType: "fetch",
      status: 202,
      mimeType: "application/json",
      size: 88,
      durationMs: 96.1,
      failure: null,
    },
  ];
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bot-browser-dev-tools-layout.fixture.tsx"),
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
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "chromium"
        ? await playwright.chromium.launch({ channel: "chromium" })
        : await playwright.webkit.launch(),
    );
});

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Builds the stylesheet for every class now in the page, again after each state draws new ones. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.evaluate(() =>
    document.querySelector("style[data-test-styles]")?.remove(),
  );
  const content = await stylesheet([...new Set(classes)]);
  await page.evaluate((css) => {
    const style = document.createElement("style");
    style.dataset.testStyles = "";
    style.textContent = css;
    document.head.append(style);
  }, content);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function open(
  engine: string,
  window: Window,
  theme: Theme,
  offered: boolean,
  empty = false,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({ viewport: window });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.routeWebSocket(/.*/, () => {});
  const details = Object.fromEntries(
    [
      example<BrowserNetworkRequestDetail>(
        "BrowserNetworkRequestDetailExample",
      ),
    ].map((detail) => [detail.id, detail]),
  );
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
      });
    if (path === "/view.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === "/api/v2/organizations/default/deployment")
      return route.fulfill({
        json: {
          edition: "team",
          botComputers: true,
          ...(offered ? { botBrowserLogs: true } : {}),
        },
      });
    const computer = `/api/v2/organizations/default/computers/${BOT}`;
    if (path === `${computer}/screenshot`)
      return route.fulfill({
        json: {
          base64: PIXEL,
          width: 1280,
          height: 800,
          capturedAt: new Date(0).toISOString(),
          url: "https://app.example.com/reports",
          title: "Reports",
        },
      });
    if (path === computer)
      return route.fulfill({ json: { botId: BOT, state: "ready" } });
    if (path === `${computer}/control`)
      return route.fulfill({
        json: {
          holder: "bot",
          since: new Date(0).toISOString(),
          requested: false,
        },
      });
    if (path === `${computer}/browser`) return route.fulfill({ json: DRIVING });
    // Everything at once on the first read, nothing new after it: the panel holds still for its picture.
    const since = url.searchParams.get("since");
    if (path === `${computer}/browser/console`)
      return route.fulfill({
        json: { messages: since || empty ? [] : consoleLog(), dropped: 0 },
      });
    if (path === `${computer}/browser/network`)
      return route.fulfill({
        json: { requests: since || empty ? [] : networkLog(), dropped: 0 },
      });
    if (path.startsWith(`${computer}/browser/network/`)) {
      const detail = details[path.split("/").pop() ?? ""];
      if (!detail) return route.fulfill({ status: 404, json: {} });
      const { body, ...rest } = detail;
      return route.fulfill({
        json:
          url.searchParams.get("body") === "true"
            ? detail
            : { ...rest, body: null },
      });
    }
    return route.fulfill({ status: 404, json: { error: "not found" } });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .getByRole("button", { name: "Open the Bot's screen full size" })
    .click();
  await page
    .getByRole("dialog", { name: "The Bot's screen" })
    .getByRole("textbox", { name: "Address" })
    .waitFor();
  await styled(page);
  return page;
}

async function shot(
  page: Page,
  state: string,
  engine: string,
  theme: Theme,
  window: Window,
) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `dev-tools-${state}-${engine}-${theme}-${window.width}.png`,
    ),
  });
}

/** Where the panel, the Bot's page and the window sit, and whether anything in the panel runs off its side. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const view = document.querySelector(
      '[aria-label="The Bot\'s screen"]',
    ) as HTMLElement;
    const box = (element: Element | null | undefined) => {
      const rect = (element as HTMLElement).getBoundingClientRect();
      return {
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        height: Math.round(rect.height),
      };
    };
    const panel = view.querySelector(
      'section[aria-label="Developer tools"]',
    ) as HTMLElement;
    // Anything in the panel wider than the panel, other than a scroller that is meant to be.
    const overflowing = [...panel.querySelectorAll("*")].filter((element) => {
      const rect = element.getBoundingClientRect();
      const outer = panel.getBoundingClientRect();
      return rect.width > 0 && rect.right > outer.right + 1;
    }).length;
    return {
      window: { width: innerWidth, height: innerHeight },
      scrolled: view.scrollTop,
      panel: box(panel),
      screen: box(view.querySelector('[style*="aspect-ratio"]')),
      overflowing,
    };
  });
}

describe.skipIf(!asked)("Developer tools in a Bot's browser", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      test(`say what will show while the page has written nothing, in ${engine}, ${theme}`, async () => {
        const window = WINDOWS[1];
        const page = await open(engine, window, theme, true, true);
        try {
          const view = page.getByRole("dialog", { name: "The Bot's screen" });
          const read = page.waitForResponse((response) =>
            new URL(response.url()).pathname.endsWith("/browser/console"),
          );
          await view
            .getByRole("button", { name: "Developer tools", exact: true })
            .click();
          const panel = view.getByRole("region", { name: "Developer tools" });
          // Neither list is drawn once the log has answered: an empty state stands where it would be.
          await read;
          await still(page);
          await expectSettled(() =>
            panel.getByRole("list", { name: "Console messages" }).count(),
          ).toBe(0);
          await styled(page);
          await shot(page, "empty-console", engine, theme, window);
          expect((await measured(page)).overflowing).toBe(0);
          await panel.getByRole("tab", { name: "Network" }).click();
          await panel.getByRole("checkbox", { name: "Failed only" }).waitFor();
          await styled(page);
          await shot(page, "empty-network", engine, theme, window);
          await expectSettled(() =>
            panel.getByRole("table", { name: "Network requests" }).count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 60_000);
  for (const engine of engines)
    for (const window of WINDOWS)
      for (const theme of THEMES)
        test(`fit under the Bot's page in ${engine}, ${theme}, ${window.width}x${window.height}`, async () => {
          const before = await open(engine, window, theme, false);
          try {
            await shot(before, "before", engine, theme, window);
          } finally {
            await before.close();
          }
          const page = await open(engine, window, theme, true);
          try {
            const view = page.getByRole("dialog", { name: "The Bot's screen" });
            const button = view.getByRole("button", {
              name: "Developer tools",
              exact: true,
            });
            await shot(page, "closed", engine, theme, window);
            await button.click();
            await expectSettled(() => button.getAttribute("aria-pressed")).toBe(
              "true",
            );
            const panel = view.getByRole("region", { name: "Developer tools" });
            await panel
              .getByRole("list", { name: "Console messages" })
              .waitFor();
            await styled(page);
            await shot(page, "console", engine, theme, window);
            const consoleAt = await measured(page);
            // The panel is inside the window, under the Bot's page, which is still a screen to work in.
            expect(consoleAt.panel.bottom).toBeLessThanOrEqual(
              consoleAt.window.height,
            );
            expect(consoleAt.screen.bottom).toBeLessThanOrEqual(
              consoleAt.panel.top,
            );
            expect(consoleAt.screen.height).toBeGreaterThanOrEqual(150);
            expect(consoleAt.overflowing).toBe(0);

            // Its top edge dragged up: the panel grows, no taller than the window allows, and the window fits the Bot's
            // page above it again.
            const edge = panel.getByRole("separator", {
              name: "Resize developer tools",
            });
            const grip = await steadyBox(edge);
            if (!grip) throw new Error("the panel's edge isn't drawn");
            const tallest = Number(await edge.getAttribute("aria-valuemax"));
            await page.mouse.move(grip.x + grip.width / 2, grip.y + 1);
            await page.mouse.down();
            await page.mouse.move(grip.x + grip.width / 2, grip.y - 120, {
              steps: 6,
            });
            await page.mouse.up();
            await still(page);
            await shot(page, "console-taller", engine, theme, window);
            const tallerAt = await measured(page);
            expect(tallerAt.panel.height).toBeGreaterThan(
              consoleAt.panel.height + 60,
            );
            expect(tallerAt.panel.height).toBeLessThanOrEqual(tallest + 1);
            expect(tallerAt.panel.bottom).toBeLessThanOrEqual(
              tallerAt.window.height,
            );
            expect(tallerAt.screen.bottom).toBeLessThanOrEqual(
              tallerAt.panel.top,
            );
            await expectSettled(async () =>
              Number(await edge.getAttribute("aria-valuenow")),
            ).toBe(tallerAt.panel.height);
            // Back to where it was, for the pictures after this one.
            await edge.focus();
            await page.keyboard.press("Home");
            for (
              let step = 0;
              step < 40 &&
              Number(await edge.getAttribute("aria-valuenow")) <
                consoleAt.panel.height;
              step += 1
            )
              await page.keyboard.press("ArrowUp");
            await still(page);

            await panel.getByRole("tab", { name: "Network" }).click();
            await panel
              .getByRole("table", { name: "Network requests" })
              .waitFor();
            await styled(page);
            await shot(page, "network", engine, theme, window);
            expect((await measured(page)).overflowing).toBe(0);

            // The failed request, fourth in the list: opened, its row goes to the top of the list, in sight above
            // its detail, which runs longer than the panel.
            await panel
              .getByRole("button", { name: "/v1/reports/summary" })
              .click();
            await panel
              .getByRole("region", { name: "Response headers" })
              .waitFor();
            await styled(page);
            await shot(page, "failed-detail", engine, theme, window);
            expect((await measured(page)).overflowing).toBe(0);
            const opened = await page.evaluate(() => {
              const row = document
                .querySelector('button[aria-expanded="true"]')
                ?.closest("tr");
              const scroller = row?.closest('[data-slot="table-container"]');
              const head = scroller?.querySelector("thead");
              if (!row || !scroller || !head) return null;
              const list = scroller.getBoundingClientRect();
              const at = row.getBoundingClientRect();
              const headings = [...head.querySelectorAll("th")].filter(
                (cell) => cell.getBoundingClientRect().width > 0,
              );
              return {
                // The headings reach the table's far side with the detail open: no columns made up by its span.
                headingsEnd:
                  headings.at(-1)?.getBoundingClientRect().right ?? 0,
                tableEnd:
                  scroller.querySelector("table")?.getBoundingClientRect()
                    .right ?? 0,
                top: at.top,
                bottom: at.bottom,
                listTop: list.top + head.getBoundingClientRect().height,
                listBottom: list.bottom,
                scrolled: scroller.scrollTop,
              };
            });
            expect(opened).not.toBeNull();
            if (opened) {
              expect(opened.scrolled).toBeGreaterThan(0);
              expect(
                Math.abs(opened.headingsEnd - opened.tableEnd),
              ).toBeLessThanOrEqual(1);
              // At the top of the list, right under its headings.
              expect(Math.abs(opened.top - opened.listTop)).toBeLessThanOrEqual(
                2,
              );
              expect(opened.bottom).toBeLessThanOrEqual(opened.listBottom);
            }
            // Its body, asked for further down the detail.
            await panel
              .getByRole("button", { name: "Show response body" })
              .click();
            await panel
              .getByRole("region", { name: "Response body" })
              .waitFor();
            await styled(page);
            await shot(page, "failed-body", engine, theme, window);
            expect((await measured(page)).overflowing).toBe(0);
            await panel.getByRole("checkbox", { name: "Failed only" }).click();
            await still(page);
            await shot(page, "failed-only", engine, theme, window);
            expect((await measured(page)).overflowing).toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);
});
