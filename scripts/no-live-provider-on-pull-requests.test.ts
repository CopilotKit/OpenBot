import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROVIDERS } from "./model-compat";

setDefaultTimeout(15_000);

/*
 * NO PULL REQUEST CALLS A MODEL PROVIDER LIVE.
 *
 * Found 2026-12-11/12: the model lock's live check ran on every push of every pull request that
 * touched a harness's client or the lock (107 harness jobs, each one request per model through two
 * images). That used up Google's per-model daily quota on
 * the CI key (GenerateRequestsPerDayPerProjectPerModel, 2,000 a day) by the evening, and a provider
 * that refused the key for its own limits (xAI out of credit) turned pull requests red that had
 * nothing to do with it. A live answer is the provider's day, not the change's.
 *
 * So, as LangChain and the AI SDK do, a pull request replays recorded provider answers, and the live
 * checks run on main and on a schedule (model-lock.yml on a push to main, model-compat.yml and
 * model-lifecycle-live.yml daily), where a red run alerts. This fails on any workflow a pull request
 * starts that hands a model provider's key to a step. A step that only checks the secret is set
 * (`secrets.X != ''`) hands it nothing.
 */

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");

/** Every model provider's key: the model check's providers, and the gateways and routers. */
const PROVIDER_SECRETS = new Set([
  ...PROVIDERS.map((provider) => provider.secret),
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "TRUSTEDROUTER_API_KEY",
  "PRIVATEMODE_API_KEY",
  "CHATGPT_PLAN_AUTH_JSON",
]);

function startedByPullRequest(on: unknown): boolean {
  const events =
    typeof on === "string"
      ? [on]
      : Array.isArray(on)
        ? on
        : Object.keys((on ?? {}) as Record<string, unknown>);
  return events.some(
    (event) => event === "pull_request" || event === "pull_request_target",
  );
}

/** The provider keys a workflow hands to a step: `secrets.X` not followed by a set-or-not test. */
function providerKeysHandedOut(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/secrets\.([A-Z0-9_]+)\b(?!\s*!=)/g)) {
    const name = match[1] ?? "";
    if (PROVIDER_SECRETS.has(name)) found.add(name);
  }
  return [...found].sort();
}

test("the providers' keys are known", () => {
  expect(PROVIDER_SECRETS).toContain("GEMINI_API_KEY");
  expect(PROVIDER_SECRETS).toContain("XAI_API_KEY");
  // The rule reads a key handed to a step, not a check that it is set.
  // A workflow's `${{ … }}` expression, as the YAML writes it.
  const expression = (inner: string) => `$\{{ ${inner} }}`;
  expect(
    providerKeysHandedOut(
      `GEMINI_API_KEY: ${expression("secrets.GEMINI_API_KEY != ''")}\nX: ${expression("secrets.XAI_API_KEY")}`,
    ),
  ).toEqual(["XAI_API_KEY"]);
});

test("no workflow a pull request starts hands a model provider's key to a step", () => {
  const offenders: string[] = [];
  for (const file of readdirSync(WORKFLOWS).filter((name) =>
    /\.ya?ml$/.test(name),
  )) {
    const text = readFileSync(join(WORKFLOWS, file), "utf8");
    const workflow = Bun.YAML.parse(text) as { on?: unknown };
    if (!startedByPullRequest(workflow.on)) continue;
    const keys = providerKeysHandedOut(text);
    if (keys.length) offenders.push(`${file}: ${keys.join(", ")}`);
  }
  expect(offenders).toEqual([]);
});
