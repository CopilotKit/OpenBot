import { afterAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, Frame } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import {
  PAGE_FRAME_ALLOW,
  PAGE_FRAME_SANDBOX,
} from "../src/components/artifacts/viewer/page-frame-policy";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { NOT_INSTALLED } from "./not-installed";
import { test } from "./renderer-crash";

/**
 * A Bot's deck, a page artifact, takes the whole screen when the person presses its Present, and
 * gives it back on Exit and on the browser's own way out.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit \
 *     bun test app/tests/artifact-page-present-browser.test.ts
 *
 * Reported on OpenBot Cloud on 2026-12-10, "OpenBot from fast to focused": Present "doesn't go truly
 * full screen". The deck's own Present only switched it to a presenting layout with CSS, never
 * asking the browser, so the slide stayed in the viewer's frame under the browser's tabs. Its
 * Present is reproduced here as the Bot wrote it: a class on the body, the button renamed "Exit
 * presentation", Escape heard on the window.
 *
 * The page is built as the server builds it (the page runtime first, page-runtime.ts), served from an
 * origin of its own with the artifacts host's sandbox, and framed exactly as `PageFrame` frames it,
 * in Chromium and WebKit (Safari's engine, and OpenBot Desktop's on macOS).
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");

/** The artifacts host's sandbox, as it serves every page (server artifacts/host/headers.ts). */
const CONTENT_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'";

/** The reported deck's Present, as the Bot wrote it: a layout, never full screen. */
const CSS_DECK = `<header><strong>OpenBot from fast to focused</strong>
<button id="present" aria-pressed="false">Present</button></header>
<main><div id="slide">Slide 1</div></main>
<style>.present header strong{display:none}</style>
<script>
let presenting = false;
function mode(on) {
  presenting = on;
  document.body.classList.toggle("present", on);
  const button = document.getElementById("present");
  button.setAttribute("aria-pressed", String(on));
  button.textContent = on ? "Exit presentation" : "Present";
}
document.getElementById("present").onclick = () => mode(!presenting);
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && presenting) mode(false); });
</script>`;

/** A deck that asks for full screen itself, as a Bot should: left exactly as it asks. */
const OWN_DECK = `<section id="stage"><div>Slide 1</div></section>
<button id="go" type="button">Present</button>
<script>
document.getElementById("go").addEventListener("click", () => {
  document.getElementById("stage").requestFullscreen();
});
</script>`;

/** A page whose button merely mentions presenting nothing: pressing it changes nothing. */
const PLAIN = `<button id="save" type="button">Save</button>`;

const PAGES: Record<string, string> = {
  css: CSS_DECK,
  own: OWN_DECK,
  plain: PLAIN,
};

let server: ReturnType<typeof Bun.serve> | undefined;
let origin = "";
let artifacts = "";
let runtime = "";
const browsers = new Map<string, Browser>();

if (asked) {
  const built = await Bun.build({
    entrypoints: [
      join(APP, "src", "lib", "artifacts", "bridge", "page-runtime.ts"),
    ],
    target: "browser",
    external: NOT_INSTALLED,
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  runtime = (await entry.text()).replaceAll("</script", "<\\/script");
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const path = new URL(request.url).pathname;
      const name = path.startsWith("/content/") ? path.slice(9) : null;
      const page = name ? PAGES[name] : undefined;
      if (page)
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><script>${runtime}</script></head><body>${page}</body></html>`,
          {
            headers: {
              "content-type": "text/html; charset=utf-8",
              "content-security-policy": CONTENT_POLICY,
            },
          },
        );
      const shown = path.slice(1) || "css";
      return new Response(
        `<!doctype html><iframe name="art" sandbox="${PAGE_FRAME_SANDBOX}" allow="${PAGE_FRAME_ALLOW}" src="${artifacts}/content/${shown}" style="width:800px;height:450px"></iframe>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  // test-server-binding: the name localhost on purpose, a second origin to the browser.
  artifacts = `http://localhost:${server.port}`;
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "chromium"
        ? await playwright.chromium.launch({ channel: "chromium" })
        : await playwright.webkit.launch(),
    );
}

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** What fills the screen in the page's frame: its root, an element's id, or nothing. */
function filling(frame: Frame) {
  return frame.evaluate(() => {
    const full = document.fullscreenElement;
    if (!full) return null;
    return full === document.documentElement ? "page" : full.id;
  });
}

/**
 * Waits for `read` to say `want`, and says what it said last if the test's limit ends the wait.
 * `want` may be null, so the wait is for the match, not for what `read` says.
 */
async function until(
  read: () => Promise<unknown>,
  want: unknown,
  what: string,
) {
  let seen: unknown;
  await waitUntil(
    async () => {
      seen = await read();
      return seen === want;
    },
    () => `${what} (it said ${JSON.stringify(seen)} last)`,
  );
}

/** The page's frame, once loaded; its page is closed when the test ends, however it ends. */
async function opened(engine: "chromium" | "webkit", name: string) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage();
  // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
  atTestEnd(() => page.close());
  await page.goto(`${origin}/${name}`);
  const frame = await (await page.$("iframe"))?.contentFrame();
  if (!frame) throw new Error("no frame");
  await frame.waitForLoadState("load");
  return frame;
}

describe.skipIf(!asked)("a page's own Present", () => {
  for (const engine of engines) {
    test(`${engine}: the reported deck's Present fills the screen, and its Exit gives it back`, async () => {
      const frame = await opened(engine, "css");
      expect(await filling(frame)).toBe(null);
      await frame.getByRole("button", { name: "Present" }).click();
      await until(() => filling(frame), "page", "the page to fill the screen");
      // The deck's own presenting layout, inside the full screen.
      await expectSettled(
        async () =>
          await frame
            .getByRole("button", { name: "Exit presentation" })
            .getAttribute("aria-pressed"),
      ).toBe("true");
      await frame.getByRole("button", { name: "Exit presentation" }).click();
      await until(() => filling(frame), null, "the screen to be given back");
      await expectSettled(
        async () =>
          await frame
            .getByRole("button", { name: "Present" })
            .getAttribute("aria-pressed"),
      ).toBe("false");
    }, 60_000);

    test(`${engine}: leaving full screen the browser's way ends the deck's presenting too`, async () => {
      const frame = await opened(engine, "css");
      await frame.getByRole("button", { name: "Present" }).click();
      await until(() => filling(frame), "page", "the page to fill the screen");
      // What Escape or the browser's own control does: the browser leaves full screen itself.
      await frame.evaluate(() =>
        Document.prototype.exitFullscreen.call(document),
      );
      await until(() => filling(frame), null, "the screen to be given back");
      await until(
        () =>
          frame
            .getByRole("button", { name: "Present" })
            .getAttribute("aria-pressed"),
        "false",
        "the deck to stop presenting",
      );
    }, 60_000);

    test(`${engine}: a deck that asks for full screen itself gets exactly what it asked`, async () => {
      const frame = await opened(engine, "own");
      await frame.getByRole("button", { name: "Present" }).click();
      await until(
        () => filling(frame),
        "stage",
        "the deck's stage to fill the screen",
      );
      await frame.evaluate(() =>
        Document.prototype.exitFullscreen.call(document),
      );
      await until(() => filling(frame), null, "the screen to be given back");
    }, 60_000);

    test(`${engine}: any other press leaves full screen alone`, async () => {
      const frame = await opened(engine, "plain");
      await frame.getByRole("button", { name: "Save" }).click();
      await new Promise((done) => setTimeout(done, 300));
      expect(await filling(frame)).toBe(null);
    }, 60_000);
  }
});
