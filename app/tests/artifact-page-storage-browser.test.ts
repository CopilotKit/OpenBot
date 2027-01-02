import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Frame, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { NOT_INSTALLED } from "./not-installed";
import { test } from "./renderer-crash";

/**
 * A page artifact that keeps its state the browser's ordinary way, in the viewer's sandbox, in
 * Chromium and WebKit.
 *
 * An artifact's page runs in `<iframe sandbox="allow-scripts">` with an opaque origin, served under
 * the artifacts host's real policy, and both browsers refuse that origin its storage by throwing: the
 * first `localStorage.getItem` of a page that remembers a checklist stopped the page, and the viewer
 * showed "This artifact ran into an error" under it. The page runtime (bridge/page-storage.ts) gives
 * such a page `localStorage`, `sessionStorage` and `document.cookie` held in memory, so it works
 * while it is open; and the sandbox stays exactly as it was.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/artifact-page-storage-browser.test.ts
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

/** The policy the artifacts host serves every page's content with. */
const CONTENT_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'";

/**
 * A dinner planner as a Bot writes one: its checklist kept in `localStorage`, a choice in
 * `sessionStorage` (read and written as a property), and a visit count in a cookie. Its first line
 * reads storage, so where that throws, nothing after it runs and `#status` stays "starting".
 */
const PLANNER = `<ul>
<li><label><input type="checkbox" data-step="shop"> Shop</label></li>
<li><label><input type="checkbox" data-step="cook"> Cook</label></li>
</ul>
<p id="mood"></p><p id="visits"></p><p id="status">starting</p>
<script>
var saved = JSON.parse(localStorage.getItem("checklist") || "{}");
document.querySelectorAll("[data-step]").forEach(function (box) {
  box.checked = !!saved[box.dataset.step];
  box.addEventListener("change", function () {
    saved[box.dataset.step] = box.checked;
    localStorage.setItem("checklist", JSON.stringify(saved));
  });
});
sessionStorage.mood = sessionStorage.mood || "warm";
document.getElementById("mood").textContent = sessionStorage.mood;
var visits = Number((document.cookie.match(/(?:^|; )visits=(\\d+)/) || [])[1] || 0) + 1;
document.cookie = "visits=" + visits + "; max-age=31536000; path=/";
document.getElementById("visits").textContent = String(visits);
document.getElementById("status").textContent = "ready";
</script>`;

let runtime = "";
let hostScript = "";
let server: ReturnType<typeof Bun.serve> | undefined;
let origin = "";
const browsers = new Map<string, Browser>();

async function bundle(entry: string, format: "iife" | "esm"): Promise<string> {
  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    external: NOT_INSTALLED,
    format,
    minify: format === "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

beforeAll(async () => {
  if (!asked) return;
  runtime = (
    await bundle(
      join(APP, "src", "lib", "artifacts", "bridge", "page-runtime.ts"),
      "iife",
    )
  ).replaceAll("</script", "<\\/script");
  hostScript = await bundle(
    join(import.meta.dir, "artifact-bridge.fixture.ts"),
    "esm",
  );
  const tokens = readFileSync(
    join(APP, "src", "lib", "artifacts", "tokens.css"),
    "utf8",
  );
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/host.js")
        return new Response(hostScript, {
          headers: { "content-type": "text/javascript" },
        });
      if (url.pathname === "/content/planner")
        // As the compiler writes a page: the kit's CSS, the runtime first, then the page.
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${tokens}</style><script>${runtime}</script></head><body>${PLANNER}</body></html>`,
          {
            headers: {
              "content-type": "text/html; charset=utf-8",
              "content-security-policy": CONTENT_POLICY,
              "cache-control": "no-store",
            },
          },
        );
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><script type="module" src="/host.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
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
  await server?.stop(true);
}, 30_000);

type BridgeEvent = { frame: string; type: string; message?: string };

/** OpenBot's host with the planner framed in its sandbox, connected through the real bridge. */
async function openPlanner(
  engine: string,
): Promise<{ page: Page; frame: Frame }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage();
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => "__mount" in window);
  await page.evaluate(() =>
    (window as unknown as { __mount: (n: string, s: string) => void }).__mount(
      "planner",
      "/content/planner",
    ),
  );
  await page.waitForFunction(() =>
    (window as unknown as { __events: BridgeEvent[] }).__events.some(
      (event) => event.frame === "planner" && event.type === "ready",
    ),
  );
  const frame = page.frame({ name: "planner" });
  if (!frame) throw new Error("no planner frame");
  return { page, frame };
}

/** What the viewer heard from the page as errors: what would show under it. */
async function errorsShown(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as unknown as { __events: BridgeEvent[] }).__events
      .filter((event) => event.type === "error")
      .map((event) => event.message ?? ""),
  );
}

describe.skipIf(!asked)(
  "a page artifact that uses the browser's storage",
  () => {
    for (const engine of engines) {
      test(`${engine}: runs, keeps its state while open, and shows no error`, async () => {
        const { page, frame } = await openPlanner(engine);
        try {
          // The page ran past its first line: storage and the cookie answered.
          // clock: a look for something that may not come, so it stops looking after this long.
          await frame
            .waitForFunction(
              () => document.getElementById("status")?.textContent === "ready",
              undefined,
              { timeout: 3_000 },
            )
            .catch(() => {});
          await expectSettled(async () => ({
            status: await frame.textContent("#status"),
            errors: await errorsShown(page),
          })).toEqual({ status: "ready", errors: [] });
          await expectSettled(() => frame.textContent("#mood")).toBe("warm");
          await expectSettled(() => frame.textContent("#visits")).toBe("1");

          // A tick is kept where the page put it, and read back as the page reads it.
          await frame.check('[data-step="cook"]');
          expect(
            await frame.evaluate(() => ({
              saved: JSON.parse(localStorage.getItem("checklist") ?? "null"),
              length: localStorage.length,
              first: localStorage.key(0),
              keys: Object.keys(localStorage),
              has: "checklist" in localStorage,
              asProperty: (localStorage as unknown as Record<string, string>)
                .checklist,
              isStorage: localStorage instanceof Storage,
              mood: sessionStorage.getItem("mood"),
              cookie: document.cookie,
            })),
          ).toEqual({
            saved: { cook: true },
            length: 1,
            first: "checklist",
            keys: ["checklist"],
            has: true,
            asProperty: JSON.stringify({ cook: true }),
            isStorage: true,
            mood: "warm",
            cookie: "visits=1",
          });

          // Removing, clearing and an expired cookie behave as the browser's own.
          expect(
            await frame.evaluate(() => {
              localStorage.removeItem("checklist");
              const afterRemove = localStorage.getItem("checklist");
              sessionStorage.setItem("a", "1");
              sessionStorage.clear();
              // biome-ignore lint/suspicious/noDocumentCookie: what a Bot's page writes, run in the page.
              document.cookie = "theme=dark";
              // biome-ignore lint/suspicious/noDocumentCookie: as above.
              document.cookie = "visits=; max-age=0";
              return {
                afterRemove,
                sessionLength: sessionStorage.length,
                cookie: document.cookie,
              };
            }),
          ).toEqual({
            afterRemove: null,
            sessionLength: 0,
            cookie: "theme=dark",
          });

          // The sandbox is as it was: an opaque origin that reaches nothing of the viewer's.
          expect(
            await frame.evaluate(() => {
              let parentReadable = true;
              try {
                void (window.parent as Window).document;
              } catch {
                parentReadable = false;
              }
              return { origin: window.origin, parentReadable };
            }),
          ).toEqual({ origin: "null", parentReadable: false });
          expect(await errorsShown(page)).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`${engine}: each page has its own, and a new frame starts empty`, async () => {
        const first = await openPlanner(engine);
        try {
          await first.frame.waitForFunction(
            () => document.getElementById("status")?.textContent === "ready",
          );
          await first.frame.check('[data-step="shop"]');
        } finally {
          await first.page.close();
        }
        const again = await openPlanner(engine);
        try {
          await again.frame.waitForFunction(
            () => document.getElementById("status")?.textContent === "ready",
          );
          expect(
            await again.frame.evaluate(() => ({
              saved: localStorage.getItem("checklist"),
              shop: (
                document.querySelector('[data-step="shop"]') as HTMLInputElement
              ).checked,
              visits: document.getElementById("visits")?.textContent,
            })),
          ).toEqual({ saved: null, shop: false, visits: "1" });
        } finally {
          await again.page.close();
        }
      }, 60_000);
    }
  },
);
