import { afterAll, describe, expect } from "bun:test";
import type { Browser, Frame } from "playwright-core";
import {
  PAGE_FRAME_ALLOW,
  PAGE_FRAME_SANDBOX,
} from "../src/components/artifacts/viewer/page-frame-policy";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A page artifact's own Full screen works: a person presses it, the page's table fills the screen,
 * and it leaves full screen again.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit \
 *     bun test app/tests/artifact-page-fullscreen-browser.test.ts
 *
 * Reported on 2026-12-10, "view table fullscreen does not work [button does nothing]". A page is
 * framed sandboxed, with an opaque origin, and the frame named no `allow`, so the browser refused
 * `requestFullscreen` by policy: Chrome with "Disallowed by permissions policy", WebKit (Safari, and
 * OpenBot Desktop's window on macOS) with "Fullscreen API is disabled by permissions policy". WebKit
 * refused `allow="fullscreen"` too, which names only the frame's own origin, and a sandboxed page has
 * none.
 *
 * Framed exactly as `PageFrame` frames a page (`page-frame-policy.ts`), served from an origin of its
 * own with the artifacts host's sandbox policy, in Chromium and WebKit.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

/** The artifacts host's sandbox, as it serves every page (server artifacts/host/headers.ts). */
const CONTENT_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'";

/** A Bot's dashboard table with its own Full screen button, as Bots write them. */
const PAGE = `<!doctype html><html><body>
<section id="table"><table><tr><th>Region</th><th>Revenue</th></tr><tr><td>EMEA</td><td>1.2M</td></tr></table></section>
<button id="full" type="button">Full screen</button>
<p id="said"></p>
<script>
const said = document.getElementById("said");
document.getElementById("full").addEventListener("click", () => {
  document.getElementById("table").requestFullscreen().then(
    () => { said.textContent = "full"; },
    (error) => { said.textContent = "refused: " + error.message; },
  );
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) said.textContent = "left";
});
</script></body></html>`;

let server: ReturnType<typeof Bun.serve> | undefined;
let origin = "";
let artifacts = "";
const browsers = new Map<string, Browser>();

if (asked) {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      if (new URL(request.url).pathname === "/content")
        return new Response(PAGE, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": CONTENT_POLICY,
          },
        });
      return new Response(
        `<!doctype html><iframe name="art" sandbox="${PAGE_FRAME_SANDBOX}" allow="${PAGE_FRAME_ALLOW}" src="${artifacts}/content" style="width:600px;height:400px"></iframe>`,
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

async function said(frame: Frame, words: string | RegExp) {
  await frame.getByText(words).waitFor();
}

describe.skipIf(!asked)("a page artifact's own Full screen", () => {
  for (const engine of engines)
    test(`${engine}: the person's press fills the screen with the page's table, and it leaves again`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage();
      try {
        await page.goto(origin);
        const frame = await (await page.$("iframe"))?.contentFrame();
        if (!frame) throw new Error("no frame");
        await frame.getByRole("button", { name: "Full screen" }).click();
        await said(frame, /^(full|refused: .*)$/);
        await expectSettled(() => frame.locator("#said").textContent()).toBe(
          "full",
        );
        expect(
          await frame.evaluate(() => document.fullscreenElement?.id ?? null),
        ).toBe("table");
        await frame.evaluate(() => document.exitFullscreen());
        await said(frame, "left");
        expect(
          await frame.evaluate(() => document.fullscreenElement?.id ?? null),
        ).toBe(null);
      } finally {
        await page.close();
      }
    }, 60_000);
});
