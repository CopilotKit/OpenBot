/**
 * The engine's HTTP surface, as agent-langgraph-agui serves it: AG-UI over SSE at `/`, `/health`
 * without a token, everything else behind `x-openbot-agent-token` = `MANAGED_AGENT_TOKEN`, compared
 * in constant time and refused when the deployment set none.
 */
import { timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";
import { engineCapabilities } from "./capabilities.ts";
import type { Env } from "./models.ts";
import { type RunOptions, runAgent } from "./run.ts";
import { type Leaving, leavingState } from "./shutdown.ts";

export const TOKEN_HEADER = "x-openbot-agent-token";

/**
 * HOW BIG A RUN THE ENGINE TAKES, FROM THE HEAP IT HAS.
 *
 * FOUND ON OPENBOT CLOUD, 17 Dec 2026: a run of about 44 MB, nearly all pictures, killed the engine
 * with "JavaScript heap out of memory" inside JSON.parse. The engine took bodies up to a fixed 64 MB
 * whatever its heap, and a run is held several times over at its peak: the body's text, the parsed
 * run, the messages LangChain builds from it, and the model call's JSON and bytes. The server then
 * sent the same run to the other engine, which died too.
 *
 * So the most one run may be is a share of the heap this process was started with
 * (`heap_size_limit`, which follows the container's limit, `NODE_OPTIONS` in the chart), and the runs
 * under way together may hold twice that. A body over the first is refused 413 before any of it is
 * read where its length is declared, or as soon as it passes the bound where it is not; one that
 * would take the runs under way past the second is refused 503 with Retry-After, before it is read,
 * so the caller sends it to another engine or later. Both answers come before any parsing, so a run
 * too big for this engine can never kill it. test/run-size.test.ts measures the share on the real
 * process.
 */
export const HEAP_SHARE_PER_RUN = 16;
/** Never more than this, however big the heap: a long thread with pictures fits well within it. */
export const MOST_BODY_BYTES_CEILING = 64 * 1024 * 1024;

export type RunBudget = {
  /** The largest body one run may have, in bytes. */
  mostBodyBytes: number;
  /** The most the bodies of the runs under way may add up to, in bytes. */
  mostInFlightBytes: number;
};

export function runBudget(
  heapLimit: number = getHeapStatistics().heap_size_limit,
): RunBudget {
  const mostBodyBytes = Math.min(
    MOST_BODY_BYTES_CEILING,
    Math.floor(heapLimit / HEAP_SHARE_PER_RUN),
  );
  return { mostBodyBytes, mostInFlightBytes: mostBodyBytes * 2 };
}

/**
 * HOW FULL THE HEAP MAY BE WHEN A RUN COMES IN, WHATEVER FILLED IT.
 *
 * FOUND ON OPENBOT CLOUD, 17 Dec 2026, 21:03 UTC: one engine ran out of memory under its runs, the
 * server carried them all on to the other engine, and that one, already near its own ceiling, ran out
 * of memory ten seconds later. Every run on both was cut. Counting the bodies of the runs under way
 * (`runBudget`) keeps runs from filling the heap; it can't see anything else holding memory (what an
 * earlier run left behind, a library's cache, a run whose peak is bigger than its body says). So a
 * run is also taken only while the heap has room for it: what is live, plus the most a run of its
 * size takes at its peak, under {@link MOST_HEAP_SHARE} of the heap. Otherwise it is refused 503 with
 * Retry-After before it is read, on a connection closed after the answer, so the server's next dial
 * goes through the Service to whichever copy has room, and the runs under way go on.
 *
 * WHAT THE LEADERS DO (searched 17 Dec 2026). Envoy's overload manager watches its heap against a
 * fixed ceiling, turns keep-alive off near it (0.92 in its example) and answers every new request 503
 * past its last threshold (0.95), so the process lives and the client goes elsewhere
 * (envoyproxy.io/docs/envoy/latest/configuration/operations/overload_manager/overload_manager).
 * Fastify's under-pressure answers 503 with Retry-After once heap used passes `maxHeapUsedBytes`
 * (github.com/fastify/under-pressure). Google's SRE book: a server refuses what it can't serve,
 * cheaply, before it runs out, rather than fall over and take everything under way with it
 * (sre.google/sre-book/handling-overload, /addressing-cascading-failures). Lower here than Envoy's
 * 0.95 because a run is not a request: it takes several times its body before it ends.
 */
export const MOST_HEAP_SHARE = 0.9;
/**
 * The most a run takes at its peak, as a multiple of its body. Measured on this engine with
 * `--max-old-space-size`, a run of pictures or of long tool results, 5 to 47 MB: 3.4 to 5.7 times its
 * body (the text, the parsed run, LangChain's messages, the model call's JSON). Rounded up.
 */
export const PEAK_PER_BODY_BYTE = 6;

/**
 * How full this process's heap is: its ceiling, how much of it is in use now, and a full collection,
 * after which what is in use is what is truly live. `collect` says whether it collected: at most once
 * in {@link COLLECT_AT_MOST_EVERY_MS}.
 */
export type HeapReading = {
  limit: () => number;
  live: () => number;
  collect: () => boolean;
};

/**
 * The most often the engine collects its heap before refusing a run: once a second, the Retry-After
 * it answers with, so a caller dialling again gets a fresh reading and a heap that really is full is
 * not collected on every run sent to it.
 */
export const COLLECT_AT_MOST_EVERY_MS = 1000;

/**
 * V8's full collection, reached as jest-leak-detector reaches it when the process was not started
 * with `--expose-gc`: exposed for the moment it is fetched, then hidden again.
 */
function fullCollection(): () => void {
  const exposed = (globalThis as { gc?: () => void }).gc;
  if (exposed) return exposed;
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  setFlagsFromString("--no-expose-gc");
  return gc;
}

/**
 * This process's heap, read as Envoy and under-pressure read theirs: the heap in use now. What was in
 * use right after the last full collection is no better: anything the engine took on since is missing
 * from it, and taking a run on that reading is how it dies.
 *
 * The heap in use counts garbage not yet collected too. FOUND IN CI, 20 Dec 2026: two of the largest
 * runs ended, and the next of the same size was refused 503 as if the heap were full. 117 MB was in
 * use, of which 38 MB was live; the rest was what the two runs left behind. It was 1 MB from the line,
 * so it went either way. So before refusing, the engine collects and reads again, as Elasticsearch's
 * real-memory circuit breaker has G1 collect and checks again before it trips
 * (github.com/elastic/elasticsearch/pull/58674). It refuses only a run the live heap has no room for.
 *
 * The ceiling is `heap_size_limit`, the one `runBudget` divides. It counts the young generation too:
 * 12 to 24 MB on Node 22, which the image runs (Dockerfile), but about 96 MB on Node 26, where a
 * 160 MB old space reads as 256 MB. Measured 17 Dec 2026; the engine's tests run on Node 22 as CI does.
 */
export function processHeap(): HeapReading {
  let gc: (() => void) | undefined;
  let collectedAt = Number.NEGATIVE_INFINITY;
  return {
    limit: () => getHeapStatistics().heap_size_limit,
    live: () => getHeapStatistics().used_heap_size,
    collect: () => {
      const now = performance.now();
      if (now - collectedAt < COLLECT_AT_MOST_EVERY_MS) return false;
      collectedAt = now;
      gc ??= fullCollection();
      gc();
      return true;
    },
  };
}

type RefusedWhy = "run_too_large" | "runs_under_way_too_large" | "heap_full";

/** A body refused before it was parsed: too big for this engine (413), or for it right now (503). */
class Refused extends Error {
  readonly status: 413 | 503;
  readonly bytes: number;
  readonly why: RefusedWhy;
  constructor(status: 413 | 503, bytes: number, why?: RefusedWhy) {
    super(status === 413 ? "too large" : "busy");
    this.status = status;
    this.bytes = bytes;
    this.why =
      why ?? (status === 413 ? "run_too_large" : "runs_under_way_too_large");
  }
}

function sameToken(offered: string, expected: string): boolean {
  const a = Buffer.from(offered, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

/**
 * The body as text, read into one buffer of its declared length where it has one, so it is held
 * once in bytes and once as text, never as chunks and a copy of them as well. `claim` is called with
 * each new size and throws to refuse it.
 */
async function readBody(
  request: IncomingMessage,
  declared: number | undefined,
  claim: (bytes: number) => void,
): Promise<string> {
  /*
   * Never `break` out of the loop: leaving an IncomingMessage's iterator early destroys its socket,
   * and the caller reads a reset. Once refused, the rest is read and dropped, then the refusal thrown.
   */
  let refused: Refused | undefined;
  let size = 0;
  if (declared !== undefined) {
    const body = Buffer.allocUnsafe(declared);
    for await (const chunk of request) {
      const bytes = chunk as Buffer;
      size += bytes.length;
      if (refused) continue;
      if (size > declared) {
        refused = new Refused(413, size);
        continue;
      }
      bytes.copy(body, size - bytes.length);
    }
    if (refused) throw refused;
    return body.toString("utf8", 0, size);
  }
  let chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (refused) continue;
    try {
      claim(size);
      chunks.push(chunk as Buffer);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refused = error;
      chunks = [];
    }
  }
  if (refused) throw refused;
  const body = Buffer.concat(chunks);
  chunks = [];
  return body.toString("utf8");
}

/** Reads what is left of a body and keeps none of it. */
async function discard(request: IncomingMessage): Promise<void> {
  if (request.readableEnded) return;
  await new Promise<void>((resolve) => {
    request.on("end", resolve);
    request.on("close", resolve);
    request.on("error", () => resolve());
    request.resume();
  });
}

/** A Content-Length that is a whole number of bytes, or undefined. */
function declaredLength(request: IncomingMessage): number | undefined {
  const raw = request.headers["content-length"];
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  return Number(raw);
}

/** The log line for a run refused for its size: sizes only, never its contents. */
function logRefused(
  log: Pick<Console, "warn">,
  refused: Refused,
  budget: RunBudget,
  inFlight: number,
  heap: HeapReading,
) {
  log.warn(
    JSON.stringify({
      type: "engine-run-refused",
      reason: refused.why,
      status: refused.status,
      bytes: refused.bytes,
      mostBodyBytes: budget.mostBodyBytes,
      inFlightBytes: inFlight,
      mostInFlightBytes: budget.mostInFlightBytes,
      heapLiveBytes: heap.live(),
      heapLimitBytes: heap.limit(),
      timestamp: new Date().toISOString(),
    }),
  );
}

export type ServerOptions = Omit<RunOptions, "emit" | "signal"> & {
  env?: Env;
  /** For tests: the fetch that reads a ChatGPT plan's model list. */
  fetch?: typeof fetch;
  /**
   * Whether the engine is leaving, and the runs it is streaming, shared with its way out
   * (shutdown.ts). Absent, the engine keeps its own and never leaves by itself.
   */
  leaving?: Leaving;
  /** For tests: how big a run it takes. Absent, from the heap it was started with (`runBudget`). */
  budget?: RunBudget;
};

/**
 * Whether the heap has room for a run of `bytes` now (see {@link MOST_HEAP_SHARE}): as it reads, or,
 * if it reads too full, once its garbage is collected (see {@link processHeap}).
 */
export function heapHasRoom(heap: HeapReading, bytes: number): boolean {
  const fits = () =>
    heap.live() + PEAK_PER_BODY_BYTE * bytes <= MOST_HEAP_SHARE * heap.limit();
  return fits() || (heap.collect() && fits());
}

/**
 * The models a signed-in ChatGPT plan offers, from the plan's own harness, for the server's model
 * picker. Only an engine on a plan has one, as on agent-langgraph-agui.
 */
async function planModels(
  env: Env,
  response: ServerResponse,
  fetcher: typeof fetch,
) {
  const url = env.CHATGPT_PLAN_HARNESS_URL?.trim();
  if (!url)
    return json(response, 404, {
      error: "This Bot is not signed in to a ChatGPT plan.",
    });
  const token =
    env.CHATGPT_PLAN_HARNESS_TOKEN?.trim() ||
    env.MANAGED_AGENT_TOKEN?.trim() ||
    "";
  try {
    const answer = await fetcher(`${url.replace(/\/$/, "")}/models`, {
      headers: { [TOKEN_HEADER]: token },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    response.writeHead(answer.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(await answer.text());
  } catch {
    json(response, 502, {
      error: "The ChatGPT plan's model list could not be read.",
    });
  }
}

export function createEngine(options: ServerOptions = {}): Server {
  const env = options.env ?? process.env;
  const leaving = options.leaving ?? leavingState();
  const budget = options.budget ?? runBudget();
  const heap = processHeap();
  const log = options.log ?? console;
  // The bodies of the runs under way, from the moment each is admitted until it ends.
  let inFlightBytes = 0;
  const server = createServer(async (request, response) => {
    /*
     * Leaving, every answer closes its connection: the server's next dial opens a new one through
     * the Service, to a pod that is staying (shutdown.ts).
     */
    if (leaving.stopping) response.shouldKeepAlive = false;
    const path = new URL(request.url ?? "/", "http://engine").pathname;
    if (path === "/health" && request.method === "GET") {
      // Leaving, no balancer still checking sends it anything new.
      return leaving.stopping
        ? json(response, 503, {
            ok: false,
            harness: "langgraph-ts",
            stopping: true,
          })
        : json(response, 200, { ok: true, harness: "langgraph-ts" });
    }
    const expected = env.MANAGED_AGENT_TOKEN?.trim() ?? "";
    const offered = String(request.headers[TOKEN_HEADER] ?? "").trim();
    if (!expected || !sameToken(offered, expected))
      return json(response, 401, { error: "unauthorised" });

    if (path === "/models" && request.method === "GET")
      return planModels(env, response, options.fetch ?? fetch);
    // AG-UI capabilities, where OpenBot reads them (`GET <endpoint>/capabilities`): this engine turns
    // its own tools off on a step marked so, and hands back every call to OpenBot's tools
    // (capabilities.ts).
    if (path === "/capabilities" && request.method === "GET")
      return json(response, 200, engineCapabilities());
    if (path !== "/" || request.method !== "POST")
      return json(response, 404, { error: "not found" });

    /*
     * Counted from its first byte, so a leaving engine waits for a run still being sent to it, not
     * only one under way (shutdown.ts): cut part way through its upload, a run reads to the server as
     * an engine that died on it, and is not sent again.
     */
    leaving.runs += 1;
    try {
      await serveRun(request, response);
    } finally {
      leaving.runs -= 1;
    }
  });
  return server;

  async function serveRun(request: IncomingMessage, response: ServerResponse) {
    /*
     * Admitted by size before anything is read (see `runBudget`). What this run holds of the budget
     * is given back when it ends, however it ends.
     */
    let held = 0;
    const claim = (bytes: number) => {
      if (bytes > budget.mostBodyBytes) throw new Refused(413, bytes);
      if (inFlightBytes - held + bytes > budget.mostInFlightBytes)
        throw new Refused(503, bytes);
      // Room for each byte once: a body of no declared length asks again as each part arrives.
      if (!heapHasRoom(heap, bytes - held))
        throw new Refused(503, bytes, "heap_full");
      inFlightBytes += bytes - held;
      held = bytes;
    };
    const release = () => {
      inFlightBytes -= held;
      held = 0;
    };

    let input: RunAgentInput;
    try {
      const declared = declaredLength(request);
      if (declared !== undefined) claim(declared);
      const parsed = RunAgentInputSchema.safeParse(
        JSON.parse(await readBody(request, declared, claim)),
      );
      if (!parsed.success) {
        release();
        return json(response, 422, {
          error: "The run is not a valid AG-UI RunAgentInput.",
        });
      }
      input = parsed.data;
    } catch (error) {
      release();
      if (error instanceof Refused) {
        logRefused(log, error, budget, inFlightBytes, heap);
        /*
         * The rest of the body is read and dropped, never kept, before the answer: an answer sent
         * while the caller is still sending reaches it as a reset connection, which reads as an
         * engine that died, not one that said no.
         */
        await discard(request);
        if (error.status === 413)
          return json(response, 413, {
            error: "The run is too large for this engine.",
            mostBytes: budget.mostBodyBytes,
          });
        response.setHeader("retry-after", "1");
        /*
         * Busy, the connection is closed after the answer, as Envoy turns keep-alive off under
         * pressure: the server's next dial opens a new one through the Service, which may reach a
         * copy with room, rather than this one again on a kept connection.
         */
        response.shouldKeepAlive = false;
        return json(response, 503, {
          error: "This engine is busy with other large runs.",
        });
      }
      return json(response, 400, { error: "The run is not JSON." });
    }

    const encoder = new EventEncoder({
      accept: String(request.headers.accept ?? "text/event-stream"),
    });
    response.writeHead(200, {
      "content-type": encoder.getContentType(),
      "cache-control": "no-cache",
      connection: leaving.stopping ? "close" : "keep-alive",
      "x-accel-buffering": "no",
    });
    // The caller going away stops the run and its model calls.
    const controller = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) controller.abort();
    });
    const emit = (event: BaseEvent) => {
      if (!response.writableEnded) response.write(encoder.encode(event));
    };
    try {
      await runAgent(input, {
        ...options,
        env,
        emit,
        signal: controller.signal,
      });
    } finally {
      release();
    }
    response.end();
  }
}
