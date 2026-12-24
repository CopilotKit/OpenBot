import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import type { Browser } from "playwright-core";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * AN OPEN ARTIFACT'S SOCKET STOPS ASKING AN ADDRESS THAT ISN'T THERE.
 *
 * The viewer holds the artifact's `artifactEvents` socket (`useArtifactEvents`) and opens it again
 * when it drops. On OpenBot Desktop the server once had no such socket: every handshake was answered
 * 404, and the viewer asked again, every 30 seconds at most, for as long as the artifact was open. A
 * browser never tells a page why a handshake failed, so after one fails the viewer asks the address
 * once as a plain request, and stops on a 404 (or 401, 403). A socket that is there but drops is
 * still opened again.
 *
 * In a real Chromium, with the real hook, against a real server on 127.0.0.1:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-events-socket.test.ts
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const EVENTS = /\/api\/v2\/organizations\/[^/]+\/artifacts\/[^/]+\/events$/;

type Behaviour = "not-here" | "drops";
type Counts = { handshakes: number; plainRequests: number };

let script: string;
let browser: Browser;

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "artifact-events-socket.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** A server whose artifact socket behaves as said, counting what the page asked of it. */
function serve(behaviour: Behaviour): {
  server: Server<Record<string, never>>;
  counts: Counts;
} {
  const counts: Counts = { handshakes: 0, plainRequests: 0 };
  const server = Bun.serve<Record<string, never>>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const path = new URL(request.url).pathname;
      if (EVENTS.test(path)) {
        if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
          counts.handshakes += 1;
          if (behaviour === "drops" && bun.upgrade(request, { data: {} }))
            return undefined as unknown as Response;
        } else counts.plainRequests += 1;
        return Response.json(
          { status: 404, code: "NOT_FOUND", detail: "Not found." },
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      if (path === "/fixture.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      if (path.startsWith("/api/")) return new Response(null, { status: 404 });
      return new Response(
        '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    },
    websocket: {
      // A socket that is there, and drops at once.
      open(ws: ServerWebSocket<Record<string, never>>) {
        ws.close(1011, "restarting");
      },
      message() {},
    },
  });
  return { server, counts };
}

async function watchFor(behaviour: Behaviour, ms: number): Promise<Counts> {
  const { server, counts } = serve(behaviour);
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  try {
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.getByText("watching").waitFor();
    // The first retry is a second after the first failure, the next two after that.
    await page.waitForTimeout(ms);
    return { ...counts };
  } finally {
    await page.close();
    server.stop(true);
  }
}

describe.skipIf(!asked)("an open artifact's socket", () => {
  test("asks an address that answers 404 once, asks why once, and stops", async () => {
    const counts = await watchFor("not-here", 4500);
    expect(counts).toEqual({ handshakes: 1, plainRequests: 1 });
  }, 30_000);

  test("is opened again when a socket that is there drops", async () => {
    const counts = await watchFor("drops", 4500);
    expect(counts.handshakes).toBeGreaterThanOrEqual(3);
    // It opened each time, so there was never a failure to ask about.
    expect(counts.plainRequests).toBe(0);
  }, 30_000);
});
