import { afterEach, expect, jest, test } from "bun:test";
import {
  askRunEnding,
  askRunLiveness,
  endedWhole,
  type RunLiveness,
  watchQuietRun,
} from "@/lib/copilot/quiet-run";

/*
 * FOUND IN TESTING, with the service that carries a conversation's events frozen mid-run. The reply
 * stopped half written and the step said "Running", with Stop up, for as long as anybody watched:
 * the server had given the run up, and nothing could tell this browser. A quiet run is now asked
 * about, and ended on the server's answer, never on the quiet alone.
 */

const later = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const RUN_STATUS =
  "/api/v2/organizations/default/conversations/channel_1/run-status";

/**
 * What the API's getConversationRunStatus answers, with a run going or without. A conversation no
 * Bot has run in yet answers no run and no last run, as a 200 like any other.
 */
const joined = (runId: string | null) =>
  Response.json({
    runId,
    lastRun: runId ? { id: runId, outcome: null, endedAt: null } : null,
  });

/** A refusal as the API answers one: problem details, with its stable code. */
const problem = (status: number, code: string) =>
  new Response(
    JSON.stringify({
      status,
      code,
      title: code,
      detail: "No.",
      type: "about:blank",
    }),
    { status, headers: { "content-type": "application/problem+json" } },
  );

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.useRealTimers();
});

/**
 * Bun's fake clock for one test: time moves only when the test moves it, so "asked a moment later,
 * not a whole quiet period later" is an exact claim about the delay the watch asked for, not a bound
 * on how long a loaded machine took (tests/real-clock-bounds.test.ts).
 */
function fakeClock() {
  jest.useFakeTimers();
  /** Lets every promise that is due run, without moving the clock. */
  const settle = async () => {
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
  };
  return {
    settle,
    /**
     * A millisecond at a time, settling between: one long `advanceTimersByTime` runs every timer
     * due before any promise a timer started, so what that promise schedules would start late.
     */
    async advance(ms: number) {
      await settle();
      for (let moved = 0; moved < ms; moved += 1) {
        jest.advanceTimersByTime(1);
        await settle();
      }
    },
    /** Moves the clock a millisecond at a time until `promise` settles, and gives its value. */
    async until<T>(promise: Promise<T>, withinMs = 60_000): Promise<T> {
      let out: { value: T } | undefined;
      void promise.then((value) => {
        out = { value };
      });
      for (let moved = 0; !out && moved <= withinMs; moved += 1) {
        await settle();
        if (!out) jest.advanceTimersByTime(1);
      }
      await settle();
      if (!out)
        throw new Error(`Not settled within ${withinMs} ms on the fake clock.`);
      return out.value;
    },
  };
}

/** The server, at the API's run-status operation, answering as it does. */
function server(answer: () => Promise<Response>) {
  const asked: { path: string; method: string; key: string | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({
      path: String(input),
      method: init?.method ?? "GET",
      key: new Headers(init?.headers).get("idempotency-key"),
    });
    return answer();
  }) as typeof fetch;
  return asked;
}

test("the server's answer says whether a conversation still has a run going", async () => {
  const asked = server(async () => joined("run-7"));
  expect(await askRunLiveness("channel_1")).toBe("live");
  /*
   * Asked with a read, never a write. FOUND ON STAGING, 1 JAN 2027: it asked by making a join token,
   * which a conversation nobody had run in yet (every new chat, at its first message) refused with a
   * 409 the browser logged as an error. A read answers that ordinary state as a 200.
   */
  expect(asked).toHaveLength(1);
  expect(asked[0]?.path).toBe(RUN_STATUS);
  expect(asked[0]?.method).toBe("GET");
  expect(asked[0]?.key).toBeNull();

  // No run named: the conversation has none going, as one no Bot has run in yet says too.
  const fresh = server(async () => joined(null));
  expect(await askRunLiveness("channel_1")).toBe("over");
  expect(fresh.map((one) => one.method)).toEqual(["GET"]);
  // A server that refuses it as not started (as a join token was) still means none is going.
  server(async () => problem(409, "CONVERSATION_NOT_STARTED"));
  expect(await askRunLiveness("channel_1")).toBe("over");

  // It could not say, as while the service behind it does not answer.
  server(async () => problem(502, "LIVE_CHANNELS_UNAVAILABLE"));
  expect(await askRunLiveness("channel_1")).toBe("unreachable");
  // Any other refusal is not an answer about the run either.
  server(async () => problem(404, "CONVERSATION_NOT_FOUND"));
  expect(await askRunLiveness("channel_1")).toBe("unreachable");
  server(async () => {
    throw new TypeError("Failed to fetch");
  });
  expect(await askRunLiveness("channel_1")).toBe("unreachable");
});

test("a server from before the read is asked the way it was, by join token", async () => {
  // It doesn't know the read's address, so it answers 404 with no conversation named.
  const asked = server(async () =>
    asked.length === 1
      ? problem(404, "NOT_FOUND")
      : Response.json({ joinToken: "t", threadId: "thread_1", runId: "run-7" }),
  );
  expect(await askRunLiveness("channel_1")).toBe("live");
  expect(asked.map((one) => [one.method, one.path.split("/").pop()])).toEqual([
    ["GET", "run-status"],
    ["POST", "join-tokens"],
  ]);
  expect(asked[1]?.key).not.toBeNull();
  // A fresh conversation there is refused as before, and is still no run going.
  const fresh = server(async () =>
    fresh.length === 1
      ? problem(405, "METHOD_NOT_ALLOWED")
      : problem(409, "CONVERSATION_NOT_STARTED"),
  );
  expect(await askRunLiveness("channel_1")).toBe("over");
  // A conversation that isn't there is not asked about again.
  const gone = server(async () => problem(404, "CONVERSATION_NOT_FOUND"));
  expect(await askRunLiveness("channel_1")).toBe("unreachable");
  expect(gone).toHaveLength(1);
});

test("a server that never answers, as with the service behind it frozen, has not answered", async () => {
  server(() => new Promise<Response>(() => {}));
  // Given up at answerMs, not before and not after.
  const clock = fakeClock();
  let said: RunLiveness | undefined;
  void askRunLiveness("channel_1", { answerMs: 40 }).then((answer) => {
    said = answer;
  });
  await clock.advance(39);
  expect(said).toBeUndefined();
  await clock.advance(1);
  expect(said).toBe("unreachable");
});

test("a quiet run is asked about, kept while the server says it is going, and ended when it says it is not", async () => {
  const answers: RunLiveness[] = ["live", "live", "over"];
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    ask: async () => {
      asked += 1;
      return answers.shift() ?? "over";
    },
  });
  expect(await watch.over).toBe("over");
  // Alive but quiet twice over, and still waited for.
  expect(asked).toBe(3);
});

/*
 * FOUND ON OPENBOT CLOUD, in a phone's browser: a run the server said was going for thirteen minutes,
 * of which nothing reached the page after its first minute. A watch told to look for that ends
 * `silent` once the server says the run is going with nothing heard, so the page can join again.
 */
test("a run the server says is going, with nothing of it heard, ends the watch as silent when asked to", async () => {
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    silentAfter: 2,
    ask: async () => {
      asked += 1;
      return "live";
    },
  });
  expect(await watch.over).toBe("silent");
  expect(asked).toBe(2);

  // Anything heard between the asks starts the count over.
  let between = 0;
  const speaking = watchQuietRun({
    quietMs: 20,
    silentAfter: 2,
    ask: async () => {
      between += 1;
      if (between === 1) setTimeout(() => speaking.heard(), 5);
      return "live";
    },
  });
  expect(await speaking.over).toBe("silent");
  expect(between).toBe(3);

  // Not asked to look for it: a run going is waited on for as long as the server says so.
  const answers: RunLiveness[] = ["live", "live", "live", "over"];
  const waiting = watchQuietRun({
    quietMs: 20,
    ask: async () => answers.shift() ?? "over",
  });
  expect(await waiting.over).toBe("over");
});

/*
 * FOUND ON OPENBOT CLOUD. A long answer went quiet on a slow app, the one ask about it never reached
 * a server, and the turn ended "lost touch" with the run still going.
 */
test("an ask the server could not answer is asked again, and the run that is still going is kept", async () => {
  const answers: RunLiveness[] = ["unreachable", "unreachable", "live", "over"];
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    retryMs: 5,
    ask: async () => {
      asked += 1;
      return answers.shift() ?? "over";
    },
  });
  expect(await watch.over).toBe("over");
  expect(asked).toBe(4);
});

test("a server that answers none of the asks in a row ends the turn as unreachable", async () => {
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    retryMs: 5,
    ask: async () => {
      asked += 1;
      return "unreachable";
    },
  });
  expect(await watch.over).toBe("unreachable");
  expect(asked).toBe(3);
});

test("a run that keeps speaking is never asked about, and nothing is asked once it stops being watched", async () => {
  // On the fake clock: on the real one, a loaded machine could stretch a 10 ms gap past the quiet
  // period, and the run would be asked about for a quiet it never had.
  const clock = fakeClock();
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 30,
    ask: async () => {
      asked += 1;
      return "over";
    },
  });
  for (let index = 0; index < 8; index += 1) {
    await clock.advance(10);
    watch.heard();
  }
  expect(asked).toBe(0);
  watch.stop();
  await clock.advance(80);
  expect(asked).toBe(0);
});

test("between a turn's runs, with the turn in this browser's hands, no run going is not the end", async () => {
  let asked = 0;
  let settled: string | undefined;
  const watch = watchQuietRun({
    quietMs: 20,
    ask: async () => {
      asked += 1;
      return "over";
    },
  });
  void watch.over.then((outcome) => {
    settled = outcome;
  });
  // The server's run ended on a step the browser takes: quiet here is not a run gone missing, and
  // a server that says it has no run going is still there to take the step.
  watch.rest();
  await later(90);
  expect(asked).toBeGreaterThan(0);
  expect(settled).toBeUndefined();
  // The next run speaks, then goes quiet for good.
  watch.heard();
  expect(await watch.over).toBe("over");
});

/*
 * FOUND ON A PERSON'S 1.1.2 DESKTOP. The server stopped in the middle of a long turn of file saves,
 * while the browser was taking a save itself, and Docker started it again. Resting, the watch asked
 * nothing, so the turn sat on "Thinking" for good with the person's next message queued behind it.
 */
test("a server that stops answering while the browser takes a step ends the turn", async () => {
  const answers: RunLiveness[] = ["over", "unreachable"];
  const watch = watchQuietRun({
    quietMs: 20,
    retryMs: 5,
    ask: async () => answers.shift() ?? "unreachable",
  });
  watch.rest();
  expect(await watch.over).toBe("unreachable");
});

test("an answer about a run that spoke while the runtime was being asked is not taken", async () => {
  const clock = fakeClock();
  let release: (answer: RunLiveness) => void = () => {};
  let asked = 0;
  let settled: string | undefined;
  const watch = watchQuietRun({
    quietMs: 20,
    ask: () => {
      asked += 1;
      return asked === 1
        ? new Promise<RunLiveness>((resolve) => {
            release = resolve;
          })
        : Promise.resolve("live" as const);
    },
  });
  void watch.over.then((outcome) => {
    settled = outcome;
  });
  await clock.advance(40);
  expect(asked).toBe(1);
  // It speaks while the first question is still out, and the answer then says it had no run.
  watch.heard();
  release("over");
  await clock.advance(10);
  expect(settled).toBeUndefined();
  watch.stop();
});

/*
 * FOUND ON OPENBOT CLOUD, in a phone's web view. The phone slept through the end of a long answer,
 * and woke with the watch's time long up: the server was asked at once, before the socket could
 * connect again and bring the rest, and the turn ended as if the Bot had stopped.
 */
test("a page shown again gives its socket a moment, and an answer about the time it slept is not taken", async () => {
  const clock = fakeClock();
  let wake: () => void = () => {};
  let release: (answer: RunLiveness) => void = () => {};
  let asked = 0;
  let settled: string | undefined;
  const watch = watchQuietRun({
    quietMs: 40,
    wakeMs: 30,
    onWake: (woke) => {
      wake = woke;
      return () => {
        wake = () => {};
      };
    },
    ask: () => {
      asked += 1;
      return new Promise<RunLiveness>((resolve) => {
        release = resolve;
      });
    },
  });
  void watch.over.then((outcome) => {
    settled = outcome;
  });
  // Shown again before the quiet ran out: the socket is given its moment, so nothing is asked yet.
  await clock.advance(25);
  wake();
  await clock.advance(20);
  expect(asked).toBe(0);
  // Asked once that moment is up, and shown again while the answer is on its way.
  await clock.advance(30);
  expect(asked).toBe(1);
  wake();
  release("over");
  await clock.advance(10);
  expect(settled).toBeUndefined();
  // Asked again a moment later, and that answer is taken.
  await clock.advance(40);
  expect(asked).toBe(2);
  release("over");
  expect(await watch.over).toBe("over");
});

/*
 * FOUND ON OPENBOT CLOUD, in Safari on a phone. A person sent a message and went to another app for
 * a few seconds; the run finished on the server in 39 seconds, and nothing more of it reached the
 * page. Shown again four minutes later, the watch's time was long up, so it asked the moment the page
 * woke, and the page being shown while that answer was on its way threw the answer away. It then
 * waited a whole quiet period (45 seconds) before asking again, with two of five steps, "Thinking"
 * and Stop on the screen all that time. A page shown again now asks a moment later instead.
 */
test("a page that slept through the end of its run asks the server a moment after it is shown, not a whole quiet period later", async () => {
  const clock = fakeClock();
  let wake: () => void = () => {};
  const asks: number[] = [];
  const answers: Array<(answer: RunLiveness) => void> = [];
  const watch = watchQuietRun({
    quietMs: 400,
    wakeMs: 20,
    onWake: (woke) => {
      wake = woke;
      return () => {
        wake = () => {};
      };
    },
    ask: () => {
      asks.push(Date.now());
      return new Promise<RunLiveness>((resolve) => answers.push(resolve));
    },
  });
  // Asleep past the quiet period: the watch's own time runs out and it asks.
  await clock.advance(410);
  expect(asks).toHaveLength(1);
  // The page is shown while that ask is out, and its answer comes back: about the time asleep.
  const shown = Date.now();
  wake();
  answers[0]?.("over");
  // The server is asked again a moment (wakeMs) after the page is shown, and that answer ends the
  // watch.
  await clock.advance(60);
  expect(asks).toHaveLength(2);
  expect((asks[1] ?? Number.POSITIVE_INFINITY) - shown).toBe(20);
  answers[1]?.("over");
  expect(await watch.over).toBe("over");

  // Shown again with no ask out: asked a moment later too, not a whole quiet period later.
  let wakeAgain: () => void = () => {};
  const asked: number[] = [];
  const next = watchQuietRun({
    quietMs: 400,
    wakeMs: 20,
    onWake: (woke) => {
      wakeAgain = woke;
      return () => {};
    },
    ask: async () => {
      asked.push(Date.now());
      return "over";
    },
  });
  const shownAgain = Date.now();
  wakeAgain();
  expect(await clock.until(next.over)).toBe("over");
  expect((asked[0] ?? Number.POSITIVE_INFINITY) - shownAgain).toBe(20);
});

/*
 * FOUND BY TYLER, reading 1.2.7 after a garbled reply on OpenBot Cloud: the ask a moment after the
 * page was shown again heard "going", ended the watch as silent, and the page joined the thread in
 * the middle of the reply while its socket was still coming back, a second join it did not need. A
 * run still going is asked about again a whole quiet period later.
 */
test("a page shown again that finds its run still going waits a whole quiet period, not joining again", async () => {
  const clock = fakeClock();
  let wake: () => void = () => {};
  const asks: number[] = [];
  let settled: string | undefined;
  const watch = watchQuietRun({
    quietMs: 300,
    wakeMs: 20,
    silentAfter: 1,
    onWake: (woke) => {
      wake = woke;
      return () => {};
    },
    ask: async () => {
      asks.push(Date.now());
      return "live";
    },
  });
  void watch.over.then((outcome) => {
    settled = outcome;
  });
  const shown = Date.now();
  wake();
  // Asked a moment (wakeMs) after the page is shown, and the run is going: not silent, not joined
  // again.
  await clock.advance(120);
  expect(asks).toHaveLength(1);
  expect(asks[0]! - shown).toBe(20);
  expect(settled).toBeUndefined();
  // A whole quiet period later, with still nothing heard, it is: the page joins again then.
  expect(await clock.until(watch.over)).toBe("silent");
  expect(asks).toHaveLength(2);
  expect(asks[1]! - asks[0]!).toBe(300);

  // Shown again while an ask is out: the ask a moment later is a wake's too.
  let wakeAgain: () => void = () => {};
  let release: (answer: RunLiveness) => void = () => {};
  const asked: number[] = [];
  let ended: string | undefined;
  const next = watchQuietRun({
    quietMs: 60,
    wakeMs: 20,
    silentAfter: 1,
    onWake: (woke) => {
      wakeAgain = woke;
      return () => {};
    },
    ask: () => {
      asked.push(Date.now());
      return asked.length === 1
        ? new Promise<RunLiveness>((resolve) => {
            release = resolve;
          })
        : Promise.resolve("live" as const);
    },
  });
  void next.over.then((outcome) => {
    ended = outcome;
  });
  await clock.advance(80);
  expect(asked).toHaveLength(1);
  wakeAgain();
  release("live");
  await clock.advance(40);
  expect(asked).toHaveLength(2);
  expect(ended).toBeUndefined();
  next.stop();
});

/*
 * FOUND BY THE NIGHTLY SOAK against Intelligence staging: a run's socket dropped, came back only on
 * the join token it had already spent, and was refused; the page joined again only when its quiet
 * watch asked, 28 seconds after the run ended. The socket gone is now asked about at once, and a run
 * going is joined again with a fresh token. Not a socket that came back and is heard (#2754's rule),
 * and an ask nobody answered changes nothing: the quiet watch goes on as it was.
 */
test("a run whose socket is gone is joined again at once, unless the run is heard again first", async () => {
  const clock = fakeClock();
  /** A socket watched as `realtime-trouble.ts` watches it, gone or back as the test says. */
  const socket = () => {
    let trouble: () => void = () => {};
    let down = false;
    return {
      realtime: {
        watch: (said: () => void) => {
          trouble = said;
          return () => {};
        },
        down: () => down,
      },
      drop: () => {
        down = true;
        trouble();
      },
      back: () => {
        down = false;
      },
    };
  };

  // Gone, and the run is going: joined again a moment later, not a whole quiet period later.
  const gone = socket();
  const asks: number[] = [];
  const watch = watchQuietRun({
    quietMs: 5_000,
    troubleMs: 20,
    silentAfter: 1,
    onWake: () => () => {},
    realtime: gone.realtime,
    ask: async () => {
      asks.push(Date.now());
      return "live";
    },
  });
  const dropped = Date.now();
  gone.drop();
  expect(await clock.until(watch.over)).toBe("silent");
  expect(asks).toHaveLength(1);
  // troubleMs after the drop, not the quiet period's 5 s.
  expect(asks[0]! - dropped).toBe(20);

  // Gone, and the run ended meanwhile: read back at once.
  const ended = socket();
  const over = watchQuietRun({
    quietMs: 5_000,
    troubleMs: 20,
    silentAfter: 1,
    onWake: () => () => {},
    realtime: ended.realtime,
    ask: async () => "over",
  });
  ended.drop();
  expect(await clock.until(over.over)).toBe("over");

  // Back by itself and heard before the ask: nothing is asked, nothing joined again.
  const back = socket();
  let asked = 0;
  let settled: string | undefined;
  const heard = watchQuietRun({
    quietMs: 5_000,
    troubleMs: 40,
    silentAfter: 1,
    onWake: () => () => {},
    realtime: back.realtime,
    ask: async () => {
      asked += 1;
      await later(50);
      return "live";
    },
  });
  void heard.over.then((outcome) => {
    settled = outcome;
  });
  back.drop();
  heard.heard();
  await clock.advance(120);
  expect(asked).toBe(0);
  expect(settled).toBeUndefined();

  // Back by itself while the server was asked, with the run going: not joined again either.
  back.drop();
  await clock.advance(60);
  back.back();
  await clock.advance(120);
  expect(asked).toBe(1);
  expect(settled).toBeUndefined();
  heard.stop();

  // Gone, and the server doesn't answer: nothing ends, and the quiet watch goes on as it was.
  const lost = socket();
  let unanswered = 0;
  let lostSettled: string | undefined;
  const quiet = watchQuietRun({
    quietMs: 5_000,
    troubleMs: 20,
    silentAfter: 1,
    onWake: () => () => {},
    realtime: lost.realtime,
    ask: async () => {
      unanswered += 1;
      return "unreachable";
    },
  });
  void quiet.over.then((outcome) => {
    lostSettled = outcome;
  });
  lost.drop();
  await clock.advance(120);
  expect(unanswered).toBe(1);
  expect(lostSettled).toBeUndefined();
  quiet.stop();
});

test("how a run ended is read from the server, and only a run that finished counts as finished", async () => {
  const RUN =
    "/api/v2/organizations/default/conversations/channel_1/runs/run-7";
  const ended = (outcome: string | null) =>
    Response.json({
      run: {
        id: "run-7",
        outcome,
        endedAt: outcome ? "2026-11-25T18:16:00.000Z" : null,
      },
    });
  const asked = server(async () => ended("succeeded"));
  expect(await askRunEnding("channel_1", "run-7")).toBe("finished");
  // Asked through the API's getConversationRun, a read.
  expect(asked[0]?.path).toBe(RUN);
  expect(asked[0]?.method).toBe("GET");

  server(async () => ended("failed"));
  expect(await askRunEnding("channel_1", "run-7")).toBe("stopped");
  // Stopped, by the person or on the server: its own ending, said as a stop (NX-23).
  server(async () => ended("cancelled"));
  expect(await askRunEnding("channel_1", "run-7")).toBe("cancelled");
  /*
   * A run that ended to ask the person (an approval card, a question) waits on them: it never stopped.
   * FOUND IN THE SIDE BY SIDE WITH CLAUDE: read as stopped, the conversation said "The Bot stopped
   * before it finished", with Continue, above the card that was waiting for the person.
   */
  server(async () => ended("interrupted"));
  const waiting = await askRunEnding("channel_1", "run-7");
  expect(waiting).toBe("waiting");
  expect(endedWhole(waiting)).toBe(true);
  expect(endedWhole("stopped")).toBe(false);
  // A word this app doesn't know yet says nothing it can act on.
  server(async () => ended("paused"));
  expect(await askRunEnding("channel_1", "run-7")).toBe("unknown");

  // Kept no ending yet: asked once more, and the second answer stands.
  const answers = [ended(null), ended("succeeded")];
  const twice = server(async () => answers.shift() ?? ended(null));
  expect(await askRunEnding("channel_1", "run-7", { retryMs: 5 })).toBe(
    "finished",
  );
  expect(twice).toHaveLength(2);
  // Not found every time, as from a server that keeps no endings: it can't say.
  const notFound = server(async () =>
    problem(404, "CONVERSATION_RUN_NOT_FOUND"),
  );
  expect(
    await askRunEnding("channel_1", "run-7", { retryMs: 5, laterMs: 5 }),
  ).toBe("unknown");
  expect(notFound).toHaveLength(4);
  // A refusal that is about the asker, not the server, is not asked again.
  const refused = server(async () => problem(403, "FORBIDDEN"));
  expect(await askRunEnding("channel_1", "run-7")).toBe("unknown");
  expect(refused).toHaveLength(1);
  server(async () => problem(502, "SERVER_ERROR"));
  expect(
    await askRunEnding("channel_1", "run-7", { retryMs: 5, laterMs: 5 }),
  ).toBe("unknown");
  server(() => new Promise<Response>(() => {}));
  expect(
    await askRunEnding("channel_1", "run-7", {
      answerMs: 40,
      retryMs: 5,
      laterMs: 5,
    }),
  ).toBe("unknown");
});

/*
 * FOUND ON OPENBOT CLOUD. While a Bot's subagents worked, the server took 10 to 30 seconds to
 * answer anything, and wrote a run's ending late. The page asked how a run that had succeeded ended,
 * was told nothing in time, and said the Bot had stopped.
 */
test("a server slow to answer, or slow to write a run's ending, is asked again until it says", async () => {
  const ended = (outcome: string | null) =>
    Response.json({
      run: {
        id: "run-7",
        outcome,
        endedAt: outcome ? "2026-11-30T00:16:38.000Z" : null,
      },
    });
  const quick = { retryMs: 5, laterMs: 5 };

  // No ending yet three times over, the last a while after the run ended, and then the ending.
  const late = [ended(null), ended(null), ended(null), ended("succeeded")];
  const written = server(async () => late.shift() ?? ended(null));
  expect(await askRunEnding("channel_1", "run-7", quick)).toBe("finished");
  expect(written).toHaveLength(4);

  // An ask the server failed, and one it did not answer in time, are asked again.
  let asked = 0;
  server(async () => {
    asked += 1;
    if (asked === 1) return problem(503, "SERVER_ERROR");
    if (asked === 2) return new Promise<Response>(() => {});
    return ended("succeeded");
  });
  expect(
    await askRunEnding("channel_1", "run-7", { ...quick, answerMs: 40 }),
  ).toBe("finished");
  expect(asked).toBe(3);

  // A run still going, every time it is asked, says so, and is not said to have stopped.
  server(async () => ended(null));
  expect(await askRunEnding("channel_1", "run-7", quick)).toBe("going");
});
