import { describe, expect, test } from "bun:test";
import {
  anthropicClearing,
  GUIDE_READS,
  type HeldRoom,
  harderRule,
  heldAfter,
  isRoomNote,
  KEPT_WHOLE,
  leftOutNote,
  levelOf,
  NEVER_CLEARED,
  planRoom,
  previewNote,
  type RoomEntry,
  type RoomPlan,
  readHeldRoom,
  roomRule,
  stepsAside,
  withCount,
  withLevel,
} from "../context-room";
import { MOST_TRIGGER_TOKENS, WINDOW_RESERVE_TOKENS } from "../context-window";
import { CONTEXT_ROOM, routePolicy } from "../model-call-policy";
import {
  entriesOf as caseEntries,
  ea56Run,
  NX11_LOOKUP,
  PX51_EXTRA_CHARS,
  PX51_TRIGGER,
  px51Run,
} from "./context-room-cases";

/*
 * FOUND ON CANDIDATE 3 (PX-51): what the room never clears came to about its ceiling, and past it
 * the room cleared 15,000-36,000 tokens on every first or second step. Every clearing of the run is
 * now one batch: it comes only past the trigger, and it frees at least a band or reaches the low mark,
 * so the steps after it only grow.
 */
test("PX-51's shape: every clearing is one batch past the trigger, never a sliver", () => {
  const rule = roomRule(PX51_TRIGGER);
  const clearings: {
    step: number;
    from: number;
    to: number;
    floorForced: boolean;
  }[] = [];
  for (const [step, each] of px51Run(40).entries()) {
    const made = planRoom(
      caseEntries(each.entries),
      each.held,
      rule,
      PX51_EXTRA_CHARS,
    );
    const before = planRoom(
      caseEntries(each.entries),
      each.held,
      { ...rule, trigger: Number.POSITIVE_INFINITY },
      PX51_EXTRA_CHARS,
    ).tokens;
    if (made.added.length > 0 || made.leftOutAdded.length > 0)
      clearings.push({
        step,
        from: before,
        to: made.tokens,
        floorForced: made.floorForced === true,
      });
  }
  expect(clearings.length).toBeGreaterThan(3);
  /*
   * Every clearing is one batch, past the trigger, of a band or down to the low mark: but one the
   * latest two steps' results, kept whole so the Bot needn't read them back, leave short of a band
   * (`floorForced`), the one exception, which happens only past the ceiling.
   */
  for (const each of clearings) {
    expect(each.from).toBeGreaterThan(rule.trigger);
    if (each.floorForced) expect(each.from).toBeGreaterThan(rule.ceiling);
    else
      expect(
        each.from - each.to >= rule.clearAtLeast || each.to <= rule.low,
      ).toBe(true);
  }
  // So never two steps in a row, but where the second is that exception.
  expect(
    clearings.filter(
      (each, i) =>
        clearings[i - 1]?.step === each.step - 1 && !each.floorForced,
    ),
  ).toEqual([]);
});

/*
 * FOUND ON CANDIDATE 3 (EA56): past the ceiling, two helpers' answers were cleared before the newest
 * raw results, within four minutes of being read, and the Bot wrote 27 drafts from memory. A
 * helper's, another Bot's or the person's answer given this turn stays whole on every step of it;
 * the room clears raw results and leaves out old steps instead, still in batches.
 */
test("EA56's shape: this turn's helper answers stay whole on every step, the room clearing around them", () => {
  const rule = roomRule(PX51_TRIGGER);
  let clearings = 0;
  for (const each of ea56Run()) {
    const made = planRoom(
      caseEntries(each.entries),
      each.held,
      rule,
      PX51_EXTRA_CHARS,
    );
    expect(made.notes.has("helper-samsung")).toBe(false);
    expect(made.notes.has("helper-evopoint")).toBe(false);
    expect(made.leftOut.has("helper-samsung")).toBe(false);
    if (made.added.length > 0 || made.leftOutAdded.length > 0) clearings += 1;
  }
  expect(clearings).toBeGreaterThan(1);
  // An earlier turn's helper answer may still go, last; and after a refusal so may this turn's.
  const last = ea56Run().at(-1);
  if (!last) throw new Error("no steps");
  const refused = planRoom(
    caseEntries(last.entries),
    last.held,
    harderRule(PX51_TRIGGER, 3),
    PX51_EXTRA_CHARS,
  );
  expect(refused.notes.has("helper-samsung")).toBe(true);
});

/*
 * FOUND ON CANDIDATE 3 (PX-53): the drawing guide (`read_ui_guide`) was cleared like any raw result and
 * read back 8 times in one turn. A guide or a skill's instructions read this turn stay whole on every
 * step of it, as an answer does; the room clears the raw reads around them.
 */
test("PX-53's shape: a guide read this turn stays whole on every step, the room clearing the reads around it", () => {
  expect(KEPT_WHOLE).toEqual(expect.arrayContaining([...GUIDE_READS]));
  const rule = roomRule(100_000);
  const entries: RoomEntry[] = [
    { kind: "other", chars: 2_000, fromPerson: true, id: "ask" },
    { kind: "other", chars: 60, callIds: ["guide"] },
    {
      kind: "result",
      callId: "guide",
      tool: "read_ui_guide",
      text: `How to draw: ${"use the catalog's components, bind each value. ".repeat(600)}`,
    },
  ];
  let held: HeldRoom | undefined;
  let clearings = 0;
  for (let step = 0; step < 40; step += 1) {
    const id = `page-${step}`;
    entries.push(
      { kind: "other", chars: 300, callIds: [id] },
      {
        kind: "result",
        callId: id,
        tool: "notion__notion-fetch",
        text: `PAGE-${step} ${"a page of the report, its rows and owners. ".repeat(250)}`,
      },
    );
    const plan = planRoom(entries, held, rule, 46_000 * 3);
    expect(plan.notes.has("guide")).toBe(false);
    expect(plan.leftOut.has("guide")).toBe(false);
    if (plan.added.length > 0 || plan.leftOutAdded.length > 0) clearings += 1;
    held = withCount(heldAfter(held, plan), plan.chars, plan.chars / 3);
  }
  // The room did make room, around the guide.
  expect(clearings).toBeGreaterThan(1);
});

/*
 * NX-11 (candidate 2, 12 Dec 2026): a Bot guessed a Gmail thread id, Gmail answered 404, the answer
 * was cleared to make room, and six minutes later the Bot cited that id in a handoff page as "the
 * setup email". FAILED BEFORE THIS CHANGE: the note kept only the answer's first 200 characters, so
 * it never said which lookup failed or how, and a step left out whole kept nothing of it.
 */
describe("a call that failed stays failed, whatever is cleared", () => {
  const reads = (from: number, count: number): RoomEntry[] =>
    Array.from({ length: count }, (_, at): RoomEntry[] => [
      { kind: "other", chars: 60, callIds: [`read-${from + at}`] },
      {
        kind: "result",
        callId: `read-${from + at}`,
        tool: "fireflies__get_transcript",
        text: `[00:01] Speaker: the renewal notes. `.repeat(1_200),
      },
    ]).flat();

  test("NX-11: the failed lookup's note says it failed, what it named and why", () => {
    const entries: RoomEntry[] = [
      { kind: "other", chars: 45, fromPerson: true, id: "ask" },
      { kind: "other", chars: 60, callIds: ["gmail-404"] },
      { kind: "result", callId: "gmail-404", ...NX11_LOOKUP },
      ...reads(0, 8),
    ];
    const plan = planRoom(entries, undefined, roomRule(90_000));
    const note = plan.notes.get("gmail-404") ?? "";
    expect(isRoomNote(note)).toBe(true);
    expect(note).toContain(
      `Failed: ${NX11_LOOKUP.tool}(thread_id "1a1bf4bef193454c") → not found (404): "Requested entity was not found"`,
    );
  });

  test("a step that failed is the last of the old steps left out whole", () => {
    const entries: RoomEntry[] = [
      { kind: "other", chars: 45, fromPerson: true, id: "ask" },
    ];
    for (let step = 0; step < 800; step += 1) {
      entries.push({ kind: "other", chars: 60, callIds: [`s-${step}`] });
      entries.push({
        kind: "result",
        callId: `s-${step}`,
        tool: "gmail",
        ...(step % 40 === 0
          ? {
              failed: true,
              args: { thread_id: `guess-${step}` },
              text: `HTTP 404: no such thread. ${"z".repeat(140)}`,
            }
          : { text: `R${step}: ${"y".repeat(170)}` }),
      });
    }
    const plan = planRoom(entries, undefined, roomRule(50_000));
    expect(plan.leftOutAdded.length).toBeGreaterThan(400);
    expect(
      plan.leftOutAdded.filter((id) => Number(id.slice(2)) % 40 === 0),
    ).toEqual([]);
  });

  test("a result that only mentions an error is not a failure", () => {
    const note = previewNote({
      callId: "ok",
      tool: "gmail",
      args: { q: "error" },
      text: `Ran: read only, nothing was changed. 2 items came back. The vendor reported an error: is a subject. ${"w".repeat(400)}`,
    });
    expect(note).not.toContain("Failed:");
  });
});

/**
 * Tool results shaped like the parity runs' (20 office tasks on staging, 11 Dec 2026, tool_sizes.tsv:
 * the median and the 90th percentile of each tool's results, in characters, and about how often each
 * was called: search_tools was 270 of about 3,900 calls).
 */
const SHAPES: ReadonlyArray<[string, number, number, number]> = [
  ["slack__SLACK_SEARCH_MESSAGES", 10_030, 20_037, 3],
  ["hubspot__HUBSPOT_SEARCH_CRM_OBJECTS_BY_CRITERIA", 11_112, 19_536, 2],
  ["fireflies-fireflies_get_transcript", 18_868, 18_944, 2],
  ["gmail__GMAIL_FETCH_EMAILS", 2_218, 11_055, 3],
  ["notion__notion-fetch", 6_621, 18_936, 1],
  ["search_tools", 2_387, 3_684, 1],
  ["update_plan", 23, 23, 2],
];
const PICKS = SHAPES.flatMap(([tool, , , weight]) =>
  Array.from({ length: weight }, () => tool),
);

/** The provider's own count: the parity runs' results came to 3.4 characters a token. */
const REAL_CHARS_PER_TOKEN = 3.4;
/** The instructions and tools every request carries, as the provider counts them. */
const FIXED_TOKENS = 48_000;

function lcg(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

type Message =
  | { role: "user"; id: string; text: string }
  | { role: "assistant"; calls: { id: string; tool: string; args: string }[] }
  | { role: "tool"; callId: string; tool: string; text: string };

/** A long task: `steps` model steps, each one to five calls, results shaped like the runs'. */
function longTask(steps: number, seed = 7): Message[] {
  const next = lcg(seed);
  const thread: Message[] = [
    {
      role: "user",
      id: "ask-1",
      text: "Pull together the quarter's pipeline review.",
    },
  ];
  for (let step = 0; step < steps; step += 1) {
    const count = 1 + Math.floor(next() * 5);
    const calls = Array.from({ length: count }, (_, at) => {
      const tool = PICKS[Math.floor(next() * PICKS.length)] ?? "update_plan";
      return {
        id: `call-${step}-${at}`,
        tool,
        args: `{"query":"q${step}-${at}"}`,
      };
    });
    thread.push({ role: "assistant", calls });
    for (const call of calls) {
      const shape = SHAPES.find(([tool]) => tool === call.tool) ?? SHAPES[0];
      const size = Math.floor(shape[1] + next() * (shape[2] - shape[1]));
      const words = `{"id":"${call.id}","rows":[${'{"name":"Acme","stage":"won","amount":1200},'.repeat(60)}]}`;
      thread.push({
        role: "tool",
        callId: call.id,
        tool: call.tool,
        text: words.repeat(Math.ceil(size / words.length)).slice(0, size),
      });
    }
  }
  return thread;
}

function entriesOf(thread: readonly Message[]): RoomEntry[] {
  return thread.map((message): RoomEntry => {
    if (message.role === "tool")
      return {
        kind: "result",
        callId: message.callId,
        tool: message.tool,
        text: message.text,
      };
    if (message.role === "user")
      return {
        kind: "other",
        chars: message.text.length,
        fromPerson: true,
        id: message.id,
      };
    return {
      kind: "other",
      chars: message.calls.reduce(
        (sum, call) => sum + call.tool.length + call.args.length,
        0,
      ),
      callIds: message.calls.map((call) => call.id),
    };
  });
}

/**
 * What a request sends, as text, in order: a result as its note where it is cleared, a step left out
 * gone, and the note on left-out steps right after the person's latest message.
 */
function sent(thread: readonly Message[], plan: RoomPlan): string[] {
  const parts = thread.flatMap((message) => {
    if (message.role === "tool")
      return plan.leftOut.has(message.callId)
        ? []
        : [
            `tool ${message.callId}: ${plan.notes.get(message.callId) ?? message.text}`,
          ];
    if (message.role === "user") return [`user: ${message.text}`];
    return message.calls.every((call) => plan.leftOut.has(call.id))
      ? []
      : [`assistant: ${JSON.stringify(message.calls)}`];
  });
  if (plan.leftOutSteps === 0) return parts;
  const ask = parts.findLastIndex((part) => part.startsWith("user: "));
  return [
    ...parts.slice(0, ask + 1),
    `user: ${leftOutNote(plan.leftOutSteps)}`,
    ...parts.slice(ask + 1),
  ];
}

function providerTokens(parts: readonly string[]): number {
  return FIXED_TOKENS + parts.join("").length / REAL_CHARS_PER_TOKEN;
}

/**
 * A long run, step by step, the way an engine drives the room: plan, send, record what the provider
 * counted, keep the room with the thread. `copies` server copies take the steps in turn, each with
 * nothing in memory but the room read back from where the thread keeps it (JSON).
 */
function drive(thread: readonly Message[], trigger: number, copies = 1) {
  const rule = roomRule(trigger);
  const store: string[] = [JSON.stringify({ v: 1, cleared: [] })];
  const requests: {
    parts: string[];
    tokens: number;
    added: string[];
    leftOut: string[];
    floorForced: boolean;
  }[] = [];
  const stepEnds = thread
    .map((message, at) => (message.role === "assistant" ? at : -1))
    .filter((at) => at > 0);
  stepEnds.push(thread.length);
  for (const [step, end] of stepEnds.entries()) {
    const copy = step % copies;
    const held = readHeldRoom(JSON.parse(store[store.length - 1] ?? "{}"));
    const view = thread.slice(0, end);
    const plan = planRoom(entriesOf(view), held, rule);
    const parts = sent(view, plan);
    const tokens = providerTokens(parts);
    let kept = heldAfter(held, plan);
    kept = withCount(kept, plan.chars, tokens);
    store.push(JSON.stringify(kept));
    requests.push({
      parts,
      tokens,
      added: plan.added.map((each) => each.callId),
      leftOut: [...plan.leftOutAdded],
      floorForced: plan.floorForced === true,
    });
    void copy;
  }
  return requests;
}

describe("the one context room, on a long run shaped like the parity runs", () => {
  const thread = longTask(300);
  const trigger = MOST_TRIGGER_TOKENS;

  test("every request stays under the ceiling, counted as the provider counts", () => {
    const requests = drive(thread, trigger);
    expect(requests.length).toBeGreaterThan(250);
    // Counted before it is sent: the provider's last count is exact, the newest step an estimate. Past
    // the trigger a request may wait for a whole band to clear, never past the ceiling.
    const { ceiling } = roomRule(trigger);
    expect(ceiling).toBeLessThanOrEqual(trigger + WINDOW_RESERVE_TOKENS / 2);
    for (const request of requests)
      expect(request.tokens).toBeLessThanOrEqual(ceiling * 1.01);
    // It does clear, and lets the conversation grow close to the trigger first (not at 2.3 a token).
    const clearings = requests.filter((request) => request.added.length > 0);
    expect(clearings.length).toBeGreaterThan(0);
    const firstClearing = requests.findIndex(
      (request) => request.added.length > 0,
    );
    expect(requests[firstClearing - 1]?.tokens ?? 0).toBeGreaterThan(
      trigger * 0.85,
    );
  });

  /*
   * FOUND ON CANDIDATE 2 (12 Dec 2026): a Bot whose instructions and tools came to about 55,000
   * tokens, on a window the room didn't know (a 100,000 trigger, a 60,000 low mark), could never
   * clear down to the low mark. Each clearing stopped just under the trigger and the next step or two
   * cleared again: 215 of 446 calls rewrote earlier history, each a miss of the cache and of the
   * reasoning carried. Now a clearing frees a whole band or waits, up to the ceiling.
   */
  test("with 55,000 tokens of instructions and tools, a clearing frees a whole band, so they come rarely", () => {
    const fixed = 55_000;
    const trigger = 100_000;
    const rule = roomRule(trigger);
    const entries: RoomEntry[] = [
      { kind: "other", chars: 2_000, fromPerson: true, id: "ask" },
    ];
    let held: HeldRoom | undefined;
    let read = 0;
    let most = 0;
    const clearings: number[] = [];
    for (let step = 0; step < 80; step += 1) {
      const id = `call_${step}`;
      // Pages of 2,000 to 15,000 tokens, the same every run.
      const size = (2_000 + ((step * 7_919) % 13_000)) * 3;
      read += size / 3;
      entries.push(
        { kind: "other", chars: 400, callIds: [id] },
        {
          kind: "result",
          callId: id,
          tool: "read_page",
          text: "x ".repeat(size / 2),
        },
      );
      const plan = planRoom(entries, held, rule, fixed * 3);
      if (plan.added.length > 0 || plan.leftOutAdded.length > 0)
        clearings.push(step);
      most = Math.max(most, plan.tokens);
      held = withCount(heldAfter(held, plan), plan.chars, plan.chars / 3);
    }
    // One clearing for each band the run read (the trigger down to its low mark), and one more.
    const band = trigger * (1 - CONTEXT_ROOM.low_share);
    expect(clearings.length).toBeGreaterThan(0);
    expect(clearings.length).toBeLessThanOrEqual(1 + Math.ceil(read / band));
    // And none past the ceiling while it waits for one.
    expect(most).toBeLessThanOrEqual(rule.ceiling * 1.01);
  });

  test("clearings pay for their miss: what they make the provider write again is under 5% of input", () => {
    const requests = drive(thread, trigger);
    /*
     * A prefix cache reads what a request shares, from its start, with the one before it. What a
     * step adds at the end is new whatever the room does; what the room costs is the part of the
     * request before that it rewrites.
     */
    let input = 0;
    let rewritten = 0;
    /*
     * Not counted: a clearing short of a band because the latest two steps' results stay whole
     * (`floorForced`), the one case the room accepts a small clearing, for a read-back saved: a
     * read-back is a whole model step, a rewrite only input. Every other clearing still pays.
     */
    let floorForced = 0;
    for (let at = 1; at < requests.length; at += 1) {
      const before = requests[at - 1]?.parts ?? [];
      const now = requests[at]?.parts ?? [];
      let same = 0;
      while (same < before.length && now[same] === before[same]) same += 1;
      // The newest step, from its call on, is new to the provider whatever the room does.
      const newest = now.findLastIndex((part) =>
        part.startsWith("assistant: "),
      );
      input += requests[at]?.tokens ?? 0;
      if (requests[at]?.floorForced) {
        floorForced += 1;
        continue;
      }
      rewritten +=
        now.slice(same, Math.max(same, newest)).join("").length /
        REAL_CHARS_PER_TOKEN;
    }
    expect(rewritten / input).toBeLessThan(0.05);
    // And the exception stays an exception.
    expect(floorForced).toBeLessThan(requests.length / 3);
  });

  test("after a clearing, every request begins with the one before it, word for word", () => {
    const requests = drive(thread, trigger);
    for (let at = 1; at < requests.length; at += 1) {
      const before = requests[at - 1]?.parts ?? [];
      const now = requests[at]?.parts ?? [];
      const firstCleared = requests[at]?.added[0];
      const firstLeftOut = requests[at]?.leftOut[0];
      // Where the prefix may change: at the oldest step this request left out (right after the
      // person's message, where the note on left-out steps goes), else at the first result it
      // cleared, else nowhere.
      const limit = firstLeftOut
        ? before.findIndex((part) => part.startsWith("user: ")) + 1
        : firstCleared
          ? now.findIndex((part) => part.startsWith(`tool ${firstCleared}:`))
          : before.length;
      expect(now.slice(0, limit)).toEqual(before.slice(0, limit));
    }
  });

  test("a cleared result says how to read it whole in one step, and keeps its start", () => {
    const requests = drive(thread, trigger);
    const last = requests.at(-1)?.parts ?? [];
    const cleared = last.filter((part) =>
      part.includes("cleared to make room"),
    );
    expect(cleared.length).toBeGreaterThan(0);
    for (const part of cleared) {
      const callId = /^tool (\S+):/.exec(part)?.[1];
      expect(part).toContain(`recall_earlier_results with call_id "${callId}"`);
      expect(part).toContain(`"{"id":"${callId}"`);
    }
  });

  test("the newest results and the latest step's stay whole", () => {
    const requests = drive(thread, trigger);
    const last = requests.at(-1)?.parts ?? [];
    const results = last.filter((part) => part.startsWith("tool "));
    expect(results.at(-1)).not.toContain("cleared to make room");
  });

  /*
   * FAILED BEFORE THIS CHANGE (candidate 1, PX-51): the newest results were kept whole by count, so
   * ten 30,000-character transcript parts pushed each other out of what stays whole, and helpers read
   * the same parts again until the repeat stop. Kept by size, one job's parts stay together, and a
   * run of small results all stays.
   */
  test("the newest results stay whole by size, not by count", () => {
    const step = (
      id: string,
      chars: number,
      tool = "read_result_part",
    ): RoomEntry[] => [
      { kind: "other", chars: 40, callIds: [id] },
      { kind: "result", callId: id, tool, text: `${id} ${"x".repeat(chars)}` },
    ];
    const rule = roomRule(100_000, CONTEXT_ROOM);
    const budget = rule.keepTokens * rule.charsPerToken;
    const whole = (entries: RoomEntry[]) => {
      const plan = planRoom(entries, undefined, { ...rule, clearAtLeast: 0 });
      const cleared = new Set(plan.added.map((each) => each.callId));
      return entries.flatMap((entry) =>
        entry.kind === "result" && !cleared.has(entry.callId)
          ? [entry.callId]
          : [],
      );
    };
    // Thirty long parts: as many of the newest as fit the budget stay whole; the oldest is cleared.
    const parts = Array.from({ length: 30 }, (_, at) =>
      step(`part-${at}`, 12_000),
    ).flat();
    const fit = Math.floor(budget / 12_100);
    expect(fit).toBeGreaterThan(1);
    const longKept = whole(parts);
    for (let at = 30 - fit; at < 30; at += 1)
      expect(longKept).toContain(`part-${at}`);
    expect(longKept).not.toContain("part-0");
    // Forty small reads after twelve helpers' answers (never cleared): all forty stay whole, far
    // past any count of results, as they fit the budget together.
    const small = [
      ...Array.from({ length: 12 }, (_, at) =>
        step(`helper-${at}`, 30_000, "run_subagent"),
      ).flat(),
      ...Array.from({ length: 40 }, (_, at) => step(`small-${at}`, 500)).flat(),
    ];
    const kept = whole(small);
    for (let at = 0; at < 40; at += 1) expect(kept).toContain(`small-${at}`);
  });

  test("a search's step is never left out, and its first line, naming the tools found, stays whole", () => {
    const searching = longTask(300).map((message) =>
      message.role === "tool" && message.tool === "search_tools"
        ? {
            ...message,
            text: `Tools found: slack__SEND, hubspot__READ\n${message.text}`,
          }
        : message,
    );
    const requests = drive(searching, trigger);
    const last = requests.at(-1)?.parts ?? [];
    const searches = searching.filter(
      (message) => message.role === "tool" && message.tool === "search_tools",
    );
    expect(searches.length).toBeGreaterThan(10);
    for (const search of searches) {
      const part = last.find((each) =>
        each.startsWith(`tool ${search.role === "tool" ? search.callId : ""}:`),
      );
      expect(part).toBeDefined();
      expect(part?.split(": ").slice(1).join(": ").split("\n")[0]).toBe(
        "Tools found: slack__SEND, hubspot__READ",
      );
    }
  });

  /*
   * FAILED BEFORE THIS CHANGE (candidate 1, PX-52): part reads of two long results filled the newest
   * results kept whole, the room cleared the Bot's two helpers' answers for them, and the Bot, refused
   * a second read-back of each, looped until the repeat stop. A helper's answer costs a whole run to
   * get again; a part read costs nothing.
   */
  test("a helper's answer is never cleared, however many part reads come after it", () => {
    const step = (id: string, tool: string, text: string): RoomEntry[] => [
      { kind: "other", chars: 40, callIds: [id] },
      { kind: "result", callId: id, tool, text },
    ];
    const long = (label: string) => `${label} ${"row ".repeat(3_000)}`;
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask-1" },
      ...step("read-a", "notion__notion-fetch", long("READ-A")),
      ...step("helper-1", "run_subagent", long("HELPER-1")),
      ...step("helper-2", "run_subagent", long("HELPER-2")),
      ...Array.from({ length: 8 }, (_, part) =>
        step(`part-${part}`, "read_result_part", long(`PART-${part}`)),
      ).flat(),
    ];
    // Room for about two parts kept whole, so the parts compete with the helpers' answers.
    const plan = planRoom(entries, undefined, {
      ...roomRule(30_000, { ...CONTEXT_ROOM, keep_recent_tokens: 8_000 }),
      clearAtLeast: 0,
    });
    const cleared = new Set(plan.added.map((each) => each.callId));
    // What costs a run to get again stays whole, however the room fills.
    expect(cleared.has("helper-1")).toBe(false);
    expect(cleared.has("helper-2")).toBe(false);
    // The old part reads are cleared, the newest kept.
    expect(cleared.has("part-0")).toBe(true);
    expect(cleared.has("part-7")).toBe(false);
    // With nothing else left to clear, an earlier turn's helpers' answers go last, oldest first:
    // never unbounded. This turn's stay whole (EA56, candidate 3).
    const helpers = Array.from({ length: 10 }, (_, at) =>
      step(`helper-${at}`, "run_subagent", long(`HELPER-${at}`)),
    ).flat();
    const onlyHelpers: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask-1" },
      ...helpers,
      { kind: "other", chars: 40, fromPerson: true, id: "ask-2" },
      ...step("read-now", "notion__notion-fetch", "short"),
    ];
    const last = planRoom(onlyHelpers, undefined, {
      ...roomRule(20_000, CONTEXT_ROOM),
      clearAtLeast: 0,
    });
    const lastCleared = last.added.map((each) => each.callId);
    expect(lastCleared[0]).toBe("helper-0");
    expect(last.tokens).toBeLessThanOrEqual(roomRule(20_000).low + 1);
    const thisTurn = planRoom(
      [{ kind: "other", chars: 40, fromPerson: true, id: "ask-1" }, ...helpers],
      undefined,
      { ...roomRule(20_000, CONTEXT_ROOM), clearAtLeast: 0 },
    );
    expect(thisTurn.added).toEqual([]);
    // Anthropic's own clearing is told the same list, where a route sends it.
    expect(
      anthropicClearing(clearingAnthropic, 150_000, 4)?.contextManagement
        .edits[0]?.exclude_tools,
    ).toEqual([...NEVER_CLEARED]);
    expect(NEVER_CLEARED).toEqual(
      expect.arrayContaining(["search_tools", "run_subagent"]),
    );
  });

  /*
   * FOUND ON CANDIDATE 2 (DB56): the Samsung helper's answer (Boaz only), cleared as a last resort,
   * was read back, then 27K and three 11-20K tokens of transcripts came in. The read-back was cleared
   * as an ordinary result, a second read-back was refused by the turn's limit, and the Bot, with only
   * notes left, drafted two replies quoting a speaker "Tong" who doesn't exist.
   */
  test("a helper's answer read back keeps its answer's place: transcripts are cleared first", () => {
    const answer = JSON.stringify({
      answer: `Samsung: only Boaz spoke. ${"Boaz said the renewal waits on legal. ".repeat(60)}`,
      threadId: "helper-thread-1",
      steps: 7,
    });
    const step = (id: string, tool: string, text: string): RoomEntry[] => [
      { kind: "other", chars: 60, callIds: [id] },
      { kind: "result", callId: id, tool, text },
    ];
    const transcript = (id: string, tokens: number) =>
      step(
        id,
        "fireflies__get_transcript",
        `${id}: ${"Speaker A: the quarter's notes. ".repeat(Math.round((tokens * 3.4) / 32))}`,
      );
    const readBack = `Result of run_subagent (call_id "helper-1"):\n${answer}`;
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask-1" },
      ...step("helper-1", "run_subagent", answer),
      ...step("recall-1", "recall_earlier_results", readBack),
      ...transcript("t-27k", 27_000),
      ...transcript("t-15k", 15_000),
      ...transcript("t-20k", 20_000),
      ...transcript("t-11k", 11_000),
    ];
    // The helper's answer was cleared before, as a last resort, and read back since.
    const held: HeldRoom = {
      v: 1,
      cleared: [
        {
          callId: "helper-1",
          note: previewNote({
            callId: "helper-1",
            tool: "run_subagent",
            text: answer,
          }),
        },
      ],
    };
    const plan = planRoom(entries, held, roomRule(70_000));
    const cleared = plan.added.map((each) => each.callId);
    // The transcripts make the room; the read-back stays whole in the drafting request.
    expect(cleared).toContain("t-27k");
    expect(cleared).not.toContain("recall-1");
    expect(plan.notes.has("recall-1")).toBe(false);
    expect(plan.tokens).toBeLessThanOrEqual(roomRule(70_000).low + 1);

    // With nothing else left, in a later turn, it goes last like the answer itself, and its note says
    // what was in it and names the answer it read back, which a recall can read.
    const last = planRoom(
      [
        { kind: "other", chars: 40, fromPerson: true, id: "ask-1" },
        ...step("helper-1", "run_subagent", answer),
        ...step("recall-1", "recall_earlier_results", readBack),
        { kind: "other", chars: 40, fromPerson: true, id: "ask-2" },
        ...transcript("t-big", 30_000),
      ],
      held,
      { ...roomRule(12_000), clearAtLeast: 0 },
    );
    const note = last.notes.get("recall-1") ?? "";
    expect(note).toContain("Samsung: only Boaz spoke.");
    expect(note).toContain('call_id "helper-1"');
    expect(note).not.toContain('call_id "recall-1"');
  });

  test("taken in turn by three server copies, from the kept room alone, the run is the same", () => {
    const one = drive(thread, trigger, 1);
    const three = drive(thread, trigger, 3);
    expect(three.map((request) => request.parts)).toEqual(
      one.map((request) => request.parts),
    );
  });
});

describe("counting", () => {
  test("with no provider count, the table's characters per token", () => {
    const entries: RoomEntry[] = [{ kind: "other", chars: 34_000 }];
    const plan = planRoom(entries, undefined, roomRule(150_000));
    expect(plan.counted).toBe("estimate");
    expect(plan.tokens).toBeCloseTo(
      34_000 / CONTEXT_ROOM.chars_per_token_fallback,
      0,
    );
  });

  /*
   * FOUND BY THE LIVE TAKEOVER CHECK ON CLAUDE HAIKU 5.5: number-heavy results counted about 2.1
   * characters a token against the table's 3.0, so each step was counted about 30% low and the room
   * cleared a request late, past its ceiling.
   */
  test("what was added since the last count is counted at the density the provider's counts showed", () => {
    // Two counts 21,000 characters apart, 10,000 tokens apart: 2.1 characters a token.
    let held = withCount(undefined, 30_000, 60_000);
    held = withCount(held, 51_000, 70_000);
    expect(held.last?.rate).toBeCloseTo(2.1, 3);
    const entries: RoomEntry[] = [{ kind: "other", chars: 72_000 }];
    const plan = planRoom(entries, held, roomRule(150_000));
    expect(plan.tokens).toBeCloseTo(70_000 + 21_000 / 2.1, 0);
    // A room kept with its rate reads back with it.
    expect(readHeldRoom(JSON.parse(JSON.stringify(held)))?.last?.rate).toBe(
      2.1,
    );
    // Sparser text than the table's never counts lower than the table does.
    const sparse = withCount(
      withCount(undefined, 30_000, 60_000),
      70_000,
      70_000,
    );
    expect(
      planRoom([{ kind: "other", chars: 82_000 }], sparse, roomRule(150_000))
        .tokens,
    ).toBeCloseTo(70_000 + 12_000 / CONTEXT_ROOM.chars_per_token_fallback, 0);
  });

  test("with a provider count, that count plus only what was added since", () => {
    const entries: RoomEntry[] = [{ kind: "other", chars: 40_000 }];
    const held = withCount(undefined, 30_000, 61_000);
    const plan = planRoom(entries, held, roomRule(150_000));
    expect(plan.counted).toBe("usage");
    expect(plan.tokens).toBeCloseTo(
      61_000 + 10_000 / CONTEXT_ROOM.chars_per_token_fallback,
      0,
    );
  });
});

describe("leaving old steps out", () => {
  test("not while the results kept whole are what fills the room: clearing results comes first", () => {
    // FOUND BY THE LIVE CHECK: at a small trigger the newest results kept whole held most of the
    // room, so clearing could not reach the low mark, and every step was left out at once.
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask" },
    ];
    for (let step = 0; step < 7; step += 1)
      entries.push(
        { kind: "other", chars: 30, callIds: [`c${step}`] },
        {
          kind: "result",
          callId: `c${step}`,
          tool: "read_page",
          text: "x".repeat(5_000),
        },
      );
    const plan = planRoom(entries, withCount(undefined, 30_000, 12_700), {
      ...roomRule(14_000),
      clearAtLeast: 2_000,
    });
    expect(plan.added.length).toBeGreaterThan(0);
    expect(plan.leftOutAdded).toEqual([]);
  });
});

describe("previews and handles", () => {
  test("a preview keeps the start, the length and the call's handle", () => {
    const note = previewNote({
      callId: "c1",
      tool: "gmail__GMAIL_FETCH_EMAILS",
      text: `Subject:   Renewal\n\n${"x".repeat(5_000)}`,
    });
    expect(note).toContain("gmail__GMAIL_FETCH_EMAILS");
    expect(note).toContain("Subject: Renewal");
    expect(note).toContain('call_id "c1"');
    expect(note.length).toBeLessThan(CONTEXT_ROOM.preview_chars + 220);
    expect(isRoomNote(note)).toBe(true);
  });

  test("a result kept whole behind a res_ handle keeps that handle's note word for word", () => {
    const line =
      '[OpenBot: this answer is 120,000 characters long (2,400 lines), more than one result shows, so it is kept whole under handle "res_0123456789abcdef01234567". Read a part with recall_earlier_results.]';
    const text = `${"row,".repeat(8_000)}\n${line}`;
    const note = previewNote({
      callId: "c2",
      tool: "slack__SLACK_SEARCH_MESSAGES",
      text,
    });
    expect(note).toContain(line);
    expect(note).not.toContain('call_id "c2"');
  });

  test("a JSON result's res_ note in openbot_note is kept too", () => {
    const line =
      '[OpenBot: this answer is 90,000 characters long (1 lines), more than one result shows, so it is kept whole under handle "res_abcdefabcdefabcdefabcdef".]';
    const text = JSON.stringify({
      rows: "y".repeat(9_000),
      openbot_note: line,
    });
    const note = previewNote({ callId: "c3", tool: "hubspot", text });
    expect(note).toContain(line);
  });
});

describe("the turn's level after a refusal", () => {
  test("kept for the same turn, through JSON, and let go of by a new message", () => {
    const held = withLevel(undefined, "ask-1", {
      stage: 2,
      trigger: 40_000,
      accepted: 30_000,
    });
    const back = readHeldRoom(JSON.parse(JSON.stringify(held)));
    expect(levelOf(back, "ask-1", 150_000)).toEqual({
      stage: 2,
      trigger: 40_000,
      accepted: 30_000,
    });
    expect(levelOf(back, "ask-2", 150_000)).toEqual({
      stage: 0,
      trigger: 150_000,
      accepted: 0,
    });
  });

  test("a room that can't be read is a thread with nothing cleared", () => {
    expect(readHeldRoom({ v: 2 })).toBeUndefined();
    expect(readHeldRoom({ v: 1, cleared: [{ callId: 3 }] })).toBeUndefined();
    expect(readHeldRoom(null)).toBeUndefined();
    const room: HeldRoom = { v: 1, cleared: [{ callId: "a", note: "n" }] };
    expect(readHeldRoom(room)).toEqual(room);
  });
});

/**
 * Anthropic's row as it was before its rule became Claude Code's: the provider's clearing it offers,
 * on the `clear` rule. No live route sends that clearing now; the edit it builds is kept exact, for a
 * route that names `clear` and offers it.
 */
const clearingAnthropic = {
  context: { ...routePolicy("anthropic-api").context, room_rule: "clear" },
};

describe("the provider's own room", () => {
  test("no Claude route sends Anthropic's clearing: Claude Code's rule sends none", () => {
    for (const id of [
      "anthropic-api",
      "claude-plan",
      "bedrock-claude",
      "compat-claude",
      "openrouter-claude",
    ] as const) {
      const route = routePolicy(id);
      for (const trigger of [37_000, 100_000, 367_000])
        expect(anthropicClearing(route, trigger, 3)).toBeUndefined();
      expect(
        stepsAside(route, { clearingSent: true, compactionOn: false }),
      ).toBeUndefined();
    }
  });

  test("a route on the clear rule that offers Anthropic's clearing carries clear_tool_uses with the room's numbers, and the room steps aside", () => {
    const route = clearingAnthropic;
    const edit = anthropicClearing(route, 150_000, 6);
    expect(edit?.beta).toBe("context-management-2025-06-27");
    expect(edit?.contextManagement.edits[0]).toEqual({
      type: "clear_tool_uses_20250919",
      trigger: { type: "input_tokens", value: 150_000 },
      keep: { type: "tool_uses", value: 6 },
      // One clearing down to the room's low mark, as the room's own: 150,000 to 90,000.
      clear_at_least: { type: "input_tokens", value: 60_000 },
      exclude_tools: [...NEVER_CLEARED],
    });
    for (const trigger of [67_000, 100_000, 150_000]) {
      const least =
        anthropicClearing(route, trigger)?.contextManagement.edits[0]
          ?.clear_at_least?.value ?? 0;
      expect(trigger - least).toBe(roomRule(trigger).low);
    }
    // Never a batch under the table's least, on a small trigger.
    expect(
      anthropicClearing(route, 37_000)?.contextManagement.edits[0]
        ?.clear_at_least?.value,
    ).toBe(CONTEXT_ROOM.clear_at_least_tokens);
    expect(stepsAside(route, { clearingSent: true, compactionOn: false })).toBe(
      "clearing",
    );
    expect(
      stepsAside(route, { clearingSent: false, compactionOn: false }),
    ).toBeUndefined();
  });

  test("where the provider clears results, the room clears none and leaves out only old steps", () => {
    // A task of 2,000 steps: each a call and a 10,000-character result.
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask" },
    ];
    for (let step = 0; step < 2_000; step += 1)
      entries.push(
        { kind: "other", chars: 60, callIds: [`c${step}`] },
        {
          kind: "result",
          callId: `c${step}`,
          tool: "slack__SEARCH",
          text: "x".repeat(10_000),
        },
      );
    const rule = roomRule(MOST_TRIGGER_TOKENS, CONTEXT_ROOM, "clearing");
    expect(rule.clearResults).toBe(false);
    // The provider read its placeholders (about 100 characters) for all but the newest results: its
    // count of the request before this step, as it reported it, is past the trigger on those alone,
    // and under the ceiling past which the room would clear them itself.
    const before = entries.slice(0, -2);
    const ownChars = before.reduce(
      (sum, entry) =>
        sum + (entry.kind === "result" ? entry.text.length : entry.chars),
      0,
    );
    const providerSaw = rule.trigger + 5_000;
    expect(providerSaw).toBeLessThan(rule.ceiling - 3_500);
    const plan = planRoom(
      entries,
      withCount(undefined, ownChars, providerSaw),
      rule,
    );
    expect(plan.added).toEqual([]);
    expect(plan.leftOutAdded.length).toBeGreaterThan(1_000);
    expect(plan.tokens).toBeLessThanOrEqual(rule.low + 1);
  });

  /*
   * Where the provider's own clearing has less than its clear_at_least to clear (helpers' answers it
   * never clears, the newest it keeps), it clears nothing, and every request grew toward the window
   * until the provider refused one. FOUND AFTER THE CLEAR_AT_LEAST CHANGE (s7-room-quality).
   */
  test("where the provider's clearing can't keep up, the room takes over past the ceiling, and steps aside under it", () => {
    const step = (id: string, tool: string, size: number): RoomEntry[] => [
      { kind: "other", chars: 60, callIds: [id] },
      { kind: "result", callId: id, tool, text: `${id} ${"x".repeat(size)}` },
    ];
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask" },
      ...Array.from({ length: 8 }, (_, at) =>
        step(`helper-${at}`, "run_subagent", 30_000),
      ).flat(),
      // The helpers answered an earlier turn: this turn's would stay whole (EA56).
      { kind: "other", chars: 40, fromPerson: true, id: "ask-2" },
      ...Array.from({ length: 4 }, (_, at) =>
        step(`read-${at}`, "notion__notion-fetch", 30_000),
      ).flat(),
    ];
    const rule = roomRule(100_000, CONTEXT_ROOM, "clearing");
    expect(rule.ceiling).toBe(100_000 + 16_500);
    // Anthropic cleared nothing: what it said the last request came to is the whole of it.
    const whole = entries.reduce(
      (sum, entry) =>
        sum + (entry.kind === "result" ? entry.text.length + 2 : entry.chars),
      0,
    );
    const past = planRoom(
      entries,
      withCount(undefined, whole - 30_000, 118_000),
      rule,
    );
    // Its count plus the newest read is past the ceiling, so the room clears here, down to its low mark, oldest first, the helpers' answers last.
    // (A step cleared short of a band is left out whole in the same batch: PX-51.)
    expect(past.added.length + past.leftOutAdded.length).toBeGreaterThan(0);
    expect(past.leftOutAdded[0] ?? past.added[0]?.callId).toBe("read-0");
    expect(past.tokens).toBeLessThanOrEqual(rule.low + 1);
    // Under the ceiling, past the trigger: the provider's own clearing still has its turn.
    const under = planRoom(
      entries,
      withCount(undefined, whole - 30_000, 95_000),
      rule,
    );
    expect(under.tokens).toBeGreaterThan(rule.trigger);
    expect(under.tokens).toBeLessThanOrEqual(rule.ceiling);
    expect(under.added).toEqual([]);
    // Elsewhere the same ceiling bounds the wait for a whole band; a harder try clears any amount.
    expect(roomRule(100_000).ceiling).toBe(100_000 + 16_500);
    expect(harderRule(100_000, 1)).toMatchObject({
      ceiling: 100_000 + 16_500,
      clearAtLeast: 0,
    });
  });

  test("a harder try keeps fewer results, clears any amount and lets go of the boundary", () => {
    expect(harderRule(100_000, 0)).toEqual(roomRule(100_000));
    expect(harderRule(100_000, 1)).toMatchObject({
      keep: 3,
      keepTokens: roomRule(100_000).keepTokens * 0.75,
      clearAtLeast: 0,
      holdBoundary: false,
    });
    expect(harderRule(100_000, 3)).toMatchObject({ keep: 0, keepTokens: 0 });
  });

  test("OpenAI routes step aside only where compaction is on; others never", () => {
    expect(
      anthropicClearing(routePolicy("openai-api"), 150_000),
    ).toBeUndefined();
    expect(
      stepsAside(routePolicy("openai-api"), {
        clearingSent: false,
        compactionOn: true,
      }),
    ).toBe("compaction");
    expect(
      stepsAside(routePolicy("openai-api"), {
        clearingSent: false,
        compactionOn: false,
      }),
    ).toBeUndefined();
    expect(
      stepsAside(routePolicy("gemini-api"), {
        clearingSent: true,
        compactionOn: true,
      }),
    ).toBeUndefined();
  });
});

describe("what is cleared first", () => {
  /*
   * FAILED BEFORE THIS CHANGE (candidate 1, PX-53 and PX-57): kept by count, a run of short pages
   * read one at a time went out of what stays whole as fast as it came in (by size, forty of them fit
   * where four did), and a long result read part by part pushed out what could not be read again
   * while what could (behind its res_ handle) stayed.
   */
  test("a run of short results stays whole by size, and what reads again by handle is cleared first", () => {
    const step = (id: string, text: string): RoomEntry[] => [
      { kind: "other", chars: 40, callIds: [id] },
      { kind: "result", callId: id, tool: "notion__notion-fetch", text },
    ];
    const handle = `res_${"a".repeat(24)}`;
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask-1" },
      ...step("early", `EARLY ${"y".repeat(20_000)}`),
      ...step(
        "kept-long",
        `KEPT ${"z".repeat(20_000)} [OpenBot: this answer is 90,000 characters long and kept whole under handle "${handle}"]`,
      ),
      ...Array.from({ length: 15 }, (_, at) =>
        step(`page-${at}`, `PAGE ${at} ${"p".repeat(1_400)}`),
      ).flat(),
      ...step("latest", `LATEST ${"q".repeat(30_000)}`),
    ];
    const plan = planRoom(entries, undefined, {
      ...roomRule(30_000, CONTEXT_ROOM),
      clearAtLeast: 0,
    });
    const cleared = plan.added.map((each) => each.callId);
    // What reads again by its handle goes first, before the older result that can't.
    expect(cleared[0]).toBe("kept-long");
    // Every short page stays whole, far past any count of results.
    for (let at = 0; at < 15; at += 1)
      expect(cleared).not.toContain(`page-${at}`);
  });
});
