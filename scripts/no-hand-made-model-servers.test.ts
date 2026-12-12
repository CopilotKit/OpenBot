/**
 * Every model answer in a test comes from aimock, never from a provider server a test makes up
 * (David, 2026-12-11: "aimock only").
 *
 * A hand-made stand-in for a provider answers only what its author thought to write, and accepts
 * what the real API refuses: the slice-2 reasoning tests' own fake took any thinking signature
 * until it was taught one rule, and every fake has to be taught each rule again. aimock
 * (`@copilotkit/aimock`, CopilotKit's) answers in each provider's wire format, is checked against
 * the real providers every day (https://aimock.copilotkit.dev/drift-detection/), and refuses what
 * they refuse: an unrecognised request, a thinking block it never signed or that comes back
 * changed, a stateless reasoning item without its encrypted content. Python tests start it through
 * `shared/aimock.py`; TypeScript tests import it.
 *
 * This holds it: no test file, and no shared test contract, serves a model provider's route (a
 * Messages, Responses, Chat Completions, Gemini or Bedrock path) from a server of its own, or
 * builds a model's answer in a provider's wire shape (a server that answers any path, or a patched
 * transport, does that without naming a route). The files that did before this guard are listed,
 * each to move onto aimock; the list only shrinks.
 * The CI-wide guard against real provider keys and hosts is scripts/no-live-model-providers.test.ts.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It runs git to list the tracked files; that takes well under a second.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const SELF = "scripts/no-hand-made-model-servers.test.ts";

/** A provider's route, as a stand-in server would answer it. */
const ROUTE =
  "(?:/v1/messages|/v1/responses|/chat/completions|:generateContent|:streamGenerateContent|/converse(?:-stream)?|/invoke(?:-with-response-stream)?)";

/**
 * A server answering a provider's route: a route decorator or registration naming one
 * (`@app.post("/v1/messages")`, `app.post("/v1/responses", ...)`), or a request handler testing
 * its own path against one (`self.path.startswith("/v1/messages")`, `url.pathname === ...`,
 * `path.endsWith("/chat/completions")`).
 */
export const HAND_MADE_SERVER = new RegExp(
  [
    String.raw`@\w+\.(?:post|route|api_route)\(\s*["'][^"']*${ROUTE}`,
    String.raw`\b(?:app|router|server)\.(?:post|all|route)\(\s*["'\x60][^"'\x60]*${ROUTE}`,
    String.raw`\bself\.path\b[^\n]*${ROUTE}`,
    String.raw`(?<!assert )\b(?:path|pathname|url|req\.url|request\.url)\b[\w.?]*\s*(?:===|==|\.startsWith\(|\.endsWith\(|\.includes\(|\.startswith\(|\.endswith\()\s*["'\x60][^"'\x60]*${ROUTE}`,
  ].join("|"),
);

/** Test code: test files, their helpers, and the shared test contracts. */
function testCode(): string[] {
  const listed = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "-z",
      "--",
      "*.py",
      "*.ts",
      "*.tsx",
      "*.mts",
      "*.js",
      "*.mjs",
    ],
    { cwd: ROOT },
  );
  return listed.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .filter((file) => file !== SELF)
    .filter((file) =>
      /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)conftest\.py$|^shared\/[^/]*_contract\.py$/.test(
        file,
      ),
    );
}

/**
 * A model's answer built by hand in a provider's wire shape, which a stand-in serves whatever path
 * it was asked on (an `http.server` handler, a patched HTTP transport): OpenAI's Chat Completions
 * (`"object": "chat.completion"`, `"chat.completion.chunk"`) and Responses (`"object": "response"`),
 * Anthropic's Messages (`"type": "message"` with a `"stop_reason"`), Gemini's `"candidates"`. Each
 * entry holds when all of its rules match the file.
 */
export const WIRE_SHAPES: RegExp[][] = [
  [
    /["']?object["']?\s*[:=]\s*["'](?:chat\.completion(?:\.chunk)?|response)["']/,
  ],
  [/["']?type["']?\s*[:=]\s*["']message["']/, /["']?stop_reason["']?\s*[:=]/],
  [/["']?candidates["']?\s*[:=]\s*\[/],
];

export function answersInWireShape(text: string): boolean {
  return WIRE_SHAPES.some((rules) => rules.every((rule) => rule.test(text)));
}

export function handMadeServers(): string[] {
  return testCode().filter((file) => {
    const text = readFileSync(join(ROOT, file), "utf8");
    return HAND_MADE_SERVER.test(text) || answersInWireShape(text);
  });
}

/**
 * The test code that served a provider's route itself when this guard came in (2026-12-11), each to
 * move onto aimock as it is next changed, and what the wire-shape rule found when it came in
 * (2026-12-12). Never add to it: a new test uses aimock.
 */
const BACKLOG = new Set<string>([
  "agent-adk/tests/test_progress_reminder.py",
  "agent-agno/tests/test_main.py",
  "agent-agno/tests/test_progress_reminder.py",
  "agent-claude-sdk/tests/test_no_claude_left_after_a_run.py",
  "agent-claude-sdk/tests/test_prompt_too_long.py",
  "agent-claude-sdk/tests/test_query_kept_across_steps.py",
  "agent-claude-sdk/tests/test_slash_text_reaches_model.py",
  "agent-crewai/tests/test_main.py",
  "agent-crewai/tests/test_progress_reminder.py",
  "agent-langgraph-agui/tests/test_model_choice.py",
  "agent-langgraph-agui/tests/test_model_retries.py",
  "agent-langgraph-agui/tests/test_progress_reminder.py",
  "agent-langgraph-agui/tests/test_progress_updates.py",
  "agent-langgraph-agui/tests/test_prompt_cache.py",
  "agent-langgraph-agui/tests/test_provider_boundaries.py",
  "agent-langgraph-agui/tests/test_thought_signatures.py",
  "agent-langgraph-agui/tests/test_tool_protocol.py",
  "agent-langgraph-ts/test/fake-provider.ts",
  "agent-langgraph-ts/test/refusal.test.ts",
  "agent-mastra/src/mastra/index.test.ts",
  "agent-microsoft/tests/test_gemini.py",
  "agent-microsoft/tests/test_main.py",
  "agent-openai-agents/tests/test_plan_route.py",
  "agent-pydantic-ai/tests/test_main.py",
  "shared/harness_contract.py",
  "shared/progress_reminder_contract.py",
]);

/**
 * EVERY aimock A TEST STARTS IS STRICT. Only strict aimock refuses what the real APIs refuse: a
 * request no fixture answers (503 rather than a made-up answer), a Claude thinking block it never
 * signed or that came back changed, and a stateless Responses request that sends a reasoning item
 * back without the encrypted content it was given (OpenAI's 404, "Items are not persisted when
 * `store` is set to false") or with content it never issued (400 `invalid_encrypted_content`).
 * With strict off aimock logs a warning and answers anyway, so a test that drops a model's
 * reasoning passes. So every start is strict: `new LLMock({ strict: true, ... })`, the command
 * line's `--strict`, and no request header turning it off (`X-AIMock-Strict: false`). A recorder
 * (`.enableRecording(...)`) is exempt: there the real API is the judge.
 */
const LLMOCK = /\bnew LLMock\(/g;

/** The text of a call's arguments, from its opening parenthesis to the one that closes it. */
function argumentsAt(source: string, open: number): string {
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    const char = source[at];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, at);
    }
  }
  return source.slice(open + 1);
}

/** Each way `source` starts aimock leniently, described; none when every start is strict. */
export function lenientStarts(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(LLMOCK)) {
    const start = match.index ?? 0;
    const args = argumentsAt(source, start + match[0].length - 1);
    if (/\bstrict\s*:\s*true\b/.test(args)) continue;
    const named = /(?:const|let|var)\s+(\w+)\s*=\s*$/.exec(
      source.slice(source.lastIndexOf("\n", start) + 1, start),
    )?.[1];
    if (named && source.includes(`${named}.enableRecording(`)) continue;
    const line = source.slice(0, start).split("\n").length;
    found.push(`line ${line}: new LLMock without strict: true`);
  }
  if (/["']--fixtures["']/.test(source) && !/["']--strict["']/.test(source))
    found.push("aimock's command line without --strict");
  if (/x-aimock-strict["']?\s*[:=,]\s*["']?(?:false|0)\b/i.test(source))
    found.push("X-AIMock-Strict turned off");
  return found;
}

/** Every tracked source file that starts aimock or sets its strict header. */
function aimockStarters(): string[] {
  const listed = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "-z",
      "--",
      "*.py",
      "*.ts",
      "*.tsx",
      "*.mts",
      "*.js",
      "*.mjs",
      "*.sh",
    ],
    { cwd: ROOT },
  );
  return listed.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .filter((file) => file !== SELF)
    .filter((file) => {
      const text = readFileSync(join(ROOT, file), "utf8");
      return /\bnew LLMock\(|["']--fixtures["']|x-aimock-strict/i.test(text);
    });
}

describe("every aimock a test starts is strict", () => {
  test("there are aimock starts to read", () => {
    expect(aimockStarters().length).toBeGreaterThan(2);
  });

  test("no file starts aimock leniently", () => {
    const lenient = Object.fromEntries(
      aimockStarters()
        .map((file) => [
          file,
          lenientStarts(readFileSync(join(ROOT, file), "utf8")),
        ])
        .filter(([, found]) => found.length > 0),
    );
    expect(lenient).toEqual({});
  });

  test("the rule tells a strict start from a lenient one", () => {
    expect(
      lenientStarts("const mock = new LLMock({ port: 0, strict: true });"),
    ).toEqual([]);
    expect(
      lenientStarts(
        'const mock = new LLMock({\n  host: "0.0.0.0",\n  strict: true,\n});',
      ),
    ).toEqual([]);
    expect(
      lenientStarts(
        "const recorder = new LLMock({ port: 0 });\nrecorder.enableRecording({ providers });",
      ),
    ).toEqual([]);
    expect(
      lenientStarts('[node, cli, "--fixtures", path, "--strict"]'),
    ).toEqual([]);
    expect(
      lenientStarts(
        'const mock = new LLMock({ host: "127.0.0.1", port: 0 } as never);',
      ),
    ).toEqual(["line 1: new LLMock without strict: true"]);
    expect(
      lenientStarts("const mock = new LLMock({ port: 0, strict: false });"),
    ).toHaveLength(1);
    expect(lenientStarts('[node, cli, "--fixtures", path]')).toEqual([
      "aimock's command line without --strict",
    ]);
    expect(lenientStarts('headers: { "X-AIMock-Strict": "false" }')).toEqual([
      "X-AIMock-Strict turned off",
    ]);
  });
});

describe("no test serves a model provider's route itself", () => {
  test("there is test code to read", () => {
    expect(testCode().length).toBeGreaterThan(100);
  });

  test("no test code outside the backlog starts a hand-made provider server", () => {
    expect(handMadeServers().filter((file) => !BACKLOG.has(file))).toEqual([]);
  });

  test("the backlog only shrinks: a file moved onto aimock leaves it", () => {
    const serving = new Set(handMadeServers());
    expect([...BACKLOG].filter((file) => !serving.has(file))).toEqual([]);
  });

  test("the Python tests' aimock is the version the TypeScript tests pin", () => {
    const pinned = (file: string, field: string) =>
      (
        JSON.parse(readFileSync(join(ROOT, file), "utf8")) as Record<
          string,
          Record<string, string>
        >
      )[field]?.["@copilotkit/aimock"];
    expect(pinned("scripts/aimock-install/package.json", "dependencies")).toBe(
      pinned("package.json", "devDependencies"),
    );
  });

  test("the rules catch the stand-ins tests have written", () => {
    for (const line of [
      '    @app.post("/v1/messages")',
      "    @app.post('/v1/chat/completions')",
      '            if not self.path.startswith("/v1/messages"):',
      '  } else if (path.endsWith("/chat/completions")) {',
      '          if (url.pathname === "/v1/responses") {',
      '  app.post("/v1beta/models/gemini-3:generateContent", handler)',
      '        if self.path.startswith("/model/claude/converse"):',
      '        if request.url.path == "/v1/responses":',
    ]) {
      expect(HAND_MADE_SERVER.test(line)).toBe(true);
    }
    // A client choosing its own route, and a test posting to aimock, are not servers.
    for (const line of [
      '    return (urlsplit(url).path or "").rstrip("/").endswith("/chat/completions")',
      '      const chat = await post("/v1/chat/completions", bearer, {',
      '    response = client.post("/v1/responses", json=body)',
      '        assert path == "/v1/chat/completions"',
      '  base_url = f"{mock.url}/v1"',
    ]) {
      expect(HAND_MADE_SERVER.test(line)).toBe(false);
    }
  });

  test("the rules catch a stand-in that answers in a provider's wire shape on any path", () => {
    for (const text of [
      '    base = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model}',
      '    return {"id": "c", "object": "chat.completion", "choices": choices}',
      '  const body = { id: "resp_1", object: "response", output, usage };',
      '{"type": "message", "role": "assistant", "content": content, "stop_reason": "end_turn"}',
      '  message = {"id": "msg", "type": "message"}\n  done = {"stop_reason": None}',
      '    return {"candidates": [{"content": {"parts": [{"text": "hi"}]}}]}',
      "  res.end(JSON.stringify({ candidates: [{ content }] }));",
    ]) {
      expect(answersInWireShape(text)).toBe(true);
    }
    // An aimock fixture, a test reading aimock's journal, and an assertion on what a client got
    // are not answers built by hand.
    for (const text of [
      '    {"match": {"userMessage": "Say hello"}, "response": {"content": "Hello"}}',
      '    body = entry.get("requestBody") or entry.get("body") or {}',
      '    assert body["object"] == "response"',
      '    assert event["type"] == "message"',
      '  expect(item.type).toBe("message");',
      '    {"type": "message", "role": "user", "content": "Where is order A-1001?"}',
    ]) {
      expect(answersInWireShape(text)).toBe(false);
    }
  });
});
