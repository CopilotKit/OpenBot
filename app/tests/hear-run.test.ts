import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  CopilotKitCore,
  CopilotKitCoreRuntimeConnectionStatus,
} from "@copilotkit/react-core/v2";
import { hearRun } from "@/lib/copilot/hear-run";
import { RUN_WORK_CASES } from "../../shared/tests/run-work-cases";
import { expectSettled } from "../../tests/support/settled-read";
import { isPhoenixFrame } from "./phoenix-frame";

/**
 * A failed run listened for after the page stopped waiting for its join (`hear-run.ts`): what its
 * events say, what ends the listening, and that it only ever listens.
 *
 * The real SDK core, both ways OpenBot's runtime carries a thread: a plain web stream, and the
 * gateway's Phoenix channel. Only the runtime and the gateway are stand-ins, and they count what is
 * asked of them and which joins are still open.
 */
const BOT = "hear-bot";
const THREAD = "hear-thread";
const RUN = "run-refused";
const TOOL = "send_email";

type Mode = "sse" | "intelligence";
type Frame = [string | null, string | null, string, string, unknown];

let log: Record<string, unknown>[] = [];
/** Whether the join stays open after its replay, as one does while the thread has a run going. */
let staysOpen = false;
/** Every request to the runtime, by the last part of its address. */
let asked: string[] = [];
let joined = 0;
/** The joins still open: each its own, so a late close of one test's is never another's. */
let openJoins = new Set<symbol>();
const open = () => openJoins.size;

/** A run's events, stamped as the gateway stamps them. */
function record(runId: string, events: readonly object[]) {
  events.forEach((event, index) => {
    log.push({
      threadId: THREAD,
      runId,
      ...event,
      thread_id: THREAD,
      run_id: runId,
      metadata: {
        ...(event as { metadata?: object }).metadata,
        cpki_event_id: `event-${log.length + 1}`,
        cpki_event_seq: index + 1,
      },
    });
  });
}
const refused = (
  events: readonly object[],
  metadata: object = { refusalKind: "rate_limit" },
) => [
  { type: "RUN_STARTED" },
  ...events,
  { type: "RUN_ERROR", message: "The provider refused this.", metadata },
];

function streamed(): Response {
  const encoder = new TextEncoder();
  const join = Symbol();
  const mine = openJoins;
  return new Response(
    new ReadableStream({
      start(controller) {
        joined += 1;
        mine.add(join);
        for (const event of log)
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        if (staysOpen) return;
        mine.delete(join);
        controller.close();
      },
      cancel() {
        mine.delete(join);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const servers = new Map<Mode, ReturnType<typeof serve>>();
function serve(mode: Mode) {
  return Bun.serve<{ leave: Map<string, () => void> }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(request, bun) {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith("/client"))
        return bun.upgrade(request, { data: { leave: new Map() } })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      const clientUrl = `ws://127.0.0.1:${bun.port}/client`;
      asked.push(pathname.split("/").pop() ?? "");
      if (pathname.endsWith("/info"))
        return Response.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode,
          ...(mode === "intelligence"
            ? { intelligence: { wsUrl: clientUrl } }
            : {}),
          telemetryDisabled: true,
        });
      if (pathname.endsWith(`/agent/${BOT}/connect`))
        return mode === "sse"
          ? streamed()
          : Response.json({
              threadId: THREAD,
              runId: null,
              joinToken: "join-token",
              realtime: { clientUrl, topic: `thread:${THREAD}` },
            });
      return new Response("not here", { status: 404 });
    },
    websocket: {
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, event] = JSON.parse(
          String(message),
        ) as Frame;
        const send = (name: string, body: unknown, to: string | null = null) =>
          socket.send(JSON.stringify([joinRef, to, topic, name, body]));
        send("phx_reply", { status: "ok", response: {} }, ref);
        if (!topic.startsWith("thread:")) return;
        if (event === "phx_leave") socket.data.leave.get(topic)?.();
        if (event !== "phx_join") return;
        joined += 1;
        const join = Symbol();
        const mine = openJoins;
        mine.add(join);
        socket.data.leave.set(topic, () => mine.delete(join));
        for (const logged of log) send("ag_ui_event", logged);
        const latestEventId =
          (log.at(-1)?.metadata as { cpki_event_id?: string } | undefined)
            ?.cpki_event_id ?? null;
        send("replay_complete", { latestEventId });
        if (!staysOpen) send("stream_idle", { latestEventId });
      },
      close(socket) {
        for (const leave of socket.data.leave.values()) leave();
      },
    },
  });
}

/** The SDK's core reaches the runtime only in a browser: Bun's own globals stand in for the page's. */
const page = globalThis as { window?: unknown };
const hadWindow = "window" in page;
beforeAll(() => {
  if (!hadWindow) page.window = globalThis;
  for (const mode of ["sse", "intelligence"] as const)
    servers.set(mode, serve(mode));
});
afterAll(() => {
  for (const server of servers.values()) server.stop(true);
  if (!hadWindow) delete page.window;
});
beforeEach(() => {
  log = [];
  staysOpen = false;
  asked = [];
  joined = 0;
  openJoins = new Set();
});

/** The page's own core, connected, with a tool it would run for a call a thread left unanswered. */
async function core(mode: Mode) {
  const ran: string[] = [];
  const made = new CopilotKitCore({
    runtimeUrl: `http://127.0.0.1:${servers.get(mode)?.port}/api/copilotkit`,
    tools: [
      {
        name: TOOL,
        handler: async () => {
          ran.push(TOOL);
          return "sent";
        },
      },
    ],
  });
  await expectSettled(() => made.runtimeConnectionStatus).toBe(
    CopilotKitCoreRuntimeConnectionStatus.Connected,
  );
  asked = [];
  return { made, ran };
}
const listen = (
  made: CopilotKitCore,
  over: { signal?: AbortSignal; waitMs?: number } = {},
) =>
  hearRun(made, {
    runtimeAgentId: BOT,
    threadId: THREAD,
    runId: RUN,
    signal: new AbortController().signal,
    ...over,
  });

test("a listener that can't begin has heard nothing, and throws nothing at the page", async () => {
  const asked = {
    runtimeAgentId: BOT,
    threadId: THREAD,
    runId: RUN,
    signal: new AbortController().signal,
  };
  const refuses = {
    registerProxiedAgent: () => {
      throw new Error("No runtime.");
    },
  };
  expect(await hearRun(refuses, asked)).toBeNull();
});

for (const mode of ["sse", "intelligence"] as const)
  describe(`a failed run listened for, over ${mode}`, () => {
    test("says what each run's own events say, a connected AG-UI Bot's the same", async () => {
      const { made } = await core(mode);
      const wrong: string[] = [];
      for (const { name, events, metadata, mayHaveStarted } of RUN_WORK_CASES) {
        log = [];
        record(RUN, refused(events, metadata));
        const heard = await listen(made);
        // Nothing heard leaves the turn saying to check, as one that may have started does.
        const saysCheck = heard === null || heard.mayHaveStarted === true;
        if (saysCheck !== mayHaveStarted) wrong.push(name);
      }
      expect(wrong).toEqual([]);
    }, 60_000);

    test("only listens: no run, no stop, and no call the thread left unanswered is run", async () => {
      const { made, ran } = await core(mode);
      record("run-before", [
        { type: "RUN_STARTED" },
        { type: "TOOL_CALL_START", toolCallId: "call-1", toolCallName: TOOL },
        { type: "TOOL_CALL_ARGS", toolCallId: "call-1", delta: "{}" },
        { type: "TOOL_CALL_END", toolCallId: "call-1" },
        { type: "RUN_FINISHED" },
      ]);
      record(RUN, refused([]));
      const before = Object.keys(made.agents);
      const hearing = listen(made);
      expect(Object.keys(made.agents)).toEqual(before);
      expect((await hearing)?.message).toBe("The provider refused this.");
      await expectSettled(open).toBe(0);
      expect(joined).toBe(1);
      expect(asked).toEqual(["connect"]);
      expect(ran).toEqual([]);
    });

    test("lets go at the run's end, with the thread's stream still open", async () => {
      const { made } = await core(mode);
      staysOpen = true;
      record(RUN, refused([]));
      expect(await listen(made)).not.toBeNull();
      expect(joined).toBe(1);
      await expectSettled(open).toBe(0);
      expect(asked).toEqual(["connect"]);
    });

    test("lets go when the page does, and at its time limit, with nothing heard", async () => {
      const { made } = await core(mode);
      staysOpen = true;
      // Another run's end is not this one's.
      record("run-before", refused([]));
      const left = new AbortController();
      const hearing = listen(made, { signal: left.signal });
      await expectSettled(open).toBe(1);
      left.abort();
      expect(await hearing).toBeNull();
      await expectSettled(open).toBe(0);

      expect(await listen(made, { waitMs: 500 })).toBeNull();
      expect(joined).toBe(2);
      await expectSettled(open).toBe(0);
      expect(asked).toEqual(["connect", "connect"]);
    });
  });
