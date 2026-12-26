/**
 * Gemma 4's reasoning, as Google's OpenAI-compatible endpoint really sent it (recorded 10 Dec 2026
 * in fixtures/reasoning-tags), taken out of the answer text: whole, split anywhere across network
 * pieces, a tag split across chunks, and a block the answer never closed.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  chatCompletionBody,
  chatCompletionsStream,
  reasoningTagsFetch,
  reasoningTagsFor,
  ThoughtSplitter,
  withReasoningDefaults,
} from "./reasoning-tags";

const FIXTURES = join(import.meta.dir, "fixtures", "reasoning-tags");
const recorded = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const gemma = reasoningTagsFor("gemma-4-31b-it");
if (!gemma) throw new Error("Gemma 4 is not in reasoning-tags.json");

type Read = {
  content: string;
  reasoning: string;
  calls: number;
  finished: boolean;
};

/** What a client reads from a stream: its answer text, its reasoning, its tool calls. */
function read(sse: string): Read {
  const out: Read = { content: "", reasoning: "", calls: 0, finished: false };
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") continue;
    for (const choice of JSON.parse(payload).choices ?? []) {
      out.content += choice.delta?.content ?? "";
      out.reasoning += choice.delta?.reasoning_content ?? "";
      out.calls += choice.delta?.tool_calls?.length ?? 0;
      if (choice.finish_reason) out.finished = true;
    }
  }
  return out;
}

/** The stream through the filter, handed over in pieces of `size` bytes (0: whole). */
async function filtered(sse: string, size = 0): Promise<string> {
  const bytes = new TextEncoder().encode(sse);
  const pieces: Uint8Array[] = [];
  if (!size) pieces.push(bytes);
  else
    for (let at = 0; at < bytes.length; at += size)
      pieces.push(bytes.slice(at, at + size));
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      controller.close();
    },
  });
  return new Response(source.pipeThrough(chatCompletionsStream(gemma!))).text();
}

/** The recorded stream with every content delta cut into one-character deltas. */
function characterByCharacter(sse: string): string {
  const out: string[] = [];
  for (const line of sse.split("\n")) {
    const payload = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (!payload || payload === "[DONE]") {
      out.push(line);
      continue;
    }
    const chunk = JSON.parse(payload);
    const content: string | undefined = chunk.choices?.[0]?.delta?.content;
    if (!content) {
      out.push(line);
      continue;
    }
    [...content].forEach((character, at) => {
      const piece = structuredClone(chunk);
      piece.choices[0].delta.content = character;
      if (at < content.length - 1) delete piece.choices[0].delta.tool_calls;
      out.push(`data: ${JSON.stringify(piece)}`, "");
    });
  }
  return out.join("\n");
}

/** What the model thought and what it answered, read off the raw recording. */
function expected(sse: string) {
  const { content } = read(sse);
  const match = /^\s*<thought>([\s\S]*?)<\/thought>\s*([\s\S]*)$/.exec(content);
  if (!match) throw new Error("the recording has no thought block");
  return { reasoning: match[1], content: match[2], raw: content };
}

const THOUGHTFUL = [
  "gemma-4-31b-it.stream.sse",
  "gemma-4-26b-a4b-it.stream.sse",
  "gemma-4-31b-it.tool-call.stream.sse",
  "gemma-4-26b-a4b-it.tool-result.stream.sse",
];

describe("Gemma 4's thought block, as Google streamed it", () => {
  for (const name of THOUGHTFUL) {
    const sse = recorded(name);
    const want = expected(sse);

    test(`${name}: the raw answer starts with its thinking`, () => {
      expect(want.raw.startsWith("<thought>")).toBe(true);
    });

    for (const size of [0, 1, 3, 17, 64]) {
      test(`${name}: answer and reasoning apart, in ${size || "one"}-byte pieces`, async () => {
        const got = read(await filtered(sse, size));
        expect(got.content).toBe(want.content);
        expect(got.content).not.toContain("<thought");
        expect(got.reasoning).toBe(want.reasoning);
        expect(got.calls).toBe(read(sse).calls);
        expect(got.finished).toBe(true);
      });
    }

    test(`${name}: a tag split across chunks`, async () => {
      const got = read(await filtered(characterByCharacter(sse)));
      expect(got.content).toBe(want.content);
      expect(got.reasoning).toBe(want.reasoning);
    });

    test(`${name}: a block still open when the stream ends is reasoning`, async () => {
      // The answer cut off at its closing tag: the chunk that closed it keeps only its thinking.
      const lines = sse.split("\n");
      const closing = lines.findIndex((line) => line.includes("</thought>"));
      const chunk = JSON.parse(lines[closing].slice(5));
      const delta = chunk.choices[0].delta;
      delta.content = delta.content.slice(
        0,
        delta.content.indexOf("</thought>"),
      );
      delete delta.tool_calls;
      const cut = [
        ...lines.slice(0, closing),
        `data: ${JSON.stringify(chunk)}`,
        "",
        "data: [DONE]",
        "",
      ].join("\n");
      for (const ending of [cut, cut.replace("data: [DONE]", "")]) {
        const got = read(await filtered(characterByCharacter(ending)));
        expect(got.content).toBe("");
        expect(got.reasoning).toBe(want.reasoning);
      }
    });
  }

  test("CR and CRLF streams keep their line endings and separate reasoning", async () => {
    const sse = recorded("gemma-4-31b-it.tool-call.stream.sse");
    const clean = await filtered(sse);
    for (const ending of ["\r", "\r\n"]) {
      const input = sse.replaceAll("\n", ending);
      expect(await filtered(input, 1)).toBe(clean.replaceAll("\n", ending));
    }
  });

  test("an answer with no thinking (reasoning_effort minimal) goes through byte for byte", async () => {
    for (const name of [
      "gemma-4-31b-it.minimal.stream.sse",
      "gemma-4-31b-it.minimal.tool-call.stream.sse",
      "gemma-4-31b-it.minimal.tool-result.stream.sse",
    ]) {
      const sse = recorded(name);
      expect(await filtered(sse, 5)).toBe(sse);
    }
  });

  test("a whole (unstreamed) answer", () => {
    const body = JSON.parse(
      chatCompletionBody(recorded("gemma-4-31b-it.json"), gemma!) ?? "{}",
    );
    expect(body.choices[0].message.content).toBe("OK");
    expect(body.choices[0].message.reasoning_content).toContain('"OK"');
  });
});

describe("only a leading block, only for a family", () => {
  test("tags inside the answer stay answer", () => {
    const splitter = new ThoughtSplitter(["thought"]);
    const first = splitter.push("Use <thought> to mark it.");
    const rest = splitter.end();
    expect(first.content + rest.content).toBe("Use <thought> to mark it.");
    expect(first.reasoning + rest.reasoning).toBe("");
  });

  test("a partial opener that never completes is answer", () => {
    const splitter = new ThoughtSplitter(["thought"]);
    expect(splitter.push("<tho").content).toBe("");
    expect(splitter.end().content).toBe("<tho");
  });

  test("an empty think block (Qwen3 with thinking off) leaves the answer", () => {
    const family = reasoningTagsFor("Qwen/Qwen3-32B");
    expect(family?.tags).toEqual(["think"]);
    const splitter = new ThoughtSplitter(family!.tags);
    const split = splitter.push("<think>\n\n</think>\n\nHello");
    expect(split.content + splitter.end().content).toBe("Hello");
  });

  test("families by the model's own name", () => {
    expect(reasoningTagsFor("google/gemma-4-26b-a4b-it")?.family).toBe(
      "gemma-4",
    );
    expect(
      reasoningTagsFor("deepseek-ai/DeepSeek-R1-Distill-Qwen-32B")?.family,
    ).toBe("deepseek-r1");
    expect(reasoningTagsFor("gemini-3.6-flash")).toBeUndefined();
    expect(reasoningTagsFor("gpt-5.6-terra")).toBeUndefined();
    expect(reasoningTagsFor("gemma-3-27b-it")).toBeUndefined();
  });
});

describe("Gemma 4's reasoning effort", () => {
  test("minimal where the caller set none", () => {
    expect(
      withReasoningDefaults({ model: "gemma-4-31b-it" })?.reasoning_effort,
    ).toBe("minimal");
  });
  test("the caller's own is kept", () => {
    expect(
      withReasoningDefaults({
        model: "gemma-4-31b-it",
        reasoning_effort: "high",
      }),
    ).toBe(undefined);
    expect(
      withReasoningDefaults({
        model: "gemma-4-31b-it",
        extra_body: { google: { thinking_config: { include_thoughts: true } } },
      }),
    ).toBe(undefined);
  });
  test("no other model is touched", () => {
    expect(withReasoningDefaults({ model: "gemini-3.6-flash" })).toBe(
      undefined,
    );
    expect(withReasoningDefaults({ model: "qwen3-32b" })).toBe(undefined);
  });
});

describe("reasoningTagsFetch, as a model client calls it", () => {
  const google =
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

  test("a streamed Gemma answer reaches the client clean, and the request asks for minimal", async () => {
    let sent: Record<string, unknown> = {};
    const upstream = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(recorded("gemma-4-31b-it.stream.sse"), {
        headers: {
          "content-type": "text/event-stream",
          "content-length": "976",
        },
      });
    }) as typeof fetch;
    const response = await reasoningTagsFetch(upstream)(google, {
      method: "POST",
      body: JSON.stringify({
        model: "gemma-4-31b-it",
        stream: true,
        messages: [],
      }),
    });
    expect(sent.reasoning_effort).toBe("minimal");
    expect(response.headers.get("content-length")).toBeNull();
    const got = read(await response.text());
    expect(got.content).toBe("OK");
    expect(got.reasoning).not.toBe("");
  });

  test("any other model's call and answer go as they came", async () => {
    const raw = recorded("gemma-4-31b-it.stream.sse");
    let body = "";
    const upstream = (async (_url: string, init?: RequestInit) => {
      body = String(init?.body);
      return new Response(raw, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;
    const asked = JSON.stringify({
      model: "gemini-3.6-flash",
      stream: true,
      messages: [],
    });
    const response = await reasoningTagsFetch(upstream)(google, {
      method: "POST",
      body: asked,
    });
    expect(body).toBe(asked);
    expect(await response.text()).toBe(raw);
  });
});
