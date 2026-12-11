import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * Every Windows computer write can answer 409 IDEMPOTENCY_IN_PROGRESS (the first request with the
 * Idempotency-Key is still being answered), so a client generated for it has to be told to send
 * the same key again after Retry-After, the way the shared IdempotencyConflict says it.
 */

type Example = { value?: { code?: string; retryable?: boolean } };
type Response = {
  $ref?: string;
  headers?: Record<string, unknown>;
  content?: Record<string, { examples?: Record<string, Example> }>;
};
type Operation = { operationId: string; responses: Record<string, Response> };

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { responses: Record<string, Response> };
};

const WRITES = ["post", "put", "patch", "delete"];
const isWindowsComputerPath = (path: string) =>
  /\/windows-computer(\/|$)/.test(path) ||
  /^\/api\/v2\/people\/\{personId\}\/windows-computer(\/|$)/.test(path) ||
  /\/people\/\{personId\}\/windows-computer(\/|$)/.test(path);

function resolve(response: Response): Response {
  if (!response.$ref) return response;
  const name = response.$ref.split("/").pop() as string;
  return spec.components.responses[name] as Response;
}

// Exchanging an enrollment code is the Windows computer's own call, not a person's write, and it
// declares no 409 at all; it is left as it is.
const NO_409 = new Set(["exchangeWindowsComputerEnrollmentCode"]);

const writes = Object.entries(spec.paths)
  .filter(([path]) => isWindowsComputerPath(path))
  .flatMap(([path, item]) =>
    WRITES.filter((method) => item[method]).map((method) => ({
      label: `${method.toUpperCase()} ${path}`,
      operation: item[method] as Operation,
    })),
  )
  .filter(({ operation }) => !NO_409.has(operation.operationId));

test("the Windows computer writes are found", () => {
  expect(writes.length).toBeGreaterThanOrEqual(9);
});

for (const { label, operation } of writes) {
  test(`${label} tells a client a 409 can be retried after Retry-After`, () => {
    const raw = operation.responses["409"];
    expect(raw).toBeDefined();
    const response = resolve(raw as Response);
    expect(response.headers?.["Retry-After"]).toBeDefined();
    const examples = Object.values(
      response.content?.["application/problem+json"]?.examples ?? {},
    );
    const inProgress = examples.find(
      (example) => example.value?.code === "IDEMPOTENCY_IN_PROGRESS",
    );
    expect(inProgress?.value?.retryable).toBe(true);
  });
}
