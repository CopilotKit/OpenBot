/**
 * "Let your Bots use this browser" belongs to one OpenBot and one person there. Every test goes the way a person and an
 * OpenBot do: an OpenBot's page asks to connect, the person presses Connect, tasks arrive over HTTP from servers on this
 * computer, and the person answers on the Recorder's own page, all through the router's own listeners.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  BOT_BROWSER_ALARM,
  installBotBrowser,
} from "../src/background/bot-browser";
import { installRouter } from "../src/background/router";
import type {
  BotBrowserState,
  BotConsentState,
  PageResponse,
} from "../src/protocol/messages";
import { IDLE_STATE } from "../src/protocol/messages";
import type {
  RecorderBrowserTask,
  RecorderBrowserTaskResult,
} from "../src/shared/generated/recorder";
import { type ChromeFake, installChromeFake } from "./support/chrome-fake";
import { until } from "./support/until";

const PAGE_TEXT = "Your balance is 4,210 plum tokens";
const SITE = "bank.example";

let fake: ChromeFake;
let stops: (() => void)[];
let openbots: OpenBot[];
/** Set by a test that holds a page's text back: reading the page waits on it. */
let reading: { started: boolean; until: Promise<void> } | null;

type OpenBot = {
  origin: string;
  person: { id: string; name: string; email: string };
  answers: RecorderBrowserTaskResult[];
  consented: (string | null)[];
  polls: () => number;
  ask: () => void;
};

/** An OpenBot: it exchanges connect codes, holds each poll until a Bot asks for something, and keeps the answers. */
function openbot(hostname = "127.0.0.1") {
  const queue: RecorderBrowserTask[] = [];
  const answers: RecorderBrowserTaskResult[] = [];
  const consented: (string | null)[] = [];
  const person = { id: "u1", name: "Sam Ortiz", email: "sam@example.test" };
  let connections = 0;
  let polls = 0;
  const server = Bun.serve({
    hostname,
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/recorder-connections")) {
        connections += 1;
        return Response.json({
          token: `obr_${connections}`,
          connection: { id: `c${connections}` },
          user: { ...person },
        });
      }
      if (url.pathname.endsWith("/browser-tasks/next")) {
        consented.push(url.searchParams.get("consented"));
        polls += 1;
        while (queue.length === 0 && !request.signal.aborted)
          await Bun.sleep(5);
        polls -= 1;
        const task = request.signal.aborted ? undefined : queue.shift();
        return task ? Response.json(task) : new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/result"))
        answers.push((await request.json()) as RecorderBrowserTaskResult);
      return new Response(null, { status: 204 });
    },
  });
  stops.push(() => server.stop(true));
  const bot: OpenBot = {
    origin: server.url.origin,
    person,
    answers,
    /** What each poll said of the person's consent. */
    consented,
    /** How many polls it holds now. */
    polls: () => polls,
    /** A Bot asks to open a page: the same task and conversation ids from every OpenBot, which choose them freely. */
    ask() {
      queue.push({
        id: "11111111-1111-4111-8111-111111111111",
        sessionId: "conversation-1",
        botName: "Research Bot",
        action: "open",
        site: SITE,
        url: `https://${SITE}/account`,
        leaseMs: 60_000,
        expiresAt: Date.now() + 60_000,
      });
    },
  };
  openbots.push(bot);
  return bot;
}

/** The service worker's start, as background/index.ts wires these two parts. */
function startWorker() {
  const botBrowser = installBotBrowser({
    held: async () => false,
    connectionLost: async () => {},
  });
  installRouter({
    page: async () => ({ ok: true }),
    external: async () => ({ ok: true }),
    contentPort: () => {},
    offscreenPort: () => {},
    current: async () => IDLE_STATE,
    connected: async () => {},
    disconnected: async () => {},
    connectionLost: async () => {},
    botBrowser,
  } as Parameters<typeof installRouter>[0]);
}

const send = (message: object) =>
  fake.sendFromPage(message) as Promise<PageResponse>;

/** Waits until no OpenBot but `connected` holds a poll. These OpenBots give a task to whichever poll looks first, so a
 * dropped poll one still held could take the next task with it. */
const droppedPollsEnded = (connected?: OpenBot) =>
  until(
    () => openbots.every((bot) => bot === connected || bot.polls() === 0),
    "the end of the dropped polls",
  );

async function connect(to: OpenBot): Promise<void> {
  expect(
    await fake.sendExternal(
      { type: "openbot.connect", code: "obc_code" },
      { origin: to.origin },
    ),
  ).toMatchObject({ ok: true });
  expect(
    await send({
      type: "page.connect.decide",
      approve: true,
      label: "Chrome",
      origin: to.origin,
    }),
  ).toMatchObject({ ok: true });
  await droppedPollsEnded(to);
}

async function disconnect(): Promise<void> {
  await send({ type: "page.disconnect" });
  await droppedPollsEnded();
}

async function question() {
  const answer = (await send({
    type: "page.browser.consent.pending",
  })) as BotConsentState;
  return answer.consent;
}

const answerQuestion = (asked: object | null, allow: boolean) =>
  send({ ...asked, type: "page.browser.consent", allow });

/** Waits until the OpenBot's task either put a question to the person or was answered, and says which. */
async function outcome(of: OpenBot): Promise<{
  asked?: NonNullable<BotConsentState["consent"]>;
  answer?: RecorderBrowserTaskResult;
}> {
  const before = of.answers.length;
  return until(async () => {
    const asked = await question();
    if (asked) return { asked };
    const answer = of.answers[before];
    // Its next poll is open, so the test goes on from the same place every time.
    return answer && of.polls() === 1 ? { answer } : null;
  }, "a question or an answer");
}

/** The person allows the first OpenBot, whose Bot then reads the page. */
async function allowOn(first: OpenBot): Promise<void> {
  first.ask();
  await connect(first);
  const asked = await until(question, "the first OpenBot's question");
  await answerQuestion(asked, true);
  await until(() => first.answers.length === 1, "the first OpenBot's answer");
  expect(first.answers[0]?.page?.text).toBe(PAGE_TEXT);
  await until(() => first.polls() === 1, "the first OpenBot's next poll");
}

beforeEach(() => {
  fake = installChromeFake();
  stops = [];
  openbots = [];
  reading = null;
  const api = fake.apis["service-worker"];
  const create = api.tabs.create.bind(api.tabs);
  // The fake opens a tab and leaves its loading to the test: here every page has loaded at once.
  Object.assign(api.tabs, {
    group: async () => 1,
    create: async (props: chrome.tabs.CreateProperties) =>
      Object.assign(await create(props), { status: "complete" }),
  });
  Object.assign(api.scripting, {
    executeScript: async (injection: { args?: unknown[] }) => {
      const [arg] = injection.args ?? [];
      if ((arg as { op?: string } | undefined)?.op !== "read") return [];
      if (reading) {
        reading.started = true;
        await reading.until;
      }
      return [
        {
          result: {
            url: `https://${SITE}/account`,
            title: "Account",
            text: PAGE_TEXT,
            elements: [],
          },
        },
      ];
    },
  });
});

afterEach(async () => {
  // Nothing is connected any more, so the loop ends with the test: clearing the alarm is the last thing it does.
  await fake.apis["service-worker"].storage.local.remove("connection");
  while (fake.alarms.created.has(BOT_BROWSER_ALARM)) await Bun.sleep(1);
  for (const stop of stops) stop();
  fake.uninstall();
});

for (const [where, hostname] of [
  ["the same host on another port", "127.0.0.1"],
  ["another host", "[::1]"],
] as const)
  test(`an OpenBot at ${where} asks for itself`, async () => {
    const first = openbot();
    const second = openbot(hostname);
    startWorker();
    await allowOn(first);
    await disconnect();

    second.ask();
    await connect(second);
    const got = await outcome(second);
    expect(second.answers).toEqual([]);
    // The question names the OpenBot that asks, with its scheme and port.
    expect(got.asked?.openbot).toBe(second.origin);
    expect(second.consented).toEqual(["false"]);

    await answerQuestion(got.asked ?? null, false);
    await until(() => second.answers.length === 1, "the declined answer");
    expect(second.answers).toEqual([{ outcome: "declined" }]);
  });

test("another person on the same OpenBot is asked for themselves", async () => {
  const server = openbot();
  startWorker();
  await allowOn(server);
  await disconnect();

  server.person.id = "u2";
  server.ask();
  await connect(server);
  expect(await outcome(server)).toHaveProperty("asked");
});

test("connecting to the same OpenBot again asks nothing, also after another one in between", async () => {
  const first = openbot();
  const second = openbot();
  startWorker();
  await allowOn(first);

  await disconnect();
  first.ask();
  await connect(first);
  expect(await outcome(first)).toMatchObject({ answer: { outcome: "done" } });

  await connect(second);
  first.ask();
  await connect(first);
  expect(await outcome(first)).toMatchObject({ answer: { outcome: "done" } });
});

test("a consent an older version stored counts for no OpenBot and is removed at the start", async () => {
  fake.storage.local.set("botBrowser", "on");
  const server = openbot();
  startWorker();
  await until(
    () => !fake.storage.local.has("botBrowser"),
    "the old consent's removal",
  );
  server.ask();
  await connect(server);
  expect(await outcome(server)).toHaveProperty("asked");
  expect(server.consented).toEqual(["false"]);
});

test("a consent that can't be read is none", async () => {
  const server = openbot();
  startWorker();
  await allowOn(server);
  const said = spyOn(console, "error").mockImplementation(() => {});
  const local = fake.apis["service-worker"].storage.local;
  const get = local.get.bind(local) as (keys: unknown) => Promise<object>;
  Object.assign(local, {
    get: async (keys: unknown) => {
      if (keys === "botBrowser") throw new Error("Corruption: block checksum");
      return get(keys);
    },
  });
  try {
    await disconnect();
    server.ask();
    await connect(server);
    expect(await outcome(server)).toHaveProperty("asked");
    expect(server.answers).toHaveLength(1);
  } finally {
    Object.assign(local, { get });
    said.mockRestore();
  }
});

test("an answer to the last OpenBot's question counts for nobody", async () => {
  const first = openbot();
  const second = openbot();
  startWorker();
  first.ask();
  await connect(first);
  const old = await until(question, "the first OpenBot's question");

  // The person connects to another OpenBot with the question still open, then presses Allow on the old page.
  second.ask();
  await connect(second);
  const asked = await until(async () => {
    const now = await question();
    return now && now.openbot !== old.openbot ? now : null;
  }, "the second OpenBot's question");
  expect(await answerQuestion(old, true)).toMatchObject({ ok: false });

  expect(await question()).toEqual(asked);
  const state = (await send({ type: "page.browser" })) as BotBrowserState;
  expect(state.browser.allowed).toBe(false);
  expect(first.answers).toEqual([]);
  expect(second.answers).toEqual([]);

  await disconnect();
  first.ask();
  await connect(first);
  expect(await outcome(first)).toHaveProperty("asked");
});

test("the switch in a page opened for the last OpenBot turns nothing on for the next", async () => {
  const first = openbot();
  const second = openbot();
  startWorker();
  await connect(first);
  const { browser } = (await send({ type: "page.browser" })) as BotBrowserState;
  await connect(second);
  const { allowed: _, sessions: __, ...shown } = browser;
  expect(
    await send({ ...shown, type: "page.browser.allow", on: true }),
  ).toMatchObject({ ok: false });
  second.ask();
  expect(await outcome(second)).toHaveProperty("asked");
});

test("disconnecting ends a running task: the page it reads goes to nobody", async () => {
  const first = openbot();
  const second = openbot();
  startWorker();
  await allowOn(first);
  let release = () => {};
  reading = {
    started: false,
    until: new Promise((resolve) => {
      release = resolve;
    }),
  };
  first.ask();
  await until(() => reading?.started, "the page being read");
  await disconnect();
  await connect(second);
  release();
  reading = null;
  // The second OpenBot's own task comes after whatever the first one's still did.
  second.ask();
  expect(await outcome(second)).toHaveProperty("asked");
  expect(first.answers).toHaveLength(1);
  expect(second.answers).toEqual([]);
});
