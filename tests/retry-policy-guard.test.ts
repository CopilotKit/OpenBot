import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import {
  OPENBOT_FOLDERS,
  scanFile,
  scanRepository,
} from "../scripts/retry-policy-scan";

// It runs git and reads every TypeScript and Python file under the engines and shared/.
setDefaultTimeout(30_000);

/**
 * NO RETRY LOOP OUTSIDE OPENBOT'S ONE RETRY POLICY (scripts/retry-policy-scan.ts says what it reads
 * and why). Found on OpenBot Cloud, 14 and 15 Dec 2026: loops with rules of their own asked a router's
 * 400 again five times a conversation and four times a turn end, which the policy never asks again.
 * The backend runs the same scanner over its own code.
 */

const ROOT = resolve(import.meta.dir, "..");

/** Kinds and lines, not wording. */
const flagged = (file: string, lines: string[]) =>
  scanFile(file, lines.join("\n")).map(({ line, kind }) => ({ line, kind }));

describe("no retry loop outside the one retry policy", () => {
  test("a loop that asks a model again by its own rule fails; one that reads the policy passes", () => {
    // The shape found on Cloud: any failure, asked again, by a rule of its own.
    const own = [
      "export async function name(ask: () => Promise<string>) {",
      "  for (let attempt = 1; attempt <= 5; attempt += 1) {",
      "    try {",
      "      return await ask();",
      "    } catch (error) {",
      "      if (attempt === 5) throw error;",
      "    }",
      "  }",
      "}",
    ];
    expect(flagged("agent-x/src/name.ts", own)).toEqual([
      { line: 2, kind: "retry-loop" },
    ]);
    const policy = [
      'import { passingFailure } from "../../shared/model-retry.ts";',
      "export async function name(ask: () => Promise<string>) {",
      "  for (let attempt = 1; attempt <= 5; attempt += 1) {",
      "    try {",
      "      return await ask();",
      "    } catch (error) {",
      "      if (!passingFailure(error)) throw error;",
      "    }",
      "  }",
      "}",
    ];
    expect(flagged("agent-x/src/name.ts", policy)).toEqual([]);
  });

  /*
   * A loop can meet a failure without try/catch or `.catch(`: a rejection handler in `.then(read,
   * failed)`, raced against a deadline. A read at the start of a run asked again so, with settings of
   * its own, was seen only because one of them carried the policy's own name.
   */
  test("a loop that meets a failure in a promise's rejection handler is a retry loop too", () => {
    const own = [
      "export async function read(work: () => Promise<string>) {",
      "  for (;;) {",
      "    const outcome = await work().then(",
      '      (value) => ({ kind: "read", value }),',
      '      (error) => ({ kind: "failed", error }),',
      "    );",
      '    if (outcome.kind === "read") return outcome.value;',
      "    retries += 1;",
      "  }",
      "}",
    ];
    expect(flagged("shared/read.ts", own)).toEqual([
      { line: 2, kind: "retry-loop" },
    ]);
    // A `.then` with no rejection handler catches nothing.
    const passes = [
      "for (;;) {",
      "  const value = await work().then((read) => read.trim());",
      "  if (value) return value;",
      "  retries += 1;",
      "}",
    ];
    expect(flagged("shared/read.ts", passes)).toEqual([]);
  });

  test("a loop that is no model call says why, in four words or more", () => {
    const loop = (marker: string) => [
      marker,
      "for (let attempt = 0; ; attempt += 1) {",
      "  try { return await lock(); } catch { await pause(attempt); }",
      "}",
    ];
    expect(
      flagged(
        "shared/lock.ts",
        loop("// retry-policy: our own database lock, never a model"),
      ),
    ).toEqual([]);
    expect(flagged("shared/lock.ts", loop("// retry-policy: a lock"))).toEqual([
      { line: 1, kind: "retry-policy-without-a-reason" },
    ]);
  });

  test("a client's own retries left on fail; zero passes", () => {
    expect(
      flagged("agent-x/src/model.ts", [
        'const model = new ChatOpenAI({ model: "gpt-6.2-sol", maxRetries: 2 });',
      ]),
    ).toEqual([{ line: 1, kind: "client-retries" }]);
    expect(
      flagged("agent-x/src/model.ts", [
        'const model = new ChatOpenAI({ model: "gpt-6.2-sol", maxRetries: 0 });',
      ]),
    ).toEqual([]);
    expect(
      flagged("agent-x/src/model.py", [
        'model = ChatOpenAI(model="gpt-6.2-sol", max_retries=2)',
      ]),
    ).toEqual([{ line: 1, kind: "client-retries" }]);
  });

  test("an AI SDK call or a Mastra Agent that leaves the AI SDK's retries on fails", () => {
    const call = (options: string) => [
      'import { generateText as ask } from "ai";',
      `await ask({ model, prompt: "Hello"${options} });`,
    ];
    expect(flagged("agent-x/src/ask.ts", call(""))).toEqual([
      { line: 2, kind: "ai-sdk-retries" },
    ]);
    expect(flagged("agent-x/src/ask.ts", call(", maxRetries: 0"))).toEqual([]);
    expect(flagged("agent-x/src/ask.ts", call(", maxRetries: 2"))).toEqual([
      { line: 2, kind: "client-retries" },
    ]);
    const agent = (options: string) => [
      'import { Agent } from "@mastra/core/agent";',
      `const bot = new Agent({ id: "bot", model${options} });`,
    ];
    expect(flagged("agent-x/src/bot.ts", agent(""))).toEqual([
      { line: 2, kind: "ai-sdk-retries" },
    ]);
    expect(flagged("agent-x/src/bot.ts", agent(", maxRetries: 0"))).toEqual([]);
    // Another module's own `generateText` is not the AI SDK's.
    expect(
      flagged("agent-x/src/ask.ts", [
        'import { generateText } from "./local";',
        "await generateText({});",
      ]),
    ).toEqual([]);
  });

  test("a copy of the policy's settings fails; a read of the policy passes", () => {
    // A setting of the policy, written again (run-carry-on kept the 32 s ceiling so).
    expect(
      flagged("agent-x/src/wait.ts", [
        "const timing = { firstWaitMs: 500, longestWaitMs: 32_000 };",
      ]),
    ).toEqual([{ line: 1, kind: "policy-copy" }]);
    expect(
      flagged("agent-x/src/wait.py", [
        "timing = Retries(longest_wait_ms=32000)",
      ]),
    ).toEqual([{ line: 1, kind: "policy-copy" }]);
    expect(
      flagged("agent-x/src/wait.ts", [
        "const ceilings = { longestAskedWaitMs: { attended: 60_000 } };",
      ]),
    ).toEqual([{ line: 1, kind: "policy-copy" }]);
    // Claude Code's own retries, counted again beside the policy's.
    expect(
      flagged("agent-x/src/run.py", ['env["CLAUDE_CODE_MAX_RETRIES"] = "10"']),
    ).toEqual([{ line: 1, kind: "client-retries" }]);
    // Read from the policy, off, or said in a comment: no copy.
    expect(
      flagged("agent-x/src/wait.ts", [
        "const ceiling = { longestWaitMs: RETRY_POLICY.longestWaitMs };",
        "const asked = { longestAskedWaitMs: { ...RETRY_POLICY.longestAskedWaitMs } };",
        "// the policy's ceiling is longestWaitMs: 32_000",
      ]),
    ).toEqual([]);
    expect(
      flagged("agent-x/src/run.py", ['env["CLAUDE_CODE_MAX_RETRIES"] = "0"']),
    ).toEqual([]);
    // The policy's own file holds its numbers.
    expect(
      flagged("shared/model-retry.ts", [
        "const timing = { longestWaitMs: 32_000 };",
      ]),
    ).toEqual([]);
  });

  test("a Python loop that asks again by its own rule fails", () => {
    expect(
      flagged("agent-x/src/name.py", [
        "async def name(ask):",
        "    for attempt in range(5):",
        "        try:",
        "            return await ask()",
        "        except Exception:",
        "            if attempt == 4:",
        "                raise",
      ]),
    ).toEqual([{ line: 2, kind: "retry-loop" }]);
    expect(
      flagged("agent-x/src/name.py", [
        "async def name(ask):",
        "    for attempt in range(5):",
        "        try:",
        "            return await ask()",
        "        except Exception as error:",
        "            if passing_failure(error) is None:",
        "                raise",
      ]),
    ).toEqual([]);
  });

  test("OpenBot's engines and shared code have none", () => {
    expect(scanRepository(ROOT, OPENBOT_FOLDERS)).toEqual([]);
  });
});
