/**
 * THE MODEL'S REASONING GOES BACK WITH EACH STEP, on every later step of the turn and on the next
 * turn, for this Mastra Bot. Driven through the real path (reasoning-turns.ts): this Bot's own
 * Mastra server, dialled through `@ag-ui/mastra` as OpenBot dials a Mastra Bot, each run's events
 * applied by `@ag-ui/client`, and the next run sent the thread that left. What is asserted is what
 * the provider receives, on fakes that refuse what the real APIs refuse (fake-reasoning-provider.ts).
 *
 * Before: Claude's later steps were sent without the blocks the provider binds to its history, and a
 * GPT model behind OpenBot's gateway was asked on Chat Completions, which hands no reasoning back,
 * so every step after the first planned again from nothing (2.6x slower on GPT-6.1 Sol and 2.2x on
 * Claude Opus 5.5, measured live on OpenBot's TypeScript engine on 11 Dec 2026).
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Call,
  fakeReasoningProvider,
  type Recorded,
  type Step,
} from "./fake-reasoning-provider.ts";

// It starts real processes (scripts/test-timeouts.ts): a Mastra server and its bridge, in a child.
setDefaultTimeout(60_000);

const TOKEN = "test-managed-token";

type Message = {
  id: string;
  role: string;
  content?: unknown;
  encryptedValue?: string;
  toolCalls?: { id: string }[];
};

/** The two turns, in a Bun of its own, through files rather than pipes (index.test.ts says why). */
async function twoTurns(
  env: Record<string, string>,
  steps: Step[],
  givenBefore: string[] = [],
) {
  const provider = fakeReasoningProvider(steps, givenBefore);
  const directory = mkdtempSync(join(tmpdir(), "mastra-reasoning-"));
  const out = join(directory, "stdout");
  const err = join(directory, "stderr");
  try {
    const child = Bun.spawn(
      [
        Bun.argv[0],
        "--no-env-file",
        join(import.meta.dir, "reasoning-turns.ts"),
      ],
      {
        env: {
          PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
          MASTRA_TELEMETRY_DISABLED: "true",
          DO_NOT_TRACK: "1",
          NODE_ENV: "test",
          MANAGED_AGENT_TOKEN: TOKEN,
          TURN_TOKEN: TOKEN,
          OPENAI_API_KEY: "",
          OPENAI_BASE_URL: "",
          ANTHROPIC_API_KEY: "",
          ANTHROPIC_BASE_URL: "",
          ...Object.fromEntries(
            Object.entries(env).map(([key, value]) => [
              key,
              value.replace("{provider}", provider.url.replace(/\/$/, "")),
            ]),
          ),
        },
        stdout: Bun.file(out),
        stderr: Bun.file(err),
      },
    );
    const timer = setTimeout(() => child.kill(), 50_000);
    const exitCode = await child.exited;
    clearTimeout(timer);
    const stdout = readFileSync(out, "utf8");
    const line = stdout
      .trim()
      .split("\n")
      .reverse()
      .find((candidate) => candidate.startsWith("{"));
    if (exitCode !== 0 || !line)
      throw new Error(
        `two turns exited ${exitCode}\n${stdout}\n${readFileSync(err, "utf8")}\n${JSON.stringify(
          provider.requests.map((request) => request.refused ?? request.path),
        )}`,
      );
    const { first, second } = JSON.parse(line) as {
      first: Message[];
      second: Message[];
    };
    return { requests: provider.requests, first, second };
  } finally {
    await provider.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

const call = (id: string): Call => ({
  id,
  name: "read_record",
  args: { id },
});

describe("a Mastra Bot carries each step's reasoning to every later step and turn", () => {
  test("Claude: every step's signed thinking goes back, unchanged and in order, before its call", async () => {
    const { requests, first } = await twoTurns(
      {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-opus-5-5",
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "{provider}",
      },
      [
        {
          thinking: [{ thinking: "", signature: "sig-1" }],
          calls: [call("c1")],
        },
        {
          thinking: [{ thinking: "", signature: "sig-2" }],
          calls: [call("c2")],
        },
        { thinking: [{ thinking: "", signature: "sig-3" }], text: "All read." },
        { thinking: [{ thinking: "", signature: "sig-4" }], text: "Twelve." },
      ],
    );
    expect(requests.map((request) => request.refused)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);

    /** The signatures a request sends back, in the order it sends them. */
    const assistantBlocks = (request: Recorded | undefined) =>
      ((request?.body.messages ?? []) as { role: string; content: unknown }[])
        .filter((message) => message.role === "assistant")
        .map((message) =>
          Array.isArray(message.content)
            ? (message.content as { type: string; signature?: string }[])
            : [],
        );
    const sentBack = (index: number) =>
      assistantBlocks(requests[index])
        .flat()
        .filter((block) => block.type === "thinking")
        .map((block) => block.signature);
    expect(sentBack(0)).toEqual([]);
    expect(sentBack(1)).toEqual(["sig-1"]);
    expect(sentBack(2)).toEqual(["sig-1", "sig-2"]);
    expect(sentBack(3)).toEqual(["sig-1", "sig-2", "sig-3"]);
    // Thinking first in its message, then the step's call, as Claude answered it.
    expect(
      assistantBlocks(requests[1])
        .at(-1)
        ?.map((block) => block.type),
    ).toEqual(["thinking", "tool_use"]);

    // The thread holds it the AG-UI way: an encrypted value on the reasoning before each step.
    expect(
      first.filter(
        (message) =>
          message.role === "reasoning" &&
          typeof message.encryptedValue === "string",
      ),
    ).toHaveLength(3);

    // A block whose prefix changed is dropped, never refused: Opus 5.5 checks each block against
    // everything before it, and the route says so.
    for (const request of requests) {
      expect(request.headers["anthropic-beta"] ?? "").toContain(
        "thinking-binding-controls-2026-08-01",
      );
      expect(
        (request.body.thinking as { block_binding?: unknown } | undefined)
          ?.block_binding,
      ).toEqual({ prefix_mismatch_behavior: "drop_block" });
    }
  });

  test("GPT behind OpenBot's gateway: on the Responses API, stateless, every step's encrypted reasoning back before its call", async () => {
    const { requests } = await twoTurns(
      {
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-6.1-sol",
        OPENAI_API_KEY: "deployment-token",
        OPENAI_BASE_URL: "{provider}/api/model-provider/openai/v1",
        TURN_ROUTE: JSON.stringify({ via: "openai", token: "run-token" }),
      },
      [
        {
          reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
          calls: [call("c1")],
        },
        {
          reasoning: [{ id: "rs_2", encrypted: "enc-2" }],
          calls: [call("c2")],
        },
        { reasoning: [{ id: "rs_3", encrypted: "enc-3" }], text: "All read." },
        { reasoning: [{ id: "rs_4", encrypted: "enc-4" }], text: "Twelve." },
      ],
    );
    expect(requests).toHaveLength(4);
    for (const request of requests) {
      expect(request.path).toBe("/api/model-provider/openai/v1/responses");
      expect(request.refused).toBeUndefined();
      expect(request.body.store).toBe(false);
      expect(request.body.include).toContain("reasoning.encrypted_content");
    }
    const input = (index: number) =>
      (requests[index]?.body.input ?? []) as Record<string, unknown>[];
    const sentBack = (index: number) =>
      input(index)
        .filter((item) => item.type === "reasoning")
        .map((item) => item.encrypted_content);
    expect(sentBack(0)).toEqual([]);
    expect(sentBack(1)).toEqual(["enc-1"]);
    expect(sentBack(2)).toEqual(["enc-1", "enc-2"]);
    expect(sentBack(3)).toEqual(["enc-1", "enc-2", "enc-3"]);
    // Each step's reasoning right before the call it planned.
    expect(
      input(2)
        .filter(
          (item) => item.type === "reasoning" || item.type === "function_call",
        )
        .map((item) =>
          item.type === "reasoning" ? item.encrypted_content : item.call_id,
        ),
    ).toEqual(["enc-1", "c1", "enc-2", "c2"]);
  });

  test("from one GPT model to another, the reasoning goes back and OpenAI leaves out what the new model can't read", async () => {
    const gateway = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "deployment-token",
      OPENAI_BASE_URL: "{provider}/api/model-provider/openai/v1",
      TURN_ROUTE: JSON.stringify({ via: "openai", token: "run-token" }),
    };
    const sol = await twoTurns({ ...gateway, BOT_MODEL: "gpt-6.1-sol" }, [
      { reasoning: [{ id: "rs_1", encrypted: "enc-1" }], calls: [call("c1")] },
      { reasoning: [{ id: "rs_2", encrypted: "enc-2" }], text: "All read." },
      { reasoning: [{ id: "rs_3", encrypted: "enc-3" }], text: "Twelve." },
    ]);
    // The deployment's model changed. OpenAI: "When you switch model families, the API omits
    // incompatible reasoning from the model's context"
    // (https://developers.openai.com/api/docs/guides/reasoning, read 12 Dec 2026), so Sol's items
    // go back, and come back into use on a switch back.
    const { requests } = await twoTurns(
      {
        ...gateway,
        BOT_MODEL: "gpt-6-luna",
        TURN_FROM: JSON.stringify(sol.second),
      },
      [{ reasoning: [{ id: "rs_9", encrypted: "enc-9" }], text: "Twelve." }],
      ["enc-1", "enc-2", "enc-3"],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.refused).toBeUndefined();
    expect(
      ((requests[0]?.body.input ?? []) as Record<string, unknown>[])
        .filter((item) => item.type === "reasoning")
        .map((item) => item.encrypted_content),
    ).toEqual(["enc-1", "enc-2", "enc-3"]);
  });

  test("an OpenAI-shaped reasoning item goes back only to a model of the maker that wrote it", async () => {
    // A pure rule, on the model the Bot builds: an item Grok wrote (on a wire shaped like OpenAI's)
    // never reaches GPT, and one GPT-6.1 Sol wrote does reach GPT-6 Luna.
    const { withStatelessReasoning } = await import(
      "../src/mastra/reasoning-carry.ts"
    );
    const { routePolicy } = await import("../../shared/model-call-policy.ts");
    const asked: Record<string, unknown>[] = [];
    const model = withStatelessReasoning(
      {
        specificationVersion: "v3",
        provider: "openai.responses",
        modelId: "gpt-6-luna",
        supportedUrls: {},
        doGenerate: async (options: Record<string, unknown>) => {
          asked.push(options);
          return { content: [] };
        },
        doStream: async () => ({}),
      },
      routePolicy("openai-api"),
    ) as { doGenerate: (options: Record<string, unknown>) => Promise<unknown> };
    const part = (writer: string, encrypted: string) => ({
      type: "reasoning",
      text: "",
      providerOptions: {
        openai: {
          itemId: `rs_${encrypted}`,
          reasoningEncryptedContent: encrypted,
          openbotModel: writer,
        },
      },
    });
    await model.doGenerate({
      prompt: [
        {
          role: "assistant",
          content: [
            part("grok-4.7", "from-grok"),
            part("gpt-6.1-sol", "from-sol"),
            part("openai/o4-mini", "from-o4"),
          ],
        },
      ],
    });
    const prompt = (asked[0]?.prompt ?? []) as {
      content: { providerOptions: unknown }[];
    }[];
    const sent = (prompt[0]?.content ?? []).map((p) =>
      JSON.stringify(p.providerOptions),
    );
    expect(sent.join()).not.toContain("from-grok");
    expect(sent.join()).toContain("from-sol");
    expect(sent.join()).toContain("from-o4");
  });

  test("a reasoning value from another provider is never sent on: GPT's encrypted reasoning stays off a Claude request", async () => {
    const gpt = await twoTurns(
      {
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-6.1-sol",
        OPENAI_API_KEY: "deployment-token",
        OPENAI_BASE_URL: "{provider}/api/model-provider/openai/v1",
        TURN_ROUTE: JSON.stringify({ via: "openai", token: "run-token" }),
      },
      [
        {
          reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
          calls: [call("c1")],
        },
        { reasoning: [{ id: "rs_2", encrypted: "enc-2" }], text: "All read." },
        { reasoning: [{ id: "rs_3", encrypted: "enc-3" }], text: "Twelve." },
      ],
    );
    const { requests } = await twoTurns(
      {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-opus-5-5",
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "{provider}",
        TURN_FROM: JSON.stringify(gpt.second),
      },
      [{ thinking: [{ thinking: "", signature: "sig-9" }], text: "Twelve." }],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.refused).toBeUndefined();
    const sent = JSON.stringify(requests[0]?.body);
    for (const value of ["enc-1", "enc-2", "enc-3", "rs_1"])
      expect(sent).not.toContain(value);
    expect(sent).not.toContain('"type":"thinking"');
  });

  test("from one Claude model to another, the thinking stays in the conversation, as Anthropic asks", async () => {
    // https://platform.claude.com/docs/en/build-with-claude/preserved-thinking ("Switch models and
    // back", read 12 Dec 2026): keep sending the whole conversation; a block the new model can't
    // use is dropped by the API with no error, and read again on a switch back. Removing it loses
    // it for good.
    const opus = await twoTurns(
      {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-opus-5-5",
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "{provider}",
      },
      [
        {
          thinking: [{ thinking: "", signature: "sig-1" }],
          calls: [call("c1")],
        },
        { thinking: [{ thinking: "", signature: "sig-2" }], text: "All read." },
        { thinking: [{ thinking: "", signature: "sig-3" }], text: "Twelve." },
      ],
    );
    const { requests } = await twoTurns(
      {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-sonnet-5-5",
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "{provider}",
        TURN_FROM: JSON.stringify(opus.second),
      },
      [{ thinking: [{ thinking: "", signature: "sig-9" }], text: "Twelve." }],
      ["sig-1", "sig-2", "sig-3"],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.refused).toBeUndefined();
    expect(
      (
        (requests[0]?.body.messages ?? []) as {
          role: string;
          content: unknown;
        }[]
      )
        .filter((message) => message.role === "assistant")
        .flatMap((message) =>
          Array.isArray(message.content)
            ? (message.content as { type: string; signature?: string }[])
            : [],
        )
        .filter((block) => block.type === "thinking")
        .map((block) => block.signature),
    ).toEqual(["sig-1", "sig-2", "sig-3"]);
  });

  test("Claude, then GPT, then Claude again: Claude's earlier thinking goes back, and GPT's never does", async () => {
    // Anthropic: a turn from another provider's model goes at the end, and Claude's earlier
    // thinking stays valid (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking,
    // "A turn from another provider's model", read 12 Dec 2026).
    const claude = {
      BOT_PROVIDER: "anthropic",
      BOT_MODEL: "claude-opus-5-5",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: "{provider}",
    };
    const first = await twoTurns(claude, [
      { thinking: [{ thinking: "", signature: "sig-1" }], calls: [call("c1")] },
      { thinking: [{ thinking: "", signature: "sig-2" }], text: "All read." },
      { thinking: [{ thinking: "", signature: "sig-3" }], text: "Twelve." },
    ]);
    const gpt = await twoTurns(
      {
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-6.1-sol",
        OPENAI_API_KEY: "deployment-token",
        OPENAI_BASE_URL: "{provider}/api/model-provider/openai/v1",
        TURN_ROUTE: JSON.stringify({ via: "openai", token: "run-token" }),
        TURN_FROM: JSON.stringify(first.second),
      },
      [{ reasoning: [{ id: "rs_9", encrypted: "enc-9" }], text: "Twelve." }],
    );
    const { requests } = await twoTurns(
      { ...claude, TURN_FROM: JSON.stringify(gpt.second) },
      [{ thinking: [{ thinking: "", signature: "sig-4" }], text: "Twelve." }],
      ["sig-1", "sig-2", "sig-3"],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.refused).toBeUndefined();
    const sent = JSON.stringify(requests[0]?.body);
    expect(sent).not.toContain("enc-9");
    expect(
      (
        (requests[0]?.body.messages ?? []) as {
          role: string;
          content: unknown;
        }[]
      )
        .filter((message) => message.role === "assistant")
        .flatMap((message) =>
          Array.isArray(message.content)
            ? (message.content as { type: string; signature?: string }[])
            : [],
        )
        .filter((block) => block.type === "thinking")
        .map((block) => block.signature),
    ).toEqual(["sig-1", "sig-2", "sig-3"]);
  });

  test("a reasoning value from another provider is never sent on: Claude's thinking stays off a GPT request", async () => {
    const claude = await twoTurns(
      {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-opus-5-5",
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "{provider}",
      },
      [
        {
          thinking: [{ thinking: "", signature: "sig-1" }],
          calls: [call("c1")],
        },
        { thinking: [{ thinking: "", signature: "sig-2" }], text: "All read." },
        { thinking: [{ thinking: "", signature: "sig-3" }], text: "Twelve." },
      ],
    );
    const { requests } = await twoTurns(
      {
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-6.1-sol",
        OPENAI_API_KEY: "deployment-token",
        OPENAI_BASE_URL: "{provider}/api/model-provider/openai/v1",
        TURN_ROUTE: JSON.stringify({ via: "openai", token: "run-token" }),
        TURN_FROM: JSON.stringify(claude.second),
      },
      [{ reasoning: [{ id: "rs_1", encrypted: "enc-1" }], text: "Twelve." }],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.refused).toBeUndefined();
    const sent = JSON.stringify(requests[0]?.body);
    for (const signature of ["sig-1", "sig-2", "sig-3"])
      expect(sent).not.toContain(signature);
    expect(
      ((requests[0]?.body.input ?? []) as { type?: string }[]).filter(
        (item) => item.type === "reasoning",
      ),
    ).toEqual([]);
  });
});

/**
 * A LINE GPT MARKS AS ABOUT ITS WORK IS A PROGRESS LINE, NEVER THE BOT'S WORDS. OpenAI's Responses
 * API marks each assistant message `phase: "commentary"` (an update while it works, such as the
 * preamble before a call) or `"final_answer"` (developers.openai.com/api/docs/guides/reasoning,
 * "phase parameter"). Seen in real use on GPT-6.3 Astra: a GPT Bot's reply opened with the line
 * below, written while it worked, before its answer. Every engine now sends such a line on AG-UI's
 * reasoning channel, where the apps draw it as a status line in the turn's fold
 * (shared/progress-update.ts `isWorkingPhase`), and gives it back to the model as it wrote it.
 */
describe("a Mastra Bot shows GPT's working lines as progress lines", () => {
  /** The line a GPT Bot's reply opened with, as it was shown to the person. */
  const WORKING =
    "The pricing thread changed course: the team skipped the proposed A/B test. I'll separate decisions like that from updates that don't identify who approved them.";
  const ANSWER =
    "8 decisions in #openbot-general from Dec 25 to Jan 1, each with who made it and a link.";
  const gpt = {
    BOT_PROVIDER: "openai",
    BOT_MODEL: "gpt-6.3-astra",
    OPENAI_API_KEY: "deployment-token",
    OPENAI_BASE_URL: "{provider}/api/model-provider/openai/v1",
    TURN_ROUTE: JSON.stringify({ via: "openai", token: "run-token" }),
  };

  const wordsOf = (message: Message | undefined) =>
    typeof message?.content === "string" ? message.content : "";
  /** The assistant items a request sends back: reasoning, the model's messages, its calls. */
  const history = (request: Recorded | undefined) =>
    ((request?.body.input ?? []) as Record<string, unknown>[])
      .filter(
        (item) =>
          item.type === "reasoning" ||
          item.type === "function_call" ||
          item.role === "assistant",
      )
      .map((item) =>
        item.type === "reasoning"
          ? `reasoning:${String(item.encrypted_content)}`
          : item.type === "function_call"
            ? `call:${String(item.call_id)}`
            : `${String(item.phase ?? "words")}:${String(item.content)}`,
      );

  test("a commentary line is a progress line before its call, goes back to the model marked commentary, and stays in place in the thread as saved", async () => {
    const { requests, first } = await twoTurns(gpt, [
      {
        reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
        commentary: WORKING,
        calls: [call("c1")],
      },
      {
        reasoning: [{ id: "rs_2", encrypted: "enc-2" }],
        text: ANSWER,
        phase: "final_answer",
      },
      { reasoning: [{ id: "rs_3", encrypted: "enc-3" }], text: "Twelve." },
    ]);
    expect(requests).toHaveLength(3);
    for (const request of requests) expect(request.refused).toBeUndefined();

    // The thread as the run left it and as it is saved and read back (what a reload shows): the
    // line is a reasoning row after the step's own reasoning and right before the step's message,
    // and no message of the Bot's holds it as words.
    const step = first.findIndex((message) =>
      (message.toolCalls ?? []).some((toolCall) => toolCall.id === "c1"),
    );
    expect(step).toBeGreaterThan(0);
    expect(first[step - 1]?.role).toBe("reasoning");
    expect(first[step - 1]?.content).toBe(WORKING);
    expect(typeof first[step - 1]?.encryptedValue).toBe("string");
    expect(first[step - 2]?.role).toBe("reasoning");
    expect(wordsOf(first[step])).toBe("");
    const words = first
      .filter((message) => message.role === "assistant")
      .map(wordsOf);
    expect(words.join("\n")).not.toContain(WORKING);
    expect(words.at(-1)).toBe(ANSWER);

    // The model is sent its line back as it wrote it, marked as commentary, after its reasoning and
    // before its call: on the next step, and on the next turn from the thread as it was saved.
    const stepItems = [
      "reasoning:enc-1",
      `commentary:${WORKING}`,
      "call:c1",
    ] as const;
    expect(history(requests[1])).toEqual([...stepItems]);
    expect(history(requests[2])).toEqual([
      ...stepItems,
      "reasoning:enc-2",
      `words:${ANSWER}`,
    ]);
  });

  test("a step that ends the turn with only a commentary line says it as its words, so no turn ends silent", async () => {
    const { requests, first } = await twoTurns(gpt, [
      { reasoning: [{ id: "rs_1", encrypted: "enc-1" }], commentary: WORKING },
      { reasoning: [{ id: "rs_2", encrypted: "enc-2" }], text: "Twelve." },
    ]);
    expect(requests.map((request) => request.refused)).toEqual([
      undefined,
      undefined,
    ]);
    const bot = first.filter((message) => message.role === "assistant");
    expect(bot.map(wordsOf)).toEqual([WORKING]);
    expect(
      first.some(
        (message) =>
          message.role === "reasoning" && message.content === WORKING,
      ),
    ).toBe(false);
  });

  test("a Claude model carrying on a GPT thread is sent the line as the words GPT wrote", async () => {
    const thread = await twoTurns(gpt, [
      {
        reasoning: [{ id: "rs_1", encrypted: "enc-1" }],
        commentary: WORKING,
        calls: [call("c1")],
      },
      { reasoning: [{ id: "rs_2", encrypted: "enc-2" }], text: ANSWER },
      { reasoning: [{ id: "rs_3", encrypted: "enc-3" }], text: "Twelve." },
    ]);
    const { requests } = await twoTurns(
      {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-opus-5-5",
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "{provider}",
        TURN_FROM: JSON.stringify(thread.first),
      },
      [{ thinking: [{ thinking: "", signature: "sig-1" }], text: "Twelve." }],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.refused).toBeUndefined();
    const step = (
      (requests[0]?.body.messages ?? []) as { role: string; content: unknown }[]
    ).find(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some(
          (block: { type?: string }) => block.type === "tool_use",
        ),
    );
    expect(
      ((step?.content ?? []) as { type: string; text?: string }[]).map(
        (block) => (block.type === "text" ? `text:${block.text}` : block.type),
      ),
    ).toEqual([`text:${WORKING}`, "tool_use"]);
  });
});
