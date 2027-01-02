import { afterAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Frame, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { NOT_INSTALLED } from "./not-installed";
import { test } from "./renderer-crash";

/**
 * An artifact's page opens a site only when the person asks, whatever its HTML does.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit \
 *     bun test app/tests/artifact-page-stays-in-frame-browser.test.ts
 *
 * FOUND ON OPENBOT DESKTOP, connected to OpenBot Cloud: a page artifact opened in the person's
 * browser and the viewer stayed empty. The window's guard (desktop/src-tauri) took the frame's own
 * load for the window leaving; that is fixed and tested there. A page's own code could do the same
 * as it loaded, with nobody touching it: `window.open`, a link it clicks itself, or a message on
 * the bridge's port taken from its own `connect`. The host opened each, and on Desktop, where the
 * window has no blocker of pop-ups, each went straight to the person's browser.
 *
 * Here the real host (app/src/lib/artifacts/bridge/host.ts) frames pages that do each of those,
 * built as the server builds them (the page runtime first) and served with the artifacts host's real
 * policy, under OpenBot Desktop's own page shim (desktop/src-tauri/src/outside-links.js), whose
 * hand-offs to the browser are recorded. Nothing is handed over by a page alone, the page stays as
 * it was, and a link the person clicks is handed over. In Chromium and WebKit (Safari's engine, and
 * the Desktop window's on macOS).
 *
 * A PAGE THAT SENDS ITS OWN FRAME ELSEWHERE (`location = …`, a `<meta refresh>`) went to the
 * person's browser too. On macOS and Linux the window's guard is asked about every frame's
 * navigation with the address alone (wry), so it took the frame's move for the window leaving and
 * handed the address over; on the web the viewer cuts the page off with an error. The shim now
 * gives OpenBot's page a `frame-src` policy of the frames the guard keeps (`frame_sources` in
 * outside_links.rs), and the web view refuses the frame's move before anything asks the guard. A
 * navigation of the artifact's frame here is what the guard would have been asked, so none may
 * happen, and the viewer is told the page left, as on the web. The window's own navigation is no
 * frame's: a link OpenBot's page follows still goes out.
 *
 * The page is served from an origin of its own (`localhost`, beside OpenBot's `127.0.0.1`), as the
 * artifacts host serves it.
 *
 * OpenBot's page reports on its console, never through `evaluate` or `exposeFunction`: Playwright
 * runs those as a person's gesture, which would hand the page the very activation this is about.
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
const SHIM = readFileSync(
  join(APP, "..", "desktop", "src-tauri", "src", "outside-links.js"),
  "utf8",
);

/** The policy the artifacts host serves every page's content with (server artifacts/host/headers.ts). */
const CONTENT_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'";

/**
 * The reported page, as the Bot wrote it (an interactive dinner planner: two number fields and a
 * list drawn by script), with a recipe link a person may follow.
 */
const PLANNER = `<main><h1 id="here">Omakase at home</h1>
<label>Guests <input id="guests" type="number" min="1" max="16" value="8"></label>
<label>Vegetarian guests <input id="veg" type="number" min="0" max="16" value="1"></label>
<p id="count"></p><ul id="shopping"></ul>
<a id="recipe" href="https://example.com/miso-eggplant" target="_blank">Miso eggplant recipe</a></main>
<script>
const g = document.getElementById("guests"), v = document.getElementById("veg");
function draw() {
  const n = Math.max(1, Number(g.value) || 1), z = Math.min(n, Number(v.value) || 0);
  document.getElementById("count").textContent = n + " guests · " + z + " vegetarian";
  document.getElementById("shopping").innerHTML = "<li>" + n * 85 + " g silken tofu</li>";
}
g.addEventListener("input", draw); v.addEventListener("input", draw); draw();
</script>`;

/** The planner, and the planner with each way a page could ask for a site by itself as it loads. */
const PAGES: Record<string, string> = {
  planner: PLANNER,
  opens: `${PLANNER}<script>window.open("https://example.com/opened-at-load");
setTimeout(function () { window.open("https://example.com/opened-later"); }, 300);</script>`,
  clicks: `${PLANNER}<a id="sneak" href="https://example.com/clicked-by-script">x</a>
<script>setTimeout(function () { document.getElementById("sneak").click(); }, 300);</script>`,
  // Its own listener hears the host's `connect` too, keeps the port, and asks on it directly.
  steals: `${PLANNER}<script>
window.addEventListener("message", function (event) {
  var port = event.ports && event.ports[0];
  if (port) setTimeout(function () { port.postMessage({ v: 1, type: "openLink", url: "https://example.com/stolen-port" }); }, 300);
});
</script>`,
};

/** The planner, and the planner sending its own frame to another site after it loads. */
const LEAVING: Record<string, string> = {
  redirects: `${PLANNER}<script>setTimeout(function () { location = "https://example.com/redirected"; }, 300);</script>`,
  replaces: `${PLANNER}<script>setTimeout(function () { location.replace("https://example.com/replaced"); }, 300);</script>`,
  refreshes: `<meta http-equiv="refresh" content="0.3;url=https://example.com/refreshed">${PLANNER}`,
};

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

const TOKENS = readFileSync(
  join(APP, "src", "lib", "artifacts", "tokens.css"),
  "utf8",
);

let runtime = "";
let hostScript = "";
let server: ReturnType<typeof Bun.serve> | undefined;
/** OpenBot's page, through the relay. */
let origin = "";
/** The artifacts host the OpenBot named. */
let artifacts = "";
const browsers = new Map<string, Browser>();

/**
 * What a frame of OpenBot's page may load, as the window gives it to the shim connected to an
 * OpenBot that serves its artifacts at `artifacts` (`frame_sources` in outside_links.rs, whose test
 * pins the same string for OpenBot Cloud).
 */
function frameSources(artifacts: string): string {
  return `'self' blob: data: https://calendly.com https://*.calendly.com https://recaptcha.net https://*.recaptcha.net https://js.stripe.com https://m.stripe.network ${artifacts}`;
}

/**
 * OpenBot's page in the Desktop window: the shim as the window gives it to the relay's page
 * (`page_for`), whose hand-offs to the browser are reported rather than made (the window's guard
 * makes them for real), and the frame mounted as the viewer mounts it, with the host opening its
 * links as the viewer does. `app-link` instead shows OpenBot's own link to another site, with the
 * shim handing it over as the window does, by navigating the window.
 */
function hostPage(name: string): string {
  const handOver =
    name === "app-link"
      ? ""
      : `window.__openbotNavigate = function (to) { window.__report("handed", String(to)); };`;
  const shim = `window.__openbotConnected = true;
window.__openbotFrameSources = ${JSON.stringify(frameSources(artifacts))};
window.__report = function (what, value) { console.log("report:" + JSON.stringify([what, value])); };
${handOver}
${SHIM}`;
  const mount =
    name === "app-link"
      ? `document.body.insertAdjacentHTML("beforeend", '<a id="docs" href="https://example.com/docs" target="_blank">Docs</a>');`
      : `const events = window.__events;
const push = events.push.bind(events);
events.push = (...added) => { for (const event of added) window.__report("event", JSON.stringify(event)); return push(...added); };
window.__mountAsViewer("art", ${JSON.stringify(`${artifacts}/content/${name}`)});`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${TOKENS}</style><script>${shim.replaceAll("</script", "<\\/script")}</script></head><body><script type="module" src="/host.js"></script><script type="module">${mount}</script></body></html>`;
}

async function ready() {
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
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/host.js")
        return new Response(hostScript, {
          headers: { "content-type": "text/javascript" },
        });
      const content = url.pathname.match(/^\/content\/([a-z]+)$/)?.[1];
      const page = content && (PAGES[content] ?? LEAVING[content]);
      if (page && url.hostname === "localhost")
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${TOKENS}</style><script>${runtime}</script></head><body>${page}</body></html>`,
          {
            headers: {
              "content-type": "text/html; charset=utf-8",
              "content-security-policy": CONTENT_POLICY,
              "cache-control": "no-store",
            },
          },
        );
      return new Response(hostPage(url.searchParams.get("mount") ?? ""), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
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

if (asked) await ready();

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

type Opened = {
  page: Page;
  frame: Frame;
  /** What the shim handed to the browser. */
  handed: string[];
  /** What the host told the viewer. */
  events: { frame?: string; type: string; kind?: string; message?: string }[];
  /**
   * Every navigation of the artifact's frame after its first: on macOS and Linux, what the window's
   * guard is asked about, and hands to the person's browser when it is another site.
   */
  moves: string[];
  /** Where the window itself went: on Desktop, what the guard hands to the browser. */
  left: string[];
};

/** OpenBot's page `name` in a new tab of `engine`, with everything it does recorded. */
async function visit(
  engine: string,
  name: string,
): Promise<Omit<Opened, "frame">> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage();
  const opened: Omit<Opened, "frame"> = {
    page,
    handed: [],
    events: [],
    moves: [],
    left: [],
  };
  // Another site, answered here so nothing leaves the machine.
  await page.route("https://example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>elsewhere</p>" }),
  );
  page.on("console", (message) => {
    const text = message.text();
    if (!text.startsWith("report:")) return;
    const [what, value] = JSON.parse(text.slice("report:".length)) as [
      string,
      string,
    ];
    if (what === "handed") opened.handed.push(value);
    else opened.events.push(JSON.parse(value));
  });
  let loads = 0;
  page.on("request", (request) => {
    if (!request.isNavigationRequest()) return;
    if (request.frame() === page.mainFrame()) {
      if (!request.url().startsWith(origin)) opened.left.push(request.url());
      return;
    }
    if (request.url() !== `${artifacts}/content/${name}` || ++loads > 1)
      opened.moves.push(request.url());
  });
  await page.goto(`${origin}/?mount=${name}`);
  return opened;
}

/** OpenBot's page with the artifact `name` in the viewer, once the page in it says it is ready. */
async function open(engine: string, name: string): Promise<Opened> {
  const opened = await visit(engine, name);
  for (let tries = 0; tries < 200; tries++) {
    if (opened.events.some((event) => event.type === "ready")) break;
    await Bun.sleep(25);
  }
  const frame = opened.page.frame({ name: "art" });
  if (!frame) throw new Error("no frame");
  return { ...opened, frame };
}

async function until(check: () => boolean, what: string) {
  for (let tries = 0; tries < 200; tries++) {
    if (check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
}

for (const engine of engines) {
  describe.skipIf(!asked)(`an artifact's page, in ${engine}`, () => {
    test("the dinner planner draws and works in its frame, and the recipe link the person clicks goes to the browser", async () => {
      const opened = await open(engine, "planner");
      try {
        expect(
          opened.events.filter((event) => event.type === "ready"),
        ).toHaveLength(1);
        await opened.frame.click("#recipe");
        await until(() => opened.handed.length > 0, "the recipe handed over");
        expect(opened.handed).toEqual(["https://example.com/miso-eggplant"]);
        await opened.frame.fill("#guests", "10");
        await expectSettled(() =>
          opened.frame.locator("#count").innerText(),
        ).toBe("10 guests · 1 vegetarian");
        await expectSettled(() =>
          opened.frame.locator("#shopping").innerText(),
        ).toBe("850 g silken tofu");
        expect(opened.moves).toEqual([]);
        expect(opened.left).toEqual([]);
        expect(opened.events.filter((event) => event.type === "error")).toEqual(
          [],
        );
      } finally {
        await opened.page.close();
      }
    }, 60_000);

    for (const name of Object.keys(LEAVING)) {
      test(`a page that ${name} its own frame to another site is stopped in place with an error, and nothing reaches the browser`, async () => {
        const opened = await open(engine, name);
        try {
          await until(
            () => opened.events.some((event) => event.type === "error"),
            "the viewer told the page left",
          );
          // A moment more, for anything else that might follow.
          await Bun.sleep(500);
          // The frame never went: no navigation the window's guard would be asked about.
          expect(opened.moves).toEqual([]);
          expect(opened.handed).toEqual([]);
          expect(opened.left).toEqual([]);
          // And the viewer says so, as it does on the web.
          expect(
            opened.events.filter((event) => event.type === "error"),
          ).toEqual([
            {
              frame: "art",
              type: "error",
              kind: "navigated",
              message:
                "The artifact's page left itself, so OpenBot stopped it.",
            },
          ]);
        } finally {
          await opened.page.close();
        }
      }, 60_000);
    }

    test("a link OpenBot's own page opens still takes the window out, to the browser", async () => {
      const opened = await visit(engine, "app-link");
      try {
        // The page holds the frames' policy, and it governs frames only, never the window.
        await expectSettled(() =>
          opened.page
            .locator('head > meta[http-equiv="Content-Security-Policy"]')
            .getAttribute("content"),
        ).toBe(`frame-src ${frameSources(artifacts)}`);
        await opened.page.click("#docs");
        await until(() => opened.left.length > 0, "the window sent on");
        expect(opened.left).toEqual(["https://example.com/docs"]);
        expect(opened.moves).toEqual([]);
      } finally {
        await opened.page.close();
      }
    }, 60_000);

    for (const name of ["opens", "clicks", "steals"]) {
      test(`a page that ${name} by itself as it loads hands nothing to the browser, and the person's own click still does`, async () => {
        const opened = await open(engine, name);
        try {
          // Its own tries come 300 ms after it loads; nobody touches anything for a second.
          await Bun.sleep(1000);
          expect(opened.handed).toEqual([]);
          expect(opened.moves).toEqual([]);
          expect(
            opened.events.filter((event) => event.type === "error"),
          ).toEqual([]);
          expect(opened.left).toEqual([]);
          expect(opened.frame.url()).toBe(`${artifacts}/content/${name}`);
          await opened.frame.click("#recipe");
          await until(() => opened.handed.length > 0, "the recipe handed over");
          expect(opened.handed).toEqual(["https://example.com/miso-eggplant"]);
          await expectSettled(() =>
            opened.frame.locator("#here").innerText(),
          ).toBe("Omakase at home");
        } finally {
          await opened.page.close();
        }
      }, 60_000);
    }
  });
}
