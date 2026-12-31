import { requireBrowserGuest } from "../../scripts/local-browser/policy";
import { beforeAll } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { closedWithItsTest } from "../../tests/support/browser-test";
import { sharedChromium } from "../../tests/support/shared-browser";

/*
 * What the setup window's browser test files share (setupLayout*.browser.test.ts): the window built
 * as the app builds it, served as the shell serves it, a browser to open it in, and the steps and
 * stand-ins several of them take. The window's describes are spread over those files so the
 * desktop setup window's job runs them side by side: in one file they took about ten minutes, the
 * longest job of a run. Each file calls `withSetupWindow` for its own build and browser.
 */
export const asked = process.env.OPENBOT_APP_BROWSER === "1";
if (asked) requireBrowserGuest();

/*
 * Playwright comes from the root install, which the real-browser CI job has. The desktop's own
 * jobs install only the desktop's dependencies and typecheck this file, so it names the module
 * by a variable and types only the part of it used here.
 */
export const PLAYWRIGHT: string = "playwright-core";
export type Box = {
  x: number;
  y: number;
  width: number;
  height: number;
} | null;
export type Locator = {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  /** Choose an `<option>` of a `<select>` by its value, as Playwright's own does. */
  selectOption(value: string): Promise<string[]>;
  waitFor(options?: {
    state?: "hidden" | "visible";
    timeout?: number;
  }): Promise<void>;
  boundingBox(): Promise<Box>;
  /** Run a function in the page with the element, as Playwright's own does (`steadyBox`). */
  evaluate<R>(pageFunction: (element: Element) => R | Promise<R>): Promise<R>;
  textContent(): Promise<string | null>;
  count(): Promise<number>;
  getByRole(
    role: string,
    options?: { name: string | RegExp; exact?: boolean },
  ): Locator;
};
export type Route = {
  request(): { url(): string };
  fulfill(response: {
    status?: number;
    contentType?: string;
    headers?: Record<string, string>;
    body: string;
  }): Promise<void>;
};
export type Page = {
  addInitScript(script: string): Promise<void>;
  route(url: string, handler: (route: Route) => Promise<void>): Promise<void>;
  goto(url: string): Promise<unknown>;
  getByRole(
    role: string,
    options?: { name: string | RegExp; exact?: boolean },
  ): Locator;
  locator(selector: string, options?: { hasText?: string | RegExp }): Locator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): Locator;
  getByLabel(text: string, options: { exact: boolean }): Locator;
  evaluate<T, A = undefined>(run: (arg: A) => T, arg?: A): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options: { path: string }): Promise<unknown>;
  keyboard: {
    press(key: string): Promise<void>;
    type(text: string): Promise<void>;
  };
  mouse: {
    click(x: number, y: number): Promise<void>;
    move(x: number, y: number): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  close(): Promise<void>;
};
export type Browser = {
  newPage(options: {
    viewport: { width: number; height: number };
    colorScheme?: "light" | "dark";
    userAgent?: string;
  }): Promise<Page>;
  close(): Promise<void>;
};
export type Chromium = {
  launch(options: {
    channel: string;
    ignoreDefaultArgs?: string[];
    args?: string[];
  }): Promise<Browser>;
};

export type Window = { script: string; style: string };

/**
 * `marks.ts` as Vite builds it: each vendored mark in `shared/marks` inlined as a data URI, by the
 * file's name.
 */
export function vendoredMarks(): string {
  const folder = new URL("../../shared/marks/", import.meta.url);
  const marks = Object.fromEntries(
    readdirSync(folder)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(/\.svg$/, ""),
        `data:image/svg+xml;base64,${readFileSync(new URL(file, folder)).toString("base64")}`,
      ]),
  );
  return `const byId = new Map(Object.entries(${JSON.stringify(marks)}));
export function markFor(id) { return (id && byId.get(id)) ?? null; }`;
}

/**
 * The window as the app builds it, with the native side scripted. `env` is Vite's build-time
 * values; none set is a build without a whitelabel support page or OpenBot Cloud.
 */
export async function buildWindow(
  env: Record<string, string> = {},
): Promise<Window> {
  const built = await Bun.build({
    entrypoints: [
      new URL("./fakeNative/browserEntry.ts", import.meta.url).pathname,
    ],
    target: "browser",
    format: "esm",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": JSON.stringify(env),
    },
    plugins: [
      {
        name: "scripted-native-side",
        setup(build) {
          build.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({
            path: new URL("./fakeNative/event.ts", import.meta.url).pathname,
          }));
          build.onResolve({ filter: /^@tauri-apps\/api\// }, () => ({
            path: new URL("./fakeNative/core.ts", import.meta.url).pathname,
          }));
          /*
           * Brand marks come from Vite's glob import, which this build has not got. The same files
           * are inlined here instead, so the window draws every mark the app draws. Left out, the
           * clouds OpenBot for Business runs on showed as four empty tiles.
           */
          /*
           * OpenBot's orb's silk pictures, inlined as data URIs as Vite inlines the small ones: the
           * shell's own files are not served here, and without them the orb drew no folds.
           */
          build.onLoad({ filter: /\.webp$/ }, ({ path }) => ({
            contents: `export default ${JSON.stringify(
              `data:image/webp;base64,${readFileSync(path).toString("base64")}`,
            )};`,
            loader: "js",
          }));
          build.onResolve({ filter: /^\.\/marks$/ }, () => ({
            path: "marks",
            namespace: "scripted",
          }));
          build.onLoad({ filter: /.*/, namespace: "scripted" }, () => ({
            contents: vendoredMarks(),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "build failed");
  const script = await built.outputs
    .find((out) => out.kind === "entry-point")
    ?.text();
  const style = await built.outputs
    .find((out) => out.path.endsWith(".css"))
    ?.text();
  if (!script) throw new Error("the build has no entry point");
  return { script, style: style ?? "" };
}

/** Served as the shell serves the window: its page, its script and its stylesheet. */
export async function open(
  page: Page,
  hash = "",
  served: Window = built,
  headers: Record<string, string> = {},
) {
  await page.route("https://openbot.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/main.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: served.script,
      });
    if (path === "/main.css")
      return route.fulfill({ contentType: "text/css", body: served.style });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        headers,
        body: '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>',
      });
    return route.fulfill({ status: 404, body: "" });
  });
  // A secure origin, as the shell's own is: the window's calls are named with `crypto.randomUUID`.
  await page.goto(`https://openbot.test/${hash}`);
}

export let browser: Browser;
export let built: Window;
/** The same window from a build that turns OpenBot Cloud on. */
export let cloudBuilt: Window;
export let chromium: Chromium;

/** Builds the window and opens the browser before the calling file's tests. Each file calls it. */
export function withSetupWindow() {
  beforeAll(async () => {
    if (!asked) return;
    built = await buildWindow();
    cloudBuilt = await buildWindow({ VITE_OPENBOT_CLOUD_ENABLED: "true" });
    const playwright = (await import(PLAYWRIGHT)) as {
      chromium: Chromium;
      webkit: { launch(): Promise<Browser> };
    };
    ({ chromium } = playwright);
    // The CI job installs full Chromium without the headless shell. `OPENBOT_APP_ENGINE=webkit` is
    // for a look in the engine the Mac window draws with, on a machine that has it installed.
    // Never closed: the browser test files of a run share it (see sharedChromium).
    // Every context it makes is closed when its test runs out of time (closedWithItsTest).
    browser =
      process.env.OPENBOT_APP_ENGINE === "webkit"
        ? await sharedChromium(
            async () => closedWithItsTest(await playwright.webkit.launch()),
            "webkit",
          )
        : await sharedChromium(async () =>
            closedWithItsTest(await chromium.launch({ channel: "chromium" })),
          );
    // bun gives a hook 5 s. Two builds and a browser launch can take longer on a busy machine, and
    // a hook that runs out of time skips the file's tests while it still runs.
  }, 120_000);
}

/**
 * The window come to rest: its fonts loaded, every entrance animation ended (the infinite ones,
 * spinners and the download bar, left running), and two frames drawn after.
 *
 * A fixed wait is not enough. The card's `settle` entrance runs 420 ms on an ease that is still a
 * ten-thousandth of a pixel from home at 400 ms, and a box measured on that offset came back
 * 22.000015 px tall: a one-line name read as two lines about one run in three.
 */
export async function settled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) =>
          Number.isFinite(
            Number(animation.effect?.getComputedTiming().endTime),
          ),
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    );
    for (let frame = 0; frame < 2; frame++)
      await new Promise((drawn) => requestAnimationFrame(drawn));
  });
}

/** Where the form's first field is, and how tall the page is: what the window is sized to. */
export async function measure(page: Page) {
  const field = await page
    .getByLabel("Base URL", { exact: true })
    .boundingBox();
  const advanced = await page
    .getByText("Advanced compatible endpoint options")
    .boundingBox();
  const height = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );
  return { field: field?.y, advanced: advanced?.y, height };
}

/**
 * Calendly, as far as the window can tell: a page in the calendar's frame that says its height, as
 * Calendly's inline embed does once it is drawn. The real one is on the web, which a test never is.
 */
export async function routeCalendar(page: Page, automatic = true) {
  await page.route("https://calendly.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0;height:660px;background:#fff;font:14px sans-serif;color:#555;display:grid;place-items:center">Booking calendar (stand-in for Calendly)<script>
        window.addEventListener("message", (message) => {
          if (message.source === parent && message.data?.testCalendar)
            { parent.postMessage(message.data.testCalendar, "*"); parent.postMessage({testCalendarAck: true}, "*"); }
        });
        ${automatic ? 'parent.postMessage({ event: "calendly.page_height", payload: { height: "660px" } }, "*");' : ""}
      </script></body>`,
    }),
  );
}

/** Goes from the first screen to "Connect your AI", as a first run does. */
export async function toTheAiStep(page: Page, hash = "") {
  await open(page, hash);
  await page.getByRole("button", { name: "Install", exact: true }).click();
  await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
  // The entrance animation settles before anything is measured.
  await page.waitForTimeout(600);
}

export const emitProgress = (page: Page, payload: Record<string, unknown>) =>
  page.evaluate(
    (sent) =>
      (
        globalThis as unknown as {
          __fake: { emit: (name: string, payload: unknown) => void };
        }
      ).__fake.emit("setup:progress", sent),
    payload,
  );

export const DOCKER_STARTING =
  "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in, do that there. OpenBot comes back when Docker is ready.";

/** The native commands the window has asked for, in order. */
export const calls = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { __fake: { calls: string[] } }).__fake.calls,
  );
