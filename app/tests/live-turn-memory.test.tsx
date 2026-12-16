import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserServer, CDPSession, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { measuredPage } from "./renderer-memory";
import { browserBuild } from "./browser-bundle";

/**
 * A TAB FOLLOWING A VERY LONG TURN, CARRIED ON AFTER AN APPROVAL RUN AFTER RUN, HOLDS NO MORE THAN A
 * TAB THAT OPENS THE SAME CONVERSATION FRESH.
 *
 * Seen in the nightly soak of long turns, on 8, 9 and 10 December: the tab following the conversation whose thirty DMs were each allowed once crashed
 * part way through it (Chromium's "Page crashed", no error in the page), after "Data cannot be
 * cloned, out of memory" from the SDK's copy of the conversation. The turn was 1,712 steps in 31
 * runs, each carried on by the server after the person allowed a DM on another device, about 30 MB
 * of tool results. The same conversation opened in a new tab held 225 MB and drew fine.
 *
 * The conversation here is the soak's, in its shape as the store holds it: the person's ask, then
 * for each meeting its transcript read in parts and a DM, which stops the run for the person's
 * approval; the server carries the turn on in a run of its own once it is allowed. The page opens on
 * the first run and follows every one after it live, as the tab in the soak did, the gateway sending
 * each join only what it had not heard (its `last_seen_event_id`), as Intelligence does. Then:
 *
 * - the page never crashes, keeps up with the turn ({@link TEST_MS}), and shows the answer;
 * - following a step allocates under {@link STEP_BYTES}, garbage included, however long the turn
 *   has run, and the renderer stays under {@link PEAK_BYTES};
 * - its JavaScript, its garbage collected, holds under {@link LIVE_HEAP_BYTES} at the end, and no
 *   more than {@link OVER_FRESH_BYTES} over a tab that opens the finished conversation fresh;
 * - and what it holds stops growing with the turn: the last runs add under {@link GROWTH_BYTES}.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/live-turn-memory.test.tsx
 *
 * Chromium only (the heap is read through its DevTools protocol). The turn is the soak's size by
 * default; OPENBOT_LIVE_TURN_MEETINGS and OPENBOT_LIVE_TURN_PARTS make a smaller one for a quick look.
 * OPENBOT_APP_SHOTS=<dir> saves the page at the end, and OPENBOT_LIVE_TURN_SNAPSHOT=<dir> a heap
 * snapshot of it.
 */
// Chromium alone, opened by this file: once in CI's cross-browser list, in its Chromium run.
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const snapshots = process.env.OPENBOT_LIVE_TURN_SNAPSHOT;
const profiles = process.env.OPENBOT_LIVE_TURN_PROFILE;

/** The week's meetings: one run each, ended by its DM's approval. The soak's thirty. */
const MEETINGS = Number(process.env.OPENBOT_LIVE_TURN_MEETINGS ?? 30);
/** Each transcript's parts, read one a step: the soak's 1 MB in 18,000-character parts. */
const PARTS = Number(process.env.OPENBOT_LIVE_TURN_PARTS ?? 56);
const PART_CHARS = 18_000;

/**
 * WHAT THE FOLLOWING TAB MAY HOLD AT REST AFTER ITS TURN, ITS GARBAGE COLLECTED: 300 MiB of
 * JavaScript, and no more than 160 MiB over a fresh tab on the same conversation.
 *
 * A fresh tab holds the conversation's newest page and folded lines: 64 MiB of JavaScript on CI's
 * runners (the soak's fresh tab, in Vite's development build, read 225 MB), and reads older pages
 * back as the person reaches its top. The followed tab holds every message, its older results cut
 * short (`live-window.ts`). Before the fix it held every step's result and copied all of it at every
 * event and every join, and it crashed in the soak with the conversation at 20 to 30 MB.
 */
const LIVE_HEAP_BYTES = 300 * 1024 ** 2;
const OVER_FRESH_BYTES = 160 * 1024 ** 2;
/**
 * WHAT THE LAST THIRD OF THE TURN MAY ADD TO WHAT THE TAB HOLDS: 40 MiB. A tab that keeps the turn
 * grows by about a megabyte of results a run, and by the copies it keeps of them; one that keeps
 * its older results short grows by a few kilobytes a step.
 */
const GROWTH_BYTES = 40 * 1024 ** 2;
/**
 * WHAT FOLLOWING ONE STEP MAY ALLOCATE, GARBAGE INCLUDED: 64 MiB, read by V8's sampling heap profiler.
 *
 * Every event a step sends (its call, arguments, end and result) has the SDK copy the conversation
 * the agent holds, so a step costs what that conversation weighs, several times over, and drawing
 * the transcript read every step's result again. With the older results cut short, about 20 MiB a
 * step over an eighth of the turn and 50 over the whole of it on CI's runners (each kept opening
 * 600 characters). Holding every result whole, 158 to 160 MiB a step over the whole turn, and an eighth of the soak's turn (10 meetings of
 * 20 parts) allocated 79 MiB a step on average and 16 GiB in all, and every step costs more than the
 * one before: the garbage that took the soak's tab past what it may use.
 */
const STEP_BYTES = 64 * 1024 ** 2;
/** The renderer's peak, from the operating system: under the roughly 4 GiB a Chromium tab may take. */
const PEAK_BYTES = 3 * 1024 ** 3;
/**
 * How long the whole test may take: 15 minutes, for following the soak's 31 runs (3.6 minutes on
 * CI's runners with the page keeping up) and the fresh tab after. A page whose every event costs
 * more as the turn grows falls further and further behind it, and meets this timeout; no timer is
 * raced against the following itself, as a slow runner would lose that race with the page right
 * (tests/real-clock-bounds.test.ts).
 */
const TEST_MS = 15 * 60_000;

const ORGANIZATION = "/api/v2/organizations/default";
const THREAD = "carried-turn-thread";
const CONVERSATION = "carried-turn";
const BOT_ID = "messenger-bot";
const GET = "mcp__fireflies__fireflies_get_transcript";
const DM = "mcp__fireflies__send_direct_message";
const ANSWER = `I read all ${MEETINGS} of last week's meeting recordings to the end and sent each organizer a DM with its decisions.`;

type Stored = {
  id: string;
  role: string;
  content: string | null;
  toolCallId?: string;
  toolCalls?: { id: string; name: string; args: string }[];
};

const WORDS =
  "so the plan for the quarter is to keep the forecast honest and move the two late deals into January while we close the reviews that are still open in every region".split(
    " ",
  );

/** A part of a meeting's transcript, as Fireflies gives one. */
function transcriptText(meeting: number, part: number, chars: number): string {
  const lines: string[] = [];
  let length = 0;
  for (let line = 0; length < chars; line += 1) {
    const words = Array.from(
      { length: 18 },
      (_, at) =>
        WORDS[(meeting * 7 + part * 13 + line * 3 + at) % WORDS.length],
    ).join(" ");
    const said = `[${String(part * 60 + (line % 60)).padStart(4, "0")}:${String((line * 7) % 60).padStart(2, "0")}] Speaker ${(line % 4) + 1}: ${words}.\n`;
    lines.push(said);
    length += said.length;
  }
  return lines.join("").slice(0, chars);
}

/** A connector's result as the server stores it. */
function connectorResult(body: string): string {
  return JSON.stringify(
    `Ran: read only, nothing was changed.\n<untrusted_data source="connector result">\n${body}\n</untrusted_data>`,
  );
}

/**
 * How the person answered the DMs, as the soak's two conversations do: each allowed once (a run for
 * each meeting), or the first allowed for the conversation (one run for all the rest).
 */
type Decision = "once" | "conversation";

/**
 * The turn's runs: the person's ask, then each meeting's transcript read part by part and a DM to its
 * organizer, which stops the run for the approval; the next run starts with the DM's result. With the
 * first DM allowed for the conversation, the rest of the turn is that next run.
 */
function turnRuns(decision: Decision): Stored[][] {
  const runs: Stored[][] = [];
  let calls = 0;
  let run: Stored[] = [
    {
      id: "ask",
      role: "user",
      content:
        "Find the meeting recordings from the last 7 days in Fireflies, then send Slack DMs to each meeting's organizer with its decisions.",
    },
  ];
  const call = (name: string, args: unknown, result?: string) => {
    calls += 1;
    const id = `call_${calls}`;
    run.push({
      id: `c${calls}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id, name, args: JSON.stringify(args) }],
    });
    if (result !== undefined)
      run.push({
        id: `r${calls}`,
        role: "tool",
        toolCallId: id,
        content: result,
      });
    return id;
  };
  for (let m = 0; m < MEETINGS; m += 1) {
    const transcriptId = `MEETING${m + 1}`;
    for (let part = 0; part < PARTS; part += 1) {
      const result = connectorResult(transcriptText(m, part, PART_CHARS));
      if (part === 0) call(GET, { transcriptId }, result);
      else
        call(
          "read_result_part",
          { tool: GET, arguments: { transcriptId }, part: part + 1 },
          result,
        );
    }
    const dm = call(DM, {
      recipient: `organizer${m + 1}@example.com`,
      text: `Notes from Weekly sync ${m + 1}: decisions and action items are in the transcript.`,
    });
    // Allowed for the conversation at the first DM: every later one goes at once, in the same run.
    if (decision === "conversation" && m > 0) {
      run.push({
        id: `r${calls}`,
        role: "tool",
        toolCallId: dm,
        content: connectorResult(
          JSON.stringify({ ok: true, channel: `D${m + 1}` }),
        ),
      });
      continue;
    }
    runs.push(run);
    run = [
      {
        id: `r${calls}`,
        role: "tool",
        toolCallId: dm,
        content: connectorResult(
          JSON.stringify({ ok: true, channel: `D${m + 1}` }),
        ),
      },
    ];
  }
  run.push({ id: "answer", role: "assistant", content: ANSWER });
  runs.push(run);
  return runs;
}

/** An event as the gateway stores it, and the message it completes, if any. */
type Sent = { event: Record<string, unknown>; completes?: Stored };

/** Each run's AG-UI events, numbered across the thread as Intelligence numbers them. */
function runEvents(runs: Stored[][]): Sent[][] {
  let seq = 0;
  return runs.map((messages, index) => {
    const runId = `${THREAD}-run-${index}`;
    const out: Sent[] = [];
    const event = (fields: Record<string, unknown>, completes?: Stored) => {
      seq += 1;
      out.push({
        event: {
          ...fields,
          threadId: THREAD,
          runId,
          run_id: runId,
          metadata: { cpki_event_id: `${THREAD}-${seq}`, cpki_event_seq: seq },
        },
        ...(completes ? { completes } : {}),
      });
    };
    const first = messages[0];
    event({
      type: "RUN_STARTED",
      input: {
        threadId: THREAD,
        runId,
        messages:
          first?.role === "user"
            ? [{ id: first.id, role: "user", content: first.content }]
            : [],
        tools: [],
        context: [],
        state: {},
      },
    });
    for (const message of messages) {
      if (message.role === "user") {
        out.at(-1)!.completes = message;
        continue;
      }
      if (message.role === "tool") {
        event(
          {
            type: "TOOL_CALL_RESULT",
            messageId: message.id,
            toolCallId: message.toolCallId,
            content: message.content,
            role: "tool",
          },
          message,
        );
        continue;
      }
      for (const call of message.toolCalls ?? []) {
        event({
          type: "TOOL_CALL_START",
          toolCallId: call.id,
          toolCallName: call.name,
          parentMessageId: message.id,
        });
        const piece = Math.ceil(call.args.length / 4);
        for (let at = 0; at < call.args.length; at += piece)
          event({
            type: "TOOL_CALL_ARGS",
            toolCallId: call.id,
            delta: call.args.slice(at, at + piece),
          });
        event({ type: "TOOL_CALL_END", toolCallId: call.id }, message);
      }
      if (message.content) {
        event({
          type: "TEXT_MESSAGE_START",
          messageId: message.id,
          role: "assistant",
        });
        event({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: message.id,
          delta: message.content,
        });
        event({ type: "TEXT_MESSAGE_END", messageId: message.id }, message);
      }
    }
    event({ type: "RUN_FINISHED" });
    return out;
  });
}

/**
 * THE THREAD AS THE GATEWAY AND THE STORE HOLD IT: every event sent so far, the messages they make,
 * the run going (if any), and the joins open on it. Each approval of the turn, as the inbox has it.
 */
const thread = {
  runs: [] as Sent[][],
  events: [] as Record<string, unknown>[],
  messages: [] as Stored[],
  live: null as string | null,
  open: new Set<(name: string, payload: unknown) => Promise<boolean>>(),
  /** The approvals the person gave: one a DM, decided as the run before it ended. */
  approvals: [] as { id: string; status: string; toolCallId: string }[],
  /** Joins of the page, and the events each was sent. */
  joins: [] as { lastSeen: string | null; sent: number }[],
  /** Reads of an older page, as a page reads one when the person scrolls back to it. */
  olderReads: 0,
};

function reset(decision: Decision = "once") {
  const runs = turnRuns(decision);
  thread.runs = runEvents(runs);
  thread.events = [];
  thread.messages = [];
  thread.live = null;
  thread.open.clear();
  thread.approvals = [];
  thread.joins = [];
  thread.olderReads = 0;
}

/** Send one event down every join open on the thread, and keep it. */
async function emit(sent: Sent) {
  thread.events.push(sent.event);
  if (sent.completes) thread.messages.push(sent.completes);
  for (const send of [...thread.open])
    if (!(await send("ag_ui_event", sent.event))) thread.open.delete(send);
}

/** The first run, stored before the page opens, ended on its DM's approval, already given. */
function storeFirstRun() {
  for (const sent of thread.runs[0] ?? []) {
    thread.events.push(sent.event);
    if (sent.completes) thread.messages.push(sent.completes);
  }
  approve(0);
}

/** The person allowed run `index`'s DM on another device: the server carries the turn on. */
function approve(index: number) {
  const dm = thread.runs[index]?.flatMap((sent) =>
    sent.event.type === "TOOL_CALL_START" && sent.event.toolCallName === DM
      ? [String(sent.event.toolCallId)]
      : [],
  )[0];
  if (dm)
    thread.approvals.push({
      id: `approval-${index}`,
      status: "approved",
      toolCallId: dm,
    });
}

/**
 * Run `index`, as the server carries the turn on: live on the thread while it goes, each step's
 * events at a step's pace, then idle. Its approval is `completed` once it has ended, and the next
 * DM's is decided (as the person on their phone does at once). `crashed` says the page has crashed,
 * so it will never join. `drawn`, where given, waits for each step to be drawn before the next comes,
 * as a real Bot's steps do.
 */
async function carryOn(
  index: number,
  crashed: () => boolean,
  drawn?: () => Promise<void>,
) {
  const sent = thread.runs[index] ?? [];
  thread.live = `${THREAD}-run-${index}`;
  // Its start, then the rest once the page following the turn has joined it (as in the soak, where
  // each run took a minute and the page joined it within seconds).
  const [start, ...rest] = sent;
  if (start) await emit(start);
  await waitUntil(
    () => thread.open.size > 0 || crashed(),
    `the page to join run ${index}`,
    { every: 100 },
  );
  for (const [at, one] of rest.entries()) {
    await emit(one);
    // Ten steps a second, five times the soak's Bots: each step is about seven events. Or, as a
    // real Bot's steps come, each one drawn before the next (`drawn`).
    if (one.completes?.role === "tool" && drawn) await drawn();
    else if (!drawn && at % 7 === 6) await Bun.sleep(100);
  }
  thread.live = null;
  const latest = thread.events.at(-1)?.metadata as { cpki_event_id: string };
  for (const send of [...thread.open])
    await send("stream_idle", { latestEventId: latest.cpki_event_id });
  thread.open.clear();
  for (const approval of thread.approvals)
    if (approval.status === "approved") approval.status = "completed";
  if (index < thread.runs.length - 1) approve(index);
}

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "Messenger Bot",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  hidden: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  endpoint: null,
  framework: "OpenBot",
};

const CONVERSATIONS = [
  {
    id: CONVERSATION,
    name: "Messenger Bot",
    agentIds: [BOT_ID],
    threadId: THREAD,
    active: true,
    lastMessageAt: "2026-12-01T08:00:00.000Z",
    summary: "Last week's DMs",
    newest: "",
  },
];

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;
let script = "";
let css = "";
const origin = () => `http://127.0.0.1:${port}`;

const realtime = () => ({
  clientUrl: `ws://127.0.0.1:${port}/client`,
  topic: `thread:${THREAD}`,
});

/** The inbox the approvals API answers from: each DM's approval as the person gave it. */
function inbox() {
  const now = Date.now();
  return {
    enabled: true,
    requests: thread.approvals.map((approval, index) => ({
      id: approval.id,
      status: approval.status,
      decision: "allow_once",
      createdAt: new Date(now - 60_000 + index).toISOString(),
      decidedAt: new Date(now - 30_000 + index).toISOString(),
      ...(approval.status === "completed"
        ? { completedAt: new Date(now).toISOString() }
        : {}),
      action: {
        botId: BOT_ID,
        toolRef: `fireflies/${DM}`,
        effect: "write",
        scope: "fireflies",
        threadId: THREAD,
        toolCallId: approval.toolCallId,
        args: {},
        target: {},
      },
    })),
    questions: [],
    rules: [],
    teamRules: [],
  };
}

function answer(
  path: string,
  method: string,
): { status?: number; json?: unknown } | undefined {
  if (path === "/api/copilotkit/info")
    return {
      json: {
        version: "fixture",
        agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
        mode: "intelligence",
        intelligence: { wsUrl: `ws://127.0.0.1:${port}/client` },
        telemetryDisabled: true,
      },
    };
  if (/\/agent\/[^/]+\/connect$/.test(path))
    return {
      json: {
        threadId: THREAD,
        runId: thread.live,
        joinToken: "join-token",
        realtime: realtime(),
      },
    };
  if (/\/conversations\/[^/]+\/join-tokens$/.test(path))
    return {
      status: 201,
      json: {
        joinToken: "join-token",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId: THREAD,
        runId: thread.live,
        realtime: realtime(),
      },
    };
  if (/\/bots\/[^/]+$/.test(path)) return { json: { bot: BOT } };
  if (path === `${ORGANIZATION}/bots`)
    return { json: { bots: [BOT], nextCursor: null } };
  if (/\/bots\/[^/]+\/grants$/.test(path)) return { json: botGrantsBody() };
  if (/\/bots\/[^/]+\/components$/.test(path))
    return { json: { components: [], nextCursor: null } };
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return { json: { capabilities: {}, enforced: false } };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      json: {
        person: personBody({
          id: "travis",
          name: "Travis Reed",
          email: "travis@northwind.example",
          role: "admin",
        }),
        openbotVersion: "v1.2.14",
      },
    };
  if (path === `${ORGANIZATION}/deployment`)
    return {
      json: {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
        // As OpenBot Cloud's: a run's parts go by reference, the history is read a page at a
        // time, and a run's left-out history is put back by the server.
        runPartsByReference: true,
        runHistoryByReference: true,
      },
    };
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return { status: 204 };
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return { json: { sessions: [], nextCursor: null } };
  if (method === "HEAD") return { status: 404 };
  return undefined;
}

/**
 * The thread's stored messages as the store answers a read: the newest `limit` of them, those
 * before a message, those after one, or all of them; with whether there are older ones.
 */
function readBody(url: URL): Response {
  const all = thread.messages;
  const limit = Number(url.searchParams.get("limit") ?? 0) || undefined;
  const after = url.searchParams.get("after");
  const before = url.searchParams.get("before");
  const page = (upTo: number) => {
    const from = limit === undefined ? 0 : Math.max(0, upTo - limit);
    const messages = all.slice(from, upTo);
    return {
      messages,
      ...(limit !== undefined
        ? {
            page: {
              hasOlder: from > 0,
              olderThan: from > 0 ? messages[0]?.id : undefined,
              truncated: false,
            },
          }
        : {}),
    };
  };
  if (after !== null) {
    const at = all.findIndex((message) => message.id === after);
    if (at < 0)
      return Response.json({
        ...page(all.length),
        after: { messageId: after, found: false },
      });
    const following = all.slice(at + 1);
    const cut = limit !== undefined && following.length > limit;
    return Response.json({
      ...(cut ? page(all.length) : { messages: following }),
      ...(limit !== undefined && !cut
        ? { page: { hasOlder: false, truncated: false } }
        : {}),
      ...(cut ? { page: { ...page(all.length).page, truncated: true } } : {}),
      after: { messageId: after, found: true },
    });
  }
  if (before !== null) {
    thread.olderReads += 1;
    const at = all.findIndex((message) => message.id === before);
    if (at < 0)
      return Response.json({
        ...page(all.length),
        before: { messageId: before, found: false },
      });
    return Response.json({
      ...page(at),
      before: { messageId: before, found: true },
    });
  }
  return Response.json(page(all.length));
}

function html(): string {
  return `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script>window.conversations = ${JSON.stringify(CONVERSATIONS)};</script><script type="module" src="/conversation.js"></script></body></html>`;
}

async function reply(request: Request, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === "/conversation.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path.startsWith("/api/")) {
    if (/\/threads\/[^/]+\/messages$/.test(path)) return readBody(url);
    const approvals = approvalInboxResponse(request, inbox());
    if (approvals) return approvals;
    const said = answer(path, request.method);
    if (!said) return Response.json({ detail: "Not found." }, { status: 404 });
    return said.json === undefined
      ? new Response(null, { status: said.status ?? 200 })
      : Response.json(said.json, { status: said.status ?? 200 });
  }
  return new Response(html(), { headers: { "content-type": "text/html" } });
}

/**
 * A join, as Intelligence's gateway answers it: what was stored after the join's
 * `last_seen_event_id` (every event, with none), that the replay is over, then the run going as it
 * goes, or that the thread is idle.
 */
async function joinThread(
  lastSeen: string | null,
  send: (name: string, payload: unknown) => Promise<boolean>,
) {
  const record = { lastSeen, sent: 0 };
  thread.joins.push(record);
  const at =
    lastSeen === null
      ? -1
      : thread.events.findIndex(
          (event) =>
            (event.metadata as { cpki_event_id: string }).cpki_event_id ===
            lastSeen,
        );
  let next = at + 1;
  while (next < thread.events.length) {
    if (!(await send("ag_ui_event", thread.events[next]))) return;
    record.sent += 1;
    next += 1;
  }
  const latest =
    (thread.events.at(-1)?.metadata as { cpki_event_id: string } | undefined)
      ?.cpki_event_id ?? null;
  await send("replay_complete", { latestEventId: latest });
  if (thread.live !== null) {
    thread.open.add(async (name, payload) => {
      if (name === "ag_ui_event") record.sent += 1;
      return send(name, payload);
    });
    return;
  }
  await send("stream_idle", { latestEventId: latest });
}

const draining = new WeakMap<object, () => void>();
const left = new WeakMap<object, Set<string>>();
const leftOn = (socket: object) => {
  let refs = left.get(socket);
  if (!refs) {
    refs = new Set();
    left.set(socket, refs);
  }
  return refs;
};

const APP = join(import.meta.dir, "..");

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet for these classes, as the app's build makes it. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

/** The conversation's fixture (the same as long-turn-reopen's), bundled for the browser. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "long-turn-reopen.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
}

let launched: BrowserServer | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  reset();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket")
        return bun.upgrade(request, { data: {} })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      return reply(request, url);
    },
    websocket: {
      backpressureLimit: 1024 ** 3,
      closeOnBackpressureLimit: false,
      drain(socket) {
        draining.get(socket)?.();
      },
      close(socket) {
        draining.get(socket)?.();
      },
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name, payload] = JSON.parse(
          String(message),
        ) as [string | null, string | null, string, string, unknown];
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (name === "phx_leave") {
          leftOn(socket).add(`${joinRef}`);
          draining.get(socket)?.();
          return;
        }
        if (name !== "phx_join") return;
        const params = (payload ?? {}) as { last_seen_event_id?: unknown };
        const lastSeen =
          typeof params.last_seen_event_id === "string"
            ? params.last_seen_event_id
            : null;
        void joinThread(lastSeen, async (event, body) => {
          if (socket.readyState !== 1 || leftOn(socket).has(`${joinRef}`))
            return false;
          const sent = socket.send(
            JSON.stringify([joinRef, null, topic, event, body]),
          );
          if (sent === 0) throw new Error("The gateway dropped an event.");
          if (sent === -1)
            await new Promise<void>((drained) => draining.set(socket, drained));
          return true;
        });
      },
    },
  });
  port = server.port ?? 0;
  script = await bundle();
  const playwright = await import("playwright-core");
  launched = await playwright.chromium.launchServer({
    host: "127.0.0.1",
    // The CI job installs full Chromium without the headless shell.
    channel: "chromium",
  });
  browser = await playwright.chromium.connect(launched.wsEndpoint());
  // The stylesheet for every class the conversation draws, from an unstyled first look at it.
  storeFirstRun();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${origin()}/channel/${CONVERSATION}`);
    await page.waitForSelector("[data-message-id]", { timeout: 60_000 });
    await Bun.sleep(2_000);
    const classes = await page.evaluate(() => {
      const seen = new Set<string>();
      for (const element of document.querySelectorAll("[class]"))
        for (const name of element.classList) seen.add(name);
      return [...seen];
    });
    css = await stylesheet(classes);
  } finally {
    await page.close();
  }
}, 300_000);

afterAll(async () => {
  await browser?.close();
  await launched?.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** The page's JavaScript once its garbage is collected, through the DevTools protocol. */
async function liveHeap(devtools: CDPSession): Promise<number> {
  await devtools.send("HeapProfiler.collectGarbage");
  await devtools.send("HeapProfiler.collectGarbage");
  return (await devtools.send("Runtime.getHeapUsage")).usedSize;
}

/** Until the conversation's newest rows say `words`. */
async function answerShown(page: Page, words: string, timeout: number) {
  await page.waitForFunction(
    (said) =>
      [...document.querySelectorAll("[data-message-id]")]
        .slice(-3)
        .some((row) => row.textContent?.includes(said)),
    words,
    { timeout, polling: 250 },
  );
}

/** The words the turn's first step's result ends on: past any opening a page keeps of it. */
const FIRST_RESULT_ENDS = transcriptText(0, 0, PART_CHARS).trimEnd().slice(-60);

/**
 * Open the turn's folded line and, in it, its first step, and say whether the step reads its result
 * to its end (`whole`) and whether what it reads was cut short (`cut`).
 */
async function openFirstStep(
  page: Page,
): Promise<{ whole: boolean; cut: boolean }> {
  const messages = page.getByRole("region", { name: "Messages" });
  /*
   * The line the turn's reads fold into ("Used Fireflies"). The DMs the person answered stay lines of
   * their own beside it ("Allowed once: ..."), never inside it (tasks/turn-work.ts).
   */
  await messages
    .locator("details > summary", { hasText: /Used Fireflies/ })
    .first()
    .click();
  const first = messages.locator("details[open] li").first();
  await first.waitFor({ timeout: 15_000 });
  await first.locator("summary").first().click();
  try {
    await page.waitForFunction(
      (ends) =>
        document
          .querySelector("details[open] li")
          ?.textContent?.includes(ends) ?? false,
      FIRST_RESULT_ENDS,
      { timeout: 15_000 },
    );
  } catch {
    // Said below: the step never read its whole result.
  }
  await first.scrollIntoViewIfNeeded();
  return first.evaluate((step, ends) => {
    const text = step.textContent ?? "";
    return { whole: text.includes(ends), cut: text.includes("[…]") };
  }, FIRST_RESULT_ENDS);
}

/**
 * Until no older page has been read for three seconds. No deadline of its own: a page that never
 * stops reading its history meets the test's own limit ({@link TEST_MS}).
 */
async function historySettled() {
  let reads = -1;
  await waitUntil(
    () => {
      const quiet = reads === thread.olderReads;
      reads = thread.olderReads;
      return quiet;
    },
    "no older page read for three seconds",
    { every: 3_000 },
  );
}

/** A heap snapshot of the page, for `OPENBOT_LIVE_TURN_SNAPSHOT`. */
async function snapshot(devtools: CDPSession, name: string) {
  if (!snapshots) return;
  mkdirSync(snapshots, { recursive: true });
  const chunks: string[] = [];
  const take = ({ chunk }: { chunk: string }) => chunks.push(chunk);
  devtools.on("HeapProfiler.addHeapSnapshotChunk", take);
  await devtools.send("HeapProfiler.takeHeapSnapshot", {
    reportProgress: false,
  });
  devtools.off("HeapProfiler.addHeapSnapshotChunk", take);
  writeFileSync(join(snapshots, `${name}.heapsnapshot`), chunks.join(""));
}

const mib = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(0)} MiB`;

type SamplingNode = {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: SamplingNode[];
};

/**
 * Everything the page allocated while it followed the turn, its garbage too, from V8's sampling heap
 * profiler: the total, and with `OPENBOT_LIVE_TURN_PROFILE` where it was allocated.
 */
async function allocations(devtools: CDPSession): Promise<number> {
  const { profile } = (await devtools.send(
    "HeapProfiler.stopSampling",
  )) as unknown as { profile: { head: SamplingNode } };
  const bySelf = new Map<string, number>();
  const byStack = new Map<string, number>();
  let total = 0;
  const walk = (node: SamplingNode, path: string[]) => {
    const frame = `${node.callFrame.functionName || "(anonymous)"}:${node.callFrame.lineNumber}`;
    const here = [...path, frame];
    if (node.selfSize > 0) {
      total += node.selfSize;
      bySelf.set(frame, (bySelf.get(frame) ?? 0) + node.selfSize);
      const key = here.slice(-10).reverse().join(" < ");
      byStack.set(key, (byStack.get(key) ?? 0) + node.selfSize);
    }
    for (const child of node.children) walk(child, here);
  };
  walk(profile.head, []);
  if (!profiles) return total;
  const top = (map: Map<string, number>, n: number) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([where, bytes]) => `${mib(bytes).padStart(9)}  ${where}`)
      .join("\n");
  mkdirSync(profiles, { recursive: true });
  writeFileSync(
    join(profiles, "allocations.txt"),
    `BY FUNCTION\n${top(bySelf, 40)}\n\nBY STACK\n${top(byStack, 40)}\n`,
  );
  return total;
}

describe.skipIf(!asked)(
  "a very long turn carried on after approval upon approval, followed live",
  () => {
    test(
      "holds no more than a fresh tab on the same conversation, and never crashes",
      async () => {
        if (!browser) throw new Error("no browser");
        reset();
        storeFirstRun();
        // In a browser of its own, so its renderer is the one measured, not the fresh tab's beside
        // it (renderer-memory.ts).
        const measured = await measuredPage("chromium", {
          viewport: { width: 390, height: 844 },
        });
        const { page } = measured;
        let crashed = "";
        page.on("crash", () => {
          crashed = "The page crashed following the turn.";
        });
        page.on("pageerror", (error) =>
          console.error(`page: ${String(error).slice(0, 400)}`),
        );
        const devtools = await page.context().newCDPSession(page);
        await devtools.send("HeapProfiler.startSampling", {
          samplingInterval: 256 * 1024,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
        const memory = measured.watch(500);
        const held: { run: number; bytes: number; joins: number }[] = [];
        const askShown: boolean[] = [];
        let fresh: Page | undefined;
        let cleaned = false;
        const cleanUp = async () => {
          if (cleaned) return;
          cleaned = true;
          memory.stop();
          await devtools.detach().catch(() => {});
          await fresh?.close().catch(() => {});
          await measured.close();
        };
        // Also once the test ends, however it ends: a wait that never comes true never reaches the
        // `finally` below. A second run of it does nothing more.
        atTestEnd(cleanUp);
        try {
          await page.goto(`${origin()}/channel/${CONVERSATION}`);
          await page.waitForSelector("[data-message-id]", { timeout: 60_000 });
          // Settled on the first run, as a page whose person has just allowed its DM.
          await Bun.sleep(1_500);
          const runs = thread.runs.length;
          // For the log below: how long following took, said, never bounded.
          const started = Date.now();
          for (let index = 1; index < runs; index += 1) {
            // The page joins the run the server carries on as it starts, and reads it as it goes: a
            // page that can't keep up holds the gateway back, and meets the test's own timeout
            // ({@link TEST_MS}).
            await carryOn(index, () => crashed !== "");
            if (crashed) break;
            // A beat between runs, as the server takes the next approval and starts again.
            await Bun.sleep(600);
            if (index === Math.floor(runs / 2)) {
              // Half way: the conversation is drawn as it always was, the person's ask still on it.
              askShown.push(
                await page.evaluate(
                  () =>
                    document.querySelector('[data-message-id="ask"]') !== null,
                ),
              );
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, "live-turn-memory-following.png"),
                });
              }
            }
            // While the turn goes on: once it has answered, the page reads its history back.
            if (index < runs - 1 && (index % 5 === 0 || index === runs - 2))
              held.push({
                run: index,
                bytes: await liveHeap(devtools),
                joins: thread.joins.length,
              });
          }
          expect(crashed).toBe("");
          await answerShown(page, ANSWER, 60_000);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, "live-turn-memory-followed.png"),
            });
          }
          const allocated = await allocations(devtools);
          const steps = thread.messages.filter(
            (message) => message.role === "tool",
          ).length;
          const during = held.at(-1)?.bytes ?? 0;
          // Its turn answered, it reads its history back as the person is at its top, as a page
          // opened fresh does: measured once that has settled.
          await historySettled();
          const following = await liveHeap(devtools);
          await snapshot(devtools, "following");
          const followingJoins = thread.joins.slice();
          const olderReads = thread.olderReads;
          // The same conversation, opened fresh.
          fresh = await browser.newPage({
            viewport: { width: 390, height: 844 },
          });
          await fresh.goto(`${origin()}/channel/${CONVERSATION}`);
          await answerShown(fresh, ANSWER, 60_000);
          await historySettled();
          const freshTools = await fresh.context().newCDPSession(fresh);
          const opened = await liveHeap(freshTools);
          await snapshot(freshTools, "fresh");
          await freshTools.detach();
          // The turn's first step, opened on the page that followed it: its result, whole.
          const firstStep = await openFirstStep(page);
          if (shots)
            await page.screenshot({
              path: join(shots, "live-turn-memory-first-step.png"),
            });
          const peak = memory.stop();
          console.log(
            `followed ${runs} runs, ${steps} steps, ${followingJoins.length} joins and ${olderReads} older pages read in ${Math.round((Date.now() - started) / 1000)} s: allocated ${mib(allocated)} (${mib(allocated / Math.max(steps, 1))} a step); JavaScript held ${held.map((each) => `after run ${each.run} ${mib(each.bytes)}`).join(", ")}; at rest after its answer ${mib(following)}, opened fresh ${mib(opened)}; renderer peak ${mib(peak)}`,
          );
          // What following a step costs does not grow with the turn.
          expect(allocated / Math.max(steps, 1)).toBeLessThan(STEP_BYTES);
          expect(peak).toBeLessThan(PEAK_BYTES);
          // It joined each run the server carried on, and asked only for what was new: after its
          // opening, no join replayed the thread from the start.
          expect(followingJoins.length).toBeGreaterThanOrEqual(runs);
          expect(
            followingJoins.slice(1).filter((one) => one.lastSeen === null),
          ).toEqual([]);
          // Drawn as it always was while it ran, and an old step opened reads its result whole.
          expect(askShown).toEqual([true]);
          expect(firstStep).toEqual({ whole: true, cut: false });
          expect(following).toBeLessThan(LIVE_HEAP_BYTES);
          expect(following - opened).toBeLessThan(OVER_FRESH_BYTES);
          // What it held stopped growing with the turn while the turn went on.
          const third = held.find(
            (each) => each.run >= Math.floor(((runs - 1) * 2) / 3),
          );
          if (third) expect(during - third.bytes).toBeLessThan(GROWTH_BYTES);
        } finally {
          await cleanUp();
        }
      },
      TEST_MS,
    );

    /*
     * THE SOAK'S OTHER CONVERSATION, AND THE PACE OF A REAL BOT. The test above sends ten steps a
     * second, so the page drew a batch of steps at once, and what a draw costs was shared between
     * them; and every run of it is short. The soak's tab following the conversation whose first DM was
     * allowed for the conversation (one run of 1,650 steps after it) still allocated 258 MiB a step
     * with the older results cut short: each step drawn on its own, and its sampling profile split
     * between the SDK copying everything the agent held at every event and the transcript reading
     * every step's result again at every draw. Here each step is drawn before the next comes, in one
     * long run, and a step is held to the same budget.
     */
    test(
      "one long run, each step drawn as it comes, costs no more a step as it goes",
      async () => {
        if (!browser) throw new Error("no browser");
        reset("conversation");
        storeFirstRun();
        // In a browser of its own, so its renderer is the one measured (renderer-memory.ts).
        const measured = await measuredPage("chromium", {
          viewport: { width: 390, height: 844 },
        });
        const { page } = measured;
        let crashed = "";
        page.on("crash", () => {
          crashed = "The page crashed following the turn.";
        });
        page.on("pageerror", (error) =>
          console.error(`page: ${String(error).slice(0, 400)}`),
        );
        const devtools = await page.context().newCDPSession(page);
        const memory = measured.watch(500);
        let cleaned = false;
        const cleanUp = async () => {
          if (cleaned) return;
          cleaned = true;
          memory.stop();
          await devtools.detach().catch(() => {});
          await measured.close();
        };
        atTestEnd(cleanUp);
        try {
          await page.goto(`${origin()}/channel/${CONVERSATION}`);
          await page.waitForSelector("[data-message-id]", { timeout: 60_000 });
          await Bun.sleep(1_500);
          await devtools.send("HeapProfiler.startSampling", {
            samplingInterval: 256 * 1024,
            includeObjectsCollectedByMajorGC: true,
            includeObjectsCollectedByMinorGC: true,
          });
          // For the log below: how long following took, said, never bounded.
          const started = Date.now();
          // Each step drawn before the next: a frame after its events have come in.
          const drawn = () =>
            page.evaluate(
              () =>
                new Promise<void>((done) =>
                  requestAnimationFrame(() => setTimeout(done, 0)),
                ),
            );
          // A page that can't keep up meets the test's own timeout ({@link TEST_MS}).
          await carryOn(1, () => crashed !== "", drawn);
          expect(crashed).toBe("");
          await answerShown(page, ANSWER, 60_000);
          const askShown = await page.evaluate(
            () => document.querySelector('[data-message-id="ask"]') !== null,
          );
          const allocated = await allocations(devtools);
          const steps = thread.messages.filter(
            (message) => message.role === "tool",
          ).length;
          const held = await liveHeap(devtools);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, "live-turn-memory-one-run.png"),
            });
          }
          const firstStep = await openFirstStep(page);
          const peak = memory.stop();
          console.log(
            `followed one run of ${steps} steps, each drawn, in ${Math.round((Date.now() - started) / 1000)} s: allocated ${mib(allocated)} (${mib(allocated / Math.max(steps, 1))} a step); JavaScript held ${mib(held)} after its answer; renderer peak ${mib(peak)}`,
          );
          expect(allocated / Math.max(steps, 1)).toBeLessThan(STEP_BYTES);
          expect(peak).toBeLessThan(PEAK_BYTES);
          expect(held).toBeLessThan(LIVE_HEAP_BYTES);
          // Drawn as it always was, the person's ask on it, and an old step opened reads its result whole.
          expect(askShown).toBe(true);
          expect(firstStep).toEqual({ whole: true, cut: false });
        } finally {
          await cleanUp();
        }
      },
      TEST_MS,
    );
  },
);
