import { expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_LOCK, replacementOf } from "../shared/model-lock";
import { retiredByProvider } from "./model-compat";
import {
  alertLine,
  blindTo,
  type CountTokens,
  classifyAnthropic,
  classifyGoogle,
  classifyOpenAI,
  classifyXai,
  defaultsIn,
  failing,
  getJson,
  isRed,
  parseDeprecationTables,
  parseGoogleDeprecations,
  type Report,
  type Row,
  readDefaults,
  readSchedule,
  renderReport,
  retiredModels,
  SOURCE_DEFAULTS,
  shippedModels,
  uncheckedDefaults,
  warning,
} from "./model-lifecycle";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (7 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/*
 * What each provider answered on 2026-12-10 (scripts/fixtures/model-lifecycle): their own
 * model-list payloads, cut to a few models each, and Google's deprecations page as Google serves it.
 * The day gemini-2.5-flash and gemini-2.5-pro had been gone for new users for nine days while the
 * model lock still verified them.
 */
const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(import.meta.dir, "fixtures/model-lifecycle");
const NOW = Date.parse("2026-12-10T12:00:00Z");
const json = (name: string) =>
  JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as unknown;

const anthropic = json("anthropic-models.json");
const openai = json("openai-models.json");
const googleList = json("google-models.json") as { models: { name: string }[] };
const counted = json("google-count-tokens.json") as Record<
  string,
  { status: number; body: { error?: { message?: string } } }
>;
const schedule = parseGoogleDeprecations(
  readFileSync(join(FIXTURES, "google-deprecations.md"), "utf8"),
);
const tokens = (id: string): CountTokens | undefined =>
  counted[id] && {
    status: counted[id].status,
    message: counted[id].body.error?.message,
  };
const google = (id: string, countTokens = tokens(id)) =>
  classifyGoogle({ listed: googleList.models, schedule, countTokens }, id, NOW);

test("Anthropic: deprecated is closed to new adopters, gone from the list is missing, an alias reads its snapshot", () => {
  expect(classifyAnthropic(anthropic, "claude-sonnet-5-5", NOW).status).toBe(
    "active",
  );
  expect(
    classifyAnthropic(anthropic, "claude-opus-4-5-20251101", NOW),
  ).toMatchObject({
    status: "closed",
    date: "2027-01-22",
  });
  // Retired on 2026-11-30: Anthropic's list no longer has it, whatever lifecycle is asked for.
  expect(
    classifyAnthropic(anthropic, "claude-sonnet-4-5-20250929", NOW).status,
  ).toBe("missing");
  expect(classifyAnthropic(anthropic, "claude-haiku-4-5", NOW)).toMatchObject({
    status: "active",
    said: expect.stringContaining("claude-haiku-4-5-20251001"),
  });
  // The documented `retired` lifecycle, as the API reference gives it.
  expect(
    classifyAnthropic(
      {
        data: [
          {
            id: "claude-3-opus-20240229",
            lifecycle: "retired",
            retires_at: "2026-01-05T00:00:00Z",
          },
        ],
      },
      "claude-3-opus-20240229",
      NOW,
    ).status,
  ).toBe("retired");
});

test("OpenAI: a shutdown_date is deprecated until it passes, then retired", () => {
  expect(classifyOpenAI(openai, "gpt-5.5", NOW).status).toBe("active");
  expect(classifyOpenAI(openai, "gpt-4o-mini", NOW)).toMatchObject({
    status: "deprecated",
    date: "2027-01-14",
  });
  expect(classifyOpenAI(openai, "o3", NOW).status).toBe("deprecated");
  expect(
    classifyOpenAI(openai, "o3", Date.parse("2026-12-11T00:00:00Z")).status,
  ).toBe("retired");
  expect(classifyOpenAI(openai, "gpt-9-imaginary", NOW).status).toBe("missing");
});

test("Google's deprecations page is read row by row, under its own headings", () => {
  const row = (id: string) => schedule.find((entry) => entry.id === id);
  expect(schedule.length).toBeGreaterThan(20);
  expect(row("gemini-2.5-flash")).toMatchObject({
    shutdown: "2026-12-01",
    inDeprecatedSection: true,
  });
  expect(row("gemini-3.8-flash")).toMatchObject({
    shutdownSaid: "No shutdown date announced",
    inDeprecatedSection: false,
  });
  expect(row("gemini-3.8-flash")?.shutdown).toBeUndefined();
  expect(row("gemini-4-argon")?.shutdown).toBe("2026-12-15");
});

test("Google: the model list still shows a retired model, so the schedule and countTokens decide", () => {
  // Both still in v1beta/models today.
  const listed = googleList.models.map((model) => model.name);
  expect(listed).toContain("models/gemini-2.5-flash");
  expect(listed).toContain("models/gemini-2.5-pro");

  expect(google("gemini-3.8-flash").status).toBe("active");
  expect(google("gemini-2.5-flash")).toMatchObject({
    status: "retired",
    date: "2026-12-01",
  });
  expect(google("gemini-2.5-pro").status).toBe("retired");
  // The CI key is an older project's, which Google still answers: the published date still retires it.
  expect(google("gemini-2.5-flash", { status: 200 }).status).toBe("retired");
  // Not on the schedule as deprecated, but closed to new users.
  expect(google("gemini-2.5-flash-lite").status).toBe("closed");
  expect(google("gemini-4-argon").status).toBe("closed");
  // Answers, routed to another model.
  expect(google("gemini-3.5-flash").status).toBe("deprecated");
  expect(google("gemini-3.1-flash-lite-preview")).toMatchObject({
    status: "retired",
    date: "2026-05-25",
  });
  // Off the list entirely: missing, and the 404 says retired.
  expect(google("gemini-2.0-flash").status).toBe("retired");
});

test("xAI: only presence in the list is known", () => {
  const body = { models: [{ id: "grok-4.7", aliases: ["grok-latest"] }] };
  expect(classifyXai(body, "grok-latest").status).toBe("active");
  expect(classifyXai(body, "grok-3").status).toBe("missing");
});

const row = (extra: Partial<Row>): Row => ({
  provider: "google",
  id: "gemini-2.5-flash",
  where: ["model lock: agent-adk"],
  isDefault: false,
  status: "retired",
  said: "",
  ...extra,
});

test("what fails: retired, closed or missing anywhere; a dated default; a dated lock-only model is a warning", () => {
  expect(failing(row({}))).toBe(true);
  expect(failing(row({ status: "closed" }))).toBe(true);
  expect(failing(row({ status: "missing" }))).toBe(true);
  expect(failing(row({ status: "deprecated", isDefault: true }))).toBe(true);
  expect(failing(row({ status: "deprecated" }))).toBe(false);
  expect(warning(row({ status: "deprecated" }))).toBe(true);
  // A model only the provider lists (--listed, for the lock) is no failure of ours.
  expect(failing(row({ where: ["listed by the provider"] }))).toBe(false);
  expect(failing(row({ status: "active" }))).toBe(false);
});

test("the lock is told which models to refuse, in the provider's words", () => {
  const retired = retiredModels({
    rows: [
      row({ said: "shutdown: December 1, 2026", date: "2026-12-01" }),
      row({
        id: "gemini-4-argon",
        status: "closed",
        said: "countTokens 404: no longer available to new users",
      }),
      row({ id: "gemini-3.5-flash", status: "deprecated" }),
    ],
  });
  expect(Object.keys(retired.google ?? {})).toEqual([
    "gemini-2.5-flash",
    "gemini-4-argon",
  ]);
  expect(retired.google?.["gemini-2.5-flash"]).toContain(
    "has been retired, by its provider's catalogue (2026-12-01)",
  );
  expect(retired.google?.["gemini-4-argon"]).toContain(
    "no longer available to new users",
  );
  // model-compat's retirement rule reads both, so the lock keeps them refused on later days.
  for (const said of Object.values(retired.google ?? {}))
    expect(retiredByProvider(said)).toBe(true);
});

test("the summary and the alert name what failed", () => {
  const report: Report = {
    checkedAt: "2026-12-10",
    rows: [
      row({}),
      row({ id: "gemini-3.8-flash", status: "active", isDefault: true }),
    ],
    notes: [],
    errors: [],
    refused: [],
  };
  expect(renderReport(report)).toContain("`gemini-2.5-flash`");
  expect(alertLine(report)).toContain("gemini-2.5-flash (retired)");
  // A catalogue that could not be read is red too: a blind check must not pass.
  expect(
    alertLine({ ...report, rows: [], errors: ["Google model list: HTTP 403"] }),
  ).toContain("Could not read");
});

test("every model ID OpenBot ships is collected, defaults marked", () => {
  const shipped = shippedModels(ROOT);
  const find = (provider: string, id: string) =>
    shipped.find((one) => one.provider === provider && one.id === id);
  // The provider spec's defaults, and a Bot's.
  expect(find("google", "gemini-3.8-flash")?.isDefault).toBe(true);
  expect(find("anthropic", "claude-sonnet-5-5")?.isDefault).toBe(true);
  expect(find("openai", "gpt-5.5")?.where).toContain(
    "shared/model-providers.json: bots.agent-agno",
  );
  // The named address rows the apps read.
  expect(find("xai", "grok-4.7")?.where).toContain(
    "shared/ai-providers.ts: xai",
  );
  // A model the lock verifies.
  expect(
    find("anthropic", "claude-opus-5-5")?.where.some((w) =>
      w.startsWith("model lock: "),
    ),
  ).toBe(true);
});

test("another model lock's verified models are shipped too (the backend's built-in agent)", () => {
  // The backend's server/model-lock.json, in the same format, as it stood on 2026-12-11: still
  // verifying models OpenAI shut down that day.
  const dir = mkdtempSync(join(tmpdir(), "model-lifecycle-"));
  const extra = join(dir, "model-lock.json");
  writeFileSync(
    extra,
    JSON.stringify({
      checkedAt: "2026-11-20",
      engines: {
        openbot: {
          clients: {},
          providers: { openai: { verified: ["o3-pro"], refused: {} } },
        },
      },
    }),
  );
  try {
    const find = (shipped: ReturnType<typeof shippedModels>) =>
      shipped.find((one) => one.provider === "openai" && one.id === "o3-pro");
    expect(find(shippedModels(ROOT, [extra]))?.where).toContain(
      "model lock: openbot",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each source file named for defaults still holds one", () => {
  for (const { file, pattern } of SOURCE_DEFAULTS)
    expect({
      file,
      found:
        defaultsIn(readFileSync(join(ROOT, file), "utf8"), pattern).length > 0,
    }).toEqual({
      file,
      found: true,
    });
});

/*
 * OpenAI's and Anthropic's deprecations pages as each served its Markdown form on 2026-12-11, whole:
 * the day OpenAI shut down gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro, o3 and o3-pro.
 */
const DEC_11 = Date.parse("2026-12-11T12:00:00Z");
const openaiPage = parseDeprecationTables(
  readFileSync(join(FIXTURES, "openai-deprecations.md"), "utf8"),
);
const anthropicPage = parseDeprecationTables(
  readFileSync(join(FIXTURES, "anthropic-deprecations.md"), "utf8"),
);

test("OpenAI's deprecations page: every model row, its date and the replacement OpenAI names", () => {
  const row = (id: string) => openaiPage.find((entry) => entry.id === id);
  expect(openaiPage.length).toBeGreaterThan(100);
  expect(row("gpt-5-mini")).toMatchObject({
    shutdown: "2026-12-11",
    replacement: "`gpt-6.1-terra`",
  });
  expect(row("gpt-5-mini-2025-08-07")?.replacement).toBe("`gpt-6.1-terra`");
  expect(row("gpt-5")?.replacement).toBe("`gpt-6.2-sol`");
  expect(row("gpt-5-nano")?.replacement).toBe("`gpt-6-luna`");
  expect(row("o3")?.replacement).toBe("`gpt-6.2-sol`");
  expect(row("o3-pro")?.replacement).toContain("`gpt-6.2-sol`");
  expect(row("gpt-4o-2024-11-20")).toMatchObject({ shutdown: "2027-01-14" });
  expect(row("gpt-5.1")).toMatchObject({ shutdown: "2027-04-01" });
  // Past shutdowns, from the second table.
  expect(row("o1")).toMatchObject({ shutdown: "2026-10-23" });
  // An endpoint is not a model.
  expect(row("/v1/edits")).toBeUndefined();
  expect(openaiPage.every((entry) => !entry.id.startsWith("/"))).toBe(true);
});

test("Anthropic's deprecations page: each retired model, its date and its replacement", () => {
  const row = (id: string) => anthropicPage.find((entry) => entry.id === id);
  expect(row("claude-sonnet-4-5-20250929")).toMatchObject({
    shutdown: "2026-11-30",
    replacement: "`claude-sonnet-5-5`",
  });
  expect(row("claude-opus-4-5-20251101")).toMatchObject({
    shutdown: "2027-01-22",
    replacement: "`claude-opus-5-5`",
  });
  // The model status table names no replacement, so active models are not rows.
  expect(row("claude-opus-5-5")).toBeUndefined();
});

test("a retired model's verdict names the provider's replacement, and the lock is told it", () => {
  // Shut down today: OpenAI's list no longer has it; the page says when and what instead.
  const gone = classifyOpenAI({ data: [] }, "gpt-5-mini", DEC_11, openaiPage);
  expect(gone).toMatchObject({ status: "retired", date: "2026-12-11" });
  expect(replacementOf(gone.said)).toBe("gpt-6.1-terra");
  // Still listed with its date: the replacement is added to the catalogue's words.
  const dated = classifyOpenAI(openai, "o3", NOW, openaiPage);
  expect(dated.status).toBe("deprecated");
  expect(replacementOf(dated.said)).toBe("gpt-6.2-sol");
  // A bare alias the catalogue dates the same day as a snapshot the page lists reads that row.
  expect(
    replacementOf(classifyOpenAI(openai, "gpt-4o-mini", NOW, openaiPage).said),
  ).toBe("gpt-6-luna");
  // An active model is untouched.
  expect(classifyOpenAI(openai, "gpt-5.5", NOW, openaiPage)).toEqual(
    classifyOpenAI(openai, "gpt-5.5", NOW),
  );

  // Anthropic drops a retired model from its list; the page says it retired, and what replaces it.
  const sonnet = classifyAnthropic(
    anthropic,
    "claude-sonnet-4-5",
    NOW,
    anthropicPage,
  );
  expect(sonnet).toMatchObject({ status: "retired", date: "2026-11-30" });
  expect(replacementOf(sonnet.said)).toBe("claude-sonnet-5-5");
  const opus = classifyAnthropic(
    anthropic,
    "claude-opus-4-5-20251101",
    NOW,
    anthropicPage,
  );
  expect(opus.status).toBe("closed");
  expect(replacementOf(opus.said)).toBe("claude-opus-5-5");

  const retired = retiredModels({
    rows: [
      {
        provider: "openai",
        id: "gpt-5-mini",
        where: ["model lock: agent-adk"],
        isDefault: false,
        ...gone,
      },
    ],
  });
  const reason = retired.openai?.["gpt-5-mini"] ?? "";
  expect(retiredByProvider(reason)).toBe(true);
  expect(replacementOf(reason)).toBe("gpt-6.1-terra");
});

test("replacementOf reads the replacement from every refused reason the lock holds", () => {
  const expected: Record<string, string> = {
    "gpt-5": "gpt-6.2-sol",
    "gpt-5-mini": "gpt-6.1-terra",
    "gpt-5-nano": "gpt-6-luna",
    "gpt-5-pro": "gpt-6.2-sol",
    o3: "gpt-6.2-sol",
    "o3-pro": "gpt-6.2-sol",
    "claude-opus-4-5-20251101": "claude-opus-5-5",
    // The lifecycle check's words from Google's page, and Google's own 404.
    "gemini-3.1-flash-lite-preview": "gemini-3.1-flash-lite",
    "gemini-2.5-flash": "gemini-3.5-flash-lite",
    "gemini-2.5-pro": "gemini-3.8-flash",
    "gemini-4-argon": "gemini-4-carbon",
  };
  const engine = MODEL_LOCK.engines["agent-adk"]?.providers;
  for (const [id, replacement] of Object.entries(expected)) {
    const reason =
      engine?.openai?.refused[id] ??
      engine?.anthropic?.refused[id] ??
      engine?.google?.refused[id] ??
      "";
    expect({ id, replacement: replacementOf(reason) }).toEqual({
      id,
      replacement,
    });
  }
  // A provider that names none.
  expect(
    replacementOf(
      "shutdown: Sep 24, 2026; replacement: No one-to-one replacement",
    ),
  ).toBeUndefined();
  expect(replacementOf("Error code: 429 - rate limited")).toBeUndefined();
});

test("--defaults: another repository's hard-coded IDs are checked as defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "model-lifecycle-"));
  const file = join(dir, "defaults.json");
  const bad = join(dir, "bad.json");
  writeFileSync(
    file,
    JSON.stringify([
      { model: "openai/gpt-5-mini", where: "server/sign-in.ts: fallback" },
      { model: "gemini-3.8-flash", where: "server/seed.ts: demo Bot" },
      { model: "openrouter/some-router-name", where: "server/gateway.ts" },
    ]),
  );
  writeFileSync(bad, JSON.stringify({ model: "gpt-5.5" }));
  try {
    const defaults = readDefaults(file);
    const shipped = shippedModels(ROOT, [], defaults);
    const mini = shipped.find(
      (one) => one.provider === "openai" && one.id === "gpt-5-mini",
    );
    expect(mini).toMatchObject({
      isDefault: true,
      where: ["server/sign-in.ts: fallback"],
    });
    expect(
      shipped.find((one) => one.id === "gemini-3.8-flash")?.where,
    ).toContain("server/seed.ts: demo Bot");
    // A gateway's own name has no provider catalogue here: listed as not checked, not dropped silently.
    expect(uncheckedDefaults(defaults).map((one) => one.model)).toEqual([
      "openrouter/some-router-name",
    ]);
    // A default with any shutdown date fails the check, before the provider's 404.
    if (!mini) throw new Error("gpt-5-mini was not shipped");
    expect(
      failing({
        ...mini,
        ...classifyOpenAI(openai, "gpt-5-mini", NOW, openaiPage),
      }),
    ).toBe(true);
    expect(() => readDefaults(bad)).toThrow("expected a JSON array");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a deprecations page that can't be read, or no longer parses, is an error: the check is not blind", async () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new URL(request.url).pathname === "/moved"
        ? new Response("<html><body>Deprecations</body></html>", {
            headers: { "content-type": "text/html" },
          })
        : new Response("not found", { status: 404 }),
  });
  try {
    const errors: string[] = [];
    const base = `http://127.0.0.1:${server.port}`;
    expect(
      await readSchedule(
        "OpenAI's page",
        `${base}/moved`,
        parseDeprecationTables,
        errors,
      ),
    ).toEqual([]);
    expect(
      await readSchedule(
        "OpenAI's page",
        `${base}/gone`,
        parseDeprecationTables,
        errors,
      ),
    ).toEqual([]);
    expect(errors).toHaveLength(2);
    expect(
      alertLine({ checkedAt: "", rows: [], notes: [], errors, refused: [] }),
    ).toContain("Could not read");
  } finally {
    await server.stop(true);
  }
});

/*
 * What the providers answered the CI keys on 2026-12-11/12, word for word from the runs' logs:
 * xAI's team out of credit, and Google's per-model daily quota. Neither
 * says anything about a model OpenBot ships; both turned pull requests red as if the change had.
 */
const XAI_OUT_OF_CREDIT =
  '{"code":"permission-denied","error":"Your team 00000000-0000-0000-0000-000000000000 has either used all available credits or reached its monthly spending limit. To continue making API requests, please purchase more credits or raise your spending limit."}';
const GOOGLE_DAILY_QUOTA = JSON.stringify({
  error: {
    code: 429,
    message:
      "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_paid_tier_3_requests, limit: 2000, model: gemini-omni-1.2-flash, description: Generate content requests per day limit exceeded on Tier 3. See https://aistudio.google.com/docs/rate-limits.\nPlease retry in 7h16m58.707827184s.",
    status: "RESOURCE_EXHAUSTED",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [
          {
            quotaMetric:
              "generativelanguage.googleapis.com/generate_content_paid_tier_3_requests",
            quotaId: "GenerateRequestsPerDayPerProjectPerModel-PaidTier3",
            quotaDimensions: {
              location: "global",
              model: "gemini-omni-1.2-flash",
            },
            quotaValue: "2000",
          },
        ],
      },
    ],
  },
});

test("a provider that refuses the check's own key for its limits is the provider's: listed, never red; a key it won't take is still an error", async () => {
  const answers: Record<string, [number, string]> = {
    "/xai": [403, XAI_OUT_OF_CREDIT],
    "/google": [429, GOOGLE_DAILY_QUOTA],
    "/throttled": [
      429,
      '{"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed the rate limit for your organization of 50 requests per minute."}}',
    ],
    "/wrong-key": [
      401,
      '{"error":{"message":"Incorrect API key provided: xai-****. You can obtain an API key from https://console.x.ai.","type":"invalid_request_error","code":"invalid_api_key"}}',
    ],
    "/down": [500, '{"error":"internal"}'],
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const [status, body] = answers[new URL(request.url).pathname] ?? [
        404,
        "",
      ];
      return new Response(body, {
        status,
        headers: { "content-type": "application/json" },
      });
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const report: Report = {
      checkedAt: "2026-12-12",
      rows: [],
      notes: [],
      errors: [],
      refused: [],
    };
    for (const path of Object.keys(answers)) {
      // The real retry (five tries), without its waits.
      const got = await getJson(`${base}${path}`, {}, (text) => text, {
        wait: async () => {},
      });
      expect(got.ok).toBe(false);
      if (!got.ok) blindTo(path, got, report);
    }
    expect(report.refused.map((line) => line.split(":")[0])).toEqual([
      "/xai",
      "/google",
      "/throttled",
    ]);
    expect(report.errors.map((line) => line.split(":")[0])).toEqual([
      "/wrong-key",
      "/down",
    ]);
    // The provider's limits alone never fail the check, and the summary still says what went unchecked.
    const providersOnly = { ...report, errors: [] };
    expect(isRed(providersOnly)).toBe(false);
    expect(renderReport(providersOnly)).toContain("/xai");
    // A key the provider won't take, or a provider that is down, leaves the check blind: red.
    expect(isRed(report)).toBe(true);
  } finally {
    await server.stop(true);
  }
});
