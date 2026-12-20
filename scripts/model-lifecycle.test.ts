import { expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_LOCK, replacementOf } from "../shared/model-lock";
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
  MIN_SCHEDULE_ROWS,
  parseDeprecationTables,
  parseGoogleDeprecations,
  parseSchedule,
  type Report,
  type Row,
  readDefaults,
  readSchedule,
  recordedSource,
  renderReport,
  retiredModels,
  run,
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
    expect(alertLine({ checkedAt: "", rows: [], notes: [], errors })).toContain(
      "Could not read",
    );
  } finally {
    await server.stop(true);
  }
});

/*
 * With no key and no recording (the backend's hard-coded-models check, another checkout), the three
 * public deprecations pages still flag every shipped ID with a shutdown date: OpenAI's 2027-01-14
 * shutdown of gpt-4o was caught this way. The pages are the real ones (2026-12-10/11), served on
 * loopback in place of the providers' addresses.
 */
test("keyless: every --defaults ID with a shutdown on a deprecations page is flagged, by name, date and where", async () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const name = new URL(request.url).pathname.slice(1);
      return new Response(readFileSync(join(FIXTURES, name), "utf8"));
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const defaults = [
      { model: "openai/gpt-4o", where: "server/sign-in.ts: fallback" },
      {
        model: "anthropic/claude-opus-4-5-20251101",
        where: "server/seed.ts: demo Bot",
      },
      {
        model: "google/gemini-3.1-flash-lite",
        where: "server/summary.ts: model",
      },
    ];
    const report = await run({
      source: recordedSource({ recordedAt: "never" }),
      now: DEC_11,
      defaults,
      pages: {
        openai: `${base}/openai-deprecations.md`,
        anthropic: `${base}/anthropic-deprecations.md`,
        google: `${base}/google-deprecations.md`,
      },
    });
    expect(report.errors).toEqual([]);
    for (const { model, where } of defaults) {
      const id = model.split("/")[1];
      const row = report.rows.find(
        (one) => one.id === id && one.where.includes(where),
      );
      expect(row?.status, id).toBe("deprecated");
      expect(row?.date, id).toMatch(/^2027-/);
      expect(row && failing(row), id).toBe(true);
    }
    expect(
      report.rows.find((one) => one.id === "gpt-4o" && one.isDefault)?.date,
    ).toBe("2027-01-14");
    // Each provider says it was checked on its page alone, not silently skipped.
    expect(
      report.notes.filter((note) => note.includes("deprecations page only")),
    ).toHaveLength(3);
  } finally {
    await server.stop(true);
  }
});

/*
 * The pages as each provider served them on 2026-12-16, the day the daily check went red: Google
 * had moved its tables from Markdoc list tables to HTML tables, so its page parsed to no rows.
 * Anthropic's page that day was byte for byte its 2026-12-11 copy (anthropic-deprecations.md).
 */
const DEC_16 = Date.parse("2026-12-16T12:00:00Z");
const page = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const googleToday = parseGoogleDeprecations(
  page("google-deprecations-2026-12-16.md"),
);
const openaiToday = parseDeprecationTables(
  page("openai-deprecations-2026-12-16.md"),
);

test("Google's page in HTML tables (2026-12-16) reads the same as it did in Markdoc tables (2026-12-10)", () => {
  expect(googleToday.length).toBeGreaterThanOrEqual(MIN_SCHEDULE_ROWS.google);
  const row = (id: string) => googleToday.find((entry) => entry.id === id);
  expect(row("gemini-2.5-flash")).toMatchObject({
    shutdown: "2026-12-01",
    inDeprecatedSection: true,
  });
  expect(row("gemini-2.5-flash")?.replacement).toStartWith(
    "`gemini-3.5-flash-lite`",
  );
  expect(row("gemini-3.8-flash")).toMatchObject({
    shutdownSaid: "No shutdown date announced",
    inDeprecatedSection: false,
  });
  expect(row("gemini-3.8-flash")?.shutdown).toBeUndefined();
  expect(row("gemini-4-argon")).toMatchObject({
    shutdown: "2026-12-15",
    inDeprecatedSection: false,
  });
  expect(row("gemini-3.1-flash-lite")).toMatchObject({
    shutdown: "2027-05-07",
    replacement: "`gemini-3.5-flash-lite`",
  });
  // The first body row of each of Google's HTML tables is written with header cells; still a row.
  expect(row("gemini-4-live")?.shutdownSaid).toBe("No shutdown date announced");
  // Google's managed agents are scheduled the same way, under "Deprecated agents".
  expect(row("antigravity-preview-05-2026")).toMatchObject({
    shutdown: "2026-10-05",
    inDeprecatedSection: true,
  });

  // Every model both pages list reads the same date, section and replacement in either form. Rows
  // Google itself changed between the two days are not the parser's to keep.
  const ids = (text: string) =>
    [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]).join(" ");
  let compared = 0;
  for (const before of schedule) {
    const after = row(before.id);
    if (
      !after ||
      after.shutdownSaid !== before.shutdownSaid ||
      ids(after.replacement) !== ids(before.replacement)
    )
      continue;
    compared += 1;
    expect({
      id: before.id,
      shutdown: after.shutdown,
      deprecated: after.inDeprecatedSection || !before.inDeprecatedSection,
      replacement: replacementOf(`replacement: ${after.replacement}`),
    }).toEqual({
      id: before.id,
      shutdown: before.shutdown,
      deprecated: true,
      replacement: replacementOf(`replacement: ${before.replacement}`),
    });
  }
  expect(compared).toBeGreaterThan(50);

  // And the verdicts the check gives are the same: retired, routed, dated.
  const classify = (id: string) =>
    classifyGoogle({ schedule: googleToday }, id, DEC_16);
  expect(classify("gemini-2.5-flash")).toMatchObject({
    status: "retired",
    date: "2026-12-01",
  });
  expect(classify("gemini-3.5-flash").status).toBe("deprecated");
  expect(classify("gemini-3.1-flash-lite")).toMatchObject({
    status: "deprecated",
    date: "2027-05-07",
  });
});

test("OpenAI's and Anthropic's pages today parse to their rows", () => {
  expect(openaiToday.length).toBeGreaterThanOrEqual(MIN_SCHEDULE_ROWS.openai);
  expect(anthropicPage.length).toBeGreaterThanOrEqual(
    MIN_SCHEDULE_ROWS.anthropic,
  );
  const row = (id: string) => openaiToday.find((entry) => entry.id === id);
  expect(row("gpt-5-mini")).toMatchObject({
    shutdown: "2026-12-11",
    replacement: "`gpt-6.1-terra`",
  });
  expect(row("gpt-4o-2024-11-20")).toMatchObject({ shutdown: "2027-01-14" });
  expect(row("gpt-5.1")).toMatchObject({ shutdown: "2027-04-01" });
  expect(row("o1")).toMatchObject({ shutdown: "2026-10-23" });
  // Endpoints are not models, and fine-tuning rows are skipped.
  expect(openaiToday.every((entry) => !entry.id.startsWith("/"))).toBe(true);
});

test("a cosmetic change to a page still parses: renamed headings, new and reordered columns, Markdown or HTML", () => {
  const expected = {
    id: "gpt-5",
    shutdown: "2026-12-11",
    replacement: "`gpt-6.2-sol`",
    section: "Models retiring soon",
  };
  const pipe = [
    "## Models retiring soon",
    "",
    "| Notice | Suggested replacement | Status | Affected model ID | Sunset date | Region |",
    "| --- | --- | --- | --- | --- | --- |",
    "| Jun 11, 2026 | `gpt-6.2-sol` | Deprecated | `gpt-5`, `gpt-5-2025-08-07` | **Dec 11, 2026** | All |",
  ].join("\n");
  const html = [
    "<h3>Models retiring soon</h3>",
    "<table><thead><tr><th>Retirement</th><th>Region</th><th>Model</th><th>Migrate to</th></tr></thead>",
    "<tbody><tr><td>December 11, 2026</td><td>All</td><td><code>gpt-5</code> and <code>gpt-5-2025-08-07</code></td><td><a href='/x'><code>gpt-6.2-sol</code></a> &amp; more</td></tr></tbody></table>",
  ].join("\n");
  for (const form of [pipe, html]) {
    const rows = parseSchedule(form);
    expect(rows.map((row) => row.id)).toEqual(["gpt-5", "gpt-5-2025-08-07"]);
    expect(rows[0]).toMatchObject({
      ...expected,
      replacement: expect.stringContaining(expected.replacement),
    });
  }
  // A table with no replacement column is a status list, not a schedule (Anthropic's "Not sooner than" dates).
  expect(
    parseSchedule(
      "| API model name | Current state | Tentative retirement date |\n| --- | --- | --- |\n| `claude-opus-5-5` | Active | Not sooner than September 22, 2027 |",
    ),
  ).toEqual([]);
});

test("a page with no schedule rows, or far fewer than it gives, fails the check naming the provider and the address", async () => {
  const google = page("google-deprecations-2026-12-16.md");
  // The page's prose, with every table gone; and the page cut after its first table.
  const prose = google.replace(/<table>[\s\S]*?<\/table>/g, "");
  const firstTable = google.slice(0, google.indexOf("</table>") + 8);
  const served: Record<string, string> = {
    "/openai": page("openai-deprecations-2026-12-16.md"),
    "/anthropic": page("anthropic-deprecations.md"),
    "/google": google,
    "/google-prose": prose,
    "/google-first-table": firstTable,
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const body = served[new URL(request.url).pathname];
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(body, { headers: { "content-type": "text/markdown" } });
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const check = (google: string) =>
      run({
        source: recordedSource({ recordedAt: "never" }),
        now: DEC_16,
        pages: {
          openai: `${base}/openai`,
          anthropic: `${base}/anthropic`,
          google: `${base}${google}`,
        },
      });

    // Today's real pages: nothing to report.
    expect((await check("/google")).errors).toEqual([]);

    for (const [path, said] of [
      ["/google-prose", "no schedule rows found"],
      ["/google-first-table", "fewer than the 50 expected"],
    ] as const) {
      const report = await check(path);
      expect(report.errors).toHaveLength(1);
      expect(report.errors[0]).toContain("Google's deprecations page");
      expect(report.errors[0]).toContain(`${base}${path}`);
      expect(report.errors[0]).toContain(said);
      // The check goes red and the alert says which page.
      expect(alertLine(report)).toContain(`${base}${path}`);
    }
  } finally {
    await server.stop(true);
  }
});
