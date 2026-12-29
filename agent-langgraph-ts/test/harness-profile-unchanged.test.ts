/**
 * Every model family's built-in Bot sends the model gateway exactly what it sent on 1.2.25.
 *
 * The per-model harness profiles (shared/harness-profile) start as a pure move: Claude's and GPT's
 * own paths, and the shared one every other model keeps, each sending the same request as before.
 * This runs one real turn per family through the engine, against the contract gateway with the fake
 * provider behind it, and holds what the gateway was sent (its path, body and the headers it passes
 * on) to the requests recorded from release 1.2.25 before any of it moved
 * (fixtures/harness-profile-baseline.json). A change that alters any family's request fails here,
 * naming the family.
 *
 * To record again on purpose (a change that is meant to alter a request): run this file with
 * RECORD_HARNESS_BASELINE=1, and say in the pull request which family's request changed and why.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { type RunModel, runHarnessProfile } from "../src/models.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, WEATHER_TOOL, withEngine } from "./helpers.ts";
import { modelGateway, type Provider } from "./model-gateway.ts";

const BASELINE = new URL(
  "./fixtures/harness-profile-baseline.json",
  import.meta.url,
);

type Case = {
  family: string;
  model: string;
  via: Provider;
  effort?: string;
  policy?: string;
  profile?: string;
};

/** One built-in Bot per family, on the route and effort the server sends it on. */
const CASES: Case[] = [
  {
    family: "claude",
    model: "claude-opus-5-5",
    via: "anthropic",
    effort: "medium",
    profile: "claude",
  },
  {
    family: "gpt",
    model: "gpt-6.2-sol",
    via: "openai",
    effort: "medium",
    policy: "openai-api",
    profile: "gpt",
  },
  {
    family: "gemini",
    model: "gemini-3.1-pro",
    via: "openai",
    effort: "high",
    policy: "gemini-api",
    profile: "default",
  },
  {
    family: "grok",
    model: "grok-4.3",
    via: "openai",
    policy: "xai-api",
    profile: "default",
  },
  {
    family: "unknown",
    model: "acme-large-1",
    via: "openai",
    profile: "default",
  },
];

/** Headers that differ run to run or by Node version, never by what the engine decided. */
const VOLATILE = new Set([
  "content-length",
  "host",
  "connection",
  "user-agent",
  "x-stainless-os",
  "x-stainless-arch",
  "x-stainless-runtime-version",
  "x-stainless-package-version",
  "x-stainless-retry-count",
  "x-stainless-timeout",
  "x-stainless-lang",
  "x-stainless-runtime",
  "anthropic-version",
]);

/** A run as a server from before profiles sends it: no profile named, so the engine resolves it. */
const unnamed = (entry: Case): Case => {
  const { profile: _, ...rest } = entry;
  return rest;
};

async function requestsFor(entry: Case) {
  const fake = await fakeProvider(always({ text: "Done." }));
  const gateway = await modelGateway(
    {
      openai: { base: fake.base, key: "sk-upstream-openai" },
      anthropic: { base: fake.base, key: "sk-ant-upstream" },
    },
    entry.via,
  );
  try {
    gateway.mint("run-token");
    await withEngine(
      {
        env: {
          OPENBOT_MODEL_GATEWAY_URL: gateway.url,
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "",
          ANTHROPIC_API_KEY: "",
        },
      },
      async (base) => {
        const done = await run(
          base,
          conversation({
            threadId: `thread-${entry.family}`,
            runId: `run-${entry.family}`,
            tools: [WEATHER_TOOL],
            forwardedProps: {
              openbotModel: {
                model: entry.model,
                ...(entry.effort ? { reasoningEffort: entry.effort } : {}),
              },
              openbotModelRoute: {
                via: entry.via,
                token: "run-token",
                ...(entry.policy ? { policy: entry.policy } : {}),
              },
              ...(entry.profile
                ? { openbotHarnessProfile: entry.profile }
                : {}),
            },
          }),
        );
        assert.equal(done.events.at(-1)?.type, "RUN_FINISHED", entry.family);
      },
    );
    return gateway.requests.map((request) => ({
      method: request.method,
      path: request.path,
      headers: Object.fromEntries(
        Object.entries(request.upstream?.headers ?? {})
          .filter(([name]) => !VOLATILE.has(name))
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
      body: request.body,
    }));
  } finally {
    await gateway.close();
    await fake.close();
  }
}

test("every family's built-in Bot sends the model gateway what it sent on 1.2.25", async () => {
  const seen: Record<string, unknown> = {};
  for (const entry of CASES)
    seen[entry.family] = await requestsFor(unnamed(entry));
  if (process.env.RECORD_HARNESS_BASELINE === "1") {
    writeFileSync(BASELINE, `${JSON.stringify(seen, null, 2)}\n`);
    return;
  }
  const recorded = JSON.parse(readFileSync(BASELINE, "utf8")) as Record<
    string,
    unknown
  >;
  for (const entry of CASES) {
    // As a server from before profiles sends the run, and as today's server does, naming it.
    assert.deepEqual(
      seen[entry.family],
      recorded[entry.family],
      `${entry.family}: the gateway request changed`,
    );
    assert.deepEqual(
      await requestsFor(entry),
      recorded[entry.family],
      `${entry.family}: naming the ${entry.profile} profile changed the gateway request`,
    );
  }
});

test("a run's profile is the one the server named, else its model's, and nothing else", () => {
  for (const entry of CASES) {
    // Named by the server, it decides; not named, the model resolves the same profile.
    assert.equal(
      runHarnessProfile({ openbotHarnessProfile: entry.profile }, entry.model),
      entry.profile,
    );
    assert.equal(runHarnessProfile({}, entry.model), entry.profile);
  }
  // A `provider:model` name is the model it names; a value that is no profile is no profile.
  assert.equal(runHarnessProfile({}, "anthropic:claude-opus-5-5"), "claude");
  assert.equal(
    runHarnessProfile({ openbotHarnessProfile: "fast" }, "gpt-6.2-sol"),
    "gpt",
  );
  assert.equal(runHarnessProfile({}, ""), "default");
});

test("each provider's model setup is handed the run's profile", async () => {
  for (const entry of CASES) {
    let handed: RunModel | undefined;
    await withEngine(
      {
        env: { OPENAI_API_KEY: "sk-unused" },
        makeModel: (run) => {
          handed = run;
          throw new Error("stop here");
        },
      },
      async (base) => {
        await run(
          base,
          conversation({
            forwardedProps: { openbotModel: { model: entry.model } },
          }),
        );
      },
    );
    assert.equal(handed?.profile, entry.profile, entry.family);
  }
});
