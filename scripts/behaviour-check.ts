/**
 * THE BEHAVIOUR CHECK, RUN BY HAND BEFORE EACH RELEASE (docs/releasing.md, "Cutting one").
 *
 * A small fixed set of real tasks, each run once on a real model with the working rules every Bot is
 * given (`workingGuidance`, the same text a connected AG-UI Bot is sent), against apps faked here, and
 * graded: by plain checks on what the Bot did where they can decide it (which items it opened, what it
 * posted or saved), and by a second model where only reading the answer can. It prints pass or fail
 * per task and exits 1 on any fail.
 *
 * WHY BY HAND. No test, check or workflow calls a real model provider (docs/releasing.md, "No check
 * calls a model provider"): CI replays recorded answers, which hold our code, not the model's
 * behaviour. Whether the model reads every source or keeps its retries out of its answer only a fresh
 * run shows. Anthropic ("Define success criteria and build evaluations"; "Demystifying evals for AI
 * agents": "20-50 simple tasks drawn from real failures is a great start", code-based and model-based
 * graders together, run "on each agent change and model upgrade") and OpenAI ("Evaluation best
 * practices": metric checks plus model graders, pass/fail "for more reliability") gate a prompt or
 * model change the same way. It refuses to run in CI.
 *
 * The tasks, the apps they fake and the clock they run on are in behaviour-tasks.ts. Every task runs
 * on one clock, a Thursday afternoon, whatever day it is really run on, and the check refuses to
 * start if any task's answer would change with the real day (`dependsOnTheRealDay`).
 *
 *   bun scripts/behaviour-check.ts [--env-file .env] [--model claude-opus-5-5 ...]
 *     [--grader claude-sonnet-5-5] [--task <name> ...] [--effort high]
 *
 * Needs ANTHROPIC_API_KEY (yours, in the environment or the env file). About $1-2 a model.
 */

import { readFileSync } from "node:fs";
import {
  behaviourTasks,
  type Call,
  dependsOnTheRealDay,
  type Run,
  systemPrompt,
  type Task,
} from "./behaviour-tasks";
import { fetchWithRetry } from "./fetch-retry";
import { inCi } from "./model-replay";

// ---- The model ------------------------------------------------------------------------------------

async function messages(key: string, body: Record<string, unknown>) {
  // Through the repository's retry (rate limits and blips), with room for a long model turn.
  const response = await fetchWithRetry(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
    { timeoutMs: 600_000 },
  );
  if (!response.ok)
    throw new Error(
      `Anthropic answered ${response.status}: ${await response.text()}`,
    );
  return (await response.json()) as {
    content: Record<string, unknown>[];
    stop_reason: string;
  };
}

async function runTask(
  key: string,
  model: string,
  effort: string,
  now: Date,
  task: Task,
): Promise<Run> {
  const tools = task.tools();
  const names = Object.keys(tools);
  const conversation: Record<string, unknown>[] = [
    { role: "user", content: task.ask },
  ];
  const calls: Call[] = [];
  let final = "";
  for (let step = 0; step < 40; step++) {
    const reply = await messages(key, {
      model,
      // Room for a long answer and the thinking before it: a cut-off answer reads as empty.
      max_tokens: 32_000,
      output_config: { effort },
      system: systemPrompt(now, names),
      tools: names.map((name) => ({
        name,
        description: tools[name]?.description,
        input_schema: {
          type: "object",
          properties: tools[name]?.properties ?? {},
          ...(tools[name]?.required ? { required: tools[name]?.required } : {}),
        },
      })),
      messages: conversation,
    });
    if (reply.stop_reason === "refusal")
      return { calls, final, failed: "the model refused" };
    // Passed back as it came, thinking blocks included.
    conversation.push({ role: "assistant", content: reply.content });
    const text = reply.content
      .filter((block) => block.type === "text")
      .map((block) => String(block.text))
      .join("\n")
      .trim();
    if (text) final = text;
    const uses = reply.content.filter((block) => block.type === "tool_use");
    if (!uses.length)
      return {
        calls,
        final,
        ...(reply.stop_reason === "end_turn"
          ? {}
          : { failed: `the model stopped: ${reply.stop_reason}` }),
      };
    conversation.push({
      role: "user",
      content: uses.map((use) => {
        const input = (use.input ?? {}) as Record<string, unknown>;
        const answer = tools[String(use.name)]?.run(input) ?? {
          text: "No such action.",
          isError: true,
        };
        calls.push({ name: String(use.name), input, answer: answer.text });
        return {
          type: "tool_result",
          tool_use_id: use.id,
          content: answer.text,
          ...(answer.isError ? { is_error: true } : {}),
        };
      }),
    });
  }
  return { calls, final, failed: "still working after 40 steps" };
}

async function grade(
  key: string,
  grader: string,
  task: Task,
  run: Run,
): Promise<string[]> {
  const problems = [
    ...(run.failed ? [run.failed] : []),
    ...(task.check?.(run) ?? []),
  ];
  if (!task.rubric) return problems;
  const reply = await messages(key, {
    model: grader,
    max_tokens: 2_000,
    messages: [
      {
        role: "user",
        content: `You grade one run of an AI assistant. The person asked:\n<ask>${task.ask}</ask>\nWhat it did in their apps (tool calls in order, each with what the app answered):\n<calls>${JSON.stringify(run.calls)}</calls>\nIts final message to the person:\n<final>${run.final}</final>\nThe run passes only if this is true: ${task.rubric}\nAnswer with PASS or FAIL on the first line, then one sentence on why.`,
      },
    ],
  });
  const verdict = reply.content
    .filter((block) => block.type === "text")
    .map((block) => String(block.text))
    .join("")
    .trim();
  if (!/^PASS/i.test(verdict))
    problems.push(`grader: ${verdict.replace(/\s+/g, " ").slice(0, 300)}`);
  return problems;
}

// ---- Main -----------------------------------------------------------------------------------------

function flag(name: string): string[] {
  const values: string[] = [];
  process.argv.forEach((arg, at) => {
    if (arg === `--${name}` && process.argv[at + 1])
      values.push(process.argv[at + 1] as string);
  });
  return values;
}

if (inCi()) {
  console.error(
    'The behaviour check calls a model provider with your key and never runs in CI. See docs/releasing.md, "Cutting one".',
  );
  process.exit(1);
}
// Before any money is spent: a task whose answer moves with the real day fails on some days for no
// fault of the release (1.2.23's list-is-one-page, on a Monday).
const moving = dependsOnTheRealDay();
if (moving.length) {
  console.error(
    `These tasks would grade differently on another day, so the check would not mean the same thing:\n${moving.map((problem) => `  ${problem}`).join("\n")}`,
  );
  process.exit(1);
}
for (const file of flag("env-file"))
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const found = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (found?.[1] && !process.env[found[1]])
      process.env[found[1]] = (found[2] ?? "").replace(/^["']|["']$/g, "");
  }
const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.error("Set ANTHROPIC_API_KEY, or pass --env-file with it.");
  process.exit(1);
}
const models = flag("model").length ? flag("model") : ["claude-opus-5-5"];
const grader = flag("grader")[0] ?? "claude-sonnet-5-5";
const effort = flag("effort")[0] ?? "high";
const only = flag("task");

let failed = 0;
for (const model of models) {
  // Fresh apps for each model, on the check's own clock.
  const { now, tasks } = behaviourTasks();
  const chosen = only.length
    ? tasks.filter((task) => only.includes(task.name))
    : tasks;
  console.log(`\n${model} (effort ${effort}, graded by ${grader})`);
  const results = await Promise.all(
    chosen.map(async (task) => {
      try {
        const run = await runTask(key, model, effort, now, task);
        return { task, run, problems: await grade(key, grader, task, run) };
      } catch (error) {
        return {
          task,
          run: undefined,
          problems: [error instanceof Error ? error.message : String(error)],
        };
      }
    }),
  );
  for (const { task, run, problems } of results) {
    if (problems.length) failed++;
    console.log(`${problems.length ? "FAIL" : "pass"}  ${task.name}`);
    if (!problems.length) continue;
    for (const problem of problems) console.log(`      ${problem}`);
    // What the Bot said, so a person can judge the fail without running it again.
    if (run?.final)
      console.log(`      its answer: ${run.final.replace(/\s+/g, " ")}`);
  }
}
console.log(failed ? `\n${failed} failed.` : "\nAll passed.");
process.exit(failed ? 1 : 0);
