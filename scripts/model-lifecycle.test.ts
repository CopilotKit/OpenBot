import { expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retiredByProvider } from "./model-compat";
import {
  alertLine,
  type CountTokens,
  classifyAnthropic,
  classifyGoogle,
  classifyOpenAI,
  classifyXai,
  defaultsIn,
  failing,
  parseGoogleDeprecations,
  type Report,
  type Row,
  renderReport,
  retiredModels,
  SOURCE_DEFAULTS,
  shippedModels,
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
