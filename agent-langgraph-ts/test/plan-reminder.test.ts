/**
 * THE PLAN, WITH NO REMINDER. On OpenBot Cloud (2026-12-08) a Bot on Claude Opus 5.5 wrote a six-step
 * plan, worked 33 steps without sending it again, and ticked all six in its last step. A reminder from
 * the harness after five stale steps was added for that; Claude Code sends none on current models
 * (it offers no task tool on Opus 5.5), so it was dropped (12 Dec 2026) and the plan tool's
 * description says once that an update goes only beside a real call.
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

/*
 * NO PLAN REMINDER (12 Dec 2026). Claude Code, the standard for this harness, sends none on current
 * models, so a plan left as it was written is never followed by a note from the harness: each request
 * carries the thread and nothing else. Red before the reminder was dropped (request 6 on carried it).
 */
test("A plan written and never ticked on a 12-step job (Jordan's run) gets no plan reminder, as in Claude Code: no request carries a note from the harness", async () => {
  const { requests, snapshot } = await runJob(12);
  assert.equal(requests.length, 13, "12 steps and the answer");
  for (const request of requests) {
    assert.deepEqual(planRemindersIn(request), []);
    const messages = (request.body.messages ?? []) as Record<string, unknown>[];
    assert.ok(
      !messages.some((message) => message.role === "system"),
      "no note mid-thread",
    );
    assert.ok(!JSON.stringify(messages).includes("plan hasn't been updated"));
  }
  // A line on every step: the progress reminder never comes into it.
  for (const request of requests)
    assert.ok(!wordsOf(request).some((words) => words.includes(REMINDER)));
  assert.ok(!JSON.stringify(snapshot).includes(PLAN_REMINDER));
});
