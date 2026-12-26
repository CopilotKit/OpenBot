import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { waitUntil } from "../../tests/support/wait-until";
import { ME_PATH } from "./accounts-api";
import {
  APPS_PATH,
  type AppsFixture,
  answerAppsApi,
  appBody,
  type TodayServer,
} from "./apps-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  confirmationResponse,
  connectionBody,
  connectionPage,
  connectionsCall,
  startResponse,
} from "./connections-api";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A sign-in through Composio is introduced by OpenBot before it leaves, and the screens on either
 * side of it stay long enough to read.
 *
 * Reported from OpenBot 1.1.0-rc.1: Connect on Gmail went straight to Composio's own Connect Link
 * page, which flashes by on its way to Google's, and Google's then asked to let "Composio" into the
 * person's Google Account (Slack: "Allow Composio to access Slack", and "App not approved by
 * Slack"). Nothing on the way said who Composio is. And the page OpenBot Desktop's sign-in comes
 * back to handed the person back to the window at once, so it too was gone before it could be read.
 *
 * So, in a real browser, Chromium and WebKit:
 *   - Connect on an app's page under Connections shows OpenBot's step, which names Composio, says
 *     what the next page will ask, and counts down from 5. At 0 it opens the consent page in this
 *     tab, exactly where it went before; Continue now goes at once; Cancel opens nothing.
 *   - A Bot's Connect card still opens the sign-in in a new tab on the click (the popup rule), and
 *     that tab shows the same step as a page, then goes on to the consent page by itself.
 *   - The page Desktop's sign-in comes back to says the app is connected and counts down from 5
 *     before it hands back to the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/consent-handoff.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> every screen is also saved in light and dark, as
 * consent-handoff-<engine>-<screen>-<theme>.png.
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
/** Where the consent pages live in this test: any address outside OpenBot will do. */
const CONSENT = "https://consent.test";
/** The countdown, as the step starts it. Kept here rather than imported so main can run this. */
const SECONDS = 5;
/** What this OpenBot is (getDeployment), which says which edition it runs. */
const DEPLOYMENT_PATH = "/api/v2/organizations/default/deployment";

function gmail(id: string, title: string): TodayServer {
  return {
    authScheme: "OAUTH2",
    id,
    title,
    vendor: "",
    url: `composio://${id.replace(/^composio-/, "")}`,
    summary: "",
    docsUrl: "",
    provenance: "composio",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: null,
    dynamicClient: false,
    accountMode: "personal",
    ownerGrants: "any",
    tools: [],
    withdrawn: [],
  };
}

const DEPLOYMENT: AppsFixture = {
  servers: [gmail("composio-gmail", "Gmail"), gmail("composio-slack", "Slack")],
  composioConfigured: true,
  provider: "composio",
  botsMayCallBack: true,
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "consent-handoff.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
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

/** Style what is on the page now, with the app's stylesheet for every class it uses. */
async function styled(page: Page): Promise<void> {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/**
 * The page's script, built before any test starts, on the bundle's own clock rather than a hook's.
 */
let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/**
 * OPENBOT DESKTOP'S WINDOW, AS THE PAGE FINDS IT. The shell serves OpenBot from this computer
 * (a loopback address), gives the page Tauri's `__TAURI_INTERNALS__` (`desktopShell()` reads its
 * `invoke` and `transformCallback`), and injects its outside-links shim on every load, which turns
 * `window.open` into a tab that hands its address to a navigation. The window's guard then cancels
 * any navigation to a site outside OpenBot and opens it in the person's default browser instead,
 * while the page stays (`outside_links_guard` in desktop/src-tauri/src/main.rs). Here a request for
 * the consent page is that guard: it is written down as opened in the browser, and answered 204,
 * which a browser takes as "stay where you are".
 */
const DESKTOP_ORIGIN = "http://127.0.0.1:38173";
const OUTSIDE_LINKS = readFileSync(
  join(APP, "..", "desktop", "src-tauri", "src", "outside-links.js"),
  "utf8",
);
const TAURI_INTERNALS = `(() => {
  let next = 1;
  window.__shellCalls = [];
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => next++,
    unregisterCallback: () => {},
    invoke: (command, args) => {
      window.__shellCalls.push(command);
      return Promise.resolve(null);
    },
  };
})();`;

/** What the Desktop window's guard did: every consent address it handed to the browser. */
type DesktopWindow = { opened: string[] };

/** Gmail in Composio's directory, as Browse apps lists it before it is added. */
const GMAIL_IN_DIRECTORY = {
  slug: "gmail",
  name: "Gmail",
  description: "Read, send and organize your email.",
  actionCount: 40,
  connection: { kind: "consent" as const },
};

/** The server, as it answers right before anybody has connected Gmail or Slack. */
async function serve(
  context: BrowserContext,
  theme: "light" | "dark",
  desktop?: { servers: TodayServer[]; window: DesktopWindow },
) {
  const connects: string[] = [];
  const origin = desktop ? DESKTOP_ORIGIN : ORIGIN;
  const deployment: AppsFixture = desktop
    ? {
        ...DEPLOYMENT,
        servers: desktop.servers,
        directory: [GMAIL_IN_DIRECTORY],
      }
    : DEPLOYMENT;
  await context.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/")) {
      const init = {
        method: request.method(),
        body: request.postData() ?? undefined,
      };
      const answer = (response: Response) =>
        response.text().then((body) =>
          route.fulfill({
            status: response.status,
            contentType: "application/json",
            body,
          }),
        );
      if (url.pathname === ME_PATH)
        return route.fulfill({
          json: { user: { id: "u", role: "member", email: "u@x.io" } },
        });
      const call = connectionsCall(url.pathname, init);
      if (call?.operation === "connect") {
        connects.push(call.appId ?? "");
        return answer(
          startResponse({ authorizationUrl: `${CONSENT}/${call.appId}` }),
        );
      }
      if (call?.operation === "confirm")
        return answer(confirmationResponse(false));
      if (call?.operation === "list") return answer(connectionPage([]));
      if (desktop) {
        // OpenBot Desktop runs the personal edition.
        if (url.pathname === DEPLOYMENT_PATH)
          return route.fulfill({ json: { edition: "personal" } });
        // Browse apps adds an app from the directory, and the server answers the app it made.
        if (url.pathname === APPS_PATH && init.method === "POST") {
          const added = gmail("composio-gmail", "Gmail");
          desktop.servers.push(added);
          return route.fulfill({ status: 201, json: appBody(added) });
        }
      }
      const apps = answerAppsApi(url.toString(), init, deployment);
      if (apps) return answer(apps);
      return route.fulfill({ status: 404, json: { error: "not here" } });
    }
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  // The consent page itself: the provider's, outside OpenBot.
  await context.route(`${CONSENT}/**`, (route) => {
    if (desktop) {
      // The Desktop window's guard: into the person's browser, and the window stays.
      desktop.window.opened.push(route.request().url());
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Consent</title><p>The provider's consent page</p>",
    });
  });
  if (desktop)
    await context.addInitScript({
      content: `${TAURI_INTERNALS}\n${OUTSIDE_LINKS}`,
    });
  return { connects };
}

async function launch(
  name: "chromium" | "webkit",
  theme: "light" | "dark" = "light",
  viewport = { width: 1280, height: 860 },
) {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  const server = await serve(context, theme);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  return { browser, context, page, server };
}

/**
 * The same, in OpenBot Desktop's window: the personal edition, with Gmail added from Composio's
 * directory and not connected (`servers`), or not added yet (none).
 */
async function launchDesktop(
  name: "chromium" | "webkit",
  options: { theme?: "light" | "dark"; added?: boolean } = {},
) {
  const theme = options.theme ?? "light";
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  const window: DesktopWindow = { opened: [] };
  const servers =
    options.added === false ? [] : [gmail("composio-gmail", "Gmail")];
  const server = await serve(context, theme, { servers, window });
  // The window opens no tab of its own: a second page here would be a tab the shell never makes.
  let first: Page | undefined;
  context.on("page", (opened) => {
    if (first) window.opened.push(`new tab: ${opened.url()}`);
  });
  const page = await context.newPage();
  first = page;
  page.on("pageerror", (error) => console.error(error));
  return { page, server, window };
}

/** A path in OpenBot Desktop's window. */
const inWindow = (path: string) => `${DESKTOP_ORIGIN}${path}`;

/** An app's page under Connections, with its Connect on screen. */
async function accountPage(page: Page, app: string) {
  await page.goto(`${ORIGIN}/connections/${app}`, {
    waitUntil: "domcontentloaded",
  });
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await connect.waitFor();
  await styled(page);
  return connect;
}

/** The step's countdown line, as a person reads it. */
async function countdown(page: Page): Promise<string> {
  return (
    (await page.getByTestId("consent-countdown").textContent()) ?? ""
  ).trim();
}

const MS = (seconds: number) => seconds * 1_000;

/** Wait for what the browser was handed to become `want`; the test's limit ends a wait for what never comes. */
async function opens(window: DesktopWindow, want: string[]): Promise<void> {
  await waitUntil(
    () => JSON.stringify(window.opened) === JSON.stringify(want),
    () =>
      `the browser to be handed ${JSON.stringify(want)} (it was handed ${JSON.stringify(window.opened)})`,
    { every: 100 },
  );
  expect(window.opened).toEqual(want);
}

/**
 * What the browser was handed becomes `want` within `ms`, well before the step's own countdown
 * would have handed it over: that is what tells Continue now apart from waiting for 0.
 */
async function opensWithin(
  window: DesktopWindow,
  want: string[],
  ms: number,
): Promise<void> {
  const until = Date.now() + ms;
  // Clock-bound on purpose: "at once" is the behaviour under test; the window, shorter than the countdown, tells Continue now from the countdown reaching 0.
  while (
    Date.now() < until &&
    JSON.stringify(window.opened) !== JSON.stringify(want)
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  expect(window.opened).toEqual(want);
}

describe.skipIf(!asked)("a sign-in through Composio", () => {
  for (const name of engines) {
    test(`in ${name}: Connect shows OpenBot's step, counts down from 5, then opens the consent page by itself`, async () => {
      const { page, server } = await launch(name);
      const connect = await accountPage(page, "composio-gmail");
      await connect.click();

      const step = page.getByRole("dialog");
      await step.waitFor();
      await expectSettled(() =>
        step.getByRole("heading", { name: "Connecting Gmail" }).count(),
      ).toBe(1);
      const text = (await step.textContent()) ?? "";
      expect(text).toContain(
        "OpenBot connects to your account through Composio, the service that holds your connections for OpenBot.",
      );
      expect(text).toContain(
        "Next, Google will ask you to allow Composio to access your Google Account.",
      );
      expect(text).toContain(
        "You can disconnect Gmail any time in Connectors.",
      );
      expect(await countdown(page)).toBe(`Taking you to Google in ${SECONDS}`);
      expect(server.connects).toEqual(["composio-gmail"]);

      // It stays to be read: two seconds on, it is still counting and nothing has left.
      await page.waitForTimeout(2_000);
      expect(page.url()).toBe(`${ORIGIN}/connections/composio-gmail`);
      expect(await countdown(page)).toMatch(/^Taking you to Google in [2-4]$/);

      // At 0 it goes on by itself, to exactly the address the server answered.
      await page.waitForURL(`${CONSENT}/composio-gmail`, {
        timeout: MS(SECONDS + 2),
      });
    }, 30_000);

    test(`in ${name}: Continue now opens the consent page at once, and Cancel opens nothing`, async () => {
      const { page } = await launch(name);
      const connect = await accountPage(page, "composio-slack");

      await connect.click();
      let step = page.getByRole("dialog");
      await step.waitFor();
      // The dialog's own classes, which were not on the page when it was first styled.
      await styled(page);
      const text = (await step.textContent()) ?? "";
      expect(text).toContain(
        "Next, Slack will ask you to allow Composio to access your Slack workspace.",
      );
      expect(text).toContain(
        "Slack may also say “App not approved by Slack”. That's Slack's note about Composio's app, and it's expected.",
      );
      expect(await countdown(page)).toBe(`Taking you to Slack in ${SECONDS}`);
      await step.getByRole("button", { name: "Cancel" }).click();
      await step.waitFor({ state: "hidden" });
      // Past where the countdown would have ended: still here, nothing opened.
      await page.waitForTimeout(MS(SECONDS + 1));
      expect(page.url()).toBe(`${ORIGIN}/connections/composio-slack`);

      await connect.click();
      step = page.getByRole("dialog");
      await step.waitFor();
      await step.getByRole("button", { name: "Continue now" }).click();
      await page.waitForURL(`${CONSENT}/composio-slack`);
    }, 40_000);

    test(`in ${name}: a Bot's Connect card opens the step in a new tab on the click, and that tab goes on to the consent page`, async () => {
      const { page, context } = await launch(name);
      await page.goto(`${ORIGIN}/card/composio-gmail`, {
        waitUntil: "domcontentloaded",
      });
      const connect = page.getByRole("button", { name: "Connect" });
      await connect.waitFor();

      const [tab] = await Promise.all([
        context.waitForEvent("page"),
        connect.click(),
      ]);
      // The step, as a page of OpenBot's own, in the tab the click opened.
      await tab.waitForURL(/\/connecting#/);
      const heading = tab.getByRole("heading", { name: "Connecting Gmail" });
      await heading.waitFor();
      expect(await countdown(tab)).toBe(`Taking you to Google in ${SECONDS}`);
      await expectSettled(
        async () => (await page.getByText("Waiting for Gmail…").count()) > 0,
      ).toBe(true);

      await tab.waitForTimeout(2_000);
      expect(tab.url()).toContain("/connecting#");

      await tab.waitForURL(`${CONSENT}/composio-gmail`, {
        timeout: MS(SECONDS + 2),
      });
    }, 30_000);

    /*
     * Reported on OpenBot Cloud: Connect on a Bot's Gmail card, sign in, and the new tab was left on
     * Gmail's page under Connections. The person expected to be back with the Bot, which was already
     * carrying on in the first tab. Now the tab the card opened closes once Gmail is connected, and
     * where the browser will not let it close, it goes back to where Connect was pressed.
     */
    async function signInFromCard(
      name: "chromium" | "webkit",
      options: { closeRefused?: boolean } = {},
    ) {
      const { page, context } = await launch(name);
      if (options.closeRefused)
        await context.addInitScript({ content: "window.close = () => {};" });
      let connected = false;
      /*
       * The provider's consent, done: back to the app's page, as the connect route returns a
       * browser. Sent on by the page rather than a 302, whose follow-up request Playwright's routes
       * don't always see.
       */
      const back = `${ORIGIN}/connections/composio-gmail?status=success&connected_account_id=ca_test`;
      await context.route(`${CONSENT}/**`, (route) => {
        connected = true;
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><title>Consent</title><script>location.replace(${JSON.stringify(back)})</script>`,
        });
      });
      // Once it is done, the person's connections list Gmail.
      await context.route(`${ORIGIN}/api/**`, (route) => {
        const call = connectionsCall(new URL(route.request().url()).pathname, {
          method: route.request().method(),
        });
        if (call?.operation !== "list" || !connected) return route.fallback();
        return route.fulfill({
          json: {
            connections: [
              connectionBody({
                serverId: "composio-gmail",
                verified: true,
                checkable: false,
              }),
            ],
            nextCursor: null,
          },
        });
      });
      await page.goto(`${ORIGIN}/card/composio-gmail`, {
        waitUntil: "domcontentloaded",
      });
      const connect = page.getByRole("button", { name: "Connect" });
      await connect.waitFor();
      const [tab] = await Promise.all([
        context.waitForEvent("page"),
        connect.click(),
      ]);
      return { page, tab };
    }

    test(`in ${name}: once Gmail is connected, the tab a Bot's card opened for the sign-in closes`, async () => {
      const { page, tab } = await signInFromCard(name);
      // Through OpenBot's step and the consent, back on Gmail's page, then gone.
      await tab.waitForEvent("close", { timeout: MS(SECONDS + 10) });
      // The person is where they pressed Connect, and the card says Gmail is connected.
      expect(page.url()).toBe(`${ORIGIN}/card/composio-gmail`);
      await page.getByText("Waiting for Gmail…").waitFor({ state: "hidden" });
    }, 40_000);

    test(`in ${name}: where the browser won't close that tab, it goes back to where Connect was pressed`, async () => {
      const { tab } = await signInFromCard(name, { closeRefused: true });
      await tab.waitForURL(`${ORIGIN}/connections/composio-gmail**`, {
        timeout: MS(SECONDS + 5),
      });
      await tab.waitForURL(`${ORIGIN}/card/composio-gmail`);
      expect(tab.isClosed()).toBe(false);
    }, 40_000);

    test(`in ${name}: the page Desktop's sign-in comes back to says Gmail is connected and counts down before it hands back`, async () => {
      const { page } = await launch(name);
      // Pause before navigation so the first tick waits for the initial assertions.
      await page.clock.install({ time: "2026-01-01T00:00:00Z" });
      await page.clock.pauseAt("2026-01-01T01:00:00Z");
      await page.goto(
        `${ORIGIN}/desktop-return?app=composio-gmail&status=success&connected_account_id=ca_test`,
        { waitUntil: "domcontentloaded" },
      );
      await page.getByRole("heading", { name: "Gmail is connected" }).waitFor();
      await expectSettled(() =>
        page.getByText("Bots that have Gmail can use it now.").count(),
      ).toBe(1);
      const line = page.getByTestId("return-countdown");
      await expectSettled(async () =>
        ((await line.textContent()) ?? "").trim(),
      ).toBe(`Back to OpenBot in ${SECONDS}`);
      await page.clock.runFor(MS(2));
      await expectSettled(async () =>
        ((await line.textContent()) ?? "").trim(),
      ).toBe(`Back to OpenBot in ${SECONDS - 2}`);
      // At 0 it hands back to the window, and says the tab can be closed.
      await page.clock.runFor(MS(SECONDS - 2));
      await page
        .getByText("OpenBot opens on its own. You can close this tab.")
        .waitFor({ timeout: MS(SECONDS + 2) });
    }, 30_000);
  }
});

/**
 * THE SAME STEP IN OPENBOT DESKTOP'S WINDOW, where the sign-in opens in the person's browser.
 *
 * Reported from OpenBot Desktop 1.1.0-rc.2 on a Mac: Add in Browse apps and Connect on Gmail's
 * page both opened the browser straight on Google's sign-in, with no step at all. Here the
 * window is the real shell's page as far as the page can tell (`launchDesktop`), Gmail is the
 * personal edition's row as the server lists it (Composio's directory, each person's own
 * account), and a consent address reaching the window's guard is the browser opening.
 */
describe.skipIf(!asked)(
  "a sign-in through Composio in OpenBot Desktop's window",
  () => {
    /** The step in the window: its heading, its words and where its countdown stands. */
    async function expectStep(page: Page) {
      const step = page.getByRole("dialog");
      await step.waitFor();
      expect(await countdown(page)).toBe(`Taking you to Google in ${SECONDS}`);
      await expectSettled(() =>
        step.getByRole("heading", { name: "Connecting Gmail" }).count(),
      ).toBe(1);
      await expectSettled(
        async () => (await step.textContent()) ?? "",
      ).toContain(
        "Next, Google will ask you to allow Composio to access your Google Account.",
      );
      // The page and the dialog with the app's stylesheet, so its buttons are where a person sees them.
      await styled(page);
      return step;
    }

    for (const name of engines) {
      test(`in ${name}: Connect on Gmail's page shows the step even when the apps can't be read again at the press`, async () => {
        const { page, window } = await launchDesktop(name);
        await page.goto(inWindow("/connections/composio-gmail"), {
          waitUntil: "domcontentloaded",
        });
        const connect = page.getByRole("button", {
          name: "Connect",
          exact: true,
        });
        await connect.waitFor();
        // From here on the apps list fails: the page already holds Gmail, and so does the step.
        await page.route(
          (url) => url.pathname === APPS_PATH,
          (route) =>
            route.fulfill({ status: 503, json: { error: "try again" } }),
        );
        await connect.click();

        await expectStep(page);
        await page.waitForTimeout(1_000);
        expect(window.opened).toEqual([]);
      }, 30_000);

      test(`in ${name}: Connect on Gmail's page shows the step in the window, and the browser opens only at 0`, async () => {
        const { page, server, window } = await launchDesktop(name);
        await page.goto(inWindow("/connections/composio-gmail"), {
          waitUntil: "domcontentloaded",
        });
        const connect = page.getByRole("button", {
          name: "Connect",
          exact: true,
        });
        await connect.waitFor();
        await connect.click();

        await expectStep(page);
        expect(server.connects).toEqual(["composio-gmail"]);
        expect(window.opened).toEqual([]);

        // Two seconds on, still counting, and the browser has not been sent anywhere.
        await page.waitForTimeout(2_000);
        expect(await countdown(page)).toMatch(
          /^Taking you to Google in [2-4]$/,
        );
        expect(window.opened).toEqual([]);

        // At 0 the browser opens on exactly the address the server answered, and the window stays.
        await opens(window, [`${CONSENT}/composio-gmail`]);
        expect(page.url()).toBe(inWindow("/connections/composio-gmail"));
      }, 30_000);

      test(`in ${name}: on Gmail's page, Cancel opens nothing and Continue now opens the browser at once`, async () => {
        const { page, window } = await launchDesktop(name);
        await page.goto(inWindow("/connections/composio-gmail"), {
          waitUntil: "domcontentloaded",
        });
        const connect = page.getByRole("button", {
          name: "Connect",
          exact: true,
        });
        await connect.waitFor();

        await connect.click();
        let step = await expectStep(page);
        await step.getByRole("button", { name: "Cancel" }).click();
        await step.waitFor({ state: "hidden" });
        // Past where the countdown would have ended: nothing went to the browser.
        await page.waitForTimeout(MS(SECONDS + 1));
        expect(window.opened).toEqual([]);

        await connect.click();
        step = await expectStep(page);
        await step.getByRole("button", { name: "Continue now" }).click();
        await opensWithin(window, [`${CONSENT}/composio-gmail`], 2_000);
        expect(page.url()).toBe(inWindow("/connections/composio-gmail"));
      }, 40_000);

      test(`in ${name}: Connect in Browse apps shows the step in the window before the browser opens`, async () => {
        const { page, server, window } = await launchDesktop(name, {
          added: false,
        });
        await page.goto(inWindow("/connections/browse/composio"), {
          waitUntil: "domcontentloaded",
        });
        const add = page
          .getByTestId("directory-gmail")
          .getByRole("button", { name: "Connect Gmail" });
        await add.waitFor();
        await add.click();

        const step = await expectStep(page);
        expect(server.connects).toEqual(["composio-gmail"]);
        await page.waitForTimeout(2_000);
        expect(window.opened).toEqual([]);
        expect(page.url()).toBe(inWindow("/connections/browse/composio"));

        await step.getByRole("button", { name: "Continue now" }).click();
        await opensWithin(window, [`${CONSENT}/composio-gmail`], 2_000);
        expect(page.url()).toBe(inWindow("/connections/browse/composio"));
      }, 30_000);

      test(`in ${name}: Connect on Gmail's row in Browse apps, added and not connected, shows the step in the window`, async () => {
        const { page, window } = await launchDesktop(name);
        await page.goto(inWindow("/connections/browse/composio"), {
          waitUntil: "domcontentloaded",
        });
        const connect = page
          .getByTestId("directory-gmail")
          .getByRole("button", { name: "Connect" });
        await connect.waitFor();
        await connect.click();

        await expectStep(page);
        await page.waitForTimeout(2_000);
        expect(window.opened).toEqual([]);
        await opens(window, [`${CONSENT}/composio-gmail`]);
        expect(page.url()).toBe(inWindow("/connections/browse/composio"));
      }, 30_000);

      test(`in ${name}: a Bot's Connect card shows the step in the window, and Cancel opens nothing`, async () => {
        const { page, window } = await launchDesktop(name);
        await page.goto(inWindow("/card/composio-gmail"), {
          waitUntil: "domcontentloaded",
        });
        const connect = page.getByRole("button", { name: "Connect" });
        await connect.waitFor();

        await connect.click();
        const step = await expectStep(page);
        await step.getByRole("button", { name: "Cancel" }).click();
        await step.waitFor({ state: "hidden" });
        await page.waitForTimeout(MS(SECONDS + 1));
        expect(window.opened).toEqual([]);

        await connect.click();
        await expectStep(page);
        await opens(window, [`${CONSENT}/composio-gmail`]);
        expect(page.url()).toBe(inWindow("/card/composio-gmail"));
      }, 40_000);
    }
  },
);

/*
 * THE SCREENS, SAVED FOR A PERSON TO LOOK AT, in light and dark. Only with OPENBOT_APP_SHOTS set:
 * nothing is asserted here that the cases above do not already.
 */
describe.skipIf(!asked || !shots)("the screens, for a look", () => {
  for (const name of engines) {
    for (const theme of ["light", "dark"] as const) {
      test(`in ${name}, ${theme}`, async () => {
        const dir = shots as string;
        mkdirSync(dir, { recursive: true });
        const file = (screen: string) =>
          join(dir, `consent-handoff-${name}-${screen}-${theme}.png`);

        for (const [app, title] of [
          ["composio-gmail", "Gmail"],
          ["composio-slack", "Slack"],
        ] as const) {
          // The app's page under Connections, then the step over it.
          const { page, context } = await launch(name, theme);
          const connect = await accountPage(page, app);
          await page.screenshot({ path: file(`${title}-page`) });
          await connect.click();
          await page.getByRole("dialog").waitFor();
          await styled(page);
          await page.waitForTimeout(1_200);
          await page.screenshot({ path: file(`${title}-dialog`) });
          await page.getByRole("button", { name: "Cancel" }).click();

          // The same step as the page a new tab shows.
          await page.goto(`${ORIGIN}/card/${app}`, {
            waitUntil: "domcontentloaded",
          });
          const card = page.getByRole("button", { name: "Connect" });
          await card.waitFor();
          const [tab] = await Promise.all([
            context.waitForEvent("page"),
            card.click(),
          ]);
          await tab
            .getByRole("heading", { name: `Connecting ${title}` })
            .waitFor();
          await styled(tab);
          await tab.waitForTimeout(1_200);
          await tab.screenshot({ path: file(`${title}-tab`) });
          await tab.setViewportSize({ width: 390, height: 844 });
          await tab.screenshot({ path: file(`${title}-tab-phone`) });
          await context.close();
        }

        // The page Desktop's sign-in comes back to.
        const { page } = await launch(name, theme);
        await page.goto(
          `${ORIGIN}/desktop-return?app=composio-gmail&status=success`,
          { waitUntil: "domcontentloaded" },
        );
        await page
          .getByRole("heading", { name: "Gmail is connected" })
          .waitFor();
        await styled(page);
        // The button eases its colours in once styled; let it land.
        await page.waitForTimeout(1_200);
        await page.screenshot({ path: file("Gmail-return") });

        // The step in OpenBot Desktop's window: over Gmail's page, over Browse apps and over a card.
        for (const [path, screen, button] of [
          ["/connections/composio-gmail", "desktop-Gmail-page", "Connect"],
          ["/connections/browse/composio", "desktop-browse", "Connect Gmail"],
          ["/card/composio-gmail", "desktop-card", "Connect"],
        ] as const) {
          const desktop = await launchDesktop(name, {
            theme,
            added: screen !== "desktop-browse",
          });
          await desktop.page.goto(inWindow(path), {
            waitUntil: "domcontentloaded",
          });
          const press = desktop.page
            .getByRole("button", { name: button, exact: true })
            .first();
          await press.waitFor();
          await styled(desktop.page);
          await press.click();
          await desktop.page.getByRole("dialog").waitFor();
          await styled(desktop.page);
          await desktop.page.waitForTimeout(1_200);
          await desktop.page.screenshot({ path: file(screen) });
          await desktop.page.getByRole("button", { name: "Cancel" }).click();
        }
      }, 180_000);
    }
  }
});
