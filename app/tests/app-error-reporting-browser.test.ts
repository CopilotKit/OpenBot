import { afterAll, beforeAll, describe, expect } from "bun:test";
import { basename, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { appPolicyMeta } from "./app-policy";
import { NOT_INSTALLED } from "./not-installed";
import { test } from "./renderer-crash";

/**
 * AN ERROR FROM ANOTHER FRAME IS REPORTED AS ITSELF, AND CLOUDFLARE'S OWN ARE NOT REPORTED.
 *
 * FOUND ON OPENBOT CLOUD, 3 December 2026. Cloudflare's bot detection writes a script into every
 * page it serves: it makes a hidden frame on the page's own address and writes its loader into the
 * frame with `innerHTML`. The frame keeps the page's Trusted Types rule but none of OpenBot's
 * policies, so the browser refuses the write, and the refusal reaches OpenBot's window as an error
 * nobody caught. That error was made in the frame, so it is not this window's `Error`, and the
 * reporter, which only knew this window's, sent "A object was thrown" from nearly every page load:
 * 575 reports in a day, none of them OpenBot's and none it could act on, hiding the real ones.
 *
 * In a real browser, with the app's own Trusted Types `<meta>` and Cloudflare's script as Cloudflare
 * writes it (read from OpenBot Cloud's page in Chrome and in WebKit, which both refuse it):
 *
 * 1. An error made in a same-origin frame is reported with its own name, message and stack.
 * 2. Cloudflare's refusal, and an error thrown in a script of Cloudflare's under /cdn-cgi/, are not
 *    reported.
 * 3. OpenBot's own Trusted Types refusals on that same page still are, in its window and in a frame.
 *
 * AND A REPORT SAYS WHERE IT HAPPENED, WITHOUT THE ADDRESS. React's `NotFoundError` from
 * `insertBefore` and `removeChild` reached PostHog from Cloud and from Desktop installs in China,
 * Brazil and Japan from 3 December 2026, with nothing to say whether a page translator had rewritten
 * the page or which screen it was. So, on a Bot's page with an ID, a query and a fragment in its
 * address, a screen that throws is reported with:
 *
 * 4. the route's pattern, the page's language, whether it was translated (as Google Translate marks
 *    `<html>`), the browser's language, and the browser and operating system; and none of the
 *    address.
 *
 * AND A READ CANCELLED ON PURPOSE IS NOT A CRASH. On 23 December 2026 OpenBot Cloud reported "AbortError:
 * signal is aborted without reason" 19 times in an hour, from a Bot's Setup page, conversations and
 * the Bots list: TanStack Query cancelling a read (asked again while in flight, or its screen
 * closed), and a promise holding the cancelled request left without a handler. So, with the app's
 * own query client, `client` and reporting:
 *
 * 5. a read cancelled by being asked again, and one cancelled by its screen closing, each leaving a
 *    request nobody handled, are not reported; a request the page gave up on itself, in the same
 *    words, still is.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/app-error-reporting-browser.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const ORIGIN = "https://openbot.test";
/** Where a report goes before the person's organization is known, as on this page. */
const SIGNED_OUT_APP_ERRORS = "/api/v2/app-errors";

/**
 * Cloudflare's JavaScript detections, as Cloudflare writes them at the end of a page's body: a
 * hidden frame, and once the page has been read its loader written into the frame with
 * `innerHTML`. The parameters are made up; the rest is as OpenBot Cloud's page carried it.
 */
const CLOUDFLARE_SCRIPT = `<script>(function(){function c(){var b=a.contentDocument||a.contentWindow.document;if(b){var d=b.createElement('script');d.innerHTML="window.__CF$cv$params={r:'0000000000000000',t:'MTc2NDgwMDAwMA=='};var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';document.getElementsByTagName('head')[0].appendChild(a);";b.getElementsByTagName('head')[0].appendChild(d)}}if(document.body){var a=document.createElement('iframe');a.height=1;a.width=1;a.style.position='absolute';a.style.top=0;a.style.left=0;a.style.border='none';a.style.visibility='hidden';document.body.appendChild(a);if('loading'!==document.readyState)c();else if(window.addEventListener)document.addEventListener('DOMContentLoaded',c);else{var e=document.onreadystatechange||function(){};document.onreadystatechange=function(b){e(b);'loading'!==document.readyState&&(document.onreadystatechange=null,c())}}}})();</script>`;

/** One of Cloudflare's own scripts on the page's address, throwing as it runs. */
const CLOUDFLARE_FILE =
  "/cdn-cgi/challenge-platform/h/g/scripts/jsd/orchestrate.js";

function html(which: string): string {
  if (which === "cancelled")
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">${appPolicyMeta()}</head><body><div id="root"></div><script type="module" src="/cancelled.js"></script></body></html>`;
  if (which === "translated" || which === "untranslated")
    // As Google Translate leaves a page it translated into Japanese: `lang` and a class on `<html>`.
    return `<!doctype html><html ${which === "translated" ? 'lang="ja" class="translated-ltr"' : 'lang="en"'}><head><meta charset="utf-8">${appPolicyMeta()}</head><body><div id="root"></div><script type="module" src="/context.js"></script></body></html>`;
  const cloudflare =
    which === "cloudflare"
      ? `<script defer src="${CLOUDFLARE_FILE}"></script>${CLOUDFLARE_SCRIPT}`
      : "";
  // The app's code first, as the app's page has it; Cloudflare's after, at the end of the body.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${appPolicyMeta()}</head><body><div id="root"></div><script type="module" src="/fixture.js"></script>${cloudflare}</body></html>`;
}

let files: Map<string, string>;
const browsers = new Map<string, Browser>();

/** A fixture bundled as the app's page loads it, served as `/<name>.js`. */
async function bundle(fixture: string, name: string) {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, fixture)],
    target: "browser",
    external: NOT_INSTALLED,
    naming: { entry: `${name}.[ext]`, asset: "[name].[ext]" },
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
  return built.outputs;
}

beforeAll(async () => {
  if (!asked) return;
  files = new Map();
  for (const output of [
    ...(await bundle("app-error-reporting-browser.fixture.ts", "fixture")),
    ...(await bundle("app-error-context-browser.fixture.tsx", "context")),
    ...(await bundle("cancelled-read-browser.fixture.ts", "cancelled")),
  ])
    files.set(`/${basename(output.path)}`, await output.text());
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
}, 30_000);

type Report = {
  source: string;
  type: string;
  message: string;
  stack?: string;
} & Record<string, unknown>;

/** Opens the page for `which`, closed when the test ends: every report it sends, in order. */
async function open(
  engine: string,
  which: string,
  address = `/sign?case=${which}`,
): Promise<{ reports: Report[]; page: Page }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  // A person in Brazil, whose browser prefers Brazilian Portuguese.
  const page = await browser.newPage({ locale: "pt-BR" });
  // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
  atTestEnd(() => page.close());
  const reports: Report[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === SIGNED_OUT_APP_ERRORS) {
      reports.push(request.postDataJSON() as Report);
      return route.fulfill({ status: 204 });
    }
    // The cancelled reads' server: the first round is answered, every later request is held, so it
    // is still in flight when it is cancelled.
    if (path.startsWith("/api/v2/fixture/")) {
      if (new URL(request.url()).searchParams.get("round") === "1")
        return route.fulfill({ contentType: "application/json", body: "{}" });
      return;
    }
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, body: "" });
    if (path === CLOUDFLARE_FILE)
      return route.fulfill({
        contentType: "text/javascript",
        body: 'throw new TypeError("Cloudflare\'s own script failed");',
      });
    const file = files.get(path);
    if (file)
      return route.fulfill({ contentType: "text/javascript", body: file });
    if (path.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ contentType: "text/html", body: html(which) });
  });
  await page.goto(`${ORIGIN}${address}`);
  return { reports, page };
}

/** A Bot's address, with what may never reach a report: its ID, a query and a fragment. */
const BOT_ID = "bot_8f3a9c2e";
const BOT_ADDRESS = `/bots/${BOT_ID}?q=private-search#section-2`;

/** Wait for a report whose message is `message`, then every report sent before it. */
async function reportsUpTo(
  reports: Report[],
  message: string,
): Promise<Report[]> {
  const upTo = await waitUntil(
    () => {
      const at = reports.findIndex((report) => report.message === message);
      return at >= 0 && at + 1;
    },
    () => `a report of "${message}"; sent: ${JSON.stringify(reports)}`,
    { every: 25 },
  );
  return reports.slice(0, upTo);
}

const TRUSTED_TYPES_REFUSAL = /Trusted(HTML|Script)/;

describe.skipIf(!asked)("Errors the page did not handle", () => {
  for (const engine of engines) {
    test(`${engine}: an error made in a same-origin frame is reported as itself`, async () => {
      const { reports } = await open(engine, "frame");
      const sent = await reportsUpTo(reports, "a frame's error nobody handled");
      expect(sent).toHaveLength(2);
      const [thrown, rejected] = sent;
      expect(thrown).toMatchObject({
        source: "window_error",
        type: "TypeError",
        message: "a frame's error thrown at the window",
      });
      expect(thrown?.stack).toContain("/fixture.js");
      expect(rejected).toMatchObject({
        source: "unhandled_rejection",
        type: "RangeError",
        message: "a frame's error nobody handled",
      });
      expect(rejected?.stack).toContain("/fixture.js");
    }, 60_000);

    test(`${engine}: Cloudflare's errors are not reported, and OpenBot's own Trusted Types refusals are`, async () => {
      const { reports } = await open(engine, "cloudflare");
      const sent = await reportsUpTo(reports, "the page is done");
      // Cloudflare's refusal in its frame and its own script's error: neither was sent.
      expect(sent.some((report) => report.message.includes("Cloudflare"))).toBe(
        false,
      );
      expect(sent.map((report) => report.type)).toEqual([
        "TypeError",
        "TypeError",
        "Error",
      ]);
      // OpenBot's own: refused in its window, and refused in a frame of its own.
      const [inWindow, inFrame] = sent;
      for (const own of [inWindow, inFrame]) {
        expect(own?.source).toBe("window_error");
        expect(own?.message).toMatch(TRUSTED_TYPES_REFUSAL);
        expect(own?.stack).toContain("/fixture.js");
      }
      expect(inWindow?.message).toMatch(/TrustedScript/);
      expect(inFrame?.message).toMatch(/TrustedHTML/);
    }, 60_000);

    test(`${engine}: a report says the route's pattern, the languages, a translated page and the browser, and never the address`, async () => {
      const { reports } = await open(engine, "translated", BOT_ADDRESS);
      const [report] = await reportsUpTo(
        reports,
        "Failed to draw the Bot's page",
      );
      expect(report).toMatchObject({
        source: "error_boundary",
        type: "TypeError",
        route: "/bots/$botId",
        pageLanguage: "ja",
        pageTranslated: true,
        browserLanguage: "pt-BR",
      });
      // The engine as Bowser reads it, from client hints in Chromium and the string in WebKit.
      expect(String(report?.browserName)).toMatch(
        engine === "chromium" ? /^Chrom/ : /^Safari$/,
      );
      expect(String(report?.browserVersion)).toMatch(/^\d+$/);
      expect(String(report?.osName)).toMatch(/^(Linux|macOS|Windows)$/);
      // Nothing of the address: not the ID, the query, the fragment or the host. The stack names
      // the script it ran in, which the server cuts to its path.
      const { stack: _stack, ...said } = report ?? {};
      const text = JSON.stringify(said);
      for (const never of [BOT_ID, "private-search", "section-2", ORIGIN])
        expect(text).not.toContain(never);
    }, 60_000);

    test(`${engine}: a page nobody translated is reported as not translated`, async () => {
      const { reports } = await open(engine, "untranslated", BOT_ADDRESS);
      const [report] = await reportsUpTo(
        reports,
        "Failed to draw the Bot's page",
      );
      expect(report).toMatchObject({
        route: "/bots/$botId",
        pageLanguage: "en",
        pageTranslated: false,
      });
    }, 60_000);

    test(`${engine}: a read cancelled on purpose is not reported, and a request the page gave up on is`, async () => {
      const { reports, page } = await open(engine, "cancelled", "/bots");
      const sent = await reportsUpTo(reports, "the page is done");
      const readsDone = sent.findIndex(
        (report) => report.message === "the reads are done",
      );
      expect(readsDone).toBeGreaterThanOrEqual(0);
      // The reads were cancelled, asked again and closed, each leaving a request nobody handled...
      const unhandled = await page.evaluate(
        () => (window as unknown as { unhandled: string[] }).unhandled,
      );
      expect(
        unhandled.filter((name) => name === "AbortError").length,
      ).toBeGreaterThanOrEqual(3);
      // ...and none of them was reported as an error.
      expect(sent.slice(0, readsDone).map((report) => report.type)).toEqual([]);
      // The page's own request it gave up on still is, in the same words: nothing is left out by
      // its name or its message.
      expect(
        sent.slice(readsDone + 1).map((report) => [report.source, report.type]),
      ).toEqual([
        ["unhandled_rejection", "AbortError"],
        ["window_error", "Error"],
      ]);
    }, 60_000);
  }
});
