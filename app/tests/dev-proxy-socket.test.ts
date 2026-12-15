// One address in development: the gateway's socket through the dev server.
//
// The server hands a client CopilotKit Intelligence's gateway socket as a path on OpenBot's own
// address, `/api/intelligence/client`, and the page resolves a path against itself. In development
// the page is the Vite dev server's, so that socket arrives here and has to be carried on to the
// server like every other `/api` call. Answered with the app's HTML instead, every conversation in
// a dev stack waits on a socket that never opens.
//
// The real dev server, started the way `bun run dev` starts it, in front of a real WebSocket server
// standing in for OpenBot's. What is pinned is what the browser's Phoenix client depends on: the
// path and query arrive as sent, text stays text and binary stays binary, on both loopbacks.
import { afterAll, beforeAll, expect, test, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import { reservePort } from "../../tests/support/reserved-port";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (9 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const SOCKET = "/api/intelligence/client/websocket?vsn=2.0.0&join_token=jt-123";

const upgrades: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let vite: ReturnType<typeof Bun.spawn>;
let appPort: number;

beforeAll(async () => {
  const serverPort = await reservePort();
  appPort = await reservePort();
  server = Bun.serve({
    port: serverPort,
    hostname: "127.0.0.1",
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        upgrades.push(url.pathname + url.search);
        if (bun.upgrade(request, { data: undefined })) return undefined;
        return new Response("Expected a WebSocket upgrade.", { status: 400 });
      }
      return Response.json({ path: url.pathname });
    },
    websocket: {
      message(ws, message) {
        ws.send(message);
      },
    },
  });
  // As the `dev` script runs it, without the step before it that writes the app's configuration,
  // which a proxy does not read.
  vite = Bun.spawn({
    cmd: [
      process.execPath,
      "--bun",
      "node_modules/vite/bin/vite.js",
      "--port",
      String(appPort),
      "--strictPort",
    ],
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      APP_PORT: String(appPort),
      SERVER_PORT: String(serverPort),
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  await waitUntil(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${appPort}/api/ready`)).ok;
      } catch {
        return false; // Not listening yet.
      }
    },
    "the dev server to answer",
    // Vite's first start on a cold CI runner: most of the hook's 90 s.
    { every: 200, within: 80_000 },
  );
}, 90_000);

afterAll(async () => {
  vite?.kill();
  await vite?.exited;
  server?.stop(true);
});

function throughTheDevServer(
  host: string,
  frames: (string | Uint8Array<ArrayBuffer>)[],
) {
  const socket = new WebSocket(`ws://${host}:${appPort}${SOCKET}`);
  socket.binaryType = "arraybuffer";
  // No clock of its own: a socket that never answers meets the test's own limit, and is closed then.
  atTestEnd(() => socket.close());
  return new Promise<(string | Uint8Array)[]>((resolve, reject) => {
    const received: (string | Uint8Array)[] = [];
    socket.onopen = () => {
      for (const frame of frames) socket.send(frame);
    };
    socket.onmessage = (event) => {
      received.push(
        typeof event.data === "string"
          ? event.data
          : new Uint8Array(event.data as ArrayBuffer),
      );
      if (received.length < frames.length) return;
      socket.close();
      resolve(received);
    };
    socket.onerror = () => {
      reject(new Error(`The socket through ${host} failed.`));
    };
  });
}

test.each(["127.0.0.1", "[::1]"])(
  "the dev server carries the gateway's socket to the server, from %s",
  async (host) => {
    upgrades.length = 0;
    const join = '["1","1","thread:t-1","phx_join",{}]';
    const binary = new Uint8Array([0, 1, 2, 250, 251]);

    const received = await throughTheDevServer(host, [join, binary]);

    expect(upgrades).toEqual([SOCKET]);
    expect(received[0]).toBe(join);
    expect([...(received[1] as Uint8Array)]).toEqual([...binary]);
  },
  15_000,
);
