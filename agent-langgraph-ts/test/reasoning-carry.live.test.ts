/**
 * The model's reasoning carried from step to step, measured on each provider's real API.
 *
 * One turn of several dependent tool steps (each call needs the result before it), driven the way
 * the server drives it: every step a run of its own, the caller's thread applied by @ag-ui/client
 * and sent back with the step's result (`turn` in reasoning-carry.test.ts). Each request goes to the
 * provider through a recording pass-through on loopback, so what is measured is what the provider
 * was sent and what it answered: on steps 2 and later, that the step's reasoning went back, the
 * output tokens written, and the seconds taken.
 *
 * Before (live probes of 11 Dec 2026, the same request shape with the reasoning dropped): GPT-6.1
 * Sol at high wrote 114 to 427 tokens a later step and took 4 to 13 s, against 18 tokens and 1.2 to
 * 1.8 s carried; Claude Opus 5.5 at high wrote 1,195 to 1,633 tokens a later step in 10 to 14 s,
 * against 89 to 590 tokens in 1 to 5 s carried.
 *
 * Runs only with a provider's key set (it spends a few cents each): OPENBOT_LIVE_OPENAI_KEY,
 * OPENBOT_LIVE_ANTHROPIC_KEY, OPENBOT_LIVE_GEMINI_KEY. Skipped otherwise; reasoning-carry.test.ts
 * holds the request shape in CI without a key. Each run's numbers are printed as one JSON line
 * (`reasoning-carry-live`) for the speed dashboard.
 */
import assert from "node:assert/strict";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Message } from "@ag-ui/client";
import {
  conversation,
  type Event,
  pendingOf,
  run,
  threadAfter,
  withEngine,
} from "./helpers.ts";

type Step = {
  seconds: number;
  output?: number;
  reasoning?: number;
  /** Whether the request carried earlier reasoning back. */
  carried: boolean;
};

const CHAIN_TOOL = {
  name: "read_card",
  description:
    "Read one index card by its key. Each card names the key of the next card, or says END.",
  parameters: {
    type: "object",
    properties: { key: { type: "string" } },
    required: ["key"],
  },
};

const CARDS: Record<string, string> = {
  start: '{"code":"K7","next":"amber"}',
  amber: '{"code":"Q2","next":"basalt"}',
  basalt: '{"code":"M9","next":"cobalt"}',
  cobalt: '{"code":"R4","next":"END"}',
};

const TASK =
  "First work out, before any tool call, which of these cities is the 7th entry when the list is " +
  "sorted by the sum of the alphabet positions of its letters (A=1): Paris, Tokyo, Lima, Oslo, " +
  "Cairo, Quito, Rome, Bern, Doha, Riga, Kyiv, Baku, Male, Apia, Suva, Nuuk, Accra, Dakar, Hanoi, " +
  "Dhaka. Then read the index cards one at a time, starting from the key `start`: call read_card " +
  "once per step, never two at once, and follow each card's `next` until a card says END. Finally " +
  "answer in one line: the city, then the codes in order.";

/** A provider's answer read for its usage, by wire. */
function usageOf(
  path: string,
  text: string,
): { output?: number; reasoning?: number } {
  const found: { output?: number; reasoning?: number } = {};
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    if (path.endsWith("/responses") && event.type === "response.completed") {
      const usage = (event.response as { usage?: Record<string, unknown> })
        ?.usage;
      found.output = Number(usage?.output_tokens ?? 0);
      found.reasoning = Number(
        (usage?.output_tokens_details as { reasoning_tokens?: number })
          ?.reasoning_tokens ?? 0,
      );
    }
    if (path.endsWith("/messages") && event.type === "message_delta") {
      const usage = event.usage as { output_tokens?: number } | undefined;
      if (usage?.output_tokens !== undefined)
        found.output = usage.output_tokens;
    }
    const gemini = event.usageMetadata as
      | { candidatesTokenCount?: number; thoughtsTokenCount?: number }
      | undefined;
    if (gemini) {
      found.output =
        (gemini.candidatesTokenCount ?? 0) + (gemini.thoughtsTokenCount ?? 0);
      found.reasoning = gemini.thoughtsTokenCount ?? 0;
    }
  }
  return found;
}

/** Whether a request sends earlier reasoning back, by wire. */
function carries(path: string, body: Record<string, unknown>): boolean {
  if (path.endsWith("/responses"))
    return (
      (body.input ?? []) as { type?: string; encrypted_content?: string }[]
    ).some((item) => item.type === "reasoning" && !!item.encrypted_content);
  if (path.endsWith("/messages"))
    return ((body.messages ?? []) as { role: string; content: unknown }[]).some(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.content) &&
        (message.content as { type?: string }[]).some(
          (block) =>
            block.type === "thinking" || block.type === "redacted_thinking",
        ),
    );
  return (
    (body.contents ?? []) as {
      role?: string;
      parts?: Record<string, unknown>[];
    }[]
  ).some(
    (content) =>
      content.role === "model" &&
      (content.parts ?? []).some(
        (part) =>
          typeof part.thoughtSignature === "string" &&
          part.thoughtSignature !== "skip_thought_signature_validator",
      ),
  );
}

/** A pass-through to `upstream` that records each model call. */
async function recording(upstream: string) {
  const steps: Step[] = [];
  const server = createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks);
      // As OpenBot's gateway serves its Anthropic wire at `/anthropic`, to the provider's own path.
      const path = (request.url ?? "/").replace(/^\/anthropic(?=\/)/, "");
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers))
        if (
          typeof value === "string" &&
          !["host", "content-length", "connection", "accept-encoding"].includes(
            name,
          )
        )
          headers[name] = value;
      const started = Date.now();
      const answer = await fetch(`${upstream}${path}`, {
        method: request.method ?? "POST",
        headers,
        ...(raw.length ? { body: raw } : {}),
      });
      const text = await answer.text();
      if (request.method === "POST")
        steps.push({
          seconds: (Date.now() - started) / 1000,
          ...usageOf(path, text),
          carried: carries(path, raw.length ? JSON.parse(raw.toString()) : {}),
        });
      response.writeHead(answer.status, {
        "content-type":
          answer.headers.get("content-type") ?? "application/json",
      });
      response.end(text);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    steps,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** One turn, every step a run of its own, each card read answered as the caller would. */
async function chainTurn(
  base: string,
  model: string,
  /** The gateway route the run names, with the provider's key as its pass. */
  route?: { via: string; token: string },
): Promise<Message[]> {
  let input: Record<string, unknown> = {
    ...conversation({
      tools: [CHAIN_TOOL],
      forwardedProps: {
        openbotModel: { model, reasoningEffort: "high" },
        ...(route ? { openbotModelRoute: route } : {}),
      },
    }),
    messages: [
      {
        id: "standing-role:live",
        role: "system",
        content: "You are careful and brief.",
      },
      { id: "ask", role: "user", content: TASK },
    ],
  };
  for (let step = 0; step < 12; step += 1) {
    const result = await run(base, input);
    const failed = result.events.find(
      (event: Event) => event.type === "RUN_ERROR",
    );
    assert.equal(failed?.message, undefined, "the run ended without an error");
    const thread = await threadAfter(input, result.events);
    const pending = pendingOf(result.events) ?? [];
    if (pending.length === 0) return thread;
    const calls = new Map(
      thread.flatMap((message) =>
        (
          (
            message as {
              toolCalls?: { id: string; function: { arguments: string } }[];
            }
          ).toolCalls ?? []
        ).map((call) => [call.id, call.function.arguments]),
      ),
    );
    input = {
      ...input,
      runId: `live-${step + 1}`,
      messages: [
        ...thread,
        ...pending.map((id) => {
          let key = "";
          try {
            key = String(JSON.parse(calls.get(id) ?? "{}").key ?? "");
          } catch {}
          return {
            id: `result-${id}`,
            role: "tool",
            toolCallId: id,
            content: CARDS[key] ?? '{"error":"no such card"}',
          };
        }),
      ],
    };
  }
  throw new Error("the turn never ended");
}

const PROVIDERS = [
  {
    name: "OpenAI Responses",
    key: process.env.OPENBOT_LIVE_OPENAI_KEY?.trim(),
    model: "gpt-6.1-sol",
    upstream: "https://api.openai.com",
    // Through OpenBot's model gateway in miniature, as every Bot on a connection runs: the
    // provider's own route (shared/model-call-policy.json), the provider's key as the run's pass.
    via: "openai",
    env: (_key: string, base: string) => ({
      BOT_PROVIDER: "openai",
      OPENBOT_MODEL_GATEWAY_URL: base,
    }),
  },
  {
    name: "Anthropic",
    key: process.env.OPENBOT_LIVE_ANTHROPIC_KEY?.trim(),
    model: "claude-opus-5-5",
    upstream: "https://api.anthropic.com",
    via: "anthropic",
    env: (_key: string, base: string) => ({
      BOT_PROVIDER: "anthropic",
      OPENBOT_MODEL_GATEWAY_URL: base,
    }),
  },
  {
    name: "Gemini",
    key: process.env.OPENBOT_LIVE_GEMINI_KEY?.trim(),
    model: "gemini-3.8-flash",
    upstream: "https://generativelanguage.googleapis.com",
    via: undefined as string | undefined,
    env: (key: string, base: string) => ({
      BOT_PROVIDER: "google",
      GOOGLE_API_KEY: key,
      GOOGLE_GENERATIVE_AI_BASE_URL: base,
    }),
  },
];

for (const provider of PROVIDERS) {
  test(`${provider.name}: every later step of a tool turn is sent the reasoning before it`, {
    skip: provider.key
      ? false
      : `no OPENBOT_LIVE_${provider.name.split(" ")[0]?.toUpperCase()}_KEY`,
  }, async () => {
    const proxy = await recording(provider.upstream);
    try {
      const thread = await withEngine(
        { env: provider.env(provider.key ?? "", proxy.base) },
        (base) =>
          chainTurn(
            base,
            provider.model,
            provider.via
              ? { via: provider.via, token: provider.key ?? "" }
              : undefined,
          ),
      );
      const later = proxy.steps.slice(1);
      console.log(
        JSON.stringify({
          type: "reasoning-carry-live",
          provider: provider.name,
          model: provider.model,
          steps: proxy.steps,
          laterOutputMean:
            later.reduce((sum, step) => sum + (step.output ?? 0), 0) /
            Math.max(1, later.length),
          laterSecondsMean:
            later.reduce((sum, step) => sum + step.seconds, 0) /
            Math.max(1, later.length),
        }),
      );
      assert.ok(proxy.steps.length >= 3, "a turn of three steps or more");
      // Every later step was sent the reasoning of the steps before it.
      for (const [index, step] of later.entries())
        assert.ok(step.carried, `step ${index + 2} carried the reasoning`);
      const answer = thread.at(-1);
      assert.match(String(answer?.content ?? ""), /K7.*Q2.*M9.*R4/s);
    } finally {
      await proxy.close();
    }
  });
}
