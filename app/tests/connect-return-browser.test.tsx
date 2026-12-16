import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { waitUntil } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";

/**
 * Connecting an app from a Bot's card, and coming back to the conversation with the app connected
 * and the Bot carrying on, in OpenBot Desktop's window and in a browser tab, in a real browser.
 *
 * FOUND IN DOGFOODING, 8 DEC (Jerel): in OpenBot Desktop, he asked the General Assistant "Can you
 * access slack", pressed Connect on Slack's card, signed in to Slack in his browser, and the browser
 * said "Slack is connected" and sent him back. Back in the window, the card still said Connect. He
 * had looked at the window while he was still signing in, and the window had asked the directory
 * then, been told not yet, and asked nothing when he really came back: the account sat at the
 * directory unrecorded until he pressed Connect a second time. And when the Bot did carry on, the
 * conversation said "Slack is ready now. Please carry on." as him: "I didn't send this message". So
 * the server is asked to carry the Bot on (carryOnConversation), and nothing is sent as the person.
 *
 * The window is OpenBot Desktop's as the page sees it: Tauri's internals, and the shim the window
 * injects (`desktop/src-tauri/src/outside-links.js`), which hands every way out to the person's
 * browser. Here the browser is the test: what is handed over is listed, and coming back to the
 * window is the window's focus event, which is what the shim and the confirm listen for.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/connect-return-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as connect-return-<step>-<engine>.png.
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

const APP_DIR = join(import.meta.dir, "..");
/**
 * OpenBot's address: a real server on this machine (`origin` below), which answers the verifier with
 * real redirects, as a browser's fetch must follow them; everything else on it the test answers.
 */
let ORIGIN = "";
const VENDOR = "https://slack.test";
const CONSENT = `${VENDOR}/consent`;
const SHIM = readFileSync(
  join(APP_DIR, "..", "desktop", "src-tauri", "src", "outside-links.js"),
  "utf8",
);
/** What carrying on sent as the person before the server could carry the Bot on itself. */
const CARRY_ON = "Slack is ready now. Please carry on.";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "connect-return.fixture.tsx")],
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

function packageDir(name: string): string {
  const dir = [
    join(APP_DIR, "node_modules", name),
    join(APP_DIR, "..", "node_modules", name),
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

const browsers = new Map<string, Browser>();
let script: string;

/**
 * Where the verifier's requests go: the test running now answers them (`openContext`). A route
 * can't answer with a redirect a page's fetch follows (Playwright refuses a 3xx there in WebKit, and
 * Chromium's fetch fails on one), so the verifier is a real server's.
 */
let verifier: (request: Request) => Response = () =>
  new Response(null, { status: 404 });
let origin: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  if (!asked) return;
  origin = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === VERIFIER
        ? verifier(request)
        : new Response("<!doctype html><title>OpenBot</title>", {
            headers: { "content-type": "text/html" },
          }),
  });
  ORIGIN = `http://127.0.0.1:${origin.port}`;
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
  await origin?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page, so a screenshot is the app as it looks. */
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

async function shoot(page: Page, step: string, engine: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.screenshot({
    path: join(shots, `connect-return-${step}-${engine}.png`),
  });
}

/**
 * What the server holds, which outlasts tabs and the trip to the sign-in and back. Where each action
 * is authorized on its own (`perAction`), the person's browser comes back to the verifier, which holds
 * what it brought (`held`) for the window to finish; `verifies` counts the window asking.
 */
type Server = {
  finished: boolean;
  recorded: boolean;
  confirms: number;
  perAction: boolean;
  /** Slack's account is connected already, and what is authorized is one action of it. */
  connected: boolean;
  held: boolean;
  verifies: number;
};

const VERIFIER = "/api/plugins/arcade/verify";

/**
 * Waits for something the page tells the test (a confirm, an address handed over, a message sent),
 * woken by each call the page makes. A page that never says it fails the wait at the shared wait's
 * deadline (tests/support/wait-until.ts), saying what it never heard, well inside the test's limit.
 */
function listener() {
  let wake = () => {};
  let next = new Promise<void>((done) => {
    wake = done;
  });
  return {
    heard() {
      wake();
      next = new Promise<void>((done) => {
        wake = done;
      });
    },
    /** Until `holds`: each wake is a call the page made, and `what` is what it never said. */
    async until(holds: () => boolean, what: string) {
      await waitUntil(async () => {
        if (holds()) return true;
        await next;
        return holds();
      }, what);
    },
  };
}

type Listener = ReturnType<typeof listener>;

/**
 * A browser context playing the server and the directory's sign-in, as OpenBot Desktop's window or
 * as a browser tab. In the window, every address handed to the person's browser is listed in
 * `handed`, and nothing opens.
 */
async function openContext(
  engine: string,
  desktop: boolean,
  perAction = false,
  connected = false,
): Promise<{
  context: BrowserContext;
  page: Page;
  server: Server;
  handed: string[];
  asks: string[];
  carried: unknown[];
  page$: Listener;
}> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width: 1000, height: 760 },
    reducedMotion: "reduce",
  });
  const server: Server = {
    finished: false,
    recorded: false,
    confirms: 0,
    perAction,
    connected,
    held: false,
    verifies: 0,
  };
  const handed: string[] = [];
  const asks: string[] = [];
  const carried: unknown[] = [];
  const page$ = listener();
  /*
   * The verifier, as the personal edition answers it. The person's browser arrives with the vendor's
   * handle, which is held and handed back to the window. The window arrives with none, and finishes
   * the one held, or, with nothing held yet, is sent to the list with why.
   */
  verifier = (request) => {
    const to = (where: string) =>
      new Response(null, {
        status: 303,
        headers: { location: `${ORIGIN}${where}` },
      });
    if (new URL(request.url).searchParams.has("flow_id")) {
      server.held = true;
      return to("/desktop-return");
    }
    server.verifies += 1;
    page$.heard();
    if (!server.held) return to("/connections?authorized=missing-handle");
    server.held = false;
    server.recorded = true;
    return to(
      server.connected
        ? "/connections/composio-slack?action=Slack.SendMessage"
        : "/connections/composio-slack",
    );
  };
  await context.exposeBinding("__server", () => ({ ...server }));
  await context.exposeBinding("__confirmed", () => {
    server.confirms += 1;
    // The directory holds the account once the person allowed it; a confirm is what records it here.
    if (server.finished) server.recorded = true;
    page$.heard();
    return { ...server };
  });
  await context.exposeBinding("__asked", (_source, text: string) => {
    asks.push(text);
    page$.heard();
  });
  await context.exposeBinding("__handed", (_source, to: string) => {
    handed.push(to);
    page$.heard();
  });
  await context.exposeBinding("__carriedOn", (_source, request: unknown) => {
    carried.push(request);
    page$.heard();
    return { started: true };
  });
  if (desktop)
    await context.addInitScript(
      `window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 0 };
       window.__openbotNavigate = (to) => window.__handed(to);
       ${SHIM}`,
    );
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await context.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/connect-return.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    /*
     * The verifier, as the personal edition answers it. The person's browser arrives with the
     * vendor's handle, which is held and handed back to the window. The window arrives with none, and
     * finishes the one held, or, with nothing held yet, is sent to the list with why.
     */
    if (path === VERIFIER) return route.fallback();
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/connect-return.js"></script></body></html>`,
    });
  });
  // The directory's sign-in: Allow, and it sends the person back to OpenBot.
  await context.route(`${VENDOR}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/allow") {
      server.finished = true;
      // Per action, back to the verifier with the vendor's handle; else to the app's page.
      const back = server.perAction
        ? `${ORIGIN}${VERIFIER}?flow_id=flow_1`
        : `${ORIGIN}/connections/composio-slack?status=success&connectedAccountId=ca_1`;
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>location.replace(${JSON.stringify(back)})</script>`,
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><title>Slack</title></head><body style="font:16px -apple-system,sans-serif;padding:24px"><h1>Allow Composio to access Slack</h1><a href="${VENDOR}/allow">Allow</a></body></html>`,
    });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  return { context, page, server, handed, asks, carried, page$ };
}

/** The card, once it has read Slack and drawn its button. */
async function card(page: Page) {
  const drawn = page.locator('[data-app-access="composio-slack"]');
  await drawn.getByRole("button").first().waitFor({ timeout: 15_000 });
  // Styled before anything is pressed: unstyled, a dialog's inert layer lies over its own buttons.
  await style(page);
  return drawn;
}

/** The person comes back to the window: what the shim and the confirm listen for. */
async function backToTheWindow(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
}

/**
 * The card reads Slack as connected and offers nothing to press, and the server was asked once to
 * carry the Bot on, with nothing sent in the person's name (Jerel, 8 Dec: "I didn't send this
 * message, openbot sent that").
 */
async function connectedAndCarriedOn(
  page: Page,
  opened: { asks: string[]; carried: unknown[]; page$: Listener },
) {
  const { asks, carried, page$ } = opened;
  const drawn = page.locator('[data-app-access="composio-slack"]');
  await page
    .locator('[data-app-access="composio-slack"][data-state="ready"]')
    .waitFor({ timeout: 15_000 });
  await drawn.getByText("Slack is ready now.").waitFor({ timeout: 15_000 });
  await expectSettled(() => drawn.getByRole("button").count()).toBe(0);
  await page$.until(() => carried.length > 0, "the server carry the Bot on");
  expect(carried).toEqual([
    { botId: "assistant", apps: ["Slack"], toolCallIds: ["call-1"] },
  ]);
  await still(page);
  expect(carried).toHaveLength(1);
  expect(asks).toEqual([]);
  await expectSettled(() => page.getByText(CARRY_ON).count()).toBe(0);
}

describe.skipIf(!asked)("Coming back from connecting an app", () => {
  for (const engine of engines) {
    test(`in OpenBot Desktop, a look at the window mid-sign-in doesn't lose the connection: back from the browser, the card is connected and the Bot carries on, in ${engine}`, async () => {
      const opened = await openContext(engine, true);
      const { context, page, server, handed, page$ } = opened;
      try {
        await page.goto(`${ORIGIN}/`);
        const drawn = await card(page);
        await drawn
          .getByText("You haven't connected your Slack account yet.")
          .waitFor();
        await shoot(page, "desktop-card", engine);

        await drawn.getByRole("button", { name: "Connect Slack" }).click();
        // OpenBot's step before a directory's sign-in, in the window, then the browser.
        const step = page.getByRole("dialog");
        await step.getByText("Connecting Slack").waitFor({ timeout: 15_000 });
        await shoot(page, "desktop-step", engine);
        await step.getByRole("button", { name: "Continue now" }).click();
        await page$.until(() => handed.length > 0, "the sign-in handed over");
        expect(handed).toEqual([CONSENT]);
        await shoot(page, "desktop-waiting", engine);

        // A look at the window while still signing in: the directory has nothing yet.
        await backToTheWindow(page);
        await page$.until(() => server.confirms > 0, "a confirm");
        expect(server.confirms).toBe(1);
        expect(server.recorded).toBe(false);
        await shoot(page, "desktop-mid-sign-in", engine);

        // Allowed in the browser, which hands the person back to the window.
        const signIn = await context.newPage();
        await signIn.goto(CONSENT);
        await signIn.getByRole("link", { name: "Allow" }).click();
        await signIn.waitForURL(`${ORIGIN}/connections/composio-slack**`);
        await signIn.close();
        expect(server.finished).toBe(true);
        await backToTheWindow(page);

        await connectedAndCarriedOn(page, opened);
        expect(server.recorded).toBe(true);
        await shoot(page, "desktop-back", engine);
        // Nothing more was handed to the browser: no second sign-in.
        expect(handed).toEqual([CONSENT]);
      } finally {
        await context.close();
      }
    }, 120_000);

    /*
     * Where each action is authorized on its own, the consent ends at the verifier, and in OpenBot
     * Desktop the window asks the verifier to finish what the person's browser brought back. It
     * asked once, on the first return: a look at the window mid-sign-in found nothing held, and the
     * real return later was never finished. The same early return as Jerel's, on the other path.
     */
    test(`in OpenBot Desktop, where each action is authorized on its own, a look at the window mid-sign-in doesn't lose it: back from the browser, the verifier finishes it and the Bot carries on, in ${engine}`, async () => {
      const opened = await openContext(engine, true, true);
      const { context, page, server, handed, page$ } = opened;
      try {
        await page.goto(`${ORIGIN}/`);
        const drawn = await card(page);
        await drawn.getByRole("button", { name: "Connect Slack" }).click();
        // No step of OpenBot's first: the sign-in goes straight to the browser.
        await page$.until(() => handed.length > 0, "the sign-in handed over");
        expect(handed).toEqual([CONSENT]);

        // A look at the window while still signing in: the server holds nothing to finish yet.
        await backToTheWindow(page);
        await page$.until(() => server.verifies > 0, "the verifier asked");
        await still(page);
        expect(server.recorded).toBe(false);
        expect(new URL(page.url()).pathname).toBe("/");
        await shoot(page, "per-action-mid-sign-in", engine);

        // Allowed in the browser, which comes back to the verifier and is handed back to the window.
        const signIn = await context.newPage();
        await signIn.goto(CONSENT);
        await signIn.getByRole("link", { name: "Allow" }).click();
        await signIn.waitForURL(`${ORIGIN}/desktop-return`);
        await signIn.close();
        expect(server.held).toBe(true);
        await backToTheWindow(page);

        await connectedAndCarriedOn(page, opened);
        expect(server.recorded).toBe(true);
        expect(server.held).toBe(false);
        // The conversation stays where it was: finished in the background.
        expect(new URL(page.url()).pathname).toBe("/");
        await shoot(page, "per-action-back", engine);
        expect(handed).toEqual([CONSENT]);
        // Finished: a later return asks nothing more.
        const asked = server.verifies;
        await backToTheWindow(page);
        await still(page);
        expect(server.verifies).toBe(asked);
        expect(server.confirms).toBe(0);
      } finally {
        await context.close();
      }
    }, 120_000);

    /*
     * The same early return on the app's own page, where one action at a time is authorized: the
     * window used to open the verifier on the first return, and with nothing held yet it was sent to
     * Connections with "That link doesn't say which authorization it finishes", and the real return
     * was never finished.
     */
    test(`in OpenBot Desktop, Authorize on one action: a look at the window mid-sign-in doesn't lose it, and back from the browser the action is authorized, in ${engine}`, async () => {
      const opened = await openContext(engine, true, true, true);
      const { context, page, server, handed, page$ } = opened;
      /*
       * The page goes to the consent itself, and OpenBot Desktop's window hands a page leaving OpenBot
       * to the person's browser and stays where it is: the vendor's pages, asked for by the window,
       * are listed and answered with no content, which leaves the window's page where it is.
       */
      await page.route(`${VENDOR}/**`, (route) => {
        handed.push(route.request().url());
        page$.heard();
        return route.fulfill({ status: 204 });
      });
      const app = `${ORIGIN}/connections/composio-slack`;
      const action = page.locator('[data-action="Slack.SendMessage"]');
      try {
        await page.goto(app);
        await action
          .getByRole("button", { name: "Authorize" })
          .click({ timeout: 15_000 });
        await page.getByRole("button", { name: "Continue to consent" }).click();
        await page$.until(() => handed.length > 0, "the consent handed over");
        expect(handed).toEqual([CONSENT]);

        // A look at the window while still signing in: nothing held, and the window stays put.
        await backToTheWindow(page);
        await page$.until(() => server.verifies > 0, "the verifier asked");
        await page.waitForLoadState("load");
        expect(server.recorded).toBe(false);
        await action.getByRole("button", { name: "Authorize" }).waitFor();
        expect(page.url()).toBe(app);
        await shoot(page, "authorize-mid-sign-in", engine);

        // Allowed in the browser, which comes back to the verifier and is handed back to the window.
        const signIn = await context.newPage();
        await signIn.goto(CONSENT);
        await signIn.getByRole("link", { name: "Allow" }).click();
        await signIn.waitForURL(`${ORIGIN}/desktop-return`);
        await signIn.close();
        expect(server.held).toBe(true);
        // Closing the browser's page may give the window the focus already, and it is on its way.
        await backToTheWindow(page).catch((error: Error) => {
          if (!/context was destroyed|navigation/i.test(error.message))
            throw error;
        });

        // Where the verifier sent the window: the app's page, with the action authorized.
        await page.waitForURL(`${app}?action=Slack.SendMessage`, {
          timeout: 15_000,
        });
        expect(server.recorded).toBe(true);
        await action.waitFor({ timeout: 15_000 });
        await still(page);
        await expectSettled(() =>
          action.getByRole("button", { name: "Authorize" }).count(),
        ).toBe(0);
        await shoot(page, "authorize-back", engine);
        expect(handed).toEqual([CONSENT]);
      } finally {
        await context.close();
      }
    }, 120_000);

    test(`in a browser tab, the sign-in's tab closes once connected, and the card is connected and the Bot carries on, in ${engine}`, async () => {
      const opened = await openContext(engine, false);
      const { context, page, server } = opened;
      try {
        await page.goto(`${ORIGIN}/`);
        const drawn = await card(page);
        const tab = context.waitForEvent("page");
        await drawn.getByRole("button", { name: "Connect Slack" }).click();
        const signIn = await tab;
        // OpenBot's step as a page in the new tab, then the directory's sign-in there.
        await signIn.waitForURL(CONSENT, { timeout: 30_000 });
        await shoot(page, "web-waiting", engine);
        await signIn.getByRole("link", { name: "Allow" }).click();
        // The app's page records it, and the tab closes: the person is back on the conversation.
        await signIn.waitForEvent("close", { timeout: 30_000 });
        expect(server.recorded).toBe(true);
        expect(new URL(page.url()).pathname).toBe("/");

        await connectedAndCarriedOn(page, opened);
        await shoot(page, "web-back", engine);
      } finally {
        await context.close();
      }
    }, 120_000);
  }
});
