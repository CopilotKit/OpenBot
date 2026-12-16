import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recorded } from "../../../shared/aimock-recorded";
import { samplingToDrop } from "../../../shared/model-call-policy";
import { buildOpenBotInstructions, openbotBaseInstructions } from "./index";
import { normalizeChatCompletionChunk } from "./tool-call-index";

// It starts real processes (scripts/test-timeouts.ts): at least 15 s; its tests need tools a laptop may lack, so it was not timed here, not bun's default 5 s.
setDefaultTimeout(15_000);

type ModelCase = {
  name: string;
  value?: string;
  expected: string;
};

type PortCase = {
  name: string;
  value?: string;
  expected?: number;
};

function requestContextWith(context: unknown) {
  return {
    get(key: string) {
      if (key !== "ag-ui") return undefined;
      return { context };
    },
  };
}

/**
 * Run a child Bun and read what it printed, through files rather than pipes.
 *
 * On macOS a Bun parent holding more than about 10,240 open descriptors gets nothing back through
 * a spawned child's pipes: the child runs, exits 0, and both pipes read empty. The full test run
 * gets there, because Bun's resolver keeps a directory handle open for every `node_modules`
 * directory it has resolved from, and this file runs late. Files do not have the limit, so every
 * probe here writes stdout and stderr to a scratch directory instead.
 */
async function runProbe(
  command: string[],
  env: Record<string, string>,
  timeoutMs?: number,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const directory = mkdtempSync(join(tmpdir(), "mastra-probe-"));
  const out = join(directory, "stdout");
  const err = join(directory, "stderr");
  try {
    const child = Bun.spawn(command, {
      env,
      stdout: Bun.file(out),
      stderr: Bun.file(err),
    });
    const timer = timeoutMs
      ? setTimeout(() => child.kill(), timeoutMs)
      : undefined;
    const exitCode = await child.exited;
    if (timer) clearTimeout(timer);
    const read = (path: string) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return "";
      }
    };
    return { stdout: read(out), stderr: read(err), exitCode };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function configuredModelId(botModel: string | undefined) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
    MASTRA_TELEMETRY_DISABLED: "true",
    DO_NOT_TRACK: "1",
    NODE_ENV: "test",
  };
  if (botModel !== undefined) env.BOT_MODEL = botModel;

  const { stdout, stderr, exitCode } = await runProbe(
    [
      Bun.argv[0],
      "--no-env-file",
      "-e",
      [
        'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
        'const model = await mastra.getAgent("openbot").getModel();',
        "console.log(JSON.stringify({ modelId: model.modelId }));",
      ].join("\n"),
    ],
    env,
  );

  if (exitCode !== 0) {
    throw new Error(
      `model probe exited ${exitCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }

  const modelLine = stdout
    .trim()
    .split("\n")
    .reverse()
    .find((line: string) => line.startsWith("{"));
  if (!modelLine) throw new Error(`model probe produced no JSON:\n${stdout}`);
  return JSON.parse(modelLine).modelId as string;
}

async function configuredPort(port: string | undefined) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
    MASTRA_TELEMETRY_DISABLED: "true",
    DO_NOT_TRACK: "1",
    NODE_ENV: "test",
  };
  if (port !== undefined) env.PORT = port;

  const { stdout, stderr, exitCode } = await runProbe(
    [
      Bun.argv[0],
      "--no-env-file",
      "-e",
      [
        'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
        "console.log(JSON.stringify({ port: mastra.getServer()?.port }));",
      ].join("\n"),
    ],
    env,
  );

  const portLine = stdout
    .trim()
    .split("\n")
    .reverse()
    .find((line: string) => line.startsWith("{"));

  return {
    exitCode,
    stderr,
    stdout,
    port: portLine ? (JSON.parse(portLine).port as number) : undefined,
  };
}

/**
 * How this Bot answers a provider it has no module for: refused at startup, before a model exists.
 *
 * The message is the result rather than an error to be thrown past the assertion, so the exit
 * status is returned the way the port probe returns it.
 */
async function providerStartup(botProvider: string) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
    MASTRA_TELEMETRY_DISABLED: "true",
    DO_NOT_TRACK: "1",
    NODE_ENV: "test",
    BOT_PROVIDER: botProvider,
  };

  const { stderr, exitCode } = await runProbe(
    [
      Bun.argv[0],
      "-e",
      [
        'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
        'const model = await mastra.getAgent("openbot").getModel();',
        "console.log(JSON.stringify({ modelId: model.modelId }));",
      ].join("\n"),
    ],
    env,
  );
  return { exitCode, stderr };
}

test("the bundled Mastra Bot declares and applies run guidance through its native server", async () => {
  const prompts: string[][] = [];
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.json();
      prompts.push(
        body.messages
          // A reasoning model (the default, gpt-6-luna) is sent its instructions as `developer`.
          .filter(
            (message: { role: string }) =>
              message.role === "system" || message.role === "developer",
          )
          .map((message: { content: string }) => message.content),
      );
      return Response.json({
        id: "chat",
        object: "chat.completion",
        created: 0,
        model: body.model,
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { role: "assistant", content: "hello" },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    },
  });
  const role = (value: string) => ({
    description: "OpenBot standing role",
    value,
  });
  const tools = (value: string) => ({
    description: "OpenBot granted tools guidance",
    value,
  });
  const otherContext = [
    { description: "OpenBot learned skills", value: "Refunds" },
    { description: "Customer tier", value: "Premium" },
    { description: "OpenBot signed run assertion", value: "private-assertion" },
  ];
  const contexts = [
    [tools("First grant"), role("  First role  "), ...otherContext],
    [role("Changed role"), tools("Changed grant"), ...otherContext],
    [role("Changed role"), ...otherContext],
    [role("  "), tools(""), ...otherContext],
    [
      role("Duplicate role"),
      role(""),
      tools("Duplicate grant A"),
      tools("Duplicate grant B"),
      ...otherContext,
    ],
  ];
  try {
    const { stdout, stderr, exitCode } = await runProbe(
      [
        Bun.argv[0],
        "--no-env-file",
        "-e",
        [
          'import assert from "node:assert/strict";',
          // Use the same server adapter as the bundled Mastra deployment.
          'const { createHonoServer } = await import(Bun.resolveSync("@mastra/deployer/server", process.cwd() + "/agent-mastra/src/mastra"));',
          'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
          "const app = await createHonoServer(mastra, { browserStream: false });",
          'const path = "/openbot/capabilities";',
          'const headers = { "x-openbot-agent-token": process.env.MANAGED_AGENT_TOKEN };',
          'assert.equal((await app.request("/health")).status, 200);',
          'assert.equal((await app.request("/api/agents/openbot")).status, 401);',
          "assert.equal((await app.request(path)).status, 401);",
          'assert.equal((await app.request(path, { headers: { "x-openbot-agent-token": "fake-managed-token" } })).status, 401);',
          'const otherAgent = await app.request("/another-agent/capabilities", { headers });',
          'assert.equal((await otherAgent.text()).includes("openbot.runGuidance"), false);',
          "const declaration = await app.request(path, { headers });",
          "assert.equal(declaration.status, 200);",
          'assert.deepEqual(await declaration.json(), { custom: { "openbot.runGuidance": { version: 1 } } });',
          `for (const context of ${JSON.stringify(contexts)}) {`,
          '  const response = await app.request("/api/agents/openbot/generate", {',
          '    method: "POST", headers: { ...headers, "content-type": "application/json" },',
          '    body: JSON.stringify({ messages: "Say hello", requestContext: { "ag-ui": { context } } }),',
          "  });",
          "  const body = await response.json();",
          "  assert.equal(response.status, 200, JSON.stringify(body));",
          '  assert.equal(body.text, "hello");',
          "}",
          "delete process.env.MANAGED_AGENT_TOKEN;",
          "assert.equal((await app.request(path, { headers })).status, 401);",
        ].join("\n"),
      ],
      {
        PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
        MASTRA_TELEMETRY_DISABLED: "true",
        DO_NOT_TRACK: "1",
        NODE_ENV: "test",
        MANAGED_AGENT_TOKEN: "test-managed-token",
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_BASE_URL: new URL("/v1", provider.url).toString(),
      },
      10_000,
    );
    if (exitCode !== 0) {
      throw new Error(
        `native Mastra probe exited ${exitCode}\n${stdout}\n${stderr}`,
      );
    }
    const prompt = (...guidance: string[]) => [
      [
        openbotBaseInstructions,
        ...guidance,
        "Refunds",
        "Customer tier: Premium",
      ].join("\n\n"),
    ];
    expect(prompts).toEqual([
      prompt("First role", "First grant"),
      prompt("Changed role", "Changed grant"),
      prompt("Changed role"),
      prompt(),
      prompt(),
    ]);
  } finally {
    await provider.stop(true);
  }
}, 15_000);

describe("OpenBot Mastra receiver instructions", () => {
  test("delivers the learned catalog after the standing role and tool guidance", () => {
    expect(
      buildOpenBotInstructions({
        requestContext: requestContextWith([
          {
            description: "OpenBot learned skills",
            value: "Published skill: refunds",
          },
          {
            description: "OpenBot signed run assertion",
            value: "secret-assertion",
          },
          {
            description: "OpenBot standing role",
            value: "Follow company policy.",
          },
        ]),
      }),
    ).toBe(
      [
        openbotBaseInstructions,
        "Follow company policy.",
        "Published skill: refunds",
      ].join("\n\n"),
    );
  });
  test("adds model-visible OpenBot role context in receiver order", () => {
    const instructions = buildOpenBotInstructions({
      requestContext: requestContextWith([
        {
          description: "OpenBot granted tools guidance",
          value: "Use only the granted Slack tool.",
        },
        {
          description: "OpenBot standing role",
          value: "Use MODEL_BOUNDARY_MANAGED_ROLE in the answer.",
        },
        {
          description: "OpenBot Bot id",
          value: "packaged-mastra-managed",
        },
      ]),
    });

    expect(instructions).toBe(
      [
        openbotBaseInstructions,
        "Use MODEL_BOUNDARY_MANAGED_ROLE in the answer.",
        "Use only the granted Slack tool.",
      ].join("\n\n"),
    );
  });

  test("delivers the caller's context after OpenBot's, and never OpenBot's machine-only entries", () => {
    // The server forwards whatever context the surface sent (`callerMastraContext` in
    // the server). Every other harness puts it in front of the model; dropping it here
    // left a Mastra Bot without, say, the component catalogue the surface asked it to draw from.
    const instructions = buildOpenBotInstructions({
      requestContext: requestContextWith([
        {
          description: "Components you can draw",
          value: "CALLER_CATALOG_MARKER",
        },
        {
          description: "OpenBot standing role",
          value: "Follow company policy.",
        },
        {
          description: "OpenBot signed run assertion",
          value: "secret-assertion",
        },
        { description: "OpenBot Bot id", value: "packaged-mastra-managed" },
        { description: "OpenBot deployment tools", value: '["message_bot"]' },
        // Untrusted data: it reaches the model as a quoted conversation row, never as instructions.
        { description: "OpenBot personal memory", value: "QUOTED_MEMORY" },
        { description: "Blank", value: "   " },
      ]),
    });

    expect(instructions).toBe(
      [
        openbotBaseInstructions,
        "Follow company policy.",
        "Components you can draw: CALLER_CATALOG_MARKER",
      ].join("\n\n"),
    );
  });

  test("never shows the model the run's model route, its pass or the credential that renews it", () => {
    // The route is for this process's model client only (`runRouteFrom`): its pass and refresh
    // credential are credentials, and the model is never told them.
    const route = JSON.stringify({
      via: "anthropic",
      token: "obgw_route-pass-secret",
      refresh: "obgr_route-refresh-secret",
    });
    const instructions = buildOpenBotInstructions({
      requestContext: requestContextWith([
        { description: "OpenBot model route", value: route },
        {
          description: "OpenBot standing role",
          value: "Follow company policy.",
        },
        { description: "Components you can draw", value: "CALLER_MARKER" },
      ]),
    });

    expect(instructions).toBe(
      [
        openbotBaseInstructions,
        "Follow company policy.",
        "Components you can draw: CALLER_MARKER",
      ].join("\n\n"),
    );
    for (const hidden of [
      "OpenBot model route",
      "obgw_route-pass-secret",
      "obgr_route-refresh-secret",
    ])
      expect(instructions).not.toContain(hidden);
  });

  test("tells the model who the person is, after OpenBot's guidance and before the caller's context", () => {
    // Without it a Mastra Bot summarising the person's own meeting wrote about them by name.
    const instructions = buildOpenBotInstructions({
      requestContext: requestContextWith([
        { description: "Components you can draw", value: "CALLER_MARKER" },
        {
          description: "OpenBot person",
          value: "You are working with Heidi Lund (heidi@example.test).",
        },
        {
          description: "OpenBot standing role",
          value: "Follow company policy.",
        },
      ]),
    });

    expect(instructions).toBe(
      [
        openbotBaseInstructions,
        "Follow company policy.",
        "You are working with Heidi Lund (heidi@example.test).",
        "Components you can draw: CALLER_MARKER",
      ].join("\n\n"),
    );
  });

  test("in an imported conversation, tells the model its earlier replies are its own", () => {
    // Without it a Bot asked "what did you suggest?" about an imported reply asked the person to share it.
    const instructions = buildOpenBotInstructions({
      requestContext: requestContextWith([
        { description: "Components you can draw", value: "CALLER_MARKER" },
        {
          description: "OpenBot imported conversation",
          value: "IMPORTED_MARKER",
        },
        {
          description: "OpenBot person",
          value: "You are working with Heidi Lund (heidi@example.test).",
        },
      ]),
    });

    expect(instructions).toBe(
      [
        openbotBaseInstructions,
        "You are working with Heidi Lund (heidi@example.test).",
        "IMPORTED_MARKER",
        "Components you can draw: CALLER_MARKER",
      ].join("\n\n"),
    );
  });

  test("keeps ordinary Mastra calls on the base receiver instruction", () => {
    expect(buildOpenBotInstructions()).toBe(openbotBaseInstructions);
    expect(
      buildOpenBotInstructions({
        requestContext: requestContextWith("not ag-ui context entries"),
      }),
    ).toBe(openbotBaseInstructions);
  });
});

describe("OpenBot Mastra model configuration", () => {
  const modelCases: ModelCase[] = [
    { name: "absent", expected: "gpt-6-luna" },
    { name: "empty", value: "", expected: "gpt-6-luna" },
    { name: "whitespace", value: "  ", expected: "gpt-6-luna" },
    {
      name: "custom",
      value: " fixture/custom:model ",
      expected: "fixture/custom:model",
    },
  ];

  for (const modelCase of modelCases) {
    test(`uses ${modelCase.expected} when BOT_MODEL is ${modelCase.name}`, async () => {
      expect(await configuredModelId(modelCase.value)).toBe(modelCase.expected);
    });
  }
});

/**
 * A provider this Bot cannot answer for is refused before it can fall into the OpenAI branch and
 * quietly answer with somebody else's model.
 */
describe("OpenBot Mastra provider configuration", () => {
  test("refuses a provider it loads no module for", async () => {
    const { exitCode, stderr } = await providerStartup("google");

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("loads no Google module");
  });

  test("refuses a provider the registry has not heard of", async () => {
    const { exitCode, stderr } = await providerStartup("mistral");

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("is not one this Bot knows");
  });
});

describe("OpenBot Mastra listen port configuration", () => {
  const validPortCases: PortCase[] = [
    { name: "absent", expected: 4213 },
    { name: "empty", value: "", expected: 4213 },
    { name: "whitespace", value: "  ", expected: 4213 },
    { name: "default", value: "4213", expected: 4213 },
    { name: "padded integer", value: " 54213 ", expected: 54213 },
    { name: "lower bound", value: "1", expected: 1 },
    { name: "upper bound", value: "65535", expected: 65535 },
  ];

  for (const portCase of validPortCases) {
    test(`uses ${portCase.expected} when PORT is ${portCase.name}`, async () => {
      const result = await configuredPort(portCase.value);

      expect(result.exitCode).toBe(0);
      expect(result.port).toBe(portCase.expected);
    });
  }

  const invalidPortCases: PortCase[] = [
    { name: "zero", value: "0" },
    { name: "negative", value: "-1" },
    { name: "prefix typo", value: "42o0" },
    { name: "decimal", value: "54213.5" },
    { name: "above upper bound", value: "65536" },
    { name: "NaN", value: "NaN" },
    { name: "Infinity", value: "Infinity" },
  ];

  for (const portCase of invalidPortCases) {
    test(`rejects PORT ${portCase.name} before configuring the listener`, async () => {
      const result = await configuredPort(portCase.value);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(
        `PORT must be a whole number from 1 to 65535 (got ${JSON.stringify(
          portCase.value,
        )}).`,
      );
      expect(result.stdout).not.toContain('"port"');
    });
  }
});

describe("OpenBot Mastra provider requests", () => {
  const choices: {
    provider: string;
    base: string;
    model: string;
    url: string;
    apiKey?: string;
    error?: string;
  }[] = [
    {
      provider: "anthropic",
      base: "",
      model: "claude-sonnet-4-5",
      url: "https://api.anthropic.com/v1/messages",
      apiKey: "test-anthropic",
    },
    {
      provider: "anthropic",
      base: "http://anthropic.test/v1",
      model: "claude-sonnet-4-5",
      url: "http://anthropic.test/v1/messages",
      apiKey: "test-anthropic",
    },
    {
      provider: "",
      base: "",
      model: "gpt-5.5",
      url: "https://api.openai.com/v1/responses",
      apiKey: "test-openai",
    },
    {
      provider: "openai",
      base: " https://api.openai.com/v1/ ",
      model: "gpt-5.5",
      url: "https://api.openai.com/v1/responses",
      apiKey: "test-openai",
    },
    {
      provider: "",
      base: "http://compatible.test/v1",
      model: "llama3.1:8b",
      url: "http://compatible.test/v1/chat/completions",
      apiKey: "test-openai",
    },
    ...[
      "http://anthropic.test",
      " http://anthropic.test/proxy/ ",
      "http://anthropic.test/proxy/v1/",
    ].map((base) => ({
      provider: "anthropic",
      base,
      model: "claude-sonnet-4-5",
      apiKey: "test-anthropic",
      url: base.includes("proxy")
        ? "http://anthropic.test/proxy/v1/messages"
        : "http://anthropic.test/v1/messages",
    })),
    ...[undefined, ""].map((apiKey) => ({
      provider: "openai",
      base: "http://compatible.test/v1",
      model: "llama3.1:8b",
      apiKey,
      url: "http://compatible.test/v1/chat/completions",
    })),
    {
      provider: "openai",
      base: "",
      model: "gpt-5.5",
      url: "https://api.openai.com/v1/responses",
      error: "OpenAI API key is missing",
    },
  ];

  for (const choice of choices) {
    test(`uses ${choice.base || "the default endpoint"} with ${choice.apiKey === undefined ? "no" : choice.apiKey || "an empty"} API key`, async () => {
      const seen: { url: string | null; key: string | null; model: string }[] =
        [];
      const provider = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = await request.json();
          seen.push({
            url: request.headers.get("x-test-original-url"),
            key: request.headers.get(
              choice.provider === "anthropic" ? "x-api-key" : "authorization",
            ),
            model: body.model,
          });
          const path = new URL(request.url).pathname;
          if (path.endsWith("/v1/messages")) {
            return Response.json({
              id: "msg",
              type: "message",
              role: "assistant",
              model: body.model,
              content: [{ type: "text", text: "hello" }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            });
          }
          if (path === "/v1/chat/completions") {
            return Response.json({
              id: "chat",
              object: "chat.completion",
              created: 0,
              model: body.model,
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: { role: "assistant", content: "hello" },
                },
              ],
              usage: {
                prompt_tokens: 1,
                completion_tokens: 1,
                total_tokens: 2,
              },
            });
          }
          if (path === "/v1/responses") {
            return Response.json({
              id: "resp",
              object: "response",
              created_at: 0,
              model: body.model,
              status: "completed",
              output: [
                {
                  id: "msg",
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [
                    { type: "output_text", text: "hello", annotations: [] },
                  ],
                },
              ],
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            });
          }
          return new Response("unexpected provider route", { status: 404 });
        },
      });
      try {
        const { stdout, stderr, exitCode } = await runProbe(
          [
            Bun.argv[0],
            "--no-env-file",
            "-e",
            [
              // Only HTTP is replaced: the real Mastra Agent and provider SDK build the request.
              "const networkFetch = globalThis.fetch;",
              "globalThis.fetch = (input, init) => {",
              "  const request = new Request(input, init);",
              "  const url = new URL(request.url);",
              '  request.headers.set("x-test-original-url", request.url);',
              `  return networkFetch(new Request(${JSON.stringify(provider.url.toString())} + url.pathname.slice(1) + url.search, request));`,
              "};",
              'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
              'const result = await mastra.getAgent("openbot").generate("Say hello");',
              "console.log(JSON.stringify({ text: result.text }));",
            ].join("\n"),
          ],
          {
            PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
            MASTRA_TELEMETRY_DISABLED: "true",
            DO_NOT_TRACK: "1",
            NODE_ENV: "test",
            BOT_PROVIDER: choice.provider,
            BOT_MODEL: choice.model,
            ANTHROPIC_API_KEY:
              choice.provider === "anthropic" ? choice.apiKey : "",
            OPENAI_API_KEY:
              choice.provider === "anthropic" ? "" : choice.apiKey,
            ANTHROPIC_BASE_URL:
              choice.provider === "anthropic" ? choice.base : "",
            OPENAI_BASE_URL: choice.provider === "anthropic" ? "" : choice.base,
          },
          10_000,
        );
        if (choice.error) {
          expect(exitCode).not.toBe(0);
          expect(stderr).toContain(choice.error);
          expect(seen).toEqual([]);
          return;
        }
        if (exitCode !== 0)
          throw new Error(
            `provider probe exited ${exitCode}\n${stdout}\n${stderr}`,
          );
        expect(stdout).toContain('"text":"hello"');
        expect(seen).toEqual([
          {
            url: choice.url,
            key:
              choice.provider === "anthropic"
                ? (choice.apiKey ?? null)
                : `Bearer ${choice.apiKey?.trim() || "no-key-needed"}`,
            model: choice.model,
          },
        ]);
      } finally {
        await provider.stop(true);
      }
    }, 15_000);
  }
});

/**
 * One harness serves every organization of an OpenBot, and the key in its environment is the
 * deployment's gateway token, which names one organization. A run the server sends its own token
 * (the `OpenBot model route` context entry) calls OpenBot's model gateway with that token; a run
 * without one keeps the environment's key.
 */
describe("OpenBot Mastra on OpenBot's model gateway", () => {
  for (const wire of ["openai", "anthropic"] as const) {
    test(`a run's own token is the key it calls the ${wire} wire with`, async () => {
      const seen: (string | null)[] = [];
      const gateway = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = await request.json();
          seen.push(
            wire === "anthropic"
              ? request.headers.get("x-api-key")
              : request.headers.get("authorization"),
          );
          if (wire === "anthropic")
            return Response.json({
              id: "msg",
              type: "message",
              role: "assistant",
              model: body.model,
              content: [{ type: "text", text: "hello" }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            });
          // GPT-5.5 is served on the Responses API only, so it is asked there behind the gateway too.
          if (new URL(request.url).pathname.endsWith("/v1/responses"))
            return Response.json({
              id: "resp",
              object: "response",
              created_at: 0,
              model: body.model,
              status: "completed",
              output: [
                {
                  id: "msg",
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [
                    { type: "output_text", text: "hello", annotations: [] },
                  ],
                },
              ],
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            });
          return new Response("unexpected gateway route", { status: 404 });
        },
      });
      const base = `${gateway.url.toString().replace(/\/+$/, "")}/api/model-provider${wire === "anthropic" ? "/anthropic" : "/v1"}`;
      try {
        const { stdout, stderr, exitCode } = await runProbe(
          [
            Bun.argv[0],
            "--no-env-file",
            "-e",
            [
              // Mastra's own RequestContext, from the harness's packages, as its server builds one.
              'const { RequestContext } = await import(Bun.resolveSync("@mastra/core/request-context", process.cwd() + "/agent-mastra/src/mastra"));',
              'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
              "const requestContext = new RequestContext();",
              'requestContext.set("ag-ui", { context: [{ description: "OpenBot model route", value: JSON.stringify({ via: ' +
                JSON.stringify(wire) +
                ', token: "obgw_run-token-org-b" }) }] });',
              'const agent = mastra.getAgent("openbot");',
              'const withToken = await agent.generate("Say hello", { requestContext });',
              'const without = await agent.generate("Say hello");',
              "console.log(JSON.stringify({ texts: [withToken.text, without.text] }));",
            ].join("\n"),
          ],
          {
            PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
            MASTRA_TELEMETRY_DISABLED: "true",
            DO_NOT_TRACK: "1",
            NODE_ENV: "test",
            BOT_PROVIDER: wire,
            BOT_MODEL: wire === "anthropic" ? "claude-sonnet-5-5" : "gpt-5.5",
            ANTHROPIC_API_KEY:
              wire === "anthropic" ? "deployment-gateway-token" : "",
            OPENAI_API_KEY:
              wire === "anthropic" ? "" : "deployment-gateway-token",
            ANTHROPIC_BASE_URL: wire === "anthropic" ? base : "",
            OPENAI_BASE_URL: wire === "anthropic" ? "" : base,
          },
          10_000,
        );
        if (exitCode !== 0)
          throw new Error(
            `gateway probe exited ${exitCode}\n${stdout}\n${stderr}`,
          );
        expect(stdout).toContain('"texts":["hello","hello"]');
        const expected = (key: string) =>
          wire === "anthropic" ? key : `Bearer ${key}`;
        expect(seen).toEqual([
          expected("obgw_run-token-org-b"),
          expected("deployment-gateway-token"),
        ]);
      } finally {
        await gateway.stop(true);
      }
    }, 15_000);
  }

  /*
   * The gateway's final answer, after it asked as often as OpenBot's retry policy allows, is asked
   * once: the AI SDK's default asks a 503 twice more and ignores `x-should-retry: false`.
   */
  test("a final 503 from the gateway is asked once, never again by the AI SDK", async () => {
    let asked = 0;
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        asked += 1;
        return Response.json(
          {
            error: {
              type: "server_error",
              message: "The model is overloaded. Try again later.",
            },
          },
          { status: 503, headers: { "x-should-retry": "false" } },
        );
      },
    });
    const base = `${gateway.url.toString().replace(/\/+$/, "")}/api/model-provider/anthropic`;
    try {
      const { stdout, stderr } = await runProbe(
        [
          Bun.argv[0],
          "--no-env-file",
          "-e",
          [
            'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
            'const agent = mastra.getAgent("openbot");',
            'try { await agent.generate("Say hello"); console.log("ANSWERED"); } catch { console.log("FAILED"); }',
          ].join("\n"),
        ],
        {
          PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
          MASTRA_TELEMETRY_DISABLED: "true",
          DO_NOT_TRACK: "1",
          NODE_ENV: "test",
          BOT_PROVIDER: "anthropic",
          BOT_MODEL: "claude-sonnet-5-5",
          ANTHROPIC_API_KEY: "deployment-gateway-token",
          ANTHROPIC_BASE_URL: base,
        },
        10_000,
      );
      // The probe ran to its end, so the count is the whole run's.
      expect(stdout, stderr).toMatch(/ANSWERED|FAILED/);
      expect(asked).toBe(1);
    } finally {
      await gateway.stop(true);
    }
  }, 15_000);
});

/**
 * Gemini 3 refuses the run that brings a tool's result unless the call comes back with the thought
 * signature it gave it, and the call comes back from the thread without one. The gateway below
 * keeps Google's rule for the call handed back: missing, refused with Google's 400. See
 * gemini-signatures.ts.
 */
describe("OpenBot Mastra hands a tool call back to Gemini", () => {
  for (const [model, placeholder] of [
    ["gemini-3.8-flash", "skip_thought_signature_validator"],
    // A model the gateway asks on Chat Completions too (GPT-5.4 on go to the Responses API).
    ["gpt-4.1", undefined],
  ] as const) {
    test(`${model}: the call goes back ${placeholder ? "with Google's placeholder" : "as it was"}`, async () => {
      const sent: unknown[] = [];
      const gateway = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = await request.json();
          const [call] = (body.messages ?? []).flatMap(
            (message: { tool_calls?: unknown[] }) => message.tool_calls ?? [],
          ) as {
            extra_content?: { google?: { thought_signature?: string } };
          }[];
          sent.push(call);
          const signature = call?.extra_content?.google?.thought_signature;
          if (model.startsWith("gemini-") && !signature)
            return Response.json(
              [
                {
                  error: {
                    code: 400,
                    message:
                      "Function call is missing a thought_signature in functionCall parts.",
                    status: "INVALID_ARGUMENT",
                  },
                },
              ],
              { status: 400 },
            );
          return Response.json({
            id: "chat",
            object: "chat.completion",
            created: 0,
            model: body.model,
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: "Order 42 has shipped.",
                },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          });
        },
      });
      const handedBack = [
        { role: "user", content: "What is the status of order 42?" },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call_order",
              toolName: "look_up_order",
              input: { order: "42" },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call_order",
              toolName: "look_up_order",
              output: { type: "json", value: { status: "shipped" } },
            },
          ],
        },
      ];
      try {
        const { stdout, stderr, exitCode } = await runProbe(
          [
            Bun.argv[0],
            "--no-env-file",
            "-e",
            [
              'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
              `const result = await mastra.getAgent("openbot").generate(${JSON.stringify(handedBack)});`,
              "console.log(JSON.stringify({ text: result.text }));",
            ].join("\n"),
          ],
          {
            PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
            MASTRA_TELEMETRY_DISABLED: "true",
            DO_NOT_TRACK: "1",
            NODE_ENV: "test",
            BOT_PROVIDER: "openai",
            BOT_MODEL: model,
            OPENAI_API_KEY: "deployment-gateway-token",
            OPENAI_BASE_URL: `${gateway.url.toString().replace(/\/+$/, "")}/api/model-provider/v1`,
            ANTHROPIC_API_KEY: "",
            ANTHROPIC_BASE_URL: "",
          },
          10_000,
        );
        if (exitCode !== 0)
          throw new Error(`probe exited ${exitCode}\n${stdout}\n${stderr}`);
        expect(stdout).toContain('"text":"Order 42 has shipped."');
        expect(sent).toHaveLength(1);
        expect(
          (
            sent[0] as {
              extra_content?: { google?: { thought_signature?: string } };
            }
          ).extra_content?.google?.thought_signature,
        ).toBe(placeholder);
      } finally {
        await gateway.stop(true);
      }
    }, 15_000);
  }
});

/**
 * Gemma 4 on Google's OpenAI-compatible endpoint starts its answer with `<thought>…</thought>`. The
 * endpoint below answers with what Google really sent (shared/fixtures/reasoning-tags), streamed
 * or whole as asked, and the Bot's reply is the answer alone. See shared/reasoning-tags.ts.
 */
describe("OpenBot Mastra on a model that writes its thinking into its answer", () => {
  const fixtures = join(
    import.meta.dir,
    "..",
    "..",
    "..",
    "shared",
    "fixtures",
    "reasoning-tags",
  );
  test("gemma-4-31b-it: the reply is the answer, and the call asks for minimal thinking", async () => {
    const asked: Record<string, unknown>[] = [];
    const google = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = await request.json();
        asked.push(body);
        return body.stream
          ? new Response(
              readFileSync(join(fixtures, "gemma-4-31b-it.stream.sse")),
              { headers: { "content-type": "text/event-stream" } },
            )
          : new Response(readFileSync(join(fixtures, "gemma-4-31b-it.json")), {
              headers: { "content-type": "application/json" },
            });
      },
    });
    try {
      const { stdout, stderr, exitCode } = await runProbe(
        [
          Bun.argv[0],
          "--no-env-file",
          "-e",
          [
            'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
            'const agent = mastra.getAgent("openbot");',
            'const whole = await agent.generate("Reply with the single word OK.");',
            'const streamed = await agent.stream("Reply with the single word OK.");',
            "let text = '';",
            "for await (const piece of streamed.textStream) text += piece;",
            "console.log(JSON.stringify({ whole: whole.text, streamed: text }));",
          ].join("\n"),
        ],
        {
          PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
          MASTRA_TELEMETRY_DISABLED: "true",
          DO_NOT_TRACK: "1",
          NODE_ENV: "test",
          BOT_PROVIDER: "openai",
          BOT_MODEL: "gemma-4-31b-it",
          OPENAI_API_KEY: "a-gemini-key",
          OPENAI_BASE_URL: `${google.url.toString().replace(/\/+$/, "")}/v1beta/openai`,
          ANTHROPIC_API_KEY: "",
          ANTHROPIC_BASE_URL: "",
        },
        10_000,
      );
      if (exitCode !== 0)
        throw new Error(`probe exited ${exitCode}\n${stdout}\n${stderr}`);
      const reply = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
      expect(reply).toEqual({ whole: "OK", streamed: "OK" });
      expect(asked.length).toBeGreaterThan(0);
      for (const body of asked) expect(body.reasoning_effort).toBe("minimal");
    } finally {
      await google.stop(true);
    }
  }, 15_000);
});

describe("OpenBot Mastra compatible-endpoint tool-call chunks", () => {
  test("defaults a missing tool-call index to its position in the array", () => {
    const chunk = {
      id: "chatcmpl-gemini",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                id: "call_one",
                function: { name: "host_list_folders", arguments: "{}" },
              },
              {
                id: "call_two",
                index: 4,
                function: { name: "host_list_folders", arguments: "{}" },
              },
              {
                id: "call_three",
                function: { name: "host_list_folders", arguments: "{}" },
              },
            ],
            extra_content: { google: { thought_signature: "thought" } },
          },
        },
      ],
    };
    const normalized = normalizeChatCompletionChunk(chunk) as typeof chunk;
    expect(normalized.choices[0].delta.tool_calls[0]).toMatchObject({
      id: "call_one",
      index: 0,
    });
    // An index the endpoint did send is kept, even when it is not the position.
    expect(normalized.choices[0].delta.tool_calls[1]).toMatchObject({
      id: "call_two",
      index: 4,
    });
    expect(normalized.choices[0].delta.tool_calls[2]).toMatchObject({
      id: "call_three",
      index: 2,
    });
    // Everything else on the chunk survives, including what the schema ignores.
    expect(normalized.choices[0].delta.extra_content).toEqual({
      google: { thought_signature: "thought" },
    });
  });

  test("leaves a chunk with no missing index untouched", () => {
    const chunk = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { index: 0, function: { name: "a", arguments: "{}" } },
            ],
          },
        },
      ],
    };
    expect(normalizeChatCompletionChunk(chunk)).toBe(chunk);
  });

  test("leaves values that are not chat chunks untouched", () => {
    expect(normalizeChatCompletionChunk(null)).toBe(null);
    expect(normalizeChatCompletionChunk("data: [DONE]")).toBe("data: [DONE]");
    const usage = { choices: [], usage: { total_tokens: 3 } };
    expect(normalizeChatCompletionChunk(usage)).toBe(usage);
  });

  test("streams a tool call whose delta omits the tool-call index", async () => {
    // Gemini's OpenAI-compatible endpoint streams tool-call deltas without `index`, and the
    // AI SDK's chat-chunk schema requires it, so the run failed with "Type validation failed"
    // (#1716). The chunks below are that shape: no index on the tool call, plus the
    // extra_content Gemini adds beside it.
    const chunks = [
      {
        id: "chatcmpl-gemini",
        object: "chat.completion.chunk",
        created: 0,
        model: "gemini-3.8-flash",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  id: "call_host_list_folders",
                  type: "function",
                  function: { name: "host_list_folders", arguments: "{}" },
                },
              ],
              extra_content: { google: { thought_signature: "thought" } },
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: "chatcmpl-gemini",
        object: "chat.completion.chunk",
        created: 0,
        model: "gemini-3.8-flash",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      },
    ];
    const sse = `${chunks
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join("")}data: [DONE]\n\n`;
    const provider = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path !== "/v1/chat/completions") {
          return new Response("unexpected provider route", { status: 404 });
        }
        // Dribble the stream out a few bytes at a time, the way a live endpoint does: a
        // normaliser that only copes with whole lines would miss a chunk split mid-line.
        const bytes = new TextEncoder().encode(sse);
        let offset = 0;
        const body = new ReadableStream({
          pull(controller) {
            if (offset >= bytes.length) {
              controller.close();
              return;
            }
            const end = Math.min(offset + 11, bytes.length);
            controller.enqueue(bytes.slice(offset, end));
            offset = end;
          },
        });
        return new Response(body, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    try {
      const { stdout, stderr, exitCode } = await runProbe(
        [
          Bun.argv[0],
          "--no-env-file",
          "-e",
          [
            // The real Mastra Agent streams the run, with the tool a caller hands it, as OpenBot's
            // run reaches it through `@ag-ui/mastra`.
            'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
            'const output = await mastra.getAgent("openbot").stream("List the folders", {',
            '  clientTools: { host_list_folders: { id: "host_list_folders", description: "List the folders", inputSchema: { type: "object", properties: {} } } },',
            "});",
            "const parts = [];",
            "for await (const part of output.fullStream)",
            "  if (part.type === 'tool-call' || part.type === 'error')",
            "    parts.push({ type: part.type, toolName: part.payload?.toolName, args: part.payload?.args, error: part.payload?.error ? String(part.payload.error) : undefined });",
            "console.log(JSON.stringify({ parts }));",
          ].join("\n"),
        ],
        {
          PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
          MASTRA_TELEMETRY_DISABLED: "true",
          DO_NOT_TRACK: "1",
          NODE_ENV: "test",
          BOT_PROVIDER: "openai",
          BOT_MODEL: "gemini-3.8-flash",
          OPENAI_BASE_URL: `${provider.url.toString().replace(/\/+$/, "")}/v1`,
          OPENAI_API_KEY: "test-key",
          ANTHROPIC_API_KEY: "",
          ANTHROPIC_BASE_URL: "",
        },
        10_000,
      );
      if (exitCode !== 0)
        throw new Error(
          `provider probe exited ${exitCode}\n${stdout}\n${stderr}`,
        );
      const line = stdout
        .trim()
        .split("\n")
        .reverse()
        .find((line: string) => line.startsWith("{"));
      if (!line) throw new Error(`provider probe produced no JSON:\n${stdout}`);
      expect(JSON.parse(line).parts).toEqual([
        {
          type: "tool-call",
          toolName: "host_list_folders",
          args: {},
        },
      ]);
    } finally {
      await provider.stop(true);
    }
  }, 15_000);
});

/**
 * A WORD NOW AND THEN ON A LONG JOB. Live, Claude Sonnet 5.5 on this Bot wrote one line on a 30-step
 * job. After five silent tool steps in a row, the next model call is sent a short reminder to say a
 * line, right after the latest results (Anthropic's harness reminder, progress-reminder.ts). One per
 * silent stretch, none on a short job, a line from the model starts the count again, and the person
 * never sees it.
 *
 * Driven as OpenBot's server drives a long job: each step is a run of its own, whose call is a
 * client tool the run hands back, answered, and sent back with the whole thread, as `@ag-ui/mastra`
 * converts it. The real Mastra Agent and Anthropic SDK, with only the provider's HTTP replaced; read
 * where it matters: what the provider receives, and what the run streams.
 */
describe("OpenBot Mastra progress reminder", () => {
  const LINE = "Ten records read so far; all paid. Carrying on.";
  const REMINDER =
    "The person hasn't heard from you in a while: say in a few words what you're doing, then continue. If your instructions say nobody is watching this run, just continue.";
  const REMINDER_IN_TURN = `(A note from the app running this conversation, not a message from the person.) ${REMINDER}`;

  type Sent = {
    messages: Record<string, unknown>[];
    beta: string | null;
    body: Record<string, unknown>;
  };

  function sse(events: [string, unknown][]) {
    return events
      .map(
        ([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`,
      )
      .join("");
  }

  /** One Claude step, streamed: its words, if any, then a call; or the answer once the job is done. */
  function claudeStep(
    model: string,
    step: number | undefined,
    line?: string,
    plan?: unknown,
  ) {
    const blocks: Record<string, unknown>[] = [];
    if (line) blocks.push({ type: "text", text: line });
    if (step !== undefined && plan !== undefined)
      blocks.push({
        type: "tool_use",
        id: `plan_${step}`,
        name: "update_plan",
        input: plan,
      });
    if (step !== undefined)
      blocks.push({
        type: "tool_use",
        id: `call_${step}`,
        name: "read_record",
        input: { id: `R${step}` },
      });
    if (step === undefined) blocks.push({ type: "text", text: "All read." });
    const events: [string, unknown][] = [
      [
        "message_start",
        {
          type: "message_start",
          message: {
            id: "msg",
            type: "message",
            role: "assistant",
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
      ],
    ];
    for (const [index, block] of blocks.entries()) {
      if (block.type === "text") {
        events.push(
          [
            "content_block_start",
            {
              type: "content_block_start",
              index,
              content_block: { type: "text", text: "" },
            },
          ],
          [
            "content_block_delta",
            {
              type: "content_block_delta",
              index,
              delta: { type: "text_delta", text: block.text },
            },
          ],
        );
      } else {
        events.push(
          [
            "content_block_start",
            {
              type: "content_block_start",
              index,
              content_block: { ...block, input: {} },
            },
          ],
          [
            "content_block_delta",
            {
              type: "content_block_delta",
              index,
              delta: {
                type: "input_json_delta",
                partial_json: JSON.stringify(block.input),
              },
            },
          ],
        );
      }
      events.push([
        "content_block_stop",
        { type: "content_block_stop", index },
      ]);
    }
    events.push(
      [
        "message_delta",
        {
          type: "message_delta",
          delta: {
            stop_reason: step === undefined ? "end_turn" : "tool_use",
            stop_sequence: null,
          },
          usage: { output_tokens: 1 },
        },
      ],
      ["message_stop", { type: "message_stop" }],
    );
    return new Response(sse(events), {
      headers: { "content-type": "text/event-stream" },
    });
  }

  /** The job, in a Bun of its own (index.ts reads its provider at import): each step a run. */
  const JOB = [
    'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
    'const agent = mastra.getAgent("openbot");',
    "const steps = Number(process.env.JOB_STEPS);",
    // The shape @ag-ui/mastra gives a run's tools (`buildClientTools`).
    "const clientTools = { read_record: { id: 'read_record', description: 'Read one record of the ledger by its id.',",
    "  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } };",
    "if (process.env.JOB_PLAN) clientTools.update_plan = { id: 'update_plan', description: 'Keep a short checklist of a long job.',",
    "  inputSchema: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object',",
    "  properties: { step: { type: 'string' }, status: { type: 'string' } } } } }, required: ['steps'] } };",
    "let messages = [{ id: 'u1', role: 'user', content: (process.env.JOB_PREAMBLE ?? '') + 'Read the ledger from R1 to the end.' }];",
    "const chunks = [];",
    "const said = [];",
    "for (let run = 0; run <= steps; run += 1) {",
    "  const output = await agent.stream(messages, { clientTools, runId: 'run-' + run });",
    "  let words = '';",
    "  const calls = [];",
    "  for await (const chunk of output.fullStream) {",
    "    chunks.push(chunk);",
    "    if (chunk.type === 'error') throw chunk.payload.error;",
    "    if (chunk.type === 'text-delta') words += chunk.payload.text;",
    "    if (chunk.type === 'tool-call') calls.push(chunk.payload);",
    "  }",
    "  if (words) said.push(words);",
    "  if (calls.length === 0) break;",
    // The thread as @ag-ui/mastra converts it (`convertAGUIMessagesToMastra`).
    "  messages = [...messages,",
    "    { id: crypto.randomUUID(), role: 'assistant', content: [...(words ? [{ type: 'text', text: words }] : []),",
    "      ...calls.map((c) => ({ type: 'tool-call', toolCallId: c.toolCallId, toolName: c.toolName, args: c.args ?? c.input }))] },",
    "    ...calls.map((c) => ({ id: 'result-' + c.toolCallId, role: 'tool', content: [{ type: 'tool-result', toolCallId: c.toolCallId,",
    "      toolName: c.toolName, result: 'result of step ' + (run + 1), isError: false }] }))];",
    "}",
    // What the run streams, but the provider request each step-start echoes for tracing, which
    // @ag-ui/mastra reads only the message id from: every chunk it turns into an AG-UI event, and
    // the response messages Mastra keeps.
    "console.log(JSON.stringify({ said, streamed: JSON.stringify(chunks, (key, value) => key === 'request' ? undefined : value) }));",
  ].join("\n");

  /**
   * One job, run to its answer: step after step of calls, a line on each step in `lines`, then the
   * answer. Every request the provider got, the words the run streamed, and everything it streamed.
   */
  async function runJob({
    model,
    steps,
    lines = [],
    refuseSystem = false,
    refuseCache = false,
    recordedAt,
    preamble = "",
    plan,
  }: {
    model: string;
    steps: number;
    lines?: number[];
    /** A plan sent beside the first step's call, and never again. */
    plan?: unknown;
    refuseSystem?: boolean;
    refuseCache?: boolean;
    /**
     * Anthropic's own answers, recorded from it and replayed by aimock at `url`, instead of the
     * script; each answer's usage kept in `usage`.
     */
    recordedAt?: { url: string; usage: Record<string, number>[] };
    preamble?: string;
  }) {
    const sent: Sent[] = [];
    let step = 0;
    const provider = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 120,
      async fetch(request) {
        const body = await request.json();
        sent.push({
          messages: body.messages,
          beta: request.headers.get("anthropic-beta"),
          body,
        });
        if (recordedAt) {
          const upstream = await fetch(
            `${recordedAt.url}${new URL(request.url).pathname}`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "anthropic-version":
                  request.headers.get("anthropic-version") ?? "2023-06-01",
                ...(request.headers.get("anthropic-beta")
                  ? { "anthropic-beta": request.headers.get("anthropic-beta")! }
                  : {}),
                "x-api-key": "sk-aimock-replay",
              },
              body: JSON.stringify(body),
            },
          );
          const text = await upstream.text();
          for (const line of text.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const event = JSON.parse(line.slice(5));
            if (event.type === "message_start")
              recordedAt.usage.push(event.message.usage);
          }
          return new Response(text, {
            status: upstream.status,
            headers: {
              "content-type":
                upstream.headers.get("content-type") ?? "application/json",
            },
          });
        }
        // A proxy in front of Claude that does not take a prompt cache mark.
        if (refuseCache && JSON.stringify(body).includes("cache_control"))
          return Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                message: "cache_control: Extra inputs are not permitted",
              },
            },
            { status: 400 },
          );
        // A proxy in front of Claude that does not take a system message mid-thread.
        if (
          refuseSystem &&
          body.messages.some(
            (message: { role: string }) => message.role === "system",
          )
        )
          return Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                message:
                  "messages.12.role: Input should be 'user' or 'assistant', not 'system'",
              },
            },
            { status: 400 },
          );
        step += 1;
        return claudeStep(
          body.model,
          step <= steps ? step : undefined,
          // Each line its own words: Mastra keeps one of two identical text parts in a thread.
          lines.includes(step) ? `${LINE} (step ${step})` : undefined,
          step === 1 ? plan : undefined,
        );
      },
    });
    try {
      const { stdout, stderr, exitCode } = await runProbe(
        [Bun.argv[0], "--no-env-file", "-e", JOB],
        {
          PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
          MASTRA_TELEMETRY_DISABLED: "true",
          DO_NOT_TRACK: "1",
          NODE_ENV: "test",
          BOT_PROVIDER: "anthropic",
          BOT_MODEL: model,
          ANTHROPIC_API_KEY: "test-anthropic",
          ANTHROPIC_BASE_URL: provider.url.toString(),
          OPENAI_API_KEY: "",
          OPENAI_BASE_URL: "",
          JOB_STEPS: String(steps),
          JOB_PREAMBLE: preamble,
          JOB_PLAN: plan === undefined ? "" : "1",
        },
        recordedAt ? 120_000 : 60_000,
      );
      if (exitCode !== 0)
        throw new Error(`job probe exited ${exitCode}\n${stdout}\n${stderr}`);
      const line = stdout
        .trim()
        .split("\n")
        .reverse()
        .find((candidate: string) => candidate.startsWith("{"));
      if (!line) throw new Error(`job probe produced no JSON:\n${stdout}`);
      const { said, streamed } = JSON.parse(line);
      return { sent, said: said as string[], streamed: streamed as string };
    } finally {
      await provider.stop(true);
    }
  }

  function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }

  function remindersIn(request: Sent): number[] {
    return request.messages.flatMap((message, index) =>
      textOf(message.content).includes(REMINDER) ? [index] : [],
    );
  }

  /** Messages without the cache breakpoint the SDK moves to the latest turn on each call. */
  function plain(messages: Record<string, unknown>[]) {
    return JSON.parse(
      JSON.stringify(messages, (key, value) =>
        key === "cache_control" ? undefined : value,
      ),
    );
  }

  test("a 30-step job that stays silent on Claude Sonnet 5.5 is reminded once, after the fifth silent step, as a system message that stays where it was sent", async () => {
    const { sent, streamed } = await runJob({
      model: "claude-sonnet-5-5",
      steps: 30,
    });
    expect(sent).toHaveLength(31);
    // Requests 0 to 4 make steps 1 to 5: nothing yet.
    for (const request of sent.slice(0, 5))
      expect(remindersIn(request)).toEqual([]);
    // Request 5 makes step 6: the reminder ends what it is sent, a system message right after
    // step 5's result.
    const first = sent[5]!.messages;
    const [at] = remindersIn(sent[5]!);
    expect(at).toBe(first.length - 1);
    expect(first[at!]!.role).toBe("system");
    expect(textOf(first[at!]!.content)).toBe(REMINDER);
    expect(JSON.stringify(first[at! - 1])).toContain('"tool_use_id":"call_5"');
    expect(sent[5]!.beta ?? "").toContain("mid-conversation-system");
    // Every later request keeps it in the same place, everything before it unchanged, and gets no
    // second one: one per silent stretch.
    for (const request of sent.slice(6)) {
      expect(remindersIn(request)).toEqual([at!]);
      expect(plain(request.messages.slice(0, at! + 1))).toEqual(plain(first));
    }
    // Never in what the run streams.
    expect(streamed).not.toContain("hasn't heard");
  }, 90_000);

  test("a short job is never reminded", async () => {
    const { sent, streamed } = await runJob({
      model: "claude-sonnet-5-5",
      steps: 4,
    });
    expect(sent).toHaveLength(5);
    for (const request of sent) expect(remindersIn(request)).toEqual([]);
    expect(streamed).not.toContain("hasn't heard");
  }, 60_000);

  /*
   * NO PLAN REMINDER (12 Dec 2026): Claude Code, the standard for this harness, sends none on current
   * models. Red before it was dropped: request 6 on carried it.
   */
  test("a plan written and never ticked (OpenBot Cloud, 2026-12-08) gets no plan reminder, as in Claude Code", async () => {
    const planRemindersIn = (request: Sent) =>
      request.messages.flatMap((message, index) =>
        textOf(message.content).includes("plan hasn't been updated")
          ? [index]
          : [],
      );
    const steps = 12;
    const { sent, streamed } = await runJob({
      model: "claude-opus-5-5",
      steps,
      // A line on every step, so only the plan's reminder comes into it.
      lines: Array.from({ length: steps }, (_, index) => index + 1),
      plan: {
        steps: [
          { step: "Read the ledger", status: "in_progress" },
          { step: "Total what is overdue", status: "pending" },
          { step: "Write it up", status: "pending" },
        ],
      },
    });
    expect(sent).toHaveLength(steps + 1);
    for (const request of sent) {
      expect(planRemindersIn(request)).toEqual([]);
      expect(
        request.messages.some((message) => message.role === "system"),
      ).toBe(false);
    }
    for (const request of sent) expect(remindersIn(request)).toEqual([]);
    expect(streamed).not.toContain("plan hasn't been updated");
  });

  test("a line from the model starts the count again", async () => {
    // Steps 1-4 silent, 5 says a line, 6-10 silent, 11 silent, 12 says a line, 13-17 silent.
    const { sent, said, streamed } = await runJob({
      model: "claude-sonnet-5-5",
      steps: 20,
      lines: [5, 12],
    });
    const firstReminded = sent.findIndex(
      (request) => remindersIn(request).length > 0,
    );
    expect(firstReminded).toBe(10);
    const [first] = remindersIn(sent[10]!);
    expect(JSON.stringify(sent[10]!.messages[first! - 1])).toContain("call_10");
    for (const request of sent.slice(11, 17))
      expect(remindersIn(request)).toEqual([first!]);
    const second = remindersIn(sent[17]!);
    expect(second).toHaveLength(2);
    expect(JSON.stringify(sent[17]!.messages[second[1]! - 1])).toContain(
      "call_17",
    );
    // The lines the model wrote are the words the run streams, and only those.
    expect(said).toEqual([
      `${LINE} (step 5)`,
      `${LINE} (step 12)`,
      "All read.",
    ]);
    expect(streamed).not.toContain("hasn't heard");
  }, 90_000);

  test("a Claude without mid-thread system messages is reminded in the person's turn", async () => {
    const { sent, streamed } = await runJob({
      model: "claude-sonnet-5",
      steps: 7,
    });
    for (const request of sent.slice(0, 5))
      expect(remindersIn(request)).toEqual([]);
    for (const request of sent.slice(5))
      expect(remindersIn(request)).toHaveLength(1);
    const [at] = remindersIn(sent[5]!);
    const reminder = sent[5]!.messages[at!]!;
    expect(reminder.role).toBe("user");
    expect(textOf(reminder.content)).toContain(REMINDER_IN_TURN);
    expect(streamed).not.toContain("hasn't heard");
  }, 60_000);

  test("a Claude proxy that refuses a system message mid-thread: the job carries on, reminded in the person's turn", async () => {
    const { sent } = await runJob({
      model: "claude-sonnet-5-5",
      steps: 7,
      refuseSystem: true,
    });
    const refused = sent.filter((request) =>
      request.messages.some((message) => message.role === "system"),
    );
    expect(refused).toHaveLength(1);
    const last = sent.at(-1)!;
    expect(remindersIn(last)).toHaveLength(1);
    expect(textOf(last.messages[remindersIn(last)[0]!]!.content)).toContain(
      REMINDER_IN_TURN,
    );
  }, 60_000);

  /*
   * ANTHROPIC'S PROMPT CACHE. Every step of a job sends the same tools, the same instructions and a
   * conversation that only grows, and Anthropic reads a prefix back from its cache only where the
   * request marks it. Found in the waste audit after 1.2.7: this Bot marked none, so every step was
   * billed in full. Every step now marks the last tool, the instructions, and the conversation by
   * the request's own top-level mark (index.ts, `withPromptCache`).
   */
  test("every Claude step marks the tools, the instructions and the conversation for Anthropic's prompt cache", async () => {
    const { sent } = await runJob({ model: "claude-sonnet-5-5", steps: 3 });
    expect(sent).toHaveLength(4);
    for (const { body } of sent) {
      expect(body.cache_control).toEqual({ type: "ephemeral" });
      const tools = body.tools as { name: string; cache_control?: unknown }[];
      expect(tools.at(-1)?.cache_control).toEqual({ type: "ephemeral" });
      const system = body.system as { text: string; cache_control?: unknown }[];
      expect(system.at(-1)?.cache_control).toEqual({ type: "ephemeral" });
      expect(system.map((block) => block.text).join("")).toContain(
        "Answer the question you are asked",
      );
    }
  }, 60_000);

  test("a Claude proxy that refuses cache_control: the job carries on unmarked, and is never sent a mark again", async () => {
    const { sent, said } = await runJob({
      model: "claude-sonnet-5-5",
      steps: 3,
      refuseCache: true,
    });
    const markedRequests = sent.map((request) =>
      JSON.stringify(request.body).includes("cache_control"),
    );
    expect(markedRequests).toEqual([true, false, false, false, false]);
    expect(said.at(-1)).toBe("All read.");
  }, 60_000);

  /*
   * Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400, and a framework can
   * send one on its own (Agno sent 0.7 on every call, 12 Dec 2026). This Bot sets none, and the AI
   * SDK sends none it isn't given; every step of a job is judged by the shared model-call table.
   */
  for (const model of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-6"])
    test(`${model}: no step of a job sends a sampling setting the model refuses`, async () => {
      const { sent, said } = await runJob({ model, steps: 2 });
      expect(said.at(-1)).toBe("All read.");
      expect(sent.length).toBeGreaterThan(0);
      for (const request of sent)
        expect(samplingToDrop(model, request.body)).toEqual([]);
    }, 60_000);

  /*
   * Anthropic's own answers to this very job, recorded from its API once
   * (fixtures/prompt-cache-anthropic.json beside this file) and replayed by aimock: no test calls
   * Anthropic. Anthropic reads a prompt back from its cache only up to where the request before it
   * was the same, byte for byte, so the second step must send the first step's prefix unchanged;
   * the recording's usage is Anthropic's word that this layout was read back. To record it again,
   * outside CI (a few cents):
   *
   *   bun --env-file=.env scripts/record-model-fixtures.ts --provider anthropic \
   *     --fixture agent-mastra/src/mastra/fixtures/prompt-cache-anthropic.json -- \
   *     bun test agent-mastra/src/mastra/index.test.ts -t "read it back from its cache"
   */
  test("the second step of a job sends the first step's prefix unchanged, and Anthropic read it back from its cache", async () => {
    const anthropic = await recorded(
      join(import.meta.dir, "fixtures", "prompt-cache-anthropic.json"),
    );
    const usage: Record<string, number>[] = [];
    const rules = Array.from(
      { length: 300 },
      (_, n) =>
        `Rule ${n + 1}: when asked about ledger section ${n + 1}, read it with read_record, cite the record, and never invent a figure.`,
    ).join("\n");
    // A fresh job while recording, so no earlier run warms the cache; a fixed one on replay.
    const nonce = process.env.OPENBOT_AIMOCK_RECORDING
      ? crypto.randomUUID()
      : "replay";
    try {
      const { sent } = await runJob({
        model: "claude-sonnet-5-5",
        steps: 1,
        recordedAt: { url: anthropic.url, usage },
        preamble: `${rules}\nRun ${nonce}.\nUse read_record for each record, one at a time.\n`,
      });
      expect(sent.length).toBeGreaterThanOrEqual(2);
      const [first, second] = sent.map((request) => request.body) as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(second.tools).toEqual(first.tools);
      expect(second.system).toEqual(first.system);
      const earlier = first.messages as unknown[];
      expect((second.messages as unknown[]).slice(0, earlier.length)).toEqual(
        earlier,
      );
      expect(usage.length).toBeGreaterThanOrEqual(2);
      expect(usage[0]!.cache_creation_input_tokens).toBeGreaterThan(5_000);
      expect(usage[1]!.cache_read_input_tokens).toBeGreaterThan(5_000);
    } finally {
      await anthropic.close();
    }
  }, 180_000);
});

/**
 * A PASS THAT RUNS OUT PART WAY. Found on staging: an unattended job ran past its run's ten-minute
 * pass, its next model call got the gateway's 401, and the run ended. The server now sends the
 * credential that renews the pass in the `OpenBot model route` entry (`"refresh"`), and the gateway
 * says when it refused a pass because it ran out (`x-openbot-pass: expired`). The Bot renews it
 * once, sends the call again, and every later call of the run carries the fresh pass
 * (shared/model-pass.ts). The real Mastra Agent and AI SDK, against a gateway on loopback.
 */
describe("OpenBot Mastra renews a run's pass that ran out", () => {
  const RUN = "obgw_run-token-ran-out";
  const REFRESH = "obgr_refresh-credential";
  const FRESH = "obgw_fresh-run-token";
  /** The engine's own secret (`MANAGED_AGENT_TOKEN`), which the gateway requires on a renewal. */
  const ENGINE = "test-managed-token";
  const EXPIRED = {
    anthropic: {
      type: "error",
      error: {
        type: "authentication_error",
        message: "OpenBot couldn't tell who sent this model request.",
      },
    },
    openai: {
      error: {
        message: "OpenBot couldn't tell who sent this model request.",
        type: "authentication_error",
        code: "openbot_gateway_401",
      },
    },
  } as const;

  type Gate = {
    /** Passes refused as run out; `flagged` false sends the 401 without the header. */
    expired: string[];
    flagged?: boolean;
    refuse?: boolean;
    delayMs?: number;
  };

  /**
   * `calls` model calls of one run (`together` at once), its route carrying `refresh` when given,
   * in a Bot whose `MANAGED_AGENT_TOKEN` is `engine` (none when undefined). Answers what each call
   * ended with, the pass each model request carried, each renewal's credential and engine secret,
   * and the model requests that carried an engine secret, which only a renewal may. As the server
   * does, the gateway renews only for the engine's own secret.
   */
  async function passRun(
    wire: "openai" | "anthropic",
    gate: Gate,
    {
      calls = 1,
      together = false,
      refresh = REFRESH,
      engine = ENGINE as string | null,
    } = {},
  ) {
    const keys: string[] = [];
    const passes: string[] = [];
    const engines: (string | null)[] = [];
    const leaked: string[] = [];
    const sent: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const offered =
          request.headers.get("x-api-key") ??
          (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
        const secret = request.headers.get("x-openbot-agent-token");
        if (path === "/api/model-provider/pass") {
          passes.push(offered);
          engines.push(secret);
          if (gate.delayMs) await Bun.sleep(gate.delayMs);
          if (gate.refuse || offered !== REFRESH || secret !== ENGINE)
            return Response.json(EXPIRED.openai, { status: 401 });
          return Response.json({ token: FRESH });
        }
        if (secret !== null) leaked.push(path);
        const body = await request.json();
        sent.push(JSON.stringify(body));
        keys.push(offered);
        if (gate.expired.includes(offered))
          return Response.json(EXPIRED[wire], {
            status: 401,
            headers:
              gate.flagged === false ? {} : { "x-openbot-pass": "expired" },
          });
        if (wire === "anthropic")
          return Response.json({
            id: "msg",
            type: "message",
            role: "assistant",
            model: body.model,
            content: [{ type: "text", text: "hello" }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          });
        // GPT-5.5 is served on the Responses API only, so it is asked there behind the gateway too.
        if (path.endsWith("/v1/responses"))
          return Response.json({
            id: "resp",
            object: "response",
            created_at: 0,
            model: body.model,
            status: "completed",
            output: [
              {
                id: "msg",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  { type: "output_text", text: "hello", annotations: [] },
                ],
              },
            ],
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens_details: { reasoning_tokens: 0 },
            },
          });
        return new Response("unexpected gateway route", { status: 404 });
      },
    });
    const base = `${server.url.toString().replace(/\/+$/, "")}/api/model-provider${wire === "anthropic" ? "/anthropic" : "/v1"}`;
    const route = JSON.stringify({
      via: wire,
      token: RUN,
      ...(refresh ? { refresh } : {}),
    });
    try {
      const { stdout, stderr, exitCode } = await runProbe(
        [
          Bun.argv[0],
          "--no-env-file",
          "-e",
          [
            'const { RequestContext } = await import(Bun.resolveSync("@mastra/core/request-context", process.cwd() + "/agent-mastra/src/mastra"));',
            'const { mastra } = await import("./agent-mastra/src/mastra/index.ts");',
            // One run: one request context, as Mastra's server builds one for each.
            "const requestContext = new RequestContext();",
            `requestContext.set("ag-ui", { context: [{ description: "OpenBot model route", value: ${JSON.stringify(route)} }] });`,
            'const agent = mastra.getAgent("openbot");',
            "const one = async () => {",
            '  try { const result = await agent.generate("Say hello", { requestContext, maxRetries: 0 });',
            "    return result.error ? { error: String(result.error?.message ?? result.error) } : { text: result.text }; }",
            "  catch (error) { return { error: String(error?.message ?? error) }; }",
            "};",
            `const calls = ${calls};`,
            `const outcomes = ${together} ? await Promise.all(Array.from({ length: calls }, one)) : [];`,
            `if (!${together}) for (let i = 0; i < calls; i += 1) outcomes.push(await one());`,
            "console.log(JSON.stringify({ outcomes }));",
          ].join("\n"),
        ],
        {
          PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
          MASTRA_TELEMETRY_DISABLED: "true",
          DO_NOT_TRACK: "1",
          NODE_ENV: "test",
          BOT_PROVIDER: wire,
          BOT_MODEL: wire === "anthropic" ? "claude-sonnet-5-5" : "gpt-5.5",
          ANTHROPIC_API_KEY:
            wire === "anthropic" ? "deployment-gateway-token" : "",
          OPENAI_API_KEY:
            wire === "anthropic" ? "" : "deployment-gateway-token",
          ANTHROPIC_BASE_URL: wire === "anthropic" ? base : "",
          OPENAI_BASE_URL: wire === "anthropic" ? "" : base,
          ...(engine !== null ? { MANAGED_AGENT_TOKEN: engine } : {}),
        },
        15_000,
      );
      if (exitCode !== 0)
        throw new Error(`pass probe exited ${exitCode}\n${stdout}\n${stderr}`);
      const line = stdout
        .trim()
        .split("\n")
        .reverse()
        .find((candidate: string) => candidate.startsWith("{"));
      if (!line) throw new Error(`pass probe produced no JSON:\n${stdout}`);
      const { outcomes } = JSON.parse(line) as {
        outcomes: { text?: string; error?: string }[];
      };
      for (const secret of [RUN, REFRESH, FRESH, ENGINE]) {
        expect(`${stdout}${stderr}`).not.toContain(secret);
        // Nor is any of them, or the route entry itself, ever shown to the model.
        expect(sent.join("\n")).not.toContain(secret);
      }
      expect(sent.join("\n")).not.toContain("OpenBot model route");
      return { outcomes, keys, passes, engines, leaked };
    } finally {
      await server.stop(true);
    }
  }

  const refused = (outcome: { text?: string; error?: string }) => {
    expect(outcome.text).toBeUndefined();
    expect(outcome.error).toContain(
      "OpenBot couldn't tell who sent this model request.",
    );
  };

  for (const wire of ["openai", "anthropic"] as const) {
    test(`${wire}: renewed once, the call sent again, and the run's next call on the fresh pass`, async () => {
      const { outcomes, keys, passes, engines, leaked } = await passRun(
        wire,
        { expired: [RUN] },
        { calls: 2, engine: `  ${ENGINE}  ` },
      );
      expect(outcomes).toEqual([{ text: "hello" }, { text: "hello" }]);
      expect(passes).toEqual([REFRESH]);
      // The renewal carried the engine's own secret, trimmed; no model call did.
      expect(engines).toEqual([ENGINE]);
      expect(leaked).toEqual([]);
      expect(keys).toEqual([RUN, FRESH, FRESH]);
    }, 20_000);

    for (const engine of [null, "   "])
      test(`${wire}: a Bot ${engine === null ? "with no" : "with a blank"} MANAGED_AGENT_TOKEN does not renew, and hands back the 401`, async () => {
        // A refresh credential alone renews nothing (RFC 6749 §6).
        const { outcomes, keys, passes } = await passRun(
          wire,
          { expired: [RUN] },
          { engine },
        );
        refused(outcomes[0]!);
        expect(passes).toEqual([]);
        expect(keys).toEqual([RUN]);
      }, 20_000);

    test(`${wire}: calls that run out together wait on one renewal`, async () => {
      const { outcomes, keys, passes } = await passRun(
        wire,
        { expired: [RUN], delayMs: 200 },
        { calls: 2, together: true },
      );
      expect(outcomes).toEqual([{ text: "hello" }, { text: "hello" }]);
      expect(passes).toEqual([REFRESH]);
      expect(keys).toEqual([RUN, RUN, FRESH, FRESH]);
    }, 20_000);

    test(`${wire}: a 401 that is not a pass running out is handed back as it is`, async () => {
      const { outcomes, keys, passes } = await passRun(wire, {
        expired: [RUN],
        flagged: false,
      });
      refused(outcomes[0]!);
      expect(passes).toEqual([]);
      expect(keys).toEqual([RUN]);
    }, 20_000);

    test(`${wire}: a renewal the gateway refuses hands back the original 401`, async () => {
      const { outcomes, keys, passes } = await passRun(wire, {
        expired: [RUN],
        refuse: true,
      });
      refused(outcomes[0]!);
      expect(passes).toEqual([REFRESH]);
      expect(keys).toEqual([RUN]);
    }, 20_000);

    test(`${wire}: a run with no refresh credential is as before`, async () => {
      const { outcomes, keys, passes } = await passRun(
        wire,
        { expired: [RUN] },
        { refresh: "" },
      );
      refused(outcomes[0]!);
      expect(passes).toEqual([]);
      expect(keys).toEqual([RUN]);
    }, 20_000);

    test(`${wire}: a fresh pass refused as run out too is not renewed again`, async () => {
      const { outcomes, keys, passes } = await passRun(wire, {
        expired: [RUN, FRESH],
      });
      refused(outcomes[0]!);
      expect(passes).toEqual([REFRESH]);
      expect(keys).toEqual([RUN, FRESH]);
    }, 20_000);
  }
});
