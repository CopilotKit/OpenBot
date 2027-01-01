/**
 * How the engine leaves when it is asked to stop (SIGTERM, SIGINT): it finishes the runs it is in the
 * middle of, as OpenBot's server does.
 *
 * FOUND ON STAGING, 2026-12-05 (parity round 3, PX-30). The scheduled staging deploy rolled the
 * engine's two pods while a Bot was part way through a task. The engine exited the moment it was
 * signalled (`process.exit(0)`), so the run it was streaming was cut and the next step's dial landed
 * on a pod that was gone. The server said "OpenBot's LangGraph engine isn't answering" and the task
 * stopped until somebody asked it to carry on. A rolling restart is every run on the pods replaced.
 *
 * WHAT THE LEADERS DO (researched 2026-12-05), AND SO WHAT THIS DOES:
 * - Kubernetes signals a pod and takes it out of its Service's endpoints at the same moment, and the
 *   endpoints reach every node's proxy a little later, so new connections keep arriving for a few
 *   seconds; preStop and the drain share one grace period, after which the kubelet kills
 *   (https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/,
 *   https://learnkube.com/graceful-shutdown). So the engine keeps serving for a while, then stops
 *   accepting and lets what is under way finish, inside a bound the chart's grace period covers.
 * - LangGraph's own Agent Server lets a run under way finish for up to 180 s when its worker is told
 *   to stop (BG_JOB_SHUTDOWN_GRACE_PERIOD_SECS) and hands what is left back to its queue
 *   (https://forum.langchain.com/t/long-running-run-getting-cancelled-by-aggressive-workers-scale-down/4126);
 *   Temporal's worker stops polling and lets running activities finish
 *   (https://docs.temporal.io/encyclopedia/workers/worker-shutdown). Here the run is the server's:
 *   one still going at the bound is cut, and the server carries it on from where it was on another
 *   pod (on the server), so the bound is a backstop, never
 *   the only thing between a person and their answer.
 *
 * In three steps:
 *
 *   1. KEEP SERVING, for SHUTDOWN_KEEP_SERVING_SECONDS (0 unless set; the chart sets 5). A run that
 *      arrives is run as before. Every answer says `Connection: close`, so the server's next dial
 *      opens a connection through the Service to another pod, and `/health` answers 503 for any
 *      balancer still checking.
 *   2. DRAIN, for at most SHUTDOWN_DRAIN_SECONDS (6 unless set; the chart sets 180). The listener
 *      stops taking connections and closes the idle ones, once every connection it has taken has sent
 *      its request ({@link NEW_CONNECTION_MS} of that time at most); the runs under way stream to
 *      their end.
 *   3. LEAVE: whatever is still open is closed and the process exits 0.
 *
 * A second signal skips what is left of the waiting. The bound is short by default because outside
 * Kubernetes a container is killed ten seconds after its signal (`docker stop`, Compose, Desktop).
 */
import type { Server } from "node:http";
import type { Socket } from "node:net";

export type ShutdownTimes = { keepServingMs: number; drainMs: number };

export const DEFAULT_KEEP_SERVING_SECONDS = 0;
export const DEFAULT_DRAIN_SECONDS = 6;

function seconds(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0)
    throw new Error(
      `${name} must be a number of seconds of zero or more, got "${raw}". Leave it unset for ${fallback}.`,
    );
  return value;
}

/** The two times, from the environment. A value that is not a number of seconds stops the engine. */
export function shutdownTimes(
  env: Record<string, string | undefined> = process.env,
): ShutdownTimes {
  return {
    keepServingMs:
      seconds(
        env,
        "SHUTDOWN_KEEP_SERVING_SECONDS",
        DEFAULT_KEEP_SERVING_SECONDS,
      ) * 1_000,
    drainMs:
      seconds(env, "SHUTDOWN_DRAIN_SECONDS", DEFAULT_DRAIN_SECONDS) * 1_000,
  };
}

/** What the engine's door reads while it leaves, and counts while it runs (`createEngine`). */
export type Leaving = {
  /** True from the first signal: every answer closes its connection, and `/health` answers 503. */
  stopping: boolean;
  /** The runs streaming now. */
  runs: number;
};

export function leavingState(): Leaving {
  return { stopping: false, runs: 0 };
}

/** How often the drain looks at whether the last run has ended. */
const DRAIN_POLL_MS = 50;

/**
 * How long the listener stays open, past its time to keep serving, for a connection that has not sent
 * its request yet. Never past the drain's own bound.
 *
 * WHY. Such a connection is no run, and Node counts it idle: `server.close()` closes it (since Node 19)
 * and so does `server.closeIdleConnections()`. Its run then met a reset with nothing answered, which
 * to the caller is an engine that died on the run, so a big one isn't sent again.
 *
 * Go's HTTP server waits the same way as it shuts down: a connection whose first request hasn't
 * arrived counts as idle only after five seconds (`closeIdleConns` in net/http, golang/go issue
 * 22682). Node has no such setting, so the listener is closed only when nobody is waiting on it.
 */
export const NEW_CONNECTION_MS = 5_000;

export type LeaveOptions = {
  exit?: (code: number) => void;
  log?: (line: string) => void;
};

/**
 * The three steps above, for `server` and the state its door reads. Returns the way out itself, which
 * the signals call (`leaveOnSignal`); a second call hurries the first.
 */
export function leaver(
  server: Server,
  state: Leaving,
  times: ShutdownTimes,
  {
    exit = (code) => process.exit(code),
    log = (line) => console.log(line),
  }: LeaveOptions = {},
): () => void {
  let leaving = false;
  let hurried = false;
  let hurry: () => void = () => {};
  const hurriedNow = new Promise<void>((resolve) => {
    hurry = resolve;
  });
  const wait = (ms: number) =>
    Promise.race([
      new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
      hurriedNow,
    ]);
  /** The connections taken that have not sent a whole request's head yet. */
  const unread = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    unread.add(socket);
    socket.once("close", () => unread.delete(socket));
  });
  server.on("request", (request) => unread.delete(request.socket));
  const say = (fields: Record<string, unknown>) =>
    log(
      JSON.stringify({
        type: "engine-leaving",
        ...fields,
        timestamp: new Date().toISOString(),
      }),
    );

  const leave = async () => {
    state.stopping = true;
    say({
      step: "keep-serving",
      runs: state.runs,
      keepServingMs: times.keepServingMs,
      drainMs: times.drainMs,
    });
    await wait(times.keepServingMs);
    const draining = Date.now();
    const bound = draining + times.drainMs;
    const untilRead = Math.min(bound, draining + NEW_CONNECTION_MS);
    /*
     * What reached the listener while the engine was busy is taken first: closed under them, the
     * system resets connections still waiting to be accepted, whole runs among them. `setImmediate`
     * runs once the event loop has been round its connections
     * (https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick).
     */
    await new Promise<void>((resolve) => setImmediate(resolve));
    while (unread.size > 0 && !hurried && Date.now() < untilRead) {
      await wait(Math.min(DRAIN_POLL_MS, Math.max(0, untilRead - Date.now())));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    server.close();
    server.closeIdleConnections();
    while (state.runs > 0 && !hurried && Date.now() < bound)
      await wait(Math.min(DRAIN_POLL_MS, Math.max(0, bound - Date.now())));
    // A run still going here is cut: the server carries it on from where it was, on another pod.
    say({ step: "leave", cut: state.runs });
    server.closeAllConnections();
    exit(0);
  };

  return () => {
    if (leaving) {
      hurried = true;
      hurry();
      return;
    }
    leaving = true;
    void leave();
  };
}

/** Answers SIGTERM and SIGINT with the three steps above. */
export function leaveOnSignal(
  server: Server,
  state: Leaving,
  times: ShutdownTimes,
  options: LeaveOptions = {},
): void {
  const leave = leaver(server, state, times, options);
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, leave);
}
