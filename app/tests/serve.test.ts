import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { reservePort } from "../../tests/support/reserved-port";
import {
  BunWebSocket,
  fileFor,
  isApiCall,
  isClientRoute,
  servedHeaders,
  upstreamWebSocketHeaders,
} from "../serve";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (13,035 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(70_000);

async function probeServingPorts(env: {
  APP_PORT?: string;
  SERVER_PORT?: string;
}) {
  const directory = await mkdtemp(join(tmpdir(), "openbot-serve-ports-"));
  const preload = join(directory, "probe.mjs");
  try {
    // Run the real entry and API handler, stopping both boundaries before any network access.
    // This also exercises privileged/default ports without binding or contacting those services.
    await writeFile(
      preload,
      `globalThis.fetch = async (target) => Response.json({ target });
Bun.serve = (options) => {
  Promise.resolve(options.fetch(new Request("http://localhost/api/port-check"), {}))
    .then((response) => response.json())
    .then(({ target }) => {
      console.log("PORT_PROBE:" + JSON.stringify({ port: options.port, target }));
      process.exit(0);
    }).catch((error) => { console.error(error); process.exit(1); });
};
`,
    );
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        "--no-env-file",
        "--preload",
        preload,
        "serve.ts",
      ],
      cwd: join(import.meta.dir, ".."),
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const timeout = setTimeout(() => child.kill(), 2_000);
    try {
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    } finally {
      clearTimeout(timeout);
      child.kill();
      await child.exited;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe("serving port configuration", () => {
  test.each([undefined, "", " \t "])(
    "absent or blank ports use the app and server defaults: %j",
    async (raw) => {
      const result = await probeServingPorts({
        APP_PORT: raw,
        SERVER_PORT: raw,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        'PORT_PROBE:{"port":3010,"target":"http://127.0.0.1:3001/api/port-check"}',
      );
      expect(result.stdout).toContain("OpenBot app on http://127.0.0.1:3010");
    },
  );

  test.each(["1", "65535", " 43123 "])(
    "accepts whole ports including both bounds and surrounding whitespace: %j",
    async (raw) => {
      const result = await probeServingPorts({
        APP_PORT: raw,
        SERVER_PORT: raw,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        `PORT_PROBE:${JSON.stringify({
          port: Number(raw),
          target: `http://127.0.0.1:${Number(raw)}/api/port-check`,
        })}`,
      );
    },
  );

  for (const name of ["APP_PORT", "SERVER_PORT"] as const) {
    test.each(["3010oops", "0", "-1", "65536", "1.5", "1e3"])(
      `${name} refuses invalid ports before serving: %j`,
      async (raw) => {
        const result = await probeServingPorts({ [name]: raw });
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain(
          `${name} must be a whole number from 1 to 65535`,
        );
        expect(result.stdout).not.toContain("PORT_PROBE:");
        expect(result.stdout).not.toContain("OpenBot app on");
      },
    );
  }
});

/**
 * Serving the built app, which replaced `vite preview`.
 *
 * The failure that made this necessary: `vite preview` under `bun --bun` dies on the first proxied
 * call with `TypeError: socket.destroySoon is not a function`, so the app served its page, exited,
 * and the shell's window went on saying "OpenBot is running" with nothing listening.
 */
describe("what answers a request", () => {
  test("the server answers its own prefix, and nothing near it", () => {
    expect(isApiCall("/api")).toBe(true);
    expect(isApiCall("/api/v2/organizations/default/conversations")).toBe(true);
    // Not the app's own routes, and not a path that merely starts with the same letters.
    expect(isApiCall("/apixyz")).toBe(false);
    expect(isApiCall("/channel/api")).toBe(false);
    expect(isApiCall("/")).toBe(false);
  });

  /**
   * A miss under `/assets` is a real 404. Answering index.html there hands a script tag some HTML,
   * which fails in the console rather than in the network panel and reads as a broken app.
   */
  test("a missing built file is not answered with the page", () => {
    expect(isClientRoute("/assets/index-abc123.js")).toBe(false);
    expect(isClientRoute("/favicon.ico")).toBe(false);
  });

  /** Every other miss is the app's own router: /channel/<id> has to load the page. */
  test("a client route is answered with the page", () => {
    expect(isClientRoute("/channel/channel_1ed78a89")).toBe(true);
    expect(isClientRoute("/agents")).toBe(true);
    expect(isClientRoute("/")).toBe(true);
  });
});

/**
 * The service worker that shows push notifications. A browser refuses a worker script served with a
 * type that isn't JavaScript, and one kept in a cache would hold a release's old worker in place.
 */
describe("the service worker's script", () => {
  test("is served as JavaScript, asked for again every time, from the root", () => {
    expect(fileFor("/sw.js")).toEndWith(join("/dist/sw.js"));
    expect(isClientRoute("/sw.js")).toBe(false);
    expect(new Headers(servedHeaders("/sw.js"))).toEqual(
      new Headers({
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-cache",
      }),
    );
  });

  test("every other file keeps the type its extension names", () => {
    expect(servedHeaders("/assets/index-abc.js")).toBeUndefined();
    expect(servedHeaders("/manifest.webmanifest")).toBeUndefined();
    expect(servedHeaders("/assets/sw.js")).toBeUndefined();
  });
});

describe("which file a path names", () => {
  test("the root and any directory are the page", () => {
    expect(fileFor("/")).toEndWith(join("/dist/index.html"));
    expect(fileFor("/channel/")).toEndWith(join("/dist/index.html"));
  });

  test("a built asset is itself", () => {
    expect(fileFor("/assets/index-abc.js")).toEndWith(
      join("/dist/assets/index-abc.js"),
    );
  });

  test("an encoded asset remains inside the static directory", () => {
    expect(fileFor("/assets/hello%20world.js")).toEndWith(
      join("/dist/assets/hello world.js"),
    );
    expect(fileFor("/assets/caf%C3%A9%25.js")).toEndWith(
      join("/dist/assets/café%.js"),
    );
  });

  test.each([
    "/%",
    "/%E0%A4%A",
    "/%FF",
    "/%C0%AF",
    "/%ED%A0%80",
    "/%F4%90%80%80",
    "/assets/bad%.js",
  ])("a malformed encoded path is refused: %s", (pathname) => {
    expect(fileFor(pathname)).toBeNull();
  });

  test("a decoded NUL path is refused before it reaches Bun.file", async () => {
    const proxy = await startProxy(await reservePort());
    try {
      const response = await fetch(
        `http://127.0.0.1:${proxy.port}/assets/a%00b.js`,
      );
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("not found");
    } finally {
      await proxy.stop();
    }

    expect(fileFor("/assets/a%00b.js")).toBeNull();
  });

  test("only decoded NUL is refused by the invalid-path guard", () => {
    expect(fileFor("/assets/a%1Fb.js")).toEndWith(join("/dist/assets/ab.js"));
  });

  test("a client route remains available for the router", () => {
    expect(fileFor("/channel/channel_1ed78a89")).toEndWith(
      join("/dist/channel/channel_1ed78a89"),
    );
  });

  test.each(["/../dist2/file", "/../dist-secret", "/../dist-curation/"])(
    "a prefix sibling is refused: %s",
    (pathname) => {
      expect(fileFor(pathname)).toBeNull();
    },
  );

  test.each([
    "/%2e%2e%2fdist-curation/token.txt",
    "/%2e%2e%2fdist2/file",
    "/assets/%2e%2e%2f%2e%2e%2fdist-secret",
  ])("an encoded separator cannot reach a prefix sibling: %s", (pathname) => {
    expect(fileFor(pathname)).toBeNull();
  });

  /**
   * Nothing outside the directory, whatever the request says. This server has the deployment's
   * `.env` two levels above it, so the traversal guard is not theoretical.
   */
  test("a path that climbs out is refused", () => {
    expect(fileFor("/../.env")).toBeNull();
    expect(fileFor("/../../.env")).toBeNull();
    expect(fileFor("/%2e%2e/%2e%2e/.env")).toBeNull();
    expect(fileFor("/assets/../../.env")).toBeNull();
  });
});

type HeaderSnapshot = {
  authorization: string | null;
  cookie: string | null;
  origin: string | null;
};

function snapshotHeaders(request: Request): HeaderSnapshot {
  return {
    authorization: request.headers.get("authorization"),
    cookie: request.headers.get("cookie"),
    origin: request.headers.get("origin"),
  };
}

function startAuthenticatedUpstream(port: number) {
  const webSocketHandshakes: HeaderSnapshot[] = [];
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(request, server) {
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const headers = snapshotHeaders(request);
        webSocketHandshakes.push(headers);
        if (headers.cookie !== "openbot_session=valid") {
          return new Response("Sign in first.", { status: 401 });
        }
        if (server.upgrade(request)) return undefined;
      }

      if (new URL(request.url).pathname === "/api/header-check") {
        return Response.json(snapshotHeaders(request));
      }

      return new Response("not found", { status: 404 });
    },
    websocket: {
      message(ws, message) {
        ws.send(`echo:${message}`);
      },
    },
  });

  return { server, webSocketHandshakes };
}

async function waitForProxy(port: number) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(
        `http://127.0.0.1:${port}/assets/proxy-readiness`,
      );
      if (response.status === 404) return;
    } catch {
      await Bun.sleep(25);
    }
  }
  throw new Error("proxy did not start");
}

async function startProxy(
  upstreamPort: number,
  environment: Record<string, string> = {},
) {
  const port = await reservePort();
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", "serve.ts"],
    cwd: join(import.meta.dir, ".."),
    env: {
      APP_PORT: String(port),
      SERVER_PORT: String(upstreamPort),
      ...environment,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    await waitForProxy(port);
  } catch (error) {
    child.kill();
    await child.exited;
    throw error;
  }
  return {
    port,
    async stop() {
      child.kill();
      await child.exited;
    },
  };
}

// The addresses the app sends dictation and a voice call to, each a write carrying its key.
test.each([
  ["dictation", "/api/v2/organizations/default/transcriptions"],
  [
    "voice",
    "/api/v2/organizations/default/conversations/channel-1/voice-calls",
  ],
])(
  "%s can wait for a provider past Bun's default idle timeout",
  async (_name, path) => {
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 70,
      async fetch() {
        await Bun.sleep(13_000);
        return Response.json({ text: "A slower transcription" });
      },
    });
    if (upstream.port === undefined) {
      upstream.stop(true);
      throw new Error("The test upstream did not bind a TCP port");
    }
    const proxy = await startProxy(upstream.port);
    try {
      const response = await fetch(`http://127.0.0.1:${proxy.port}${path}`, {
        method: "POST",
        headers: { "Idempotency-Key": "0123456789abcdef0123456789abcdef" },
        signal: AbortSignal.timeout(18_000),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ text: "A slower transcription" });
    } finally {
      await proxy.stop();
      upstream.stop(true);
    }
  },
  20_000,
);

/*
 * A CALL THE APP GIVES UP ON IS GIVEN UP ON THE SERVER TOO. The app gives up on a read past its
 * deadline, and on everything a page asked for when the page goes. The proxy passed that on only for
 * dictation and voice, so the server went on with the rest: a long conversation's history built to
 * the end for a read nobody was waiting for any more, while the next read asked for it again.
 */
test.each([
  ["a conversation's history", "/api/copilotkit/threads/thread-1/messages"],
  ["a Bot list", "/api/v2/organizations/default/bots"],
  ["a computer step", "/api/v2/organizations/default/people/me/computer-steps"],
])(
  "%s the browser stops waiting for is stopped at the server",
  async (_name, path) => {
    let gaveUp: (() => void) | undefined;
    const serverSawItGo = new Promise<void>((resolve) => {
      gaveUp = resolve;
    });
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        request.signal.addEventListener("abort", () => gaveUp?.(), {
          once: true,
        });
        // Building an answer that takes far longer than the caller will wait.
        await Bun.sleep(8_000);
        return Response.json({ messages: [] });
      },
    });
    if (upstream.port === undefined) {
      upstream.stop(true);
      throw new Error("The test upstream did not bind a TCP port");
    }
    const proxy = await startProxy(upstream.port);
    try {
      const asked = fetch(`http://127.0.0.1:${proxy.port}${path}`, {
        signal: AbortSignal.timeout(300),
      });
      await expect(asked).rejects.toThrow();
      const seen = await Promise.race([
        serverSawItGo.then(() => true),
        Bun.sleep(3_000).then(() => false),
      ]);
      expect(seen).toBe(true);
    } finally {
      await proxy.stop();
      upstream.stop(true);
    }
  },
  15_000,
);

async function failedHandshake(url: string, headers: HeadersInit = {}) {
  const events: string[] = [];
  const socket = new BunWebSocket(url, { headers });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("handshake stayed pending")),
        7_000,
      );
      socket.onopen = () => events.push("open");
      socket.onerror = () => events.push("error");
      socket.onclose = () => {
        events.push("close");
        clearTimeout(timeout);
        resolve();
      };
    });
    return events;
  } finally {
    socket.terminate();
  }
}

async function connectWebSocket(url: string, headers: HeadersInit) {
  return new Promise<BunWebSocket>((resolve, reject) => {
    const socket = new BunWebSocket(url, { headers });
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("websocket did not open"));
    }, 1_000);
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timeout);
        resolve(socket);
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timeout);
        reject(new Error("websocket failed before opening"));
      },
      { once: true },
    );
  });
}

async function nextSocketMessage(socket: BunWebSocket) {
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("websocket message timed out"));
    }, 1_000);
    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timeout);
        resolve(String(event.data));
      },
      { once: true },
    );
  });
}

async function waitForHandshake(
  handshakes: HeaderSnapshot[],
  count: number,
): Promise<HeaderSnapshot> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    const handshake = handshakes.at(count - 1);
    if (handshake) return handshake;
    await Bun.sleep(10);
  }
  throw new Error(`upstream saw ${handshakes.length} websocket handshakes`);
}

describe("api proxy", () => {
  test("keeps upstream websocket forwarding to session, origin and host headers", () => {
    const headers = upstreamWebSocketHeaders(
      new Headers({
        Authorization: "Bearer app-session",
        Connection: "Upgrade",
        Cookie: "openbot_session=valid",
        Host: "127.0.0.1:3010",
        Origin: "http://openbot.local",
        "Sec-WebSocket-Key": "client-generated",
        Upgrade: "websocket",
      }),
    );

    expect(Object.fromEntries(headers)).toEqual({
      authorization: "Bearer app-session",
      cookie: "openbot_session=valid",
      host: "127.0.0.1:3010",
      origin: "http://openbot.local",
    });
  });

  test("a socket reaches the server addressed as the browser addressed it, as a call does", async () => {
    // The server takes a page's socket as its own when Origin names the Host it was opened to, so a
    // bridge that swapped in its own address made the app's socket another site's.
    const seen: { socket: boolean; host: string | null }[] = [];
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, server) {
        const socket =
          request.headers.get("upgrade")?.toLowerCase() === "websocket";
        seen.push({ socket, host: request.headers.get("host") });
        if (socket && server.upgrade(request)) return undefined;
        return new Response("answered");
      },
      websocket: { message() {} },
    });
    if (upstream.port === undefined) {
      upstream.stop(true);
      throw new Error("The test upstream did not bind a TCP port");
    }
    const proxy = await startProxy(upstream.port);
    const host = `192.168.1.10:${proxy.port}`;
    try {
      const call = await fetch(`http://127.0.0.1:${proxy.port}/api/events`, {
        headers: { host, origin: `http://${host}` },
      });
      expect(await call.text()).toBe("answered");
      const socket = await connectWebSocket(
        `ws://127.0.0.1:${proxy.port}/api/events`,
        { host, origin: `http://${host}` },
      );
      socket.close();
      expect(seen).toEqual([
        { socket: false, host },
        { socket: true, host },
      ]);
    } finally {
      await proxy.stop();
      upstream.stop(true);
    }
  });

  test("forwards session headers to authenticated upstream websocket handshakes", async () => {
    const upstreamPort = await reservePort();
    const upstream = startAuthenticatedUpstream(upstreamPort);
    const proxy = await startProxy(upstreamPort);
    const proxyPort = proxy.port;

    try {
      const sessionHeaders = {
        Authorization: "Bearer app-session",
        Cookie: "openbot_session=valid",
        Origin: "http://openbot.local",
      };
      const httpResponse = await fetch(
        `http://127.0.0.1:${proxyPort}/api/header-check`,
        { headers: sessionHeaders },
      );
      expect(await httpResponse.json()).toEqual({
        authorization: "Bearer app-session",
        cookie: "openbot_session=valid",
        origin: "http://openbot.local",
      });

      const unauthorizedEvents = await failedHandshake(
        `ws://127.0.0.1:${proxyPort}/api/header-check`,
        {
          Authorization: "Bearer app-session",
          Origin: "http://openbot.local",
        },
      );
      const unauthorizedHandshake = await waitForHandshake(
        upstream.webSocketHandshakes,
        1,
      );
      expect(unauthorizedEvents).toEqual(["error", "close"]);
      expect(unauthorizedHandshake).toEqual({
        authorization: "Bearer app-session",
        cookie: null,
        origin: "http://openbot.local",
      });

      const socket = await connectWebSocket(
        `ws://127.0.0.1:${proxyPort}/api/header-check`,
        sessionHeaders,
      );
      socket.send("ping");
      expect(await nextSocketMessage(socket)).toBe("echo:ping");
      socket.close();
      expect(await waitForHandshake(upstream.webSocketHandshakes, 2)).toEqual({
        authorization: "Bearer app-session",
        cookie: "openbot_session=valid",
        origin: "http://openbot.local",
      });
    } finally {
      upstream.server.stop(true);
      await proxy.stop();
    }
  });
});

describe("upstream websocket handshake", () => {
  test("an unavailable upstream never opens the downstream", async () => {
    const proxy = await startProxy(await reservePort());
    try {
      expect(
        await failedHandshake(`ws://127.0.0.1:${proxy.port}/api/events`),
      ).toEqual(["error", "close"]);
    } finally {
      await proxy.stop();
    }
  });

  test("a stalled handshake times out and releases its upstream TCP socket", async () => {
    const sockets = new Set<Socket>();
    let requests = 0;
    const upstream = createServer((socket) => {
      sockets.add(socket);
      socket.on("data", () => requests++);
      socket.on("close", () => sockets.delete(socket));
    });
    const port = await reservePort();
    await new Promise<void>((resolve) =>
      upstream.listen(port, "127.0.0.1", resolve),
    );
    const proxy = await startProxy(port);
    try {
      const started = Date.now();
      expect(
        await failedHandshake(`ws://127.0.0.1:${proxy.port}/api/events`),
      ).toEqual(["error", "close"]);
      expect(Date.now() - started).toBeLessThan(6_500);
      expect(requests).toBe(1);
      const deadline = Date.now() + 500;
      while (sockets.size && Date.now() < deadline) await Bun.sleep(10);
      expect(sockets.size).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      await proxy.stop();
    }
  }, 9_000);

  test("a delayed upstream keeps welcome frames and the first downstream inputs in order", async () => {
    let upstreamOpenedAt = 0;
    const received: string[] = [];
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request, server) {
        await Bun.sleep(150);
        if (server.upgrade(request)) return;
        return new Response("bad upgrade", { status: 400 });
      },
      websocket: {
        open(ws) {
          upstreamOpenedAt = Date.now();
          ws.send("welcome:one");
          ws.send("welcome:two");
        },
        message(ws, message) {
          received.push(String(message));
          ws.send(`echo:${message}`);
        },
      },
    });
    const proxy = await startProxy(upstream.port!);
    const socket = new BunWebSocket(
      `ws://127.0.0.1:${proxy.port}/api/events?mode=delayed`,
    );
    try {
      const messages: string[] = [];
      let downstreamOpenedAfterUpstream = false;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("messages did not arrive")),
          2_000,
        );
        socket.onopen = () => {
          downstreamOpenedAfterUpstream = upstreamOpenedAt > 0;
          socket.send("one");
          socket.send("two");
        };
        socket.onmessage = (event) => {
          messages.push(String(event.data));
          if (messages.length === 4) {
            clearTimeout(timeout);
            resolve();
          }
        };
        socket.onerror = () => {
          clearTimeout(timeout);
          reject(new Error("healthy socket failed"));
        };
      });
      expect(downstreamOpenedAfterUpstream).toBe(true);
      expect(messages).toEqual([
        "welcome:one",
        "welcome:two",
        "echo:one",
        "echo:two",
      ]);
      expect(received).toEqual(["one", "two"]);
    } finally {
      socket.terminate();
      upstream.stop(true);
      await proxy.stop();
    }
  });
});

/** This machine's private address on its network: a connection to it arrives as another machine's would. */
const lanAddress = Object.values(networkInterfaces())
  .flat()
  .find(
    (entry) =>
      entry !== undefined &&
      !entry.internal &&
      entry.family === "IPv4" &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address),
  )?.address;

/** Whether anything accepts a connection at this address and port. A raw socket, as any client opens one. */
function accepts(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket: Socket = connect({ host, port });
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

describe.skipIf(lanAddress === undefined)("where the app listens", () => {
  /*
   * Every `/api` call this passes on reaches the server from 127.0.0.1, and a single-user server admits
   * a caller from this machine as its administrator. Listening on every interface made anybody on the
   * same network that administrator, through here.
   */
  test("on this machine's two loopbacks and not on its network address", async () => {
    const proxy = await startProxy(await reservePort());
    try {
      expect(await accepts("127.0.0.1", proxy.port)).toBe(true);
      expect(await accepts("::1", proxy.port)).toBe(true);
      expect(await accepts(lanAddress as string, proxy.port)).toBe(false);
    } finally {
      await proxy.stop();
    }
  });

  test("on every interface when the deployment names an address on its network", async () => {
    const proxy = await startProxy(await reservePort(), {
      OPENBOT_APP_URL: `http://${lanAddress}:3010`,
    });
    try {
      expect(await accepts(lanAddress as string, proxy.port)).toBe(true);
      expect(await accepts("127.0.0.1", proxy.port)).toBe(true);
    } finally {
      await proxy.stop();
    }
  });
});
