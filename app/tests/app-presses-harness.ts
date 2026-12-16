import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { still } from "./page-still";
import { browserBuild } from "./browser-bundle";

/**
 * What the app-presses browser tests share: the fixture's screens bundled and styled as the app's
 * build styles them, a browser per engine, a page whose requests to the API a test answers (and may
 * hold), and a way to time a press until the screen shows what it did.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/<file>
 *
 * With OPENBOT_APP_SHOTS=<dir> each test saves what it checked, light and dark.
 */
export const asked = process.env.OPENBOT_APP_BROWSER === "1";
export const shots = process.env.OPENBOT_APP_SHOTS;
export const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP_DIR = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
export const ORGANIZATION = "/api/v2/organizations/default";

export type Theme = "light" | "dark";

/** A request the page made to the API, as a test's answer reads it. */
export type ApiRequest = {
  method: string;
  url: URL;
  body: Record<string, unknown> | null;
};

/** What the test answers a request with, or undefined for one it has no answer for. */
export type Answer = (
  request: ApiRequest,
) => Promise<Response | undefined> | Response | undefined;

/** A promise a test settles when it lets a held answer go. */
export function deferred() {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

export const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * What Admin's frame asks for on every page, as the server answers an admin of a team OpenBot:
 * the person, the deployment, Settings' sidebar, and nothing waiting.
 */
export function adminFrame({ method, url }: ApiRequest): Response | undefined {
  if (method !== "GET") return undefined;
  const path = url.pathname;
  if (path === DEPLOYMENT_PATH)
    return deploymentResponse({
      edition: "team",
      generativeUi: true,
      builtInBots: true,
    });
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "admin",
      },
      version: "v1.2.12",
    });
  if (path === `${ORGANIZATION}/shared-use-requests`)
    return Response.json({ sharedUseRequests: [], nextCursor: null });
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  if (path === SETUP_CHECKLIST_PATH)
    return setupChecklistResponse({ audience: "admin", rows: [] });
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "owner",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/reviewer-guidance`)
    return Response.json({ guidance: null });
  if (path === `${ORGANIZATION}/management`)
    return Response.json(
      {
        type: "https://open.bot/errors/management-unavailable",
        title: "Managed updates aren't available here.",
        status: 404,
        detail: "Managed updates aren't available for this OpenBot.",
        code: "MANAGEMENT_UNAVAILABLE",
        category: "not_found",
        retryable: false,
        requestId: "req_test",
        traceId: "trace_test",
      },
      { status: 404 },
    );
  return undefined;
}

/**
 * What every page's frame asks for whatever the page is, where a test gives no answer of its own:
 * the person's imports from other assistants, which list apps to connect again (the moved-apps
 * notice), answered as for somebody who has imported nothing.
 */
function importsFrame(method: string, url: URL): Response | undefined {
  if (method === "GET" && url.pathname === `${ORGANIZATION}/assistant-imports`)
    return Response.json({ items: [], nextCursor: null });
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "app-presses.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP_DIR, "node_modules", name),
    join(APP_DIR, "..", "node_modules", name),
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
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", APP_DIR),
  );
  const entry = join(APP_DIR, "src", "styles.css");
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

/** The browsers and the bundle a file's tests share. */
export function presses() {
  const browsers = new Map<string, Browser>();
  const css = new Map<string, string>();
  let script = "";

  async function setUp() {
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
  }

  async function tearDown() {
    for (const browser of browsers.values()) await browser.close();
  }

  /** Styles the page for the classes on it now, as the app's build styles it. */
  async function style(page: Page) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    const key = [...new Set(classes)].sort().join(" ");
    let sheet = css.get(key);
    if (!sheet) {
      sheet = await stylesheet(key.split(" "));
      css.set(key, sheet);
    }
    await page.evaluate((content) => {
      const tag =
        document.getElementById("app-styles") ??
        document.head.appendChild(document.createElement("style"));
      tag.id = "app-styles";
      tag.textContent = content;
    }, sheet);
  }

  /**
   * A page at `path`, every API request answered by `answer` (a request it has no answer for is
   * answered 404 and listed in `unanswered`).
   */
  async function open(
    path: string,
    engine: string,
    theme: Theme,
    answer: Answer,
  ): Promise<{ page: Page; unanswered: string[] }> {
    const browser = browsers.get(engine);
    if (!browser) throw new Error(`no ${engine}`);
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    page.on("pageerror", (error) => console.error(error));
    const inter = join(packageDir("@fontsource-variable/inter"), "files");
    const unanswered: string[] = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/screens.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      const font = join(inter, url.pathname.split("/").pop() ?? "");
      if (url.pathname.startsWith("/files/") && existsSync(font))
        return route.fulfill({ path: font });
      if (url.pathname.startsWith("/api/")) {
        const text = request.postData();
        const response =
          (await answer({
            method: request.method(),
            url,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
          })) ?? importsFrame(request.method(), url);
        if (!response) unanswered.push(`${request.method()} ${url.pathname}`);
        return response
          ? route
              .fulfill({
                status: response.status,
                contentType:
                  response.headers.get("content-type") ?? "application/json",
                body: await response.text(),
              })
              // The page may have closed while the answer was held.
              .catch(() => undefined)
          : route
              .fulfill({ status: 404, json: { detail: "Not found." } })
              .catch(() => undefined);
      }
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    });
    await page.goto(`${ORIGIN}${path}`);
    return { page, unanswered };
  }

  /** Styled, fonts in, and still: ready to look at. `heldReads` where the test holds a read back on purpose. */
  async function ready(
    page: Page,
    { heldReads = false }: { heldReads?: boolean } = {},
  ) {
    await style(page);
    await page.evaluate(() => document.fonts.ready);
    await still(page, { heldReads });
  }

  /** Saves the page as `<name>-<engine>-<theme>.png` under OPENBOT_APP_SHOTS, where asked. */
  async function shot(page: Page, name: string, engine: string, theme: Theme) {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await style(page);
    await page.screenshot({
      path: join(shots, `${name}-${engine}-${theme}.png`),
    });
  }

  return { setUp, tearDown, open, ready, shot, style };
}

/**
 * Press `selector` and count the milliseconds until `shows(arg)` is true of the page, looked at a
 * frame at a time, the way a person sees it.
 */
export async function pressedUntil(
  page: Page,
  selector: string,
  shows: (arg: string) => boolean,
  arg: string,
  timeout = 8_000,
): Promise<number> {
  await page.evaluate((selector) => {
    const target = document.querySelector<HTMLElement>(selector);
    if (!target) throw new Error(`nothing matches ${selector}`);
    (window as unknown as { pressedAt: number }).pressedAt = performance.now();
    target.click();
  }, selector);
  await page.waitForFunction(shows, arg, { polling: "raf", timeout });
  return page.evaluate(() =>
    Math.round(
      performance.now() -
        (window as unknown as { pressedAt: number }).pressedAt,
    ),
  );
}
