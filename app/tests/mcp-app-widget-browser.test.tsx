import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, FrameLocator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { marksPlugin } from "./marks-plugin";
import {
  answerMcpAppRequest,
  startWeatherServer,
  widgetPage,
} from "./mcp-app-weather-server";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * AN MCP APPS WIDGET FROM A CUSTOM MCP SERVER IS DRAWN IN THE CONVERSATION, IN OPENBOT'S CARD
 * (CopilotKit/OpenBot#2469).
 *
 * A real MCP server on the official SDK (`mcp-app-weather-server.ts`) has a tool whose
 * `_meta.ui.resourceUri` is a `ui://` page of the MCP Apps mime type; its widget is written with
 * the spec's own SDK (`mcp-app-widget.app.ts`). The conversation holds the activity the server
 * streams after that tool's answer, and the page is drawn by the app's own CopilotKit provider and
 * transcript, under the app's Trusted Types policy. Every request the widget makes reaches the
 * server through a stand-in for OpenBot's API (`answerMcpAppRequest`: the spec's request and answer,
 * sent on with the SDK's client as the server does). Checked, in a real browser:
 *
 * - the widget is in OpenBot's card, named by its app and action, and draws the tool's
 *   `structuredContent` in OpenBot's colors (its `hostContext`), light and dark;
 * - its button calls its own server's app-only tool, and the answer comes back to it;
 * - a message it asks for is put in the message box, and nothing is sent;
 * - a link it asks to open is asked about first, and opens only after Open;
 * - it fits the column at a phone's width and a laptop's, at the height it asks for;
 * - after a reload, it is drawn again from the stored conversation.
 *
 * And the regression: CopilotKit's own MCP Apps renderer used to draw it, unstyled ("Loading...")
 * and asking a runtime run nothing answers; now OpenBot's card does.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/mcp-app-widget-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as openbot-<engine>-<theme>-<width>.png, and after the
 * reload as openbot-<engine>-<theme>-<width>-reload.png.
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
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
type Theme = (typeof THEMES)[number];

/** The Content-Security-Policy `<meta>` in the app's `index.html`: Trusted Types, as the app runs. */
function cspMeta(): string {
  const html = readFileSync(join(APP, "index.html"), "utf8");
  return (
    /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i.exec(html)?.[0] ?? ""
  );
}

async function bundle(entry: string, plugins = [marksPlugin]) {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    target: "browser",
    format: "esm",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // A map component's library, loaded only when a Bot draws a map: none is drawn here.
    external: ["maplibre-gl"],
    plugins,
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
let baseStyles: string;
let weather: Awaited<ReturnType<typeof startWeatherServer>>;
let toolResult: unknown;

beforeAll(async () => {
  if (!asked) return;
  const [page, fixture] = await Promise.all([
    bundle("mcp-app-widget.app.ts", []),
    bundle("mcp-app-widget-browser.fixture.tsx"),
  ]);
  script = fixture;
  baseStyles = await stylesheet([]);
  weather = await startWeatherServer(widgetPage(page));
  // What the Bot's call of the tool answered: the result the server streams in the activity.
  toolResult = await weather.client.callTool({
    name: "get_forecast",
    arguments: { city: "Lisbon" },
  });
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(
        engine === "chromium"
          ? {
              channel: "chromium",
              /*
               * Chromium puts a sandboxed frame in a process of its own, and Playwright doesn't
               * reach a frame of one inside another: the widget, inside CopilotKit's proxy. Kept in
               * the page's process, it is drawn the same and the test can read it.
               */
              args: ["--disable-features=IsolateSandboxedIframes"],
            }
          : {},
      ),
    );
  }
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await weather?.close();
});

/** While true, OpenBot's API refuses every request, as it does for a Bot that lost the app. */
let refusing = false;
const REFUSAL =
  "This Bot can't use Weather any more. Ask an admin to give it back.";

/** What the widget asked OpenBot's API for, in order. */
type Asked = { method: string; params: Record<string, unknown> };

async function open(
  engine: string,
  theme: Theme,
  window: { width: number; height: number },
  extraHead = "",
): Promise<{ page: Page; asked: Asked[]; problems: string[] }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const asked: Asked[] = [];
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  if (process.env.OPENBOT_MCP_DEBUG)
    page.on("console", (message) => console.log(`[page] ${message.text()}`));
  await page.addInitScript((result) => {
    (window as unknown as { __mcpResult: unknown }).__mcpResult = result;
  }, toolResult);
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  const meta = cspMeta();
  await context.route("https://weather.example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Forecast</p>" }),
  );
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/fixture.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // The app's tokens and fonts from the first paint, as the app's own stylesheet has them.
    if (path === "/base.css")
      return route.fulfill({ contentType: "text/css", body: baseStyles });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (
      path ===
        "/api/v2/organizations/default/bots/bot-1/apps/weather/mcp-app-requests" &&
      request.method() === "POST"
    ) {
      const body = request.postDataJSON();
      asked.push({ method: body.method, params: body.params });
      if (!request.headers()["idempotency-key"])
        return route.fulfill({ status: 400, json: { detail: "no key" } });
      return route.fulfill({
        json: refusing
          ? { outcome: "refused", refusal: REFUSAL }
          : await answerMcpAppRequest(weather.client, body),
        headers: { "cache-control": "private, no-store" },
      });
    }
    if (path.startsWith("/api/"))
      return route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        body: JSON.stringify({ title: "Not served here.", status: 404 }),
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8">${meta}${extraHead}<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="/base.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
    });
  });
  await page.goto(ORIGIN);
  return { page, asked, problems };
}

/** The widget's own page: inside CopilotKit's sandbox proxy, inside OpenBot's card. */
function widgetIn(page: Page): FrameLocator {
  return page
    .locator('[data-slot="mcp-app-card"] [data-testid="mcp-app-iframe"]')
    .contentFrame()
    .locator("iframe")
    .contentFrame();
}

/** The card, by what it is named: the app and its action. */
function cardIn(page: Page) {
  return page.getByRole("figure", { name: "Weather: Get forecast" });
}

/** Until the widget has drawn the forecast and the card has its height. */
async function drawn(page: Page, temperature = "21°C") {
  await cardIn(page).waitFor({ timeout: 20_000 });
  await widgetIn(page)
    .getByText(temperature, { exact: true })
    .waitFor({ timeout: 20_000 });
  await page
    .locator('[data-slot="mcp-app-card"][data-state="ready"]')
    .waitFor({ timeout: 20_000 });
}

/** Styles the classes the page draws now, and waits until nothing moves. */
async function settle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  // Until nothing moves, the widget's frame taking the height it reported included.
  await still(page);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/** Where the card sits, and whether the widget fits in it with nothing cut off. */
async function fit(page: Page) {
  return page.evaluate(() => {
    const card = document.querySelector('[data-slot="mcp-app-card"]');
    const column = document.querySelector("[data-transcript-column]");
    const frame = card?.querySelector<HTMLIFrameElement>(
      '[data-testid="mcp-app-iframe"]',
    );
    if (!card || !column || !frame) throw new Error("no card");
    const cardBox = card.getBoundingClientRect();
    const columnBox = column.getBoundingClientRect();
    const scroller = column.closest('[data-slot="message-scroller-viewport"]');
    return {
      inside:
        cardBox.left >= columnBox.left - 0.5 &&
        cardBox.right <= columnBox.right + 0.5,
      cardWidth: cardBox.width,
      columnWidth: columnBox.width,
      frameHeight: frame.getBoundingClientRect().height,
      sideways: scroller
        ? scroller.scrollWidth - scroller.clientWidth
        : document.documentElement.scrollWidth - innerWidth,
    };
  });
}

describe.skipIf(!asked)("an MCP Apps widget from a custom MCP server", () => {
  test("is drawn in OpenBot's card, not CopilotKit's unstyled one (regression)", async () => {
    const engine = engines[0] ?? "chromium";
    const { page, asked } = await open(engine, "light", WINDOWS[1]);
    try {
      // OpenBot's card, named by the app and its action, with the widget drawn inside it.
      await drawn(page);
      await expect(cardIn(page).getAttribute("data-slot")).resolves.toBe(
        "mcp-app-card",
      );
      // CopilotKit's own renderer said "Loading..." in a bare box and asked a run nothing answers.
      expect(await page.getByText("Loading...", { exact: true }).count()).toBe(
        0,
      );
      // The page was read through OpenBot's API, for the page the tool declared.
      expect(asked[0]).toEqual({
        method: "resources/read",
        params: { uri: "ui://weather/forecast.html" },
      });
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `${engine}, ${theme}, ${window.width}px`;

        test(`draws the forecast, calls its own tool, fills the message box and asks before a link, ${where}`, async () => {
          const { page, asked, problems } = await open(engine, theme, window);
          try {
            await drawn(page);
            const widget = widgetIn(page);

            // The tool's structuredContent, drawn by the widget, in OpenBot's mode and colors.
            await widget.getByText("Lisbon", { exact: true }).waitFor();
            await widget.getByText("Sunny", { exact: true }).waitFor();
            await widget.locator(`body[data-theme="${theme}"]`).waitFor();
            const look = await widget.locator("html").evaluate((html) => ({
              card: getComputedStyle(html)
                .getPropertyValue("--color-background-primary")
                .trim(),
              font: getComputedStyle(html).getPropertyValue("--font-sans"),
              backdrop: getComputedStyle(html).backgroundColor,
            }));
            const card = await page
              .locator('[data-slot="mcp-app-card"]')
              .evaluate((element) =>
                getComputedStyle(element).getPropertyValue("--card").trim(),
              );
            expect(card).not.toBe("");
            expect(look.card).toBe(card);
            expect(look.font).toContain("Figtree");

            // It fits the column, at the height it asked for, with nothing sideways.
            await settle(page);
            // On the card's own color, in dark too: never the browser's dark canvas.
            const fill = await page
              .locator('[data-slot="mcp-app-card"]')
              .evaluate((element) => getComputedStyle(element).backgroundColor);
            expect(look.backdrop).toBe(fill);
            const placed = await fit(page);
            expect(placed.inside).toBe(true);
            expect(placed.cardWidth).toBeGreaterThan(placed.columnWidth * 0.9);
            expect(placed.sideways).toBeLessThanOrEqual(0);
            const content = await widget
              .locator("html")
              .evaluate((html) => html.scrollHeight);
            expect(placed.frameHeight).toBeGreaterThanOrEqual(content - 1);
            await shoot(page, `openbot-${engine}-${theme}-${window.width}`);

            // Its own server's app-only tool, through OpenBot's API, and the answer back in it.
            await widget.getByRole("button", { name: "Refresh" }).click();
            await widget
              .getByText("Refreshed: 22°C", { exact: true })
              .waitFor({ timeout: 10_000 });
            expect(asked.at(-1)).toMatchObject({
              method: "tools/call",
              params: {
                name: "refresh_forecast",
                arguments: { city: "Lisbon" },
              },
            });
            expect(weather.calls.at(-1)?.name).toBe("refresh_forecast");

            // A message it asks for waits in the box for the person; nothing is sent.
            await widget.getByRole("button", { name: "Ask the Bot" }).click();
            await page
              .getByRole("textbox", { name: "Message" })
              .filter({ hasText: "What should I pack for Lisbon?" })
              .waitFor({ timeout: 10_000 });
            expect(
              await page.evaluate(
                () => (window as unknown as { __sent: string[] }).__sent,
              ),
            ).toEqual([]);

            // A link it asks to open is asked about first, naming where it goes.
            await widget.getByRole("button", { name: "Open forecast" }).click();
            const dialog = page.getByRole("dialog", {
              name: "Open weather.example.com?",
            });
            await dialog.waitFor({ timeout: 10_000 });
            await settle(page);
            await shoot(
              page,
              `openbot-${engine}-${theme}-${window.width}-link`,
            );
            const [opened] = await Promise.all([
              page.context().waitForEvent("page", { timeout: 10_000 }),
              dialog.getByRole("button", { name: "Open" }).click(),
            ]);
            expect(opened.url()).toBe("https://weather.example.com/lisbon");
            await opened.close();
            await dialog.waitFor({ state: "hidden" });

            // After a reload, drawn again from the stored conversation, with its input and result.
            await page.reload();
            await drawn(page);
            await settle(page);
            await shoot(
              page,
              `openbot-${engine}-${theme}-${window.width}-reload`,
            );
            expect(problems).toEqual([]);
          } finally {
            await page.context().close();
          }
        }, 120_000);
      }

  for (const engine of engines)
    for (const theme of THEMES)
      test(`a refused page says why in OpenBot's card, and Try again draws it once allowed, ${engine}, ${theme}`, async () => {
        refusing = true;
        const { page } = await open(engine, theme, WINDOWS[0]);
        try {
          const failed = cardIn(page).getByRole("alert");
          await failed.waitFor({ timeout: 20_000 });
          await failed.getByText(REFUSAL, { exact: true }).waitFor();
          await settle(page);
          await shoot(page, `openbot-${engine}-${theme}-390-refused`);
          refusing = false;
          await failed.getByRole("button", { name: "Try again" }).click();
          await drawn(page);
        } finally {
          refusing = false;
          await page.context().close();
        }
      }, 60_000);

  test("is drawn under OpenBot Desktop's frame policy", async () => {
    /*
     * OpenBot Desktop's window gives OpenBot's page a `frame-src` of the frames its navigation guard
     * keeps (outside-links.js, `frame_sources` in outside_links.rs). Its narrowest part, the page's
     * own origin and addresses that aren't the web, is enough: the proxy and the widget are drawn
     * from `srcdoc`, which no frame source governs, and the guard never takes them for leaving.
     */
    const engine = engines[0] ?? "chromium";
    const { page, asked } = await open(
      engine,
      "light",
      WINDOWS[1],
      `<meta http-equiv="Content-Security-Policy" content="frame-src 'self' blob: data:">`,
    );
    try {
      await drawn(page);
      await widgetIn(page).getByRole("button", { name: "Refresh" }).click();
      await widgetIn(page)
        .getByText("Refreshed: 22°C", { exact: true })
        .waitFor({ timeout: 10_000 });
      expect(asked.map((one) => one.method)).toEqual([
        "resources/read",
        "tools/call",
      ]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("is drawn again in the new mode when light and dark change", async () => {
    const engine = engines[0] ?? "chromium";
    const { page } = await open(engine, "light", WINDOWS[0]);
    try {
      await drawn(page);
      await widgetIn(page).locator('body[data-theme="light"]').waitFor();
      await page.evaluate(() => {
        document.documentElement.classList.replace("light", "dark");
        document.documentElement.style.colorScheme = "dark";
      });
      await widgetIn(page)
        .locator('body[data-theme="dark"]')
        .waitFor({ timeout: 20_000 });
      await widgetIn(page).getByText("21°C", { exact: true }).waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
