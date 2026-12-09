import { describe, expect, test } from "bun:test";
import type { CheckIn } from "../src/lib/api/generated/model/checkIn";
import type { Goal } from "../src/lib/api/generated/model/goal";
import {
  isRunning,
  nextRunWords,
  type RowFact,
  routinesWithBots,
  rowChips,
  rowFact,
  rowName,
} from "../src/lib/routines/by-bot";
import type { MergedRoutine } from "../src/lib/routines/merged";
import type { RoutineRecord } from "../src/lib/routines/queries";

const routine = (
  id: string,
  overrides: Partial<RoutineRecord> = {},
): RoutineRecord => ({
  id,
  botId: "b1",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "UTC",
  instruction: "Post the standup summary.",
  title: null,
  conversation: { id: "c1", name: null, title: "Standup", gone: false },
  enabled: true,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-10-09T10:00:00Z",
  ...overrides,
});

const goal = (id: string, overrides: Partial<Goal> = {}): Goal => ({
  id,
  botId: "b1",
  conversationId: "c1",
  threadId: "t1",
  title: "Reconcile receipts",
  instruction: "Do it.",
  successCriteria: "The receipts match the bank.",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [],
  recurring: false,
  endsWhenMet: false,
  createdAt: "2026-10-09T10:00:00Z",
  updatedAt: "2026-10-09T10:00:00Z",
  completedAt: null,
  ...overrides,
});

const checkIn = (id: string, overrides: Partial<CheckIn> = {}): CheckIn => ({
  id,
  botId: "b1",
  conversationId: "c1",
  focus: "",
  subject: "inbox",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 1440,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: "2026-10-09T10:00:00Z",
  updatedAt: "2026-10-09T10:00:00Z",
  ...overrides,
});

const routineRow = (
  id: string,
  overrides: Partial<RoutineRecord> = {},
): MergedRoutine => ({
  kind: "routine",
  id,
  agentId: overrides.botId ?? "b1",
  routine: routine(id, overrides),
});

const goalRow = (
  id: string,
  routines: RoutineRecord[] = [],
  overrides: Partial<Goal> = {},
): MergedRoutine => ({
  kind: "goal",
  id,
  agentId: overrides.botId ?? "b1",
  goal: goal(id, overrides),
  routines,
});

const checkInRow = (
  id: string,
  overrides: Partial<CheckIn> = {},
): MergedRoutine => ({
  kind: "check-in",
  id,
  agentId: overrides.botId ?? "b1",
  checkIn: checkIn(id, overrides),
});

const running = { status: null, at: null };
const failed = { status: "failed", at: null };
const skipped = { status: "skipped", at: null };
const succeeded = { status: "succeeded", at: null };

describe("isRunning", () => {
  test("a routine with an open run is running", () => {
    expect(isRunning(routineRow("r", { lastRun: running }))).toBe(true);
  });

  test("a routine that never ran or finished its run is not running", () => {
    expect(isRunning(routineRow("r"))).toBe(false);
    expect(isRunning(routineRow("r", { lastRun: succeeded }))).toBe(false);
  });

  test("a check-in is running when its last status is running", () => {
    expect(isRunning(checkInRow("c", { lastStatus: "running" }))).toBe(true);
    expect(isRunning(checkInRow("c", { lastStatus: "idle" }))).toBe(false);
  });

  test("a goal is running when any routine that runs it is running", () => {
    const open = routine("r1", { goalId: "g", lastRun: running });
    const done = routine("r2", { goalId: "g", lastRun: succeeded });
    expect(isRunning(goalRow("g", [done, open]))).toBe(true);
    expect(isRunning(goalRow("g", [done]))).toBe(false);
    expect(isRunning(goalRow("g"))).toBe(false);
  });
});

describe("rowName", () => {
  test("a routine is named by its title, else by what it does", () => {
    expect(rowName(routineRow("r", { title: "Standup" }))).toBe("Standup");
    expect(rowName(routineRow("r"))).toBe("Post the standup summary.");
    expect(rowName(routineRow("r", { goalId: "g" }))).toBe("Runs a goal");
  });

  test("a goal is named by its title", () => {
    expect(rowName(goalRow("g", [], { title: "Keep the wiki fresh" }))).toBe(
      "Keep the wiki fresh",
    );
  });

  test("a check-in is named by its subject, else by everything it reads", () => {
    expect(rowName(checkInRow("c", { subject: "inbox" }))).toBe("inbox");
    expect(rowName(checkInRow("c", { subject: "" }))).toBe(
      "Everything it reads",
    );
  });
});

describe("rowFact", () => {
  const fact = (row: MergedRoutine, goalStarts: string | null = null) =>
    rowFact(row, goalStarts);
  const said = (text: string, tone: RowFact["tone"]): RowFact => ({
    text,
    tone,
  });

  test("running comes first, over a failure and over paused", () => {
    expect(fact(routineRow("r", { lastRun: running }))).toEqual(
      said("Running now", "running"),
    );
    expect(fact(routineRow("r", { lastRun: running, enabled: false }))).toEqual(
      said("Running now", "running"),
    );
    expect(fact(checkInRow("c", { lastStatus: "running" }))).toEqual(
      said("Running now", "running"),
    );
    expect(
      fact(
        goalRow("g", [routine("r", { goalId: "g", lastRun: running })], {
          status: "paused",
        }),
      ),
    ).toEqual(said("Running now", "running"));
  });

  test("a routine whose last run failed says so, as a warning", () => {
    expect(fact(routineRow("r", { lastRun: failed }))).toEqual(
      said("Failed recently", "warning"),
    );
  });

  test("a routine whose last run was skipped says so, as a warning", () => {
    expect(fact(routineRow("r", { lastRun: skipped }))).toEqual(
      said("Skipped recently", "warning"),
    );
  });

  test("a failed run still shows when the routine is paused", () => {
    expect(fact(routineRow("r", { lastRun: failed, enabled: false }))).toEqual(
      said("Failed recently", "warning"),
    );
  });

  test("a routine whose conversation was deleted says so, as a warning", () => {
    expect(
      fact(
        routineRow("r", {
          conversation: { id: "c1", name: null, title: null, gone: true },
        }),
      ),
    ).toEqual(said("Its conversation was deleted", "warning"));
  });

  test("a failed run comes before a deleted conversation", () => {
    expect(
      fact(
        routineRow("r", {
          lastRun: failed,
          conversation: { id: "c1", name: null, title: null, gone: true },
        }),
      ),
    ).toEqual(said("Failed recently", "warning"));
  });

  test("a check-in that errored says so, as a warning", () => {
    expect(fact(checkInRow("c", { lastStatus: "error" }))).toEqual(
      said("Couldn't check last time", "warning"),
    );
  });

  test("a paused routine or check-in is muted", () => {
    expect(fact(routineRow("r", { enabled: false }))).toEqual(
      said("Paused", "muted"),
    );
    expect(fact(checkInRow("c", { enabled: false }))).toEqual(
      said("Paused", "muted"),
    );
  });

  test("a paused goal is muted, and a completed goal says completed", () => {
    expect(fact(goalRow("g", [], { status: "paused" }))).toEqual(
      said("Paused", "muted"),
    );
    expect(fact(goalRow("g", [], { status: "completed" }))).toEqual(
      said("Completed", "muted"),
    );
  });

  test("a routine that is on says when it starts", () => {
    expect(
      fact(routineRow("r", { lastRun: succeeded, timezone: "UTC" })),
    ).toEqual({
      text: expect.stringContaining("Weekdays at 09:00"),
      tone: "normal",
    });
  });

  test("a goal that is on says when it starts, or nothing", () => {
    expect(fact(goalRow("g"), "Every Monday")).toEqual(
      said("Every Monday", "normal"),
    );
    expect(fact(goalRow("g"), null)).toEqual(said("", "normal"));
  });

  test("a check-in that is on says how often it checks", () => {
    expect(fact(checkInRow("c", { intervalMinutes: 1440 }))).toEqual(
      said("Checks once a day", "normal"),
    );
    expect(fact(checkInRow("c", { intervalMinutes: 90 }))).toEqual(
      said("Checks every 90 minutes", "normal"),
    );
  });
});

describe("routinesWithBots", () => {
  const bot = (id: string, name: string) => ({
    id,
    name,
    avatarSeed: `seed-${id}`,
  });
  const ids = (cards: { row: MergedRoutine }[]) =>
    cards.map((card) => card.row.id);
  const byBot = (rows: MergedRoutine[]) =>
    routinesWithBots(rows, [bot("b1", "Bo")], []);

  test("each row names its Bot: a shown or hidden one by its name, any other as A Bot", () => {
    const cards = routinesWithBots(
      [
        routineRow("r1", { botId: "stray" }),
        routineRow("r2", { botId: "h1" }),
        routineRow("r3", { botId: "s1" }),
      ],
      [bot("s1", "Sam")],
      [bot("h1", "Hal")],
    );
    expect(cards.map(({ row, bot }) => [row.id, bot])).toEqual([
      ["r1", { id: "stray", name: "A Bot", seed: "stray", known: false }],
      ["r2", { id: "h1", name: "Hal", seed: "seed-h1", known: true }],
      ["r3", { id: "s1", name: "Sam", seed: "seed-s1", known: true }],
    ]);
  });

  test("a Bot in both lists names its rows once", () => {
    const [card] = routinesWithBots(
      [routineRow("r1", { botId: "s1" })],
      [bot("s1", "Sam")],
      [bot("s1", "Sam")],
    );
    expect(card?.bot).toEqual({
      id: "s1",
      name: "Sam",
      seed: "seed-s1",
      known: true,
    });
  });

  test("one list across the Bots, by when each runs next, whichever Bot it is", () => {
    const cards = routinesWithBots(
      [
        routineRow("late", { botId: "s1", nextRunAt: "2999-01-03T09:00:00Z" }),
        routineRow("early", { botId: "s2", nextRunAt: "2999-01-01T09:00:00Z" }),
        routineRow("mid", { botId: "s1", nextRunAt: "2999-01-02T09:00:00Z" }),
      ],
      [bot("s1", "Sam"), bot("s2", "Sky")],
      [],
    );
    expect(ids(cards)).toEqual(["early", "mid", "late"]);
  });

  test("the five bands run in order", () => {
    const early = "2999-01-01T09:00:00.000Z";
    const mid = "2999-01-02T09:00:00.000Z";
    const late = "2999-01-03T09:00:00.000Z";
    const rows: MergedRoutine[] = [
      routineRow("off", { enabled: false }),
      goalRow("done", [], { status: "completed" }),
      goalRow("no-start"),
      checkInRow("late", { nextRunAt: late }),
      routineRow("failing", { lastRun: failed, nextRunAt: late }),
      goalRow("goal-mid", [
        routine("g-off", {
          goalId: "goal-mid",
          enabled: false,
          nextRunAt: early,
        }),
        routine("g-on", { goalId: "goal-mid", nextRunAt: mid }),
      ]),
      routineRow("early", { nextRunAt: early }),
      checkInRow("running", { lastStatus: "running", nextRunAt: late }),
      checkInRow("paused", { enabled: false, nextRunAt: early }),
    ];
    expect(ids(byBot(rows))).toEqual([
      "running",
      "failing",
      "early",
      "goal-mid",
      "late",
      "no-start",
      "off",
      "done",
      "paused",
    ]);
  });

  test("a goal whose routines are all off has no start", () => {
    const rows: MergedRoutine[] = [
      goalRow("g-off", [routine("r", { goalId: "g-off", enabled: false })]),
      routineRow("r-on"),
    ];
    expect(ids(byBot(rows))).toEqual(["r-on", "g-off"]);
  });

  test("ties keep the input order", () => {
    const rows: MergedRoutine[] = [
      routineRow("a"),
      checkInRow("b"),
      routineRow("c"),
      routineRow("d", { enabled: false }),
      routineRow("e", { enabled: false }),
    ];
    expect(ids(byBot(rows))).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("rowChips", () => {
  const now = new Date("2026-12-01T09:00:00.000Z");
  const said = (row: MergedRoutine, on = true) =>
    rowChips(row, on, now).map(({ text, tone }) => [text, tone]);

  test("a routine: its conversation, its last run, and when it runs next", () => {
    expect(
      said(routineRow("r1", { nextRunAt: "2026-12-01T12:00:00.000Z" })),
    ).toEqual([
      ["Standup", "normal"],
      ["Hasn't run yet", "normal"],
      ["Next run in 3 hours", "normal"],
    ]);
    // The conversation chip opens it.
    expect(rowChips(routineRow("r1"), true, now)[0]?.conversation).toBe("c1");
  });

  test("a run open now is running, and says no next run", () => {
    expect(
      said(routineRow("r1", { lastRun: { at: null, status: null } })),
    ).toEqual([
      ["Standup", "normal"],
      ["Running now", "running"],
    ]);
  });

  test("a failed or skipped last run and a deleted conversation are warnings", () => {
    expect(
      said(
        routineRow("r1", {
          conversation: { id: "c1", name: null, title: null, gone: true },
          lastRun: { at: "2026-11-30T09:00:00.000Z", status: "skipped" },
          nextRunAt: "2026-12-02T09:00:00.000Z",
        }),
      ),
    ).toEqual([
      ["Conversation deleted", "warning"],
      ["Skipped yesterday", "warning"],
      ["Next run tomorrow", "normal"],
    ]);
  });

  test("switched off, its chips are quiet, a warning stays a warning, and nothing runs next", () => {
    expect(
      said(
        routineRow("r1", {
          enabled: false,
          lastRun: { at: "2026-11-30T09:00:00.000Z", status: "failed" },
        }),
        false,
      ),
    ).toEqual([
      ["Standup", "muted"],
      ["Failed yesterday", "warning"],
    ]);
  });

  test("a routine with no conversation yet has no conversation chip", () => {
    expect(
      said(
        routineRow("r1", {
          conversation: {
            id: "c1",
            name: null,
            title: null,
            gone: false,
            started: false,
          },
        }),
      ).map(([text]) => text),
    ).not.toContain("Untitled conversation");
  });

  test("a goal: running when a routine that runs it is, and its progress", () => {
    expect(
      said(
        goalRow(
          "g1",
          [routine("r", { goalId: "g1", lastRun: { at: null, status: null } })],
          { progress: "9 of 12 approved" },
        ),
      ),
    ).toEqual([
      ["Running now", "running"],
      ["9 of 12 approved", "normal"],
    ]);
    expect(
      said(goalRow("g2", [], { status: "completed", progress: "Done" }), false),
    ).toEqual([]);
  });

  test("a check-in: how its last look went, and when it looks next", () => {
    expect(
      said(checkInRow("k1", { nextRunAt: "2026-12-01T10:00:00.000Z" })),
    ).toEqual([
      ["Hasn't checked yet", "normal"],
      ["Next run in 1 hour", "normal"],
    ]);
    expect(said(checkInRow("k2", { lastStatus: "error" }))[0]).toEqual([
      "Couldn't check last time",
      "warning",
    ]);
  });
});

describe("nextRunWords", () => {
  const now = new Date("2026-12-01T09:00:00.000Z");
  const inThreeHours = "2026-12-01T12:00:00.000Z";

  test("an enabled routine says when it runs next", () => {
    expect(
      nextRunWords(routineRow("r1", { nextRunAt: inThreeHours }), now),
    ).toBe("Next run in 3 hours");
  });

  test("a paused routine, a running one and a due one say nothing", () => {
    expect(
      nextRunWords(
        routineRow("r1", { enabled: false, nextRunAt: inThreeHours }),
        now,
      ),
    ).toBeNull();
    expect(
      nextRunWords(
        routineRow("r1", { lastRun: running, nextRunAt: inThreeHours }),
        now,
      ),
    ).toBeNull();
    expect(
      nextRunWords(
        routineRow("r1", { nextRunAt: "2026-12-01T08:00:00.000Z" }),
        now,
      ),
    ).toBeNull();
  });

  test("a goal runs next when its first enabled schedule does", () => {
    const row = goalRow("g1", [
      routine("r1", { nextRunAt: "2026-12-03T09:00:00.000Z" }),
      routine("r2", { nextRunAt: inThreeHours }),
      routine("r3", { enabled: false, nextRunAt: "2026-12-01T10:00:00.000Z" }),
    ]);
    expect(nextRunWords(row, now)).toBe("Next run in 3 hours");
  });

  test("a goal nothing schedules says nothing", () => {
    expect(nextRunWords(goalRow("g1"), now)).toBeNull();
  });
});
