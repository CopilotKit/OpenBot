import { expect, test } from "bun:test";
import {
  asksHowLastRunEnded,
  type LastRun,
  lastRunFailure,
  RUN_ENDED_UNHEARD,
  TURN_STOPPED,
} from "@/lib/copilot/quiet-run";

/**
 * How the last run of a conversation opened without hearing its end is said (`lastRunFailure`),
 * from what the server answers in the conversation's run status. The browser journey is
 * stopped-turn-return-browser.test.tsx; these are the rules it rests on, one answer each.
 */

const DROPPED = "The connection to OpenAI dropped. Ask the Bot to carry on.";
const ENDED = "2026-12-04T10:38:33.690Z";

function asked(
  lastRun: LastRun,
  over: Partial<Parameters<typeof lastRunFailure>[0]> = {},
  liveness: "live" | "over" | "unreachable" = "over",
) {
  const endings: string[] = [];
  return {
    endings,
    said: lastRunFailure({
      conversationId: "c1",
      heardByKeptAgent: false,
      heardRun: null,
      heardFailure: null,
      refusedAt: async () => [],
      ask: async () => ({ liveness, runId: null, lastRun }),
      ending: async (_conversation, runId) => {
        endings.push(runId);
        return "stopped";
      },
      // A server from before it said why a run failed.
      why: async () => null,
      ...over,
    }),
  };
}

test("a last run that failed, heard by nobody here, is said as a turn that stopped part way", async () => {
  expect(
    await asked({ id: "r2", outcome: "failed", endedAt: ENDED }).said,
  ).toEqual({ message: RUN_ENDED_UNHEARD });
});

test("a last run that failed, heard by nobody here, is said in the words the server keeps for it", async () => {
  const REFUSED =
    "Claude refused this request because the conversation is too long. Start a new conversation to keep going.";
  const why: string[] = [];
  expect(
    await asked(
      { id: "r2", outcome: "failed", endedAt: ENDED },
      {
        why: async (_conversation, runId) => {
          why.push(runId);
          return { message: REFUSED, ending: "failed", ofRun: runId };
        },
      },
    ).said,
  ).toEqual({ message: REFUSED, ending: "failed", ofRun: "r2" });
  expect(why).toEqual(["r2"]);
  // Kept as a refused turn: drawn under its own message, never a second time here.
  expect(
    await asked(
      { id: "r2", outcome: "failed", endedAt: ENDED },
      { why: async () => "refused" },
    ).said,
  ).toBeNull();
});

test("a last run that failed and was heard here is said in its own words, with its code", async () => {
  expect(
    await asked(
      { id: "r2", outcome: "failed", endedAt: ENDED },
      { heardRun: "r2", heardFailure: DROPPED, heardCode: "BOT_KEY_REFUSED" },
    ).said,
  ).toEqual({ message: DROPPED, code: "BOT_KEY_REFUSED" });
});

test("a failure heard of an older run is not said when the last run is another", async () => {
  // Carried on elsewhere and answered: the last run finished.
  expect(
    await asked(
      { id: "r3", outcome: "succeeded", endedAt: ENDED },
      { heardRun: "r2", heardFailure: DROPPED, heardByKeptAgent: true },
    ).said,
  ).toBeNull();
});

test("a last run that was stopped is said as stopped, quietly, as it is live", async () => {
  expect(
    await asked({ id: "r2", outcome: "cancelled", endedAt: ENDED }).said,
  ).toEqual({ message: TURN_STOPPED, ending: "stopped" });
});

/*
 * A STOP SAID WHILE OPEN IS SAID OPENED AGAIN, FROM WHAT THE SERVER KEEPS. Found by dogfooding: the
 * open page said the Bot was stopped, and the same chat opened again said nothing. Its kept agent's
 * join brought no run (only what was new, which was nothing), and nothing asked the server.
 */
test("a chat opened again whose join brought no run asks the server, and says its stop as live", async () => {
  const reopened = {
    joined: true,
    broke: false,
    running: false,
    heardRun: null,
    saidFromReplay: false,
    saidFromKept: false,
  };
  expect(asksHowLastRunEnded(reopened)).toBe(true);
  expect(
    await asked(
      { id: "r2", outcome: "cancelled", endedAt: ENDED },
      { heardByKeptAgent: true },
    ).said,
  ).toEqual({ message: TURN_STOPPED, ending: "stopped" });
  // A replay that heard the run and said how it ended is the record: nothing is asked.
  expect(
    asksHowLastRunEnded({ ...reopened, heardRun: "r2", saidFromReplay: true }),
  ).toBe(false);
  // One that heard it finish asks nothing either: the run's own end said it.
  expect(asksHowLastRunEnded({ ...reopened, heardRun: "r2" })).toBe(false);
  // Heard start and never end, a join that broke, or none at all: asked.
  expect(
    asksHowLastRunEnded({ ...reopened, heardRun: "r2", running: true }),
  ).toBe(true);
  expect(asksHowLastRunEnded({ ...reopened, broke: true })).toBe(true);
  expect(asksHowLastRunEnded({ ...reopened, joined: false })).toBe(true);
});

test("a last run that finished, stopped to ask, is going, or doesn't exist says nothing", async () => {
  for (const outcome of ["succeeded", "interrupted", null])
    expect(
      await asked({ id: "r2", outcome, endedAt: outcome ? ENDED : null }).said,
    ).toBeNull();
  expect(await asked(null).said).toBeNull();
  expect(
    await asked({ id: "r2", outcome: "failed", endedAt: ENDED }, {}, "live")
      .said,
  ).toBeNull();
  expect(
    await asked(
      { id: "r2", outcome: "failed", endedAt: ENDED },
      {},
      "unreachable",
    ).said,
  ).toBeNull();
});

test("a turn the server refused is drawn under its own message, so its failed run is not said again", async () => {
  // The refused turn is kept as its run starts; the run ends a moment later.
  expect(
    await asked(
      { id: "r2", outcome: "failed", endedAt: ENDED },
      { refusedAt: async () => ["2026-12-04T10:38:33.100Z"] },
    ).said,
  ).toBeNull();
  // One refused long before is another turn's.
  expect(
    await asked(
      { id: "r2", outcome: "failed", endedAt: ENDED },
      { refusedAt: async () => ["2026-12-03T09:00:00.000Z"] },
    ).said,
  ).toEqual({ message: RUN_ENDED_UNHEARD });
});

test("from a server that doesn't name the last run, only a failure the kept agent heard is said, once the server says that run didn't finish", async () => {
  const kept = asked(undefined, {
    heardByKeptAgent: true,
    heardRun: "r2",
    heardFailure: DROPPED,
  });
  expect(await kept.said).toEqual({ message: DROPPED });
  expect(kept.endings).toEqual(["r2"]);
  // Heard by this join, which may have stopped short of a later run: not said.
  expect(
    await asked(undefined, { heardRun: "r2", heardFailure: DROPPED }).said,
  ).toBeNull();
  // Nothing heard: nothing to say.
  expect(await asked(undefined, { heardByKeptAgent: true }).said).toBeNull();
});
