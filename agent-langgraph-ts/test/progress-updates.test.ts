/**
 * CLAUDE'S PROGRESS UPDATES, SHOWN. On Claude Opus 5.5, Sonnet 5.5, Fable 5 to 5.2 and Mythos 5.1
 * and 5.2, the line a Bot writes for the person between tool calls comes back as a `thinking` block,
 * empty at the default `display`, so a Bot on those models said nothing on a long job. Asked for
 * with `display: "updates"` and its beta, each one is the step's words, before the call it
 * introduces; an empty block says nothing, and every other model is asked exactly as before.
 * (https://platform.claude.com/docs/en/build-with-claude/thinking#progress-updates)
 *
 * Read where it matters: the HTTP request Claude receives, and the AG-UI events the run streams.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeProvider, type Responder } from "./fake-provider.ts";
import {
  conversation,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

const BETA = "thinking-display-updates-2026-08-18";
const CONTEXT_EDITING_BETA = "context-management-2025-06-27";
const LINE = "Checked the forecast list. Looking up Paris next.";

const envFor = (base: string) => ({
  BOT_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "sk-ant-test",
  ANTHROPIC_BASE_URL: base,
});

const ask = (model: string, effort = "high") =>
  conversation({
    tools: [WEATHER_TOOL],
    forwardedProps: { openbotModel: { model, reasoningEffort: effort } },
  });

/** A step as Claude streams it under `"updates"`: empty reasoning, a progress update, the call. */
const reasoned = {
  thinking: [
    { thinking: "", signature: "sig-reasoning" },
    { thinking: LINE, signature: "sig-update" },
  ],
};

/*
 * Every Claude route keeps Claude Code's rule (`room_rules.claude_code`): nothing cleared mid-run, so
 * Anthropic is never asked to clear, on any Claude model; a Claude that thinks carries Claude Code's
 * one edit, every earlier thought kept, and one that doesn't think carries none.
 */
test("Claude that writes progress updates is asked for their text, beside its effort and only the kept-thinking edit; every other model as before", async () => {
  const provider = await fakeProvider(() => ({ text: "ok" }));
  const writes = [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-fable-5",
    "claude-fable-5-2",
    "claude-mythos-5-1",
    "anthropic:claude-opus-5-5",
    "claude-opus-5.5",
  ];
  const before: [string, string | undefined][] = [
    ["claude-opus-5", "adaptive"],
    ["claude-sonnet-5", "adaptive"],
    ["claude-haiku-5-5", "adaptive"],
    ["claude-mythos-5", "adaptive"],
    ["claude-fable-5-3", "adaptive"],
    ["claude-opus-4-8", undefined],
  ];
  try {
    await withEngine({ env: envFor(provider.base) }, async (base) => {
      for (const model of [...writes, ...before.map(([id]) => id)])
        await run(base, ask(model, "xhigh"));
    });
    const sent = provider.requests;
    assert.equal(sent.length, writes.length + before.length);
    for (const [index, model] of writes.entries()) {
      const { body, headers } = sent[index]!;
      assert.deepEqual(
        body.thinking,
        { type: "adaptive", display: "updates" },
        model,
      );
      assert.deepEqual(body.output_config, { effort: "xhigh" }, model);
      const betas = String(headers["anthropic-beta"] ?? "").split(",");
      assert.ok(betas.includes(BETA), `${model}: ${betas}`);
      assertKeepsAllThinking(sent[index]!, model);
    }
    for (const [index, [model, type]] of before.entries()) {
      const request = sent[writes.length + index]!;
      const { body, headers } = request;
      assert.deepEqual(body.thinking, type ? { type } : undefined, model);
      const betas = String(headers["anthropic-beta"] ?? "").split(",");
      assert.ok(!betas.includes(BETA), `${model}: ${betas}`);
      if (type) assertKeepsAllThinking(request, model);
      else {
        assert.ok(!betas.includes(CONTEXT_EDITING_BETA), `${model}: ${betas}`);
        assert.equal(body.context_management, undefined, model);
      }
    }
  } finally {
    await provider.close();
  }
});

test("A progress update is one line of the step's words before its call; an empty thinking block says nothing", async () => {
  const provider = await fakeProvider(() => ({
    ...reasoned,
    calls: [{ id: "toolu_1", name: "get_weather", args: { city: "Paris" } }],
  }));
  try {
    const result = await withEngine({ env: envFor(provider.base) }, (base) =>
      run(base, ask("claude-opus-5-5")),
    );
    const events = result.events;
    const starts = events.filter(
      (event) => event.type === "TEXT_MESSAGE_START",
    );
    assert.equal(starts.length, 1, "one line");
    const said = events
      .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
      .map((event) => String(event.delta))
      .join("");
    assert.equal(
      said,
      LINE,
      "the progress update, and nothing for the empty block",
    );
    const at = (type: string) =>
      events.findIndex((event) => event.type === type);
    assert.ok(
      at("TEXT_MESSAGE_CONTENT") < at("TOOL_CALL_START"),
      "said before the call it introduces",
    );
    assert.equal(starts[0]!.role, "assistant");
    assert.equal(
      starts[0]!.messageId,
      events[at("TOOL_CALL_START")]!.parentMessageId,
    );
    // The caller's thread keeps the line, so it is still there once the run ends.
    const thread = (await threadAfter(ask("claude-opus-5-5"), events)) as {
      role: string;
      content?: string;
      toolCalls?: unknown[];
    }[];
    const step = thread.at(-1)!;
    assert.equal(step.role, "assistant");
    assert.equal(step.content, LINE);
    assert.equal(step.toolCalls?.length, 1);
    assert.equal(events.at(-1)!.type, "RUN_FINISHED");
  } finally {
    await provider.close();
  }
});

test("A model not asked for progress updates shows no thinking, as before", async () => {
  // What Claude Opus 5 would never send, sent anyway: its thinking is still not the person's.
  const provider = await fakeProvider(() => ({
    ...reasoned,
    calls: [{ id: "toolu_1", name: "get_weather", args: { city: "Paris" } }],
  }));
  try {
    const result = await withEngine({ env: envFor(provider.base) }, (base) =>
      run(base, ask("claude-opus-5")),
    );
    assert.ok(
      !result.events.some((event) => event.type.startsWith("TEXT_MESSAGE")),
    );
    // The step is its call alone, with no words.
    const thread = (await threadAfter(ask("claude-opus-5"), result.events)) as {
      role: string;
      content?: string;
      toolCalls?: unknown[];
    }[];
    assert.equal(thread.at(-1)!.role, "assistant");
    assert.ok(!thread.at(-1)!.content);
    assert.equal(thread.at(-1)!.toolCalls?.length, 1);
  } finally {
    await provider.close();
  }
});

test("The step after a handed-back call sends Claude its thinking blocks back unchanged, progress update included", async () => {
  // The call is handed back, and the next run carries the step on from the thread the events built.
  const respond: Responder = (_request, index) =>
    index === 0
      ? {
          ...reasoned,
          calls: [
            { id: "toolu_1", name: "get_weather", args: { city: "Paris" } },
          ],
        }
      : { text: "Sunny in Paris." };
  const provider = await fakeProvider(respond);
  try {
    const first = ask("claude-opus-5-5");
    const result = await withEngine(
      { env: envFor(provider.base) },
      async (base) => {
        const handedBack = await run(base, first);
        const thread = await threadAfter(first, handedBack.events);
        return run(base, {
          ...first,
          runId: "run-2",
          messages: [
            ...thread,
            {
              id: "result-1",
              role: "tool",
              toolCallId: "toolu_1",
              content: "Sunny, 21°C.",
            },
          ],
        });
      },
    );
    assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
    assert.equal(provider.requests.length, 2);
    const messages = provider.requests[1]!.body.messages as {
      role: string;
      content: unknown;
    }[];
    const step = messages.findLast((message) => message.role === "assistant")!;
    const thinking = (step.content as Record<string, unknown>[])
      .filter((part) => part.type === "thinking")
      .map(({ thinking: text, signature }) => ({ thinking: text, signature }));
    assert.deepEqual(thinking, reasoned.thinking);
    assert.ok(
      !(step.content as Record<string, unknown>[]).some(
        (part) => part.type === "text",
      ),
      "no text block put in Claude's message",
    );
  } finally {
    await provider.close();
  }
});

test("Claude behind a proxy that refuses the progress updates' beta: asked as before, answered, and remembered for the process", async () => {
  const refused = {
    status: 400,
    body: {
      type: "error",
      error: {
        type: "invalid_request_error",
        message: `Unexpected value(s) \`${BETA}\` for the \`anthropic-beta\` header.`,
      },
    },
  };
  const provider = await fakeProvider((request) =>
    String(request.headers["anthropic-beta"] ?? "").includes(BETA)
      ? refused
      : { text: "Sunny in Paris." },
  );
  try {
    await withEngine({ env: envFor(provider.base) }, async (base) => {
      for (const runId of ["run-1", "run-2"]) {
        const result = await run(base, {
          ...ask("claude-opus-5-5"),
          runId,
        });
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED", runId);
      }
    });
    assert.equal(provider.requests.length, 3, "refused once, not every run");
    for (const request of provider.requests.slice(1)) {
      const { body, headers } = request;
      assert.deepEqual(body.thinking, { type: "adaptive" });
      const betas = String(headers["anthropic-beta"] ?? "");
      assert.ok(!betas.includes(BETA));
      // Nothing else changes: still only Claude Code's kept-thinking edit, by its rule.
      assertKeepsAllThinking(request);
    }
  } finally {
    await provider.close();
  }
});
