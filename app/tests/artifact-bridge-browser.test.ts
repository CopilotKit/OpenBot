import { afterAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Frame, Page } from "playwright-core";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { NOT_INSTALLED } from "./not-installed";
import { test } from "./renderer-crash";

/**
 * The artifact bridge in a real browser: OpenBot's host (app/src/lib/artifacts/bridge/host.ts) on
 * a page, and artifact pages in `<iframe sandbox="allow-scripts">` served with the artifacts
 * host's real Content-Security-Policy, each carrying the page runtime as the compiler injects it
 * (bundled from page-runtime.ts, inlined as the page's first script).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-bridge-browser.test.ts
 *
 * It proves the handshake, resize, errors, the theme following OpenBot from light to dark, links,
 * a capability call answered and one refused; and that nothing else gets in. A second frame and
 * the top page posting bridge messages with ports of their own change nothing, a page that
 * navigates itself is cut off, and a page takes `connect` only from the window that framed it.
 *
 * Why it is worth a browser: an opaque origin, the sandbox, CSP and MessageChannel transfer are the
 * browser's, and a test without them proves nothing about them.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();

const APP = join(import.meta.dir, "..");

/** The policy the artifacts host serves every page's content with. */
const CONTENT_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'";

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

/** What each artifact page draws, after the runtime. */
const BODIES: Record<string, string> = {
  // A page that asks before the host has connected, so the ask waits for it.
  basic: `<div id="box" style="height:300px">Budget</div>
<a id="out" href="https://example.com/docs?x=1" target="_blank">Docs</a>
<a id="relative" href="next.html">Next</a>
<a id="jump" href="#box">Jump</a>
<a id="handled" href="https://example.com/handled">Handled</a>
<script>
window.early = window.openbot.call("echo", "say", { text: "early" });
document.getElementById("handled").addEventListener("click", function (event) { event.preventDefault(); });
</script>`,
  plain: `<p>Somewhere else</p>`,
  // Another frame on OpenBot's page, posting everything the bridge speaks with ports of its own.
  attacker: `<script>
window.got = [];
function forgedPort() {
  var channel = new MessageChannel();
  channel.port1.onmessage = function (event) { window.got.push(event.data); };
  return channel.port2;
}
var forged = [
  { v: 1, type: "error", message: "forged error" },
  { v: 1, type: "openLink", url: "https://attacker.example/" },
  { v: 1, type: "resize", height: 99999 },
  { v: 1, type: "ready", protocol: 1 },
  { v: 1, type: "call", id: "x", capability: "echo", method: "say", args: { text: "forged" } },
  { openbot: "artifact-bridge", type: "connect", protocol: 1, v: 1 }
];
function attack() {
  forged.forEach(function (message) { parent.postMessage(message, "*", [forgedPort()]); });
  for (var i = 0; i < parent.frames.length; i++) {
    var other = parent.frames[i];
    if (other === window) continue;
    other.postMessage({ openbot: "artifact-bridge", type: "connect", protocol: 1, v: 1 }, "*", [forgedPort()]);
    other.postMessage({ v: 1, type: "theme", mode: "dark", tokens: { background: "#ff0000" } }, "*");
    other.postMessage({ v: 1, type: "result", id: "c1", ok: true, value: "forged" }, "*");
  }
}
window.attack = attack;
setInterval(attack, 15);
</script>`,
};

/**
 * A page with a palette of its own, under names OpenBot's tokens use too (as a Bot's plain-CSS page
 * writes them): its own `--muted` must stay its own while the theme follows OpenBot.
 */
const HEADS: Record<string, string> = {
  palette: `<style>:root{--muted:#636363;--border:#123456}</style>`,
};
BODIES.palette = `<p id="note" style="color:var(--muted);border:1px solid var(--border)">Annual fixed rate</p>`;

/**
 * A page that handles its forms in script, as a Bot writes one: a question with a submit button, and
 * a search box with none (Enter submits it).
 */
BODIES.forms = `<form id="ask"><input id="question" name="question" required><button id="go">Ask</button></form>
<form id="find"><input id="term" name="term"></form>
<p id="out"></p>
<script>
document.getElementById("ask").addEventListener("submit", function (event) {
  event.preventDefault();
  var by = event.submitter ? event.submitter.id : "none";
  document.getElementById("out").textContent += "ask:" + document.getElementById("question").value + ":" + by + ";";
});
document.getElementById("find").addEventListener("submit", function (event) {
  event.preventDefault();
  document.getElementById("out").textContent += "find:" + document.getElementById("term").value + ";";
});
</script>`;

/**
 * A page that keeps every message its window is posted, what kind and with how many ports, from
 * before it loads: what a page that navigated itself is sent, and a marker the test posts after.
 */
BODIES.listener = `<p>Somewhere else</p>
<script>
window.heard = [];
window.addEventListener("message", function (event) {
  var data = event.data;
  window.heard.push({ type: data && typeof data === "object" ? data.type || (data.marker ? "marker" : "other") : "other", ports: event.ports.length });
});
</script>`;

/** A page whose load is held back while the attacker posts, so its runtime hears them first. */
const SLOW = new Set(["victim"]);
BODIES.victim = BODIES.basic;

let runtime = "";
let hostScript = "";
let server: ReturnType<typeof Bun.serve> | undefined;
let origin = "";
let browser: Browser | undefined;

function content(name: string): string {
  const safeRuntime = runtime.replaceAll("</script", "<\\/script");
  // In the order the compiler writes a page (server compile, html.ts): the kit's CSS, the runtime,
  // then the page's own head.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${TOKENS}</style><script>${safeRuntime}</script><style>body{margin:0;background:var(--background);color:var(--foreground)}</style>${HEADS[name] ?? ""}</head><body>${BODIES[name] ?? ""}`;
}

async function ready() {
  runtime = await bundle(
    join(APP, "src", "lib", "artifacts", "bridge", "page-runtime.ts"),
    "iife",
  );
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
      const page = url.pathname.match(/^\/content\/([a-z]+)(?:\.html)?$/)?.[1];
      if (page) {
        const headers = {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": CONTENT_POLICY,
          "cache-control": "no-store",
        };
        const html = content(page in BODIES ? page : "plain");
        if (!SLOW.has(page))
          return new Response(`${html}</body></html>`, { headers });
        // The runtime and the page arrive at once; the document ends, and loads, later.
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(encoder.encode(html));
            await Bun.sleep(400);
            controller.enqueue(encoder.encode("</body></html>"));
            controller.close();
          },
        });
        return new Response(stream, { headers });
      }
      const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><style>${TOKENS}</style></head><body><script type="module" src="/host.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ headless: true });
}

if (asked) await ready();

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

type Event = {
  frame: string;
  type: string;
  height?: number;
  kind?: string;
  message?: string;
  stack?: string;
  url?: string;
};

async function openHost(theme: "light" | "dark" = "light"): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage();
  // The host page's own errors only: the artifact pages throw on purpose.
  page.on("pageerror", (error) => {
    if (!/reading 'map'|Too far/.test(error.message)) console.error(error);
  });
  await page.goto(`${origin}/?theme=${theme}`);
  await page.waitForFunction(() => "__mount" in window);
  return page;
}

async function events(page: Page, frame?: string): Promise<Event[]> {
  const all = (await page.evaluate(
    () => (window as unknown as { __events: Event[] }).__events,
  )) as Event[];
  return frame ? all.filter((event) => event.frame === frame) : all;
}

async function waitForEvent(
  page: Page,
  match: (event: Event) => boolean,
  what: string,
): Promise<Event> {
  for (let tries = 0; tries < 100; tries++) {
    const found = (await events(page)).find(match);
    if (found) return found;
    await Bun.sleep(50);
  }
  throw new Error(`never saw ${what}: ${JSON.stringify(await events(page))}`);
}

async function mount(
  page: Page,
  name: string,
  content: string,
): Promise<Frame> {
  await page.evaluate(
    ([frameName, src]) =>
      (
        window as unknown as { __mount: (n: string, s: string) => void }
      ).__mount(frameName, src),
    [name, `/content/${content}`] as const,
  );
  await waitForEvent(
    page,
    (event) => event.frame === name && event.type === "ready",
    `${name} ready`,
  );
  const frame = page.frame({ name });
  if (!frame) throw new Error(`no frame ${name}`);
  return frame;
}

/** What `window.openbot.call` came to in the frame: the value, or the error's code. */
async function call(
  frame: Frame,
  capability: string,
  method: string,
  args: unknown,
): Promise<unknown> {
  return frame.evaluate(
    async ([c, m, a]) => {
      try {
        return {
          ok: true,
          value: await (
            window as unknown as {
              openbot: {
                call(c: string, m: string, a: unknown): Promise<unknown>;
              };
            }
          ).openbot.call(c as string, m as string, a),
        };
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code,
          message: (error as Error).message,
        };
      }
    },
    [capability, method, args] as const,
  );
}

describe.skipIf(!asked)("the artifact bridge in Chromium", () => {
  test("the frame is sandboxed with an opaque origin under the real policy, and connects", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      expect(await frame.evaluate(() => window.origin)).toBe("null");
      expect(
        await frame.evaluate(
          () =>
            (window as unknown as { openbot: { protocol: number } }).openbot
              .protocol,
        ),
      ).toBe(1);
      // What the page asked before the host connected went once it did.
      expect(
        await frame.evaluate(
          () => (window as unknown as { early: Promise<unknown> }).early,
        ),
      ).toEqual({ heard: "early", artifactId: "artifact-1", version: 2 });
      expect(
        (await events(page, "art")).filter((event) => event.type === "ready"),
      ).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the page says how tall it is, and again when that changes", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      const first = await waitForEvent(
        page,
        (event) => event.type === "resize" && (event.height ?? 0) >= 300,
        "the first height",
      );
      expect(first.height).toBeLessThan(400);
      await frame.evaluate(() => {
        const box = document.getElementById("box");
        if (box) box.style.height = "700px";
      });
      const grown = await waitForEvent(
        page,
        (event) => event.type === "resize" && (event.height ?? 0) >= 700,
        "the new height",
      );
      expect(grown.height).toBeLessThan(800);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an error the page throws, and a promise it leaves rejected, reach the host with their stacks", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      await frame.evaluate(() => {
        setTimeout(() => {
          throw new TypeError(
            "Cannot read properties of undefined (reading 'map')",
          );
        });
        void Promise.reject(new RangeError("Too far"));
      });
      const thrown = await waitForEvent(
        page,
        (event) =>
          event.type === "error" && /reading 'map'/.test(event.message ?? ""),
        "the thrown error",
      );
      expect(thrown.kind).toBe("page");
      expect(thrown.message).toBe(
        "TypeError: Cannot read properties of undefined (reading 'map')",
      );
      expect(thrown.stack).toContain("TypeError");
      const rejected = await waitForEvent(
        page,
        (event) =>
          event.type === "error" && /Too far/.test(event.message ?? ""),
        "the rejection",
      );
      expect(rejected.message).toBe("RangeError: Too far");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the page follows OpenBot from light to dark, with OpenBot's own token values", async () => {
    const page = await openHost("light");
    try {
      const frame = await mount(page, "art", "basic");
      const look = () =>
        frame.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          background: getComputedStyle(document.documentElement)
            .getPropertyValue("--background")
            .trim(),
          painted: getComputedStyle(document.body).backgroundColor,
        }));
      const hostBackground = () =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement)
            .getPropertyValue("--background")
            .trim(),
        );
      await frame.waitForFunction(
        () =>
          (
            window as unknown as {
              openbot: { theme: { tokens: Record<string, string> } };
            }
          ).openbot.theme.tokens.background !== undefined,
      );
      const light = await look();
      expect(light.dark).toBe(false);
      expect(light.background).toBe(await hostBackground());

      await page.evaluate(() => document.documentElement.classList.add("dark"));
      const darkValue = await hostBackground();
      expect(darkValue).not.toBe(light.background);
      await frame.waitForFunction(() =>
        document.documentElement.classList.contains("dark"),
      );
      const dark = await look();
      expect(dark.background).toBe(darkValue);
      expect(dark.painted).not.toBe(light.painted);

      await page.evaluate(() =>
        document.documentElement.classList.remove("dark"),
      );
      await frame.waitForFunction(
        () => !document.documentElement.classList.contains("dark"),
      );
      expect((await look()).background).toBe(light.background);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a page's own palette survives the theme: its --muted stays its own while OpenBot's tokens follow light and dark", async () => {
    const page = await openHost("light");
    try {
      const frame = await mount(page, "own", "palette");
      await frame.waitForFunction(
        () =>
          (
            window as unknown as {
              openbot: { theme: { tokens: Record<string, string> } };
            }
          ).openbot.theme.tokens.muted !== undefined,
      );
      const look = () =>
        frame.evaluate(() => {
          const note = document.getElementById("note") as HTMLElement;
          const root = getComputedStyle(document.documentElement);
          return {
            note: getComputedStyle(note).color,
            border: getComputedStyle(note).borderTopColor,
            muted: root.getPropertyValue("--muted").trim(),
            background: root.getPropertyValue("--background").trim(),
          };
        });
      const hostBackground = () =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement)
            .getPropertyValue("--background")
            .trim(),
        );
      const light = await look();
      expect(light.muted).toBe("#636363");
      expect(light.note).toBe("rgb(99, 99, 99)");
      expect(light.border).toBe("rgb(18, 52, 86)");
      // What the page didn't name still follows OpenBot.
      expect(light.background).toBe(await hostBackground());

      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await frame.waitForFunction(() =>
        document.documentElement.classList.contains("dark"),
      );
      const dark = await look();
      expect(dark.note).toBe("rgb(99, 99, 99)");
      expect(dark.border).toBe("rgb(18, 52, 86)");
      expect(dark.background).toBe(await hostBackground());
      expect(dark.background).not.toBe(light.background);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a link out of the page, and window.open, go to the host; a jump within the page and a link the page handles do not", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      await frame.click("#jump");
      await frame.click("#handled");
      await frame.click("#out");
      await waitForEvent(page, (event) => event.type === "openLink", "a link");
      await frame.click("#relative");
      await frame.evaluate(() => window.open("https://example.com/opened"));
      await waitForEvent(
        page,
        (event) => event.url === "https://example.com/opened",
        "window.open",
      );
      const links = (await events(page, "art"))
        .filter((event) => event.type === "openLink")
        .map((event) => event.url);
      expect(links).toEqual([
        "https://example.com/docs?x=1",
        `${origin}/content/next.html`,
        "https://example.com/opened",
      ]);
      // The page stayed where it was: no second load, so no "left itself".
      expect(
        (await events(page, "art")).filter((event) => event.type === "error"),
      ).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * FOUND IN THE SECOND END-TO-END RUN. A Bot's "ask the model" page put its question in a form and
   * handled `submit` in script. In the sandbox (no allow-forms) the browser dropped the submission
   * before that handler ran, so pressing Ask did nothing: no consent question, no answer.
   */
  test("a form the page handles in script submits: the button, Enter, requestSubmit, after the field checks", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "forms");
      const out = () => frame.locator("#out").innerText();
      // A required field left empty: the browser's own check stops it, as a submission would be.
      await frame.click("#go");
      expect(await out()).toBe("");
      await frame.fill("#question", "why");
      await frame.click("#go");
      await frame.fill("#question", "how");
      await frame.press("#question", "Enter");
      await frame.fill("#term", "plans");
      await frame.press("#term", "Enter");
      await frame.evaluate(() =>
        (document.getElementById("ask") as HTMLFormElement).requestSubmit(),
      );
      expect(await out()).toBe(
        "ask:why:go;ask:how:go;find:plans;ask:how:none;",
      );
      // Nothing was sent anywhere: the page is still the same page.
      expect(
        (await events(page, "art")).filter((event) => event.type === "error"),
      ).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a capability the host offers answers; one it doesn't, bad arguments and a failure say why", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      expect(await call(frame, "echo", "say", { text: "hello" })).toEqual({
        ok: true,
        value: { heard: "hello", artifactId: "artifact-1", version: 2 },
      });
      expect(await call(frame, "files", "read", null)).toMatchObject({
        ok: false,
        code: "unavailable",
      });
      expect(await call(frame, "echo", "constructor", null)).toMatchObject({
        ok: false,
        code: "unavailable",
      });
      expect(await call(frame, "echo", "say", { text: 7 })).toMatchObject({
        ok: false,
        code: "invalid",
      });
      expect(await call(frame, "echo", "boom", null)).toEqual({
        ok: false,
        code: "failed",
        message: "It broke.",
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("nothing another frame or the top page posts, ports and all, reaches the bridge or the page", async () => {
    const page = await openHost();
    try {
      // The attacker is on the page first, posting all the while the victim loads.
      await page.evaluate(() =>
        (
          window as unknown as { __plain: (n: string, s: string) => void }
        ).__plain("attacker", "/content/attacker"),
      );
      let attacker = page.frame({ name: "attacker" });
      for (let tries = 0; !attacker && tries < 100; tries++) {
        await Bun.sleep(20);
        attacker = page.frame({ name: "attacker" });
      }
      if (!attacker) throw new Error("no attacker frame");
      await attacker.waitForFunction(() => "attack" in window);
      const victim = await mount(page, "victim", "victim");
      // The top page itself, with a port of its own.
      await page.evaluate(() => {
        const channel = new MessageChannel();
        window.postMessage(
          { v: 1, type: "error", message: "from the top" },
          "*",
          [channel.port2],
        );
        window.postMessage(
          { v: 1, type: "openLink", url: "https://attacker.example/top" },
          "*",
        );
      });
      await attacker.evaluate(() =>
        (window as unknown as { attack(): void }).attack(),
      );
      await Bun.sleep(300);

      // The victim's bridge is OpenBot's: it connected once, its calls are answered by the host.
      expect(await call(victim, "echo", "say", { text: "real" })).toEqual({
        ok: true,
        value: { heard: "real", artifactId: "artifact-1", version: 2 },
      });
      const seen = await events(page);
      expect(seen.filter((event) => event.type === "ready")).toEqual([
        { frame: "victim", type: "ready" },
      ]);
      expect(seen.filter((event) => event.type === "error")).toEqual([]);
      expect(seen.filter((event) => event.type === "openLink")).toEqual([]);
      expect(seen.some((event) => event.height === 99999)).toBe(false);
      // Not a word came back on any port the attacker handed out: nobody took one.
      expect(
        await attacker.evaluate(
          () => (window as unknown as { got: unknown[] }).got,
        ),
      ).toEqual([]);
      // The theme the attacker posted to the victim's window did nothing.
      expect(
        await victim.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          background: getComputedStyle(document.documentElement)
            .getPropertyValue("--background")
            .trim(),
        })),
      ).toEqual({
        dark: false,
        background: await page.evaluate(() =>
          getComputedStyle(document.documentElement)
            .getPropertyValue("--background")
            .trim(),
        ),
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a page that navigates itself is cut off for good, and the calls it had running end", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      await frame.evaluate(() => {
        void (
          window as unknown as {
            openbot: {
              call(c: string, m: string, a: unknown): Promise<unknown>;
            };
          }
        ).openbot
          .call("echo", "hold", null)
          .catch(() => undefined);
      });
      await frame.evaluate(() => {
        location.href = "/content/listener";
      });
      const left = await waitForEvent(
        page,
        (event) => event.type === "error" && event.kind === "navigated",
        "the page leaving",
      );
      expect(left.message).toBe(
        "The artifact's page left itself, so OpenBot stopped it.",
      );
      expect(
        await page.evaluate(
          () => (window as unknown as { __aborted: number }).__aborted,
        ),
      ).toBe(1);
      // The page it went to has a runtime of its own, and nobody to connect it. Its call can only
      // be answered over a port a `connect` brings, and the host's load handler, which posts one,
      // has run (it said the page left). A marker the host page posts the frame after it is heard
      // after anything the host posted before it, so the page's own record of what reached it is
      // complete once the marker is in: no timer stands in for "long enough".
      const after = page.frame({ name: "art" });
      if (!after) throw new Error("no frame");
      await after.evaluate(() => {
        const page = window as unknown as {
          openbot: {
            call(c: string, m: string, a: unknown): Promise<unknown>;
          };
          answered: boolean;
        };
        page.answered = false;
        void page.openbot.call("echo", "say", { text: "anyone?" }).then(
          () => {
            page.answered = true;
          },
          () => {
            page.answered = true;
          },
        );
      });
      await page.evaluate(() =>
        document
          .querySelector<HTMLIFrameElement>('iframe[name="art"]')
          ?.contentWindow?.postMessage({ marker: true }, "*"),
      );
      const reached = await after.evaluate(async () => {
        const page = window as unknown as {
          heard: { type: string; ports: number }[];
          answered: boolean;
        };
        const marked = () => page.heard.some((one) => one.type === "marker");
        if (!marked())
          await new Promise<void>((resolve) =>
            window.addEventListener("message", () => {
              if (marked()) resolve();
            }),
          );
        return {
          heard: page.heard.filter((one) => one.type !== "marker"),
          answered: page.answered,
        };
      });
      expect(reached).toEqual({ heard: [], answered: false });
      expect(
        (await events(page, "art")).filter((event) => event.type === "ready"),
      ).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a destroyed bridge ends the calls it had running and answers nothing more", async () => {
    const page = await openHost();
    try {
      const frame = await mount(page, "art", "basic");
      await frame.evaluate(() => {
        const page = window as unknown as {
          openbot: {
            call(c: string, m: string, a: unknown): Promise<unknown>;
          };
          answered: boolean;
        };
        page.answered = false;
        void page.openbot.call("echo", "hold", null).then(
          () => {
            page.answered = true;
          },
          () => {
            page.answered = true;
          },
        );
      });
      await Bun.sleep(100);
      // What the host posts to its page from here, as it posts it: the only way an answer reaches
      // the page is a `result` on the bridge's port.
      const posted = await page.evaluate(async () => {
        const host = window as unknown as {
          __destroy: (n: string) => void;
          __aborted: number;
        };
        const sent: unknown[] = [];
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (
          this: MessagePort,
          ...args: Parameters<MessagePort["postMessage"]>
        ) {
          sent.push(args[0]);
          return post.apply(this, args);
        } as MessagePort["postMessage"];
        try {
          host.__destroy("art");
          // The abort and everything it set off in the host has run: a plain turn of the loop.
          await new Promise((resolve) => setTimeout(resolve, 0));
        } finally {
          MessagePort.prototype.postMessage = post;
        }
        return { aborted: host.__aborted, sent };
      });
      expect(posted).toEqual({ aborted: 1, sent: [] });
      expect(
        await frame.evaluate(
          () => (window as unknown as { answered: boolean }).answered,
        ),
      ).toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);
});
