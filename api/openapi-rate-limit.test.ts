import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * Every signed-in operation documents the 429 the server answers when a caller asks too fast.
 *
 * The server limits each person, API key and organization, and answers over the limit at once
 * with 429, the code RATE_LIMITED and a Retry-After header in whole seconds. Any signed-in
 * operation can answer it, so each one lists it: the shared TooManyRequests, or its own 429 where
 * it already had one with a meaning of its own (and whose description then allows this one too).
 * A public operation (no security, or an empty `{}` alternative) is not limited this way, and nor
 * is a connected Bot's harness calling back during a run (`agentCallback`), which signs in no person
 * and names no organization: the run it proves is what bounds it.
 */

type Node = Record<string, unknown>;
type Spec = {
  security?: Node[];
  paths: Record<string, Record<string, Node>>;
  components: { responses: Record<string, Node> };
};

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as Spec;
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const SHARED = "#/components/responses/TooManyRequests";

/**
 * Whether a person or a key may call it: some alternative names a scheme other than `agentCallback`.
 * An operation a person can call is limited for them even when a connected Bot's harness may call
 * it too; one only a harness calls, or a public one (an empty `{}` alternative), is not.
 */
function signedIn(operation: Node): boolean {
  const security = (operation.security ?? spec.security) as Node[] | undefined;
  if (!security || security.length === 0) return false;
  if (security.some((alternative) => Object.keys(alternative).length === 0))
    return false;
  return security.some((alternative) =>
    Object.keys(alternative).some((scheme) => scheme !== "agentCallback"),
  );
}

test("the shared 429 is RATE_LIMITED with Retry-After in whole seconds", () => {
  const response = spec.components.responses.TooManyRequests ?? {};
  const headers = response.headers as Record<string, Node>;
  expect((headers["Retry-After"]?.schema as Node | undefined)?.type).toBe(
    "integer",
  );
  const content = response.content as Record<string, Node>;
  const examples = content["application/problem+json"]?.examples as Record<
    string,
    { value: Node }
  >;
  const values = Object.values(examples).map((example) => example.value);
  expect(values.length).toBeGreaterThan(0);
  for (const value of values) {
    expect(value.status).toBe(429);
    expect(value.code).toBe("RATE_LIMITED");
    expect(value.retryable).toBe(true);
  }
});

/**
 * What an operation's own 429 says: the response it names, or the one it writes out in place
 * (which has no `$ref`), so neither reads as the text "undefined".
 */
function describedBy(response: Node): string {
  if (typeof response.$ref !== "string") return String(response.description);
  const key = response.$ref.replace("#/components/responses/", "");
  return String(spec.components.responses[key]?.description);
}

test("every signed-in operation documents a 429", () => {
  const missing: string[] = [];
  const silent: string[] = [];
  let checked = 0;
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const operation = item[method] as Node | undefined;
      if (!operation || !signedIn(operation)) continue;
      checked += 1;
      const name = `${method.toUpperCase()} ${path}`;
      const response = (operation.responses as Record<string, Node>)["429"];
      if (!response) missing.push(name);
      // An operation's own 429, by reference or in place, says the general limit can answer it too.
      else if (
        response.$ref !== SHARED &&
        !describedBy(response).includes("TooManyRequests")
      )
        silent.push(name);
    }
  }
  expect(checked).toBeGreaterThan(400);
  expect(missing).toEqual([]);
  expect(silent).toEqual([]);
});
