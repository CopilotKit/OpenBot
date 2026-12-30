/**
 * The engine asked to stop finishes the runs it is in the middle of (src/shutdown.ts).
 *
 * FOUND ON STAGING, 2026-12-05 (parity round 3, PX-30): a deploy rolled the engine's pods while a
 * Bot was part way through a task. The engine exited the moment it was signalled, the run it was
 * streaming was cut, and the person read "OpenBot's LangGraph engine isn't answering".
 *
 * Driven as a rolling restart drives it: a run is under way (its model is still answering) when the
 * engine is told to leave. The run streams to its end, `/health` says the engine is leaving, a run
 * that arrives while the endpoints catch up is still answered, and only then does the engine stop
 * taking connections and exit. A run still going at the bound is cut and the engine exits on time,
 * inside the grace period the kubelet gives it.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { createEngine } from "../src/server.ts";
import { leaver, leavingState } from "../src/shutdown.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, events, quietLog, TOKEN } from "./helpers.ts";

const ANSWER = "Ten companies qualified and nine were excluded.";

/**
 * The fake provider, behind a door that holds each request until `open()`: a model still answering
 * when the engine is told to stop.
 */
async function slowModel() {
  const fake = await fakeProvider(always({ text: ANSWER }));
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let arrived: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const door = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    arrived();
    await opened;
    const target = new URL(incoming.url ?? "/", fake.base);
    const upstream = httpRequest(
      target,
      { method: incoming.method, headers: incoming.headers },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(outgoing);
      },
    );
    // A test that ended with a request still held lets it go to a provider already closed.
    upstream.on("error", () => outgoing.destroy());
    upstream.end(Buffer.concat(chunks));
  });
  await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));
  const { port } = door.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    open,
    asked,
    close: async () => {
      door.closeAllConnections();
      await new Promise<void>((resolve) => door.close(() => resolve()));
      await fake.close();
    },
  };
}

async function engineOn(model: string) {
  const leaving = leavingState();
  const server = createEngine({
    leaving,
    env: {
      MANAGED_AGENT_TOKEN: TOKEN,
      BOT_PROVIDER: "openai",
      BOT_MODEL: "gpt-5.2",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: `${model}/v1`,
    },
    log: quietLog,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, leaving, base: `http://127.0.0.1:${port}` };
}

function startRun(base: string) {
  return fetch(`${base}/`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-openbot-agent-token": TOKEN,
    },
    body: JSON.stringify(conversation()),
  }).then(async (response) => ({
    status: response.status,
    events: events(await response.text()),
  }));
}

const words = (list: { type: string; delta?: unknown }[]) =>
  list
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");

test("Told to stop part way through a run, the engine finishes the run, then leaves", async () => {
  const model = await slowModel();
  const { server, leaving, base } = await engineOn(model.base);
  const exits: number[] = [];
  let exited: () => void = () => {};
  const gone = new Promise<void>((resolve) => {
    exited = resolve;
  });
  const leave = leaver(
    server,
    leaving,
    { keepServingMs: 300, drainMs: 10_000 },
    {
      exit: (code) => {
        exits.push(code);
        exited();
      },
      log: () => {},
    },
  );
  try {
    const running = startRun(base);
    await model.asked;
    assert.equal(leaving.runs, 1, "the run is under way");

    leave();

    // Still serving while the endpoints catch up: health says it is leaving, and nothing exits.
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 503);
    assert.equal(health.headers.get("connection"), "close");
    assert.deepEqual(exits, []);

    // Past keep-serving, it takes no new connection, and the run under way is still waited for.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await assert.rejects(fetch(`${base}/health`), "no new connections");
    assert.deepEqual(exits, [], "it waits for the run");

    model.open();
    const result = await running;
    await gone;

    assert.equal(result.status, 200);
    assert.equal(result.events.at(-1)?.type, "RUN_FINISHED");
    assert.equal(
      result.events.filter((event) => event.type === "RUN_ERROR").length,
      0,
    );
    assert.equal(words(result.events), ANSWER, "the whole answer");
    assert.deepEqual(exits, [0]);
    assert.equal(leaving.runs, 0);
  } finally {
    model.open();
    server.closeAllConnections();
    server.close();
    await model.close();
  }
});

/*
 * A RUN STILL BEING SENT WHEN THE ENGINE IS TOLD TO STOP IS READ WHOLE AND ANSWERED. Counted only
 * once its body was read, a run still uploading was invisible to the drain, which found nothing under
 * way and closed every connection: the upload reset with nothing answered, which a server reads as an
 * engine that died on the run, and doesn't send again (a big run, past 4 MiB). A rolling deploy must
 * never look like that.
 */
test("Told to stop while a run is still being sent, the engine reads it whole, answers it, then leaves", async () => {
  const model = await slowModel();
  model.open();
  const { server, leaving, base } = await engineOn(model.base);
  const exits: number[] = [];
  let exited: () => void = () => {};
  const gone = new Promise<void>((resolve) => {
    exited = resolve;
  });
  const leave = leaver(
    server,
    leaving,
    { keepServingMs: 0, drainMs: 10_000 },
    {
      exit: (code) => {
        exits.push(code);
        exited();
      },
      log: () => {},
    },
  );
  try {
    const body = Buffer.from(JSON.stringify(conversation()));
    const half = Math.floor(body.length / 2);
    const arrived = new Promise<void>((resolve) =>
      server.once("request", () => resolve()),
    );
    const answered = new Promise<{ status: number; text: string }>(
      (resolve, reject) => {
        const sending = httpRequest(
          `${base}/`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "content-length": String(body.length),
              accept: "text/event-stream",
              "x-openbot-agent-token": TOKEN,
            },
          },
          (answer) => {
            let text = "";
            answer.on("data", (chunk) => {
              text += String(chunk);
            });
            answer.on("end", () =>
              resolve({ status: answer.statusCode ?? 0, text }),
            );
            answer.on("error", reject);
          },
        );
        sending.on("error", reject);
        sending.write(body.subarray(0, half));
        // The rest only once the engine has been told to stop.
        void arrived.then(() => {
          try {
            assert.equal(leaving.runs, 1, "a run still uploading is counted");
          } catch (error) {
            sending.destroy();
            reject(error);
            return;
          }
          leave();
          sending.end(body.subarray(half));
        });
      },
    );
    const result = await answered;
    await gone;
    assert.equal(result.status, 200);
    const said = events(result.text);
    assert.equal(said.at(-1)?.type, "RUN_FINISHED");
    assert.equal(words(said), ANSWER);
    assert.deepEqual(exits, [0]);
    assert.equal(leaving.runs, 0);
  } finally {
    server.closeAllConnections();
    server.close();
    await model.close();
  }
});

/** A run as it goes over a connection opened by hand, so a test orders each part of it. */
function runBytes(): Buffer {
  const body = JSON.stringify(conversation());
  return Buffer.from(
    `POST / HTTP/1.1\r\nhost: engine\r\ncontent-type: application/json\r\naccept: text/event-stream\r\nx-openbot-agent-token: ${TOKEN}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

/** Everything `socket` is sent until it closes, or the error that ended it. */
function answered(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    socket.on("data", (chunk) => {
      text += String(chunk);
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(text));
  });
}

test("A connection that never sends anything holds the engine no longer than the drain's bound", async () => {
  const model = await slowModel();
  const { server, leaving, base } = await engineOn(model.base);
  const gone = new Promise<number>((resolve) => {
    const leave = leaver(
      server,
      leaving,
      { keepServingMs: 0, drainMs: 300 },
      { exit: resolve, log: () => {} },
    );
    server.once("connection", leave);
  });
  const socket = connect(Number(new URL(base).port), "127.0.0.1");
  socket.on("error", () => {});
  try {
    assert.equal(await gone, 0);
  } finally {
    socket.destroy();
    server.closeAllConnections();
    server.close();
    await model.close();
  }
});

/*
 * A RUN WHOSE CONNECTION WAS MADE BEFORE THE ENGINE STOPPED LISTENING IS ANSWERED. A connection that
 * had sent nothing yet was no run, so the engine left with it open: the run met a reset with nothing
 * answered, which reads to its caller as an engine that died on it.
 */
test("Told to stop with a connection open that has sent nothing yet, the engine waits for its run, answers it, then leaves", async () => {
  const model = await slowModel();
  model.open();
  const { server, leaving, base } = await engineOn(model.base);
  let exited: (code: number) => void = () => {};
  const gone = new Promise<number>((resolve) => {
    exited = resolve;
  });
  const leave = leaver(
    server,
    leaving,
    { keepServingMs: 0, drainMs: 10_000 },
    { exit: exited, log: () => {} },
  );
  const accepted = new Promise<void>((resolve) =>
    server.once("connection", () => resolve()),
  );
  const socket = connect(Number(new URL(base).port), "127.0.0.1");
  const answer = answered(socket);
  try {
    await accepted;
    leave();
    // Told to stop, it is still there for that connection, and says it is leaving.
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 503);
    await health.text();
    socket.write(runBytes());
    const text = await answer;
    assert.match(text, /^HTTP\/1\.1 200 /);
    assert.match(text, /RUN_FINISHED/);
    assert.equal(await gone, 0);
  } finally {
    socket.destroy();
    server.closeAllConnections();
    server.close();
    await model.close();
  }
});

/** The engine in a process of its own, on a port the system gives it, its model at `model`. */
function engineProcess(model: string, env: Record<string, string>) {
  return spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "src/main.ts"],
    {
      cwd: join(import.meta.dirname, ".."),
      env: {
        ...process.env,
        PORT: "0",
        MANAGED_AGENT_TOKEN: TOKEN,
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-5.2",
        OPENAI_API_KEY: "sk-test",
        OPENAI_BASE_URL: `${model}/v1`,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

/*
 * Busy as its time to keep serving runs out, the engine has a whole run waiting that it has not
 * accepted. Frozen (SIGSTOP), its process is as busy as one can be: the system takes the connection
 * and the run for it, and its timer is due before it looks at either.
 */
test("A run that arrived while the engine was too busy to accept it, as its time to keep serving ran out, is answered", {
  skip: process.platform === "win32",
}, async () => {
  const model = await slowModel();
  model.open();
  const keepServingMs = 300;
  const engine = engineProcess(model.base, {
    SHUTDOWN_KEEP_SERVING_SECONDS: String(keepServingMs / 1_000),
    SHUTDOWN_DRAIN_SECONDS: "20",
  });
  const exited = new Promise<number | null>((resolve) =>
    engine.on("exit", (code) => resolve(code)),
  );
  const listening = announcedPort(engine);
  let socket: Socket | undefined;
  try {
    const port = await listening;
    const toldToStop = new Promise<void>((resolve) => {
      engine.stdout?.on("data", (chunk: Buffer) => {
        if (String(chunk).includes('"keep-serving"')) resolve();
      });
    });
    engine.kill("SIGTERM");
    await toldToStop;
    engine.kill("SIGSTOP");
    socket = connect(port, "127.0.0.1");
    const answer = answered(socket);
    await new Promise<void>((resolve) => socket?.once("connect", resolve));
    await new Promise<void>((resolve) =>
      socket?.write(runBytes(), () => resolve()),
    );
    // Its time to keep serving passes while it is frozen: the timer is due the moment it goes on.
    await new Promise((resolve) => setTimeout(resolve, keepServingMs));
    engine.kill("SIGCONT");
    const text = await answer;
    assert.match(text, /^HTTP\/1\.1 200 /);
    assert.match(text, /RUN_FINISHED/);
    assert.equal(await exited, 0);
  } finally {
    socket?.destroy();
    engine.kill("SIGKILL");
    await model.close();
  }
});

/**
 * The port the engine says it holds once it listens. It is started on PORT=0 and binds a port the
 * system gives it: a port picked before it starts is free only until something else takes it, and on
 * a busy runner something does ("EADDRINUSE"). Rejects if it exits before saying.
 */
function announcedPort(engine: ReturnType<typeof spawn>): Promise<number> {
  return new Promise((resolve, reject) => {
    let said = "";
    engine.stdout?.on("data", (chunk: Buffer) => {
      said += chunk.toString();
      const port = /engine listening on port (\d+)/.exec(said)?.[1];
      if (port) resolve(Number(port));
    });
    engine.on("exit", (code) =>
      reject(
        new Error(`the engine exited (${code}) before it listened:\n${said}`),
      ),
    );
  });
}

test("The engine's own process, sent SIGTERM part way through a run, finishes the run and exits 0", async () => {
  const model = await slowModel();
  const engine = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "src/main.ts"],
    {
      cwd: join(import.meta.dirname, ".."),
      env: {
        ...process.env,
        PORT: "0",
        MANAGED_AGENT_TOKEN: TOKEN,
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-5.2",
        OPENAI_API_KEY: "sk-test",
        OPENAI_BASE_URL: `${model.base}/v1`,
        SHUTDOWN_KEEP_SERVING_SECONDS: "0",
        SHUTDOWN_DRAIN_SECONDS: "20",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = new Promise<number | null>((resolve) =>
    engine.on("exit", (code) => resolve(code)),
  );
  const listening = announcedPort(engine);
  try {
    const base = `http://127.0.0.1:${await listening}`;
    assert.ok((await fetch(`${base}/health`)).ok);
    const running = startRun(base).catch((error: unknown) => error);
    await model.asked;
    engine.kill("SIGTERM");
    // The model answers after the signal, as a rolling restart finds it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    model.open();
    const result = await running;
    assert.ok(!(result instanceof Error), `the run was cut: ${String(result)}`);
    const { events: got } = result as { events: { type: string }[] };
    assert.equal(got.at(-1)?.type, "RUN_FINISHED");
    assert.equal(words(got), ANSWER);
    assert.equal(await exited, 0);
  } finally {
    model.open();
    engine.kill("SIGKILL");
    await model.close();
  }
});

test("A run still going at the drain's bound is cut, and the engine leaves on time", async () => {
  const model = await slowModel();
  const { server, leaving, base } = await engineOn(model.base);
  let exited: (at: number) => void = () => {};
  const gone = new Promise<number>((resolve) => {
    exited = resolve;
  });
  const leave = leaver(
    server,
    leaving,
    { keepServingMs: 0, drainMs: 300 },
    { exit: () => exited(Date.now()), log: () => {} },
  );
  try {
    const running = startRun(base).catch((error: unknown) => error);
    await model.asked;
    const told = Date.now();
    leave();
    const at = await gone;
    assert.ok(at - told >= 300, "waited the bound");
    assert.ok(at - told < 2_000, "and no longer");
    // The caller reads a cut stream: the server carries the run on from where it was.
    const result = await running;
    const ended =
      result instanceof Error
        ? undefined
        : (result as { events: { type: string }[] }).events.at(-1)?.type;
    assert.notEqual(ended, "RUN_FINISHED");
  } finally {
    model.open();
    server.closeAllConnections();
    server.close();
    await model.close();
  }
});

test("A second signal skips what is left of the waiting", async () => {
  const model = await slowModel();
  const { server, leaving, base } = await engineOn(model.base);
  let exited: () => void = () => {};
  const gone = new Promise<void>((resolve) => {
    exited = resolve;
  });
  const leave = leaver(
    server,
    leaving,
    { keepServingMs: 60_000, drainMs: 60_000 },
    { exit: () => exited(), log: () => {} },
  );
  try {
    const running = startRun(base).catch(() => undefined);
    await model.asked;
    leave();
    leave();
    await gone;
    await running;
  } finally {
    model.open();
    server.closeAllConnections();
    server.close();
    await model.close();
  }
});
