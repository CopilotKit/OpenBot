/**
 * THE PLAN KEPT CURRENT. On OpenBot Cloud (2026-12-08) a Bot on Claude Opus 5.5 wrote a six-step plan,
 * worked 33 steps without sending it again, and ticked all six in its last step: the person watched
 * "0 of 6 done" for 16 minutes. A Bot whose plan has a step still open and goes five tool steps
 * without updating it is now reminded to tick it, right after the latest results, once per stale
 * stretch (shared/plan-reminder.ts), as Claude Code reminds of a todo list it has stopped using.
 *
 * Driven as the server drives a long job, each step a run of its own whose calls are handed back and
 * answered. The Bot says a line on every step, so the progress reminder stays out of it: what is
 * read is the plan reminder alone, in the requests the provider receives.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PLAN_REMINDER } from "../../shared/plan-reminder.ts";
import { REMINDER } from "../src/progress-reminder.ts";
import {
  type Call,
  fakeProvider,
  type Recorded,
  type Turn,
} from "./fake-provider.ts";
import {
  conversation,
  pendingOf,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const PLAN_TOOL = {
  name: "update_plan",
  description: "Keep a short checklist of a long job.",
  parameters: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            step: { type: "string" },
            status: { type: "string" },
          },
          required: ["step", "status"],
        },
      },
    },
    required: ["steps"],
  },
};

const CITIES = ["Oslo", "Lima", "Pune", "Kyiv", "Rome", "Doha"];

/** The plan with the first `done` cities completed and the next in progress. */
function planAt(done: number) {
  return {
    steps: CITIES.map((city, index) => ({
      step: `Check ${city}`,
      status:
        index < done ? "completed" : index === done ? "in_progress" : "pending",
    })),
  };
}

/**
 * A job of `steps` weather checks on Claude Opus 5.5, a line said on each. The plan is written beside
 * the first call; `updates` says which later steps send it again (with every step before them done).
 */
async function runJob(steps: number, updates: number[] = []) {
  const respond = (_request: Recorded, index: number): Turn => {
    const step = index + 1;
    if (step > steps) return { text: "All six cities are dry." };
    const calls: Call[] = [];
    if (step === 1 || updates.includes(step))
      calls.push({
        id: `plan_${step}`,
        name: "update_plan",
        args: planAt(step === 1 ? 0 : Math.min(step - 1, CITIES.length)),
      });
    calls.push({
      id: `call_${step}`,
      name: "get_weather",
      args: { city: CITIES[index % CITIES.length] },
    });
    return { text: `Checking city ${step}.`, calls };
  };
  const provider = await fakeProvider(respond);
  let snapshot: unknown[] = [];
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "anthropic",
          ANTHROPIC_API_KEY: "sk-ant-test",
          ANTHROPIC_BASE_URL: provider.base,
        },
      },
      async (base) => {
        let input = conversation({
          tools: [WEATHER_TOOL, PLAN_TOOL],
          forwardedProps: { openbotModel: { model: "claude-opus-5-5" } },
        });
        for (let runs = 0; runs <= steps; runs += 1) {
          const result = await run(base, { ...input, runId: `run-${runs}` });
          snapshot = await threadAfter(
            { ...input, runId: `run-${runs}` },
            result.events,
          );
          const pending = pendingOf(result.events) ?? [];
          if (pending.length === 0) break;
          input = {
            ...input,
            messages: [
              ...(snapshot as Record<string, unknown>[]),
              ...pending.map((id) => ({
                id: `result-${id}`,
                role: "tool",
                toolCallId: id,
                content: id.startsWith("plan_")
                  ? "Plan updated. Carry on."
                  : "18C and dry",
              })),
            ],
          };
        }
      },
    );
    return { requests: provider.requests, snapshot };
  } finally {
    await provider.close();
  }
}

function wordsOf(request: Recorded): string[] {
  const messages = (request.body.messages ?? []) as Record<string, unknown>[];
  return messages.map((message) =>
    typeof message.content === "string"
      ? message.content
      : JSON.stringify(message.content ?? ""),
  );
}

function planRemindersIn(request: Recorded): number[] {
  return wordsOf(request).flatMap((words, index) =>
    words.includes(PLAN_REMINDER) ? [index] : [],
  );
}

test("A plan written and never ticked on a 12-step job (Jordan's run): reminded once, after the fifth step that leaves it as it was, as a system message that stays where it was sent", async () => {
  const { requests, snapshot } = await runJob(12);
  assert.equal(requests.length, 13, "12 steps and the answer");
  // Step 1 writes the plan; steps 2 to 6 leave it. Requests 0 to 5 make steps 1 to 6: nothing yet.
  for (const request of requests.slice(0, 6))
    assert.deepEqual(planRemindersIn(request), []);
  // Request 6 makes step 7: it ends with the reminder, right after step 6's result.
  const first = requests[6] as Recorded;
  const [at] = planRemindersIn(first);
  assert.equal(at, wordsOf(first).length - 1);
  const messages = first.body.messages as Record<string, unknown>[];
  assert.equal(messages[at as number]?.role, "system");
  assert.ok(JSON.stringify(messages[(at as number) - 1]).includes("call_6"));
  // Every later request keeps it in the same place, and gets no second one.
  for (const request of requests.slice(7))
    assert.deepEqual(planRemindersIn(request), [at]);
  // A line on every step: the progress reminder never comes into it.
  for (const request of requests)
    assert.ok(!wordsOf(request).some((words) => words.includes(REMINDER)));
  assert.ok(
    !JSON.stringify(snapshot).includes(PLAN_REMINDER),
    "never in the thread the person sees",
  );
});

test("A plan ticked as the job goes is never reminded", async () => {
  const { requests } = await runJob(7, [2, 3, 4, 5, 6, 7]);
  assert.equal(requests.length, 8);
  for (const request of requests)
    assert.deepEqual(planRemindersIn(request), []);
});

test("An update starts the count again: sent again at step 2, reminded after step 7 rather than step 6", async () => {
  const { requests } = await runJob(9, [2]);
  const first = requests.findIndex(
    (request) => planRemindersIn(request).length > 0,
  );
  assert.equal(first, 7);
});
