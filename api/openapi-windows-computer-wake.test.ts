import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * wakeWindowsComputer, as the spec sets it out: the Windows computer OpenBot manages for the
 * caller can be asleep (sleeping) or coming back (waking), the reason it isn't available names
 * sleeping and starting, and one operation wakes it with the same security and Idempotency-Key
 * as taking it over.
 */

type Schema = {
  $ref?: string;
  description?: string;
  "x-extensible-enum"?: string[];
  properties?: Record<string, Schema>;
  oneOf?: Schema[];
};
type Operation = {
  operationId: string;
  security?: Record<string, string[]>[];
  parameters?: { $ref: string }[];
  responses: Record<
    string,
    {
      $ref?: string;
      content?: Record<string, { schema?: { $ref?: string } }>;
    }
  >;
};

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, { post?: Operation }>;
  components: {
    schemas: Record<string, Schema>;
    responses?: Record<
      string,
      {
        content?: Record<
          string,
          {
            examples?: Record<
              string,
              { value?: { code?: string; status?: number; detail?: string } }
            >;
          }
        >;
      }
    >;
  };
};

const BASE = "/api/v2/organizations/{organizationId}/windows-computer";
const wake = spec.paths[`${BASE}/wake`]?.post as Operation;
const take = spec.paths[`${BASE}/control/take`]?.post as Operation;
const computer = spec.components.schemas.WindowsComputer as Schema;

test("both machine.state enums include sleeping and waking", () => {
  const inline = computer.properties?.machine?.oneOf?.find(
    (option) => option.properties,
  )?.properties?.state;
  const named =
    spec.components.schemas.WindowsComputerMachine?.properties?.state;
  for (const state of [inline, named]) {
    expect(state?.["x-extensible-enum"]).toContain("sleeping");
    expect(state?.["x-extensible-enum"]).toContain("waking");
  }
});

test("unavailableReason names sleeping and starting", () => {
  const description = computer.properties?.unavailableReason?.description ?? "";
  expect(description).toContain("sleeping");
  expect(description).toContain("starting");
});

test("wakeWindowsComputer is a POST at /windows-computer/wake", () => {
  expect(wake.operationId).toBe("wakeWindowsComputer");
});

test("it has the security and Idempotency-Key of taking control", () => {
  expect(wake.security).toEqual(take.security);
  expect(wake.parameters).toEqual(take.parameters);
});

test("it answers 200 and 202 with the Windows computer, 404, 409 and 503", () => {
  for (const code of ["200", "202"]) {
    expect(
      wake.responses[code]?.content?.["application/json"]?.schema?.$ref,
    ).toBe("#/components/schemas/WindowsComputer");
  }
  expect(wake.responses["404"]?.$ref).toBe(
    "#/components/responses/WindowsComputerWakeNotFound",
  );
  const notFound = spec.components.responses?.WindowsComputerWakeNotFound;
  const examples = Object.values(
    notFound?.content?.["application/problem+json"]?.examples ?? {},
  );
  expect(
    examples.some((e) => e.value?.code === "WINDOWS_COMPUTER_NOT_FOUND"),
  ).toBe(true);
  // Wake's only 409 is a reused Idempotency-Key: none of a recording's or a managed computer's refusals.
  expect(wake.responses["409"]?.$ref).toBe(
    "#/components/responses/IdempotencyConflict",
  );
  // Its 503 is the refusal the server sends when OpenBot can't start Windows computers: same code as creation's.
  expect(wake.responses["503"]?.$ref).toBe(
    "#/components/responses/WindowsComputerWakeUnavailable",
  );
  const unavailable = Object.values(
    spec.components.responses?.WindowsComputerWakeUnavailable?.content?.[
      "application/problem+json"
    ]?.examples ?? {},
  ).map((e) => e.value);
  expect(unavailable).toContainEqual(
    expect.objectContaining({
      status: 503,
      code: "WINDOWS_COMPUTER_CREATION_UNAVAILABLE",
      detail: "OpenBot can't start Windows computers now.",
    }),
  );
});

/**
 * What each wake answer carries, as the server's table answers each machine state
 * (server/tests/api-windows-machines.integration.test.ts, "wake, through the real ensureAwake"): 200 is
 * awake or the computer as it is, with nothing to start; 202 is a machine still waking or still
 * being created; 409 is also the same key's first request still waiting; 503 is a sleeping
 * machine on an OpenBot that isn't set up to start one.
 */
type Example = { $ref?: string; value?: Record<string, unknown> };
type Examples = Record<string, Example>;
const raw = spec as unknown as {
  paths: Record<
    string,
    {
      post?: {
        responses: Record<
          string,
          { content?: Record<string, { examples?: Examples }> }
        >;
      };
    }
  >;
  components: {
    examples: Record<string, Example>;
    responses: Record<
      string,
      {
        headers?: Record<string, unknown>;
        content?: Record<string, { examples?: Examples }>;
      }
    >;
  };
};
const wakeResponses = raw.paths[`${BASE}/wake`]?.post?.responses ?? {};
const bodies = (code: string) =>
  Object.values(
    wakeResponses[code]?.content?.["application/json"]?.examples ?? {},
  ).map(
    (e) =>
      (e.$ref
        ? raw.components.examples[e.$ref.split("/").at(-1) as string]?.value
        : e.value) as {
        available?: boolean;
        unavailableReason?: string;
        machine?: { state?: string; error?: string | null } | null;
      },
  );
const problems = (response: string) =>
  Object.values(
    raw.components.responses[response]?.content?.["application/problem+json"]
      ?.examples ?? {},
  ).map((e) => e.value);

test("200 shows an awake computer, one with nothing to start, and a start that failed in the wait", () => {
  const answers = bodies("200");
  expect(answers).toContainEqual(
    expect.objectContaining({
      available: true,
      machine: expect.objectContaining({ state: "ready" }),
    }),
  );
  expect(answers).toContainEqual(
    expect.objectContaining({
      available: false,
      unavailableReason: "not_connected",
      machine: expect.objectContaining({ state: "failed" }),
    }),
  );
  expect(answers).toContainEqual(
    expect.objectContaining({
      available: false,
      unavailableReason: "sleeping",
      machine: expect.objectContaining({
        state: "sleeping",
        error: expect.any(String),
      }),
    }),
  );
});

test("202 is starting, for a machine still waking and one still being created", () => {
  const answers = bodies("202");
  for (const state of ["waking", "creating"])
    expect(answers).toContainEqual(
      expect.objectContaining({
        available: false,
        unavailableReason: "starting",
        machine: expect.objectContaining({ state }),
      }),
    );
});

test("409 is the key reused for a different request, or its first request still in progress", () => {
  const conflict = raw.components.responses.IdempotencyConflict;
  expect(problems("IdempotencyConflict")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 409,
        code: "IDEMPOTENCY_KEY_CONFLICT",
        retryable: false,
      }),
      expect.objectContaining({
        status: 409,
        code: "IDEMPOTENCY_IN_PROGRESS",
        title:
          "The first request with that Idempotency-Key is still in progress.",
        retryable: true,
      }),
    ]),
  );
  expect(conflict?.headers?.["Retry-After"]).toBeTruthy();
});

test("503 is the problem the server sends: creation's code, type and title, not retryable", () => {
  expect(problems("WindowsComputerWakeUnavailable")).toEqual([
    expect.objectContaining({
      type: "https://open.bot/errors/windows-computer-creation-unavailable",
      title: "Windows computer creation is unavailable.",
      status: 503,
      code: "WINDOWS_COMPUTER_CREATION_UNAVAILABLE",
      category: "dependency",
      retryable: false,
    }),
  ]);
});
