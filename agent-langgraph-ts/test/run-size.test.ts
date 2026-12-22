/**
 * A run too big for the engine is refused before it is parsed, and never kills the engine.
 *
 * FOUND ON OPENBOT CLOUD, 17 Dec 2026: a run of about 44 MB, nearly all pictures, killed the engine
 * with "JavaScript heap out of memory" inside JSON.parse. The engine took bodies up to a fixed 64 MB,
 * whatever its heap. The server then sent the same run to the other engine, which died too, and
 * every run on both was cut.
 *
 * Driven against the engine's own process, started with a small heap, as the chart starts it with a
 * share of its container: what it takes is a share of that heap (`runBudget` in src/server.ts). A
 * run over its bound is answered 413 and the engine goes on answering; runs that fit are run to
 * their end, two of the largest at once; a third while those are under way is answered 503 with
 * Retry-After, before any of it is read, so the caller sends it to another engine or later.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { HEAP_SHARE_PER_RUN, MOST_BODY_BYTES_CEILING } from "../src/server.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, events, TOKEN } from "./helpers.ts";

const ANSWER = "The pictures show three receipts.";
/** The engine's old-space bound for this test, in MiB: small, so a big run is big next to it. */
const HEAP_MIB = 160;

/** The model, behind a door that holds each request until `open()`, so runs stay under way. */
async function heldModel() {
  const fake = await fakeProvider(always({ text: ANSWER }));
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let asked = 0;
  const waiting: { count: number; reached: () => void }[] = [];
  const door = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    asked += 1;
    for (const wait of waiting.filter((each) => asked >= each.count))
      wait.reached();
    await opened;
    const upstream = httpRequest(
      new URL(incoming.url ?? "/", fake.base),
      { method: incoming.method, headers: incoming.headers },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(outgoing);
      },
    );
    upstream.on("error", () => outgoing.destroy());
    upstream.end(Buffer.concat(chunks));
  });
  await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));
  const { port } = door.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    open,
    asked: () => asked,
    /** Settles once this many requests have reached the model: no clock, the test's own limit. */
    askedAtLeast: (count: number) =>
      asked >= count
        ? Promise.resolve()
        : new Promise<void>((reached) => {
            waiting.push({ count, reached });
          }),
    close: async () => {
      door.closeAllConnections();
      await new Promise<void>((resolve) => door.close(() => resolve()));
      await fake.close();
    },
  };
}

/** The port the engine says it holds once it listens; rejects if it exits first. */
function announcedPort(engine: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let said = "";
    engine.stdout?.on("data", (chunk: Buffer) => {
      said += chunk.toString();
      const port = /engine listening on port (\d+)/.exec(said)?.[1];
      if (port) resolve(Number(port));
    });
    engine.on("exit", (code) =>
      reject(new Error(`the engine exited (${code}) before it listened`)),
    );
  });
}

/**
 * The engine's own process, with a heap of `HEAP_MIB`, its model at `model`, holding `heldMib` of
 * memory outside any run from the start (test/held-heap.ts).
 */
async function startEngine(model: string, heldMib = 0) {
  const engine = spawn(
    process.execPath,
    [
      `--max-old-space-size=${HEAP_MIB}`,
      "--disable-warning=ExperimentalWarning",
      ...(heldMib > 0 ? ["--import", "./test/held-heap.ts"] : []),
      "src/main.ts",
    ],
    {
      cwd: join(import.meta.dirname, ".."),
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        HELD_HEAP_MIB: String(heldMib),
        PORT: "0",
        MANAGED_AGENT_TOKEN: TOKEN,
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-5.2",
        OPENAI_API_KEY: "sk-test",
        OPENAI_BASE_URL: `${model}/v1`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  engine.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  let exit: number | null | undefined;
  engine.on("exit", (code, signal) => {
    exit = code ?? (signal ? -1 : null);
  });
  const base = `http://127.0.0.1:${await announcedPort(engine)}`;
  return {
    base,
    /** Undefined while it runs; its exit code (or -1 for a signal) once it died. */
    exited: () => exit,
    stderr: () => stderr,
    stop: () => engine.kill("SIGKILL"),
  };
}

/** A tiny PNG's bytes, base64, repeated to `bytes`: a picture as the server sends one. */
function picture(bytes: number): string {
  const seed =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  return seed.repeat(Math.ceil(bytes / seed.length)).slice(0, bytes);
}

/** A run whose latest message carries pictures adding up to about `bytes`. */
function runOf(bytes: number, runId: string): string {
  const count = 8;
  const each = Math.floor(bytes / count);
  const input = conversation({ runId });
  const messages = input.messages as Record<string, unknown>[];
  messages.push({
    id: `pictures-${runId}`,
    role: "user",
    content: [
      { type: "text", text: "What do these receipts say?" },
      ...Array.from({ length: count }, () => ({
        type: "image",
        source: { type: "data", value: picture(each), mimeType: "image/png" },
      })),
    ],
  });
  return JSON.stringify(input);
}

function post(base: string, body: string) {
  return fetch(`${base}/`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-openbot-agent-token": TOKEN,
    },
    body,
  });
}

async function healthy(base: string): Promise<boolean> {
  try {
    return (await fetch(`${base}/health`)).ok;
  } catch {
    return false;
  }
}

test("A run bigger than the engine's heap can hold is refused 413, and the engine goes on answering", async () => {
  const model = await heldModel();
  model.open();
  const engine = await startEngine(model.base);
  try {
    // Over the bound by far: the size that killed the engine on Cloud, against a small heap.
    const answer = await post(engine.base, runOf(48 * 1024 * 1024, "big"));
    assert.equal(answer.status, 413);
    const said = (await answer.json()) as { mostBytes?: number };
    assert.ok(
      typeof said.mostBytes === "number" &&
        said.mostBytes <= MOST_BODY_BYTES_CEILING &&
        said.mostBytes < (HEAP_MIB * 1024 * 1024) / (HEAP_SHARE_PER_RUN / 2),
      `the bound follows the heap: ${said.mostBytes}`,
    );
    assert.equal(engine.exited(), undefined, engine.stderr());
    assert.ok(await healthy(engine.base));
    // And it still runs what fits.
    const small = await post(engine.base, JSON.stringify(conversation()));
    assert.equal(small.status, 200);
    const got = events(await small.text());
    assert.equal(got.at(-1)?.type, "RUN_FINISHED");
  } finally {
    engine.stop();
    await model.close();
  }
});

test("Two of the largest runs it takes run at once to their end; a third meanwhile is told to go elsewhere, and nothing dies", async () => {
  const model = await heldModel();
  const engine = await startEngine(model.base);
  try {
    const probe = await post(engine.base, runOf(48 * 1024 * 1024, "probe"));
    const { mostBytes } = (await probe.json()) as { mostBytes: number };
    // Each just under the bound once its JSON is around it.
    const size = Math.floor(mostBytes * 0.95);
    const first = post(engine.base, runOf(size, "first"));
    const second = post(engine.base, runOf(size, "second"));
    // Both are under way, each holding its model call.
    await model.askedAtLeast(2);
    const third = await post(engine.base, runOf(size, "third"));
    assert.equal(third.status, 503);
    assert.ok(third.headers.get("retry-after"));
    model.open();
    for (const answer of [await first, await second]) {
      assert.equal(answer.status, 200);
      const got = events(await answer.text());
      assert.equal(got.at(-1)?.type, "RUN_FINISHED");
    }
    assert.equal(engine.exited(), undefined, engine.stderr());
    assert.ok(await healthy(engine.base));
    /*
     * Once they ended, it takes another at once, as large as any it takes. FOUND IN CI, 20 Dec 2026:
     * what the two left behind still read as heap in use, and a run of their size was refused 503 as
     * if the heap were full. It is garbage, not memory the engine holds (see `processHeap`).
     */
    const largest = runOf(
      mostBytes - Buffer.byteLength(runOf(0, "after")),
      "after",
    );
    assert.ok(Buffer.byteLength(largest) <= mostBytes);
    const after = await post(engine.base, largest);
    assert.equal(after.status, 200, engine.stderr());
    await after.text();
    assert.equal(engine.exited(), undefined, engine.stderr());
  } finally {
    model.open();
    engine.stop();
    await model.close();
  }
});

/*
 * FOUND ON OPENBOT CLOUD, 17 Dec 2026, 21:03 UTC: an engine already near its heap's ceiling took the
 * runs the server carried on from the other engine, which had just run out of memory, and ran out
 * of memory itself ten seconds later, cutting every run on both. Counting run bodies can't see memory
 * held outside them, so the engine also takes a run only while its heap has room for it.
 */
test("An engine whose heap is mostly held already refuses a run that fits its size bound with 503, and lives", async () => {
  const model = await heldModel();
  model.open();
  // Most of the heap held before any run: what is live, near the ceiling, as it was on Cloud.
  const engine = await startEngine(model.base, Math.round(HEAP_MIB * 0.55));
  try {
    const probe = await post(engine.base, runOf(48 * 1024 * 1024, "probe"));
    const { mostBytes } = (await probe.json()) as { mostBytes: number };
    // One run, within the size it takes, as the runs carried on to it were.
    const answer = await post(
      engine.base,
      runOf(Math.floor(mostBytes * 0.95), "carried-on"),
    );
    assert.equal(answer.status, 503);
    assert.ok(answer.headers.get("retry-after"));
    // Closed after the answer, so the next dial can reach another copy through the Service.
    assert.equal(answer.headers.get("connection"), "close");
    await answer.text();
    assert.equal(engine.exited(), undefined, engine.stderr());
    assert.ok(await healthy(engine.base));
    // And a run it has room for is still run to its end.
    const small = await post(engine.base, JSON.stringify(conversation()));
    assert.equal(small.status, 200);
    const got = events(await small.text());
    assert.equal(got.at(-1)?.type, "RUN_FINISHED");
    assert.equal(engine.exited(), undefined, engine.stderr());
  } finally {
    engine.stop();
    await model.close();
  }
});
