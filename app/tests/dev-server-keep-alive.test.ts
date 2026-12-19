// The dev server never closes a connection a client is about to send its next request on.
//
// Node's http.Agent with keepAlive, which Playwright's request context and most Node clients use,
// keeps an idle connection for as long as the server does: it reads no timeout of its own from the
// server's `Keep-Alive: timeout=5` unless it was given one. Vite's server, under bun, closes a
// connection 6 s after its last answer (keepAliveTimeout 5 s, plus bun's 1 s buffer). A request the
// client sends on that connection just as the server closes it dies with `socket hang up` or
// `read ECONNRESET`, and never reaches the server. End-to-end journeys driving the API through the
// dev server failed that way whenever two requests were about 6 s apart (30 Nov 2026).
//
// The real dev server, started the way `bun run dev` starts it, in front of a stand-in for OpenBot's
// server, and a client on a bare TCP connection, so what is read is what the dev server put on the
// wire and when it closed, not what a client library retried.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { reservePort } from "../../tests/support/reserved-port";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";

/** Past the 6 s after which the dev server closed an idle connection, with room for its timer. */
const PAST_THE_OLD_CLOSE_MS = 9_000;

let server: ReturnType<typeof Bun.serve>;
let vite: ReturnType<typeof Bun.spawn>;
let appPort: number;

beforeAll(async () => {
  const serverPort = await reservePort();
  appPort = await reservePort();
  server = Bun.serve({
    port: serverPort,
    hostname: "127.0.0.1",
    fetch(request) {
      return Response.json({ path: new URL(request.url).pathname });
    },
  });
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

/** One keep-alive connection to the dev server, as a client's agent holds one. */
function keptConnection() {
  let received = "";
  let closed = false;
  const socket: Socket = connect(appPort, "127.0.0.1");
  // Destroyed when the test ends, however it ends: a wait that never ends never reaches the test's own `destroy()`.
  atTestEnd(() => socket.destroy());
  socket.on("data", (chunk: Buffer) => {
    received += chunk.toString();
  });
  socket.on("close", () => {
    closed = true;
  });
  socket.on("error", () => {});
  const ready = new Promise<void>((resolve) => socket.once("connect", resolve));
  /** Write a request and wait for its whole answer, or for the dev server to close the connection. */
  const ask = async (path: string) => {
    const before = received.length;
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${appPort}\r\nConnection: keep-alive\r\n\r\n`,
    );
    await waitUntil(
      () => {
        if (closed) return true;
        const answer = received.slice(before);
        const head = answer.indexOf("\r\n\r\n");
        const length = /content-length: (\d+)/i.exec(answer)?.[1];
        return (
          head !== -1 && !!length && answer.length >= head + 4 + Number(length)
        );
      },
      () =>
        `the whole answer to ${path}, or the connection closed (so far: ${JSON.stringify(received.slice(before))})`,
      { every: 25 },
    );
    return received.slice(before);
  };
  return { socket, ready, ask, closed: () => closed };
}

test(
  "an idle connection to the dev server is still open for the client's next /api request",
  async () => {
    const connection = keptConnection();
    await connection.ready;
    const first = await connection.ask("/api/me");
    expect(first).toStartWith("HTTP/1.1 200");
    expect(first).toEndWith('{"path":"/api/me"}');

    await Bun.sleep(PAST_THE_OLD_CLOSE_MS);
    // Still open: the client closes an idle connection, so it never sends on one the server closed.
    expect(connection.closed()).toBe(false);
    const second = await connection.ask("/api/v2/organizations/default/goals");
    connection.socket.destroy();
    expect(second).toStartWith("HTTP/1.1 200");
    expect(second).toEndWith('{"path":"/api/v2/organizations/default/goals"}');
  },
  PAST_THE_OLD_CLOSE_MS + 25_000,
);
