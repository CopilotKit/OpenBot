import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { RECONNECTING_LINE } from "@/lib/copilot/reconnecting";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import {
  approvalBody,
  approvalInboxResponse,
  conversationApprovalsPath,
  conversationApprovalsResponse,
} from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * APPROVED CARDS STAY IN THE CONVERSATION, WITH THEIR ANSWER, THROUGH THE RESUME AND AFTER A RELOAD.
 *
 * Found on candidate 5 (staging, 12 Dec 2026), on GPT and on Claude alike, after a person allowed
 * several Slack posts at once (six on PX-51):
 * - every card left the conversation, with no "Allowed once" line where it had been: the answers
 *   folded into the turn's line with the Bot's own steps, and stayed folded after the answer;
 * - the turn's line said "Reconnecting…" for half a minute, on a stream that had not dropped: a run
 *   going that says nothing (a model call) was said as a stream gone;
 * - and the page went back to an older state of the turn for about twenty seconds ("plan 1 of 4",
 *   an early step in progress, the cards gone, "Thinking") while the posts were landing: a join
 *   replayed the run from further back than the page had, and the page drew it again from there.
 *
 * The real conversation in the app's frame (carried-turn.fixture.tsx), against a real HTTP server on
 * this machine that answers at the API's and the runtime's addresses. The runtime speaks plain AG-UI,
 * as any Bot connected to OpenBot does, its events numbered as the gateway numbers them. The run the
 * server carries the conversation on in goes quiet after its first words, as a Bot thinking does, and
 * every join of it while it goes replays it from its start, slowly, as a store behind its stream does.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/approved-cards-stay-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as approved-<step>-<engine>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";
const BOT_ID = "general-assistant";
const CONVERSATION = "launch-conversation";
const THREAD = "launch-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

const ASKED = "Post the call summaries in #launch, #press and #sales.";
const POSTING = "All three are posted. Checking the threads for replies now.";
const ANSWERED = "Done: the summaries are in #launch, #press and #sales.";
const CHANNELS = ["#launch", "#press", "#sales"] as const;
const callOf = (channel: string) => `call-${channel.slice(1)}`;

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** The Bot's three posts, asked for in one breath. */
const POSTS = {
  id: "a-posts",
  role: "assistant",
  content: "",
  toolCalls: CHANNELS.map((channel) => ({
    id: callOf(channel),
    type: "function",
    function: {
      name: "SLACK_SEND_MESSAGE",
      arguments: JSON.stringify({ channel, text: "Call summary" }),
    },
  })),
};
const RESULTS = CHANNELS.map((channel) => ({
  id: `result-${channel.slice(1)}`,
  role: "tool",
  toolCallId: callOf(channel),
  content: JSON.stringify({ ok: true, channel }),
}));

type Request = {
  id: string;
  toolCallId: string;
  channel: string;
  status: "pending" | "approved" | "consumed" | "completed";
  decision?: string;
  decidedAt: string | null;
};

type Scene = {
  stored: unknown[];
  /** What a join replays when no run is going. */
  recorded: unknown[];
  requests: Request[];
  approvals: number;
  going: string | null;
  decided: string[];
  /** Every join of the carried-on run still held open. */
  carried: ReadableStreamDefaultController<Uint8Array>[];
  /** How many times the carried-on run was joined. */
  carriedJoins: number;
  /** Whether the next carried-on run has been joined. */
  nextJoined: boolean;
};
let scene: Scene;

/** An event of a run, numbered and kept under an id as the gateway does. */
const at = (runId: string, seq: number, fields: Record<string, unknown>) => ({
  ...fields,
  threadId: THREAD,
  runId,
  run_id: runId,
  metadata: { cpki_event_id: `${runId}-${seq}`, cpki_event_seq: seq },
});

function freshScene(): Scene {
  const stored = [{ id: "ask", role: "user", content: ASKED }, POSTS];
  return {
    stored,
    recorded: [
      at("run-1", 1, { type: "RUN_STARTED" }),
      at("run-1", 2, { type: "MESSAGES_SNAPSHOT", messages: stored }),
      at("run-1", 3, { type: "RUN_FINISHED" }),
    ],
    requests: CHANNELS.map((channel) => ({
      id: `approval-${channel.slice(1)}`,
      toolCallId: callOf(channel),
      channel,
      status: "pending",
      decidedAt: null,
    })),
    approvals: 0,
    going: null,
    decided: [],
    carried: [],
    carriedJoins: 0,
    nextJoined: false,
  };
}

function letGo() {
  for (const controller of scene.carried) {
    try {
      controller.close();
    } catch {
      // Already closed by the page.
    }
  }
  scene.carried = [];
}

function inbox(): ApprovalQueueData & Partial<ApprovalSettingsData> {
  return {
    enabled: true,
    requests: scene.requests.map((request) => ({
      id: request.id,
      status: request.status,
      createdAt: "2026-12-12T18:00:00.000Z",
      decidedAt: request.decidedAt,
      ...(request.decision ? { decision: request.decision } : {}),
      action: {
        botId: BOT_ID,
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        effect: "write",
        scope: "composio-slack",
        threadId: THREAD,
        toolCallId: request.toolCallId,
        args: { channel: request.channel, text: "Call summary" },
        target: {},
        policy: {
          behaviour: "ask",
          source: "default",
          reason: "Sending something to other people asks you first.",
        },
      },
    })),
    rules: [],
    teamRules: [],
    questions: [],
  } as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frame = (event: unknown) =>
  new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const CARRIED = "carried-on";
/** The carried-on run so far: its start, the thread with the three answers, and its first words. */
const carriedSoFar = () => [
  at(CARRIED, 1, { type: "RUN_STARTED" }),
  at(CARRIED, 2, {
    type: "MESSAGES_SNAPSHOT",
    messages: [...scene.stored, ...RESULTS],
  }),
  at(CARRIED, 3, {
    type: "TEXT_MESSAGE_START",
    messageId: "posting",
    role: "assistant",
  }),
  at(CARRIED, 4, {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "posting",
    delta: POSTING,
  }),
  at(CARRIED, 5, { type: "TEXT_MESSAGE_END", messageId: "posting" }),
];

/**
 * A join of the carried-on run: replayed from its start, then held open while the Bot thinks. The
 * first join hears it at once; each later one is sent its start, and the rest only after a while,
 * as a store that writes behind the stream replays it.
 */
function carriedRun(): Response {
  scene.carriedJoins += 1;
  const later = scene.carriedJoins > 1;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      scene.carried.push(controller);
      const events = carriedSoFar();
      const send = (list: unknown[]) => {
        try {
          for (const event of list) controller.enqueue(frame(event));
        } catch {
          // A join the page already let go of.
        }
      };
      if (!later) return send(events);
      send(events.slice(0, 2));
      setTimeout(() => send(events.slice(2)), 900);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream" },
  });
}

/**
 * The carried-on run ends, and the server carries the next answer on in a run of its own, from the
 * conversation as it stood when the cards were asked: it answers, and ends its step with a snapshot
 * of that and what it added, as a Bot connected over AG-UI does. Older than the screen: it has one
 * post's result, not the others, nor the Bot's words since.
 */
const NEXT = "carried-on-next";
const nextRunEvents = () => [
  at(NEXT, 1, { type: "RUN_STARTED" }),
  at(NEXT, 2, {
    type: "TEXT_MESSAGE_START",
    messageId: "answer",
    role: "assistant",
  }),
  at(NEXT, 3, {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "answer",
    delta: ANSWERED,
  }),
  at(NEXT, 4, { type: "TEXT_MESSAGE_END", messageId: "answer" }),
  at(NEXT, 5, {
    type: "MESSAGES_SNAPSHOT",
    messages: [
      { id: "ask", role: "user", content: ASKED },
      POSTS,
      RESULTS[0],
      { id: "answer", role: "assistant", content: ANSWERED },
    ],
  }),
  at(NEXT, 6, { type: "RUN_FINISHED" }),
];

/** The first carried-on run ends, and the next one is going: a join now follows it. */
function finish() {
  for (const controller of scene.carried) {
    try {
      controller.enqueue(frame(at(CARRIED, 6, { type: "RUN_FINISHED" })));
      controller.close();
    } catch {
      // A join the page already let go of.
    }
  }
  scene.carried = [];
  scene.going = NEXT;
}

/** The next run, as its join hears it whole; once heard, the turn is over on the server. */
function nextRun(): Response {
  const events = nextRunEvents();
  const answeredIn = scene;
  if (scene.nextJoined) return sse(events);
  scene.nextJoined = true;
  setTimeout(() => {
    if (scene !== answeredIn) return;
    scene.stored = [
      ...scene.stored,
      ...RESULTS,
      { id: "posting", role: "assistant", content: POSTING },
      { id: "answer", role: "assistant", content: ANSWERED },
    ];
    scene.recorded = [
      ...carriedSoFar(),
      at(CARRIED, 6, { type: "RUN_FINISHED" }),
      ...events,
    ];
    scene.going = null;
    for (const request of scene.requests) request.status = "completed";
    scene.approvals += 1;
  }, 1_500);
  return sse(events);
}

async function answer(
  request: globalThis.Request,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, inbox());
  if (approvals) return approvals;
  if (path === conversationApprovalsPath(THREAD))
    return conversationApprovalsResponse(inbox().requests);
  const decide = path.match(
    new RegExp(`^${ORGANIZATION}/people/me/approvals/([^/]+)/decide$`),
  );
  if (decide) {
    const { decision } = (await request.json()) as { decision: string };
    const decided = scene.requests.find((each) => each.id === decide[1]);
    if (!decided) return json({ detail: "Not found." }, 404);
    scene.decided.push(decision);
    decided.status = "approved";
    decided.decision = decision;
    decided.decidedAt = new Date().toISOString();
    scene.approvals += 1;
    // Once all three are decided, the server posts them and carries the conversation on.
    const answeredIn = scene;
    if (scene.requests.every((each) => each.status !== "pending"))
      setTimeout(() => {
        if (scene !== answeredIn) return;
        for (const each of scene.requests) each.status = "consumed";
        scene.going = CARRIED;
        scene.approvals += 1;
      }, 300);
    return json(
      approvalBody(inbox().requests.find((each) => each.id === decided.id)),
    );
  }
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    if (scene.going === CARRIED) return carriedRun();
    if (scene.going === NEXT) return nextRun();
    return sse(scene.recorded);
  }
  if (path.endsWith("/run"))
    return json({ detail: "Nothing is sent in this test." }, 409);
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: true });
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "sam",
        name: "Sam Rivera",
        email: "sam.rivera@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.19",
    });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId: THREAD,
        runId: scene.going,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/[^/]+/runs/([^/]+)$`),
  );
  if (ran) {
    const id = decodeURIComponent(ran[1] ?? "");
    const over = id !== scene.going;
    return json({
      run: {
        id,
        outcome: over ? "succeeded" : null,
        endedAt: over ? new Date().toISOString() : null,
      },
    });
  }
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "carried-turn.fixture.tsx")],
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
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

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
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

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

const browsers = new Map<string, Browser>();
let server: Server<undefined> | undefined;
let origin = "";

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/conversation.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      if (path === "/fixture/live")
        return json({ work: [], approvals: scene.approvals });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      return new Response(
        `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

async function shoot(page: Page, name: string) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const card = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

/** The person's answers in view: each "Allowed once" line, drawn and not inside a closed fold. */
const allowedInView = (page: Page) =>
  page
    .locator("summary")
    .filter({ hasText: /^Allowed once:/ })
    .filter({ visible: true })
    .count();

/**
 * Watches every frame, once the three answers and the Bot's first words are in view, for a frame in
 * which any of them is gone again (an older state drawn over newer), and for a frame that says
 * "Reconnecting…". Read with `wentBack`.
 */
async function watchForOlderState(page: Page, words: string) {
  await page.evaluate(
    ({ said, reconnecting }) => {
      const global = window as unknown as {
        wentBack: { older: number; reconnecting: number };
      };
      global.wentBack = { older: 0, reconnecting: 0 };
      let reached = false;
      const allowed = () =>
        [...document.querySelectorAll("summary")].filter(
          (summary) =>
            summary.textContent?.trim().startsWith("Allowed once:") &&
            summary.getClientRects().length > 0,
        ).length;
      const look = () => {
        const text = document.body.innerText;
        const now = allowed() >= 3 && text.includes(said);
        if (now) reached = true;
        else if (reached) global.wentBack.older += 1;
        if (text.includes(reconnecting)) global.wentBack.reconnecting += 1;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    { said: words, reconnecting: RECONNECTING_LINE },
  );
}
const wentBack = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          wentBack: { older: number; reconnecting: number };
        }
      ).wentBack,
  );

const windows = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("approved cards stay in the conversation", () => {
  for (const engine of engines)
    for (const window of windows) {
      const shot = (step: string) =>
        `approved-${step}-${engine}-${window.width}`;

      test(`three cards allowed at once stay as "Allowed once" through the resume and after a reload, in ${engine}, ${window.width}px`, async () => {
        scene = freshScene();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: window,
          reducedMotion: "reduce",
        });
        atTestEnd(async () => {
          letGo();
          await page.close();
        });
        page.on("pageerror", (error) => console.error(error));
        await page.goto(`${origin}/channel/${CONVERSATION}?quietMs=1200`);
        await card(page)
          .nth(2)
          .getByRole("button", { name: "Allow once" })
          .waitFor({ timeout: 20_000 });
        await expectSettled(() => card(page).count()).toBe(3);
        await shoot(page, shot("1-asked"));

        // All three allowed, one after another, as a person does.
        for (let left = 3; left > 0; left -= 1)
          await card(page)
            .first()
            .getByRole("button", { name: "Allow once" })
            .click();
        await expectSettled(() => card(page).count()).toBe(0);
        expect(scene.decided).toEqual([
          "allow_once",
          "allow_once",
          "allow_once",
        ]);

        // The server carries the conversation on: the answers stay, the Bot's words come in.
        await page.getByText(POSTING).first().waitFor({ timeout: 15_000 });
        await watchForOlderState(page, POSTING);
        await expectSettled(() => allowedInView(page)).toBe(3);
        await shoot(page, shot("2-carrying-on"));

        // The Bot thinks, saying nothing, past several quiet periods; each one joins the run again,
        // which replays it from its start, slowly.
        await waitUntil(
          () => scene.carriedJoins >= 3,
          () =>
            `the carried-on run joined again (${scene.carriedJoins} so far)`,
        );
        // at once: counted every frame since the answers came into view.
        expect(await wentBack(page)).toEqual({ older: 0, reconnecting: 0 });
        await shoot(page, shot("3-thinking"));

        // It answers, in the next run the server carries on, which ends on an older snapshot.
        finish();
        await waitUntil(
          () => scene.nextJoined,
          "the next carried-on run joined",
        );
        await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
        await expectSettled(() =>
          page.locator(".tool-line-running").count(),
        ).toBe(0);
        // at once: counted every frame from the answers to the end of the turn.
        expect(await wentBack(page)).toEqual({ older: 0, reconnecting: 0 });
        await shoot(page, shot("4-answered"));

        // Opened again: the answers are where they were, and nothing says the Bot is still on it.
        await page.reload();
        await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
        // In the order it was said: the ask, the answers, the Bot's words, its answer.
        const top = async (text: string) =>
          (await page.getByText(text).first().boundingBox())?.y ?? -1;
        await expectSettled(
          async () => (await top(ASKED)) < (await top(POSTING)),
        ).toBe(true);
        await expectSettled(
          async () => (await top(POSTING)) < (await top(ANSWERED)),
        ).toBe(true);
        await expectSettled(() => allowedInView(page)).toBe(3);
        await expectSettled(() =>
          page.locator(".tool-line-running").count(),
        ).toBe(0);
        await expectSettled(() =>
          page.getByText(RECONNECTING_LINE).count(),
        ).toBe(0);
        // at once: the settled page is no wider than the window.
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
        ).toBe(false);
        await shoot(page, shot("5-reloaded"));
      }, 120_000);
    }
});
