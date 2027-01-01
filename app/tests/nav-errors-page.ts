import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserNoise } from "../src/lib/error-reporting";
import { browserBuild } from "./browser-bundle";
import { addStyle } from "./page-style";
import { watchResizeLoops } from "./resize-loops";

/**
 * The whole app on a slow server, in a real browser, and every error it raised: the page the
 * no-errors tests open (nav-errors-browser, flows-errors-browser). The app is nav-errors.fixture.tsx,
 * bundled as the app's build bundles it; each page records every uncaught error, everything logged
 * as an error, and every answer of 400 or more that reached the browser.
 */
export const ORIGIN = "http://openbot.test";
const APP = join(import.meta.dir, "..");

export type Engine = "chromium" | "webkit";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "nav-errors.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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
  for (const root of [
    join(APP, "node_modules"),
    join(APP, "..", "node_modules"),
  ]) {
    const dir = join(root, name);
    try {
      readFileSync(join(dir, "package.json"));
      return dir;
    } catch {}
  }
  throw new Error(`no package ${name}`);
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/**
 * The app's stylesheet for what is on the page now, as the app's build makes it: CopilotKit's, then
 * the app's own (src/styles.css) built by Tailwind for every class on the page. Without it the new
 * design's dialogs are drawn where the page flows, under Base UI's click-catching layer, which only
 * the stylesheet puts beneath them.
 */
async function stylesheetFor(classes: string[]): Promise<string> {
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
  return [
    readFileSync(
      packageStylesheet("@copilotkit/react-core/v2/styles.css"),
      "utf8",
    ),
    compiler.build(classes),
  ].join("\n");
}

/** Style the page for every class on it now; call again once more of the app is drawn. */
export async function styled(page: Page): Promise<void> {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await addStyle(page, await stylesheetFor(classes));
}

/**
 * What the stand-in server refused of what it serves, and any join token the app asked for. Asking
 * for a join token to learn whether a run is going is what drew the 409 on staging: a fresh
 * conversation has none to join. Whether a run is going is a read (getConversationRunStatus).
 */
export function refused(page: Page) {
  return page.evaluate(() => {
    const seen = window as unknown as {
      refused: string[];
      unanswered: string[];
      writes: string[];
    };
    return {
      refused: seen.refused,
      joinTokens: seen.unanswered.filter((asked) =>
        asked.includes("/join-tokens"),
      ),
      /*
       * A write sent again under its own Idempotency-Key while the first is on its way: the server
       * refuses the second with 409 IDEMPOTENCY_IN_PROGRESS, as staging refused the app's opening
       * report. A write is sent once; asking again is a new write with a new key.
       */
      twice: seen.writes.filter(
        (write, at) =>
          !write.endsWith("(no key)") && seen.writes.indexOf(write) !== at,
      ),
    };
  });
}

/**
 * Which frames the page drew, and how often, since it opened: today's (`.app-frame`) and the new
 * design's (`.redesign-shell`). A person offered the new design is drawn in it from the first frame
 * and it is drawn once: a frame drawn again is a page built again, and whatever the person had typed
 * or opened in it is gone. Counted by `FRAMES_SEEN`, run in the page before the app.
 */
export function framesDrawn(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          framesDrawn: { today: number; newDesign: number };
        }
      ).framesDrawn,
  );
}

/** Each frame drawn, in order: when, on which page, and its first markup. For a failure's message. */
export function framesLog(page: Page) {
  return page.evaluate(
    () => (window as unknown as { framesLog: string[] }).framesLog,
  );
}

const FRAMES_SEEN = () => {
  const drawn = { today: 0, newDesign: 0 };
  (window as unknown as { framesDrawn: typeof drawn }).framesDrawn = drawn;
  (window as unknown as { framesLog: string[] }).framesLog = [];
  const count = (node: Node) => {
    if (!(node instanceof Element)) return;
    const all = [node, ...node.querySelectorAll(".app-frame, .redesign-shell")];
    for (const one of all) {
      if (one.classList.contains("app-frame")) drawn.today += 1;
      if (one.classList.contains("redesign-shell")) drawn.newDesign += 1;
      if (
        one.classList.contains("app-frame") ||
        one.classList.contains("redesign-shell")
      )
        (window as unknown as { framesLog: string[] }).framesLog.push(
          `${Math.round(performance.now())}ms ${location.pathname} ${one.outerHTML.slice(0, 160)}`,
        );
    }
  };
  new MutationObserver((changes) => {
    for (const change of changes) change.addedNodes.forEach(count);
  }).observe(document, { childList: true, subtree: true });
};

/** Go to a page as a link does, through the app's router. */
export function go(
  page: Page,
  to: string,
  search: Record<string, unknown> = {},
) {
  return page.evaluate(
    ([path, query]) =>
      (
        window as unknown as {
          router: { navigate: (to: object) => Promise<void> };
        }
      ).router.navigate({ to: path, search: query }),
    [to, search] as const,
  );
}

/** The app's pages, in one browser per engine for the whole file. */
export function appOnSlowServer() {
  let script = "";
  const browsers: Browser[] = [];
  const launched = new Map<Engine, Promise<Browser>>();
  return {
    /** Bundle the app, once, before the file's first test. */
    async build() {
      script = await bundle();
    },
    /** Close every browser the file opened. */
    async close() {
      await Promise.all(browsers.map((browser) => browser.close()));
    },
    /**
     * The page, every error it raised or logged since it opened, and every size watcher that
     * resized what it watches in the same frame (`resizeLoops`, resize-loops.ts): the defect behind
     * "ResizeObserver loop completed with undelivered notifications", recorded each time rather than
     * only when the browser happens to give up on it.
     */
    async open(
      engine: Engine,
      path: string,
    ): Promise<{
      page: Page;
      errors: string[];
      resizeLoops: () => Promise<string[]>;
    }> {
      const playwright = await import("playwright-core");
      let browser = launched.get(engine);
      if (!browser) {
        browser = (
          engine === "chromium"
            ? playwright.chromium.launch({ channel: "chromium" })
            : playwright.webkit.launch()
        ).then((one) => {
          browsers.push(one);
          return one;
        });
        launched.set(engine, browser);
      }
      // Motion on, as most people have it: a transition only runs when it may move.
      const page = await (await browser).newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "no-preference",
      });
      await page.addInitScript(FRAMES_SEEN);
      const resizeLoops = await watchResizeLoops(page);
      const errors: string[] = [];
      /*
       * The browser's own messages that no app can act on are left out, as the app leaves them out of
       * what it reports (`browserNoise`, lib/error-reporting.tsx, after Sentry's default filter): one
       * list for both. Seen here: WebKit's "ResizeObserver loop completed with undelivered
       * notifications" as a new Bot's first view settles, from react-resizable-panels laying out its
       * panels inside its own size watcher; the browser delivers the rest a frame later.
       */
      page.on("pageerror", (error) => {
        if (browserNoise({ type: error.name, message: error.message })) return;
        errors.push(`page error: ${error.message}\n${error.stack ?? ""}`);
      });
      page.on("console", (message) => {
        if (message.type() === "error")
          errors.push(`console error: ${message.text()}`);
      });
      page.on("response", (response) => {
        if (response.status() >= 400)
          errors.push(`${response.status()} ${response.url()}`);
      });
      await page.route(`${ORIGIN}/**`, async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/app.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: script,
          });
        // A request the stand-in server sends to a Bot's agent, carried to the agent's address.
        if (url.pathname === "/stand-in-agent") {
          const address = route.request().headers()["x-agent-address"];
          if (!address) return route.fulfill({ status: 400, body: "" });
          return route.fulfill({
            response: await route.fetch({
              url: address,
              headers: {
                "content-type": "application/json",
                accept: "text/event-stream",
              },
            }),
          });
        }
        if (url.pathname.includes("."))
          return route.fulfill({ status: 204, body: "" });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
        });
      });
      await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
      return { page, errors, resizeLoops };
    },
  };
}
