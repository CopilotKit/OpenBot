/**
 * Is any model ID OpenBot ships retired, closed to new users, or on its way out, by its own
 * provider's word?
 *
 * WHY. On 2026-12-01 Google shut down gemini-2.5-flash and gemini-2.5-pro for new users. The model
 * lock kept verifying them (the CI key is an older project's, which Google still answers), the daily
 * model check had been red for weeks for other reasons, and nobody saw it. A person with a fresh
 * key set to one got Google's 404 on every message. The provider says so in its own catalogue on
 * the day it happens; this reads it, for every provider, every day.
 *
 * WHAT IT CHECKS. Every model ID OpenBot ships:
 *   - every model the lock verifies (shared/model-lock.json), any engine, any provider;
 *   - every default: shared/model-providers.json (each provider's default_model and each Bot's
 *     model), the named address rows in shared/ai-providers.ts (the Desktop, the web app and
 *     OpenBot Mobile read them), and the defaults written into other source files (SOURCE_DEFAULTS);
 *   - every model ID a `--defaults` file names: another repository's or a deployment's own
 *     hard-coded IDs, checked as defaults.
 *
 * WHERE THE ANSWER COMES FROM, per provider (each provider's own API or published schedule):
 *   - Anthropic, GET /v1/models: `lifecycle` (active, deprecated, retired), `deprecated_at`,
 *     `retires_at`. "deprecated" is "closed to new adopters"
 *     (https://platform.claude.com/docs/en/api/models/list). Its deprecations page, which Anthropic
 *     serves as Markdown, names each retired model's replacement and retirement date
 *     (https://platform.claude.com/docs/en/about-claude/model-deprecations).
 *   - OpenAI, GET /v1/models: `shutdown_date`, the announced shutdown date or null; its deprecations
 *     page, served as Markdown, names each model's shutdown date and recommended replacement
 *     (https://developers.openai.com/api/docs/deprecations).
 *   - Google: v1beta/models (absent = gone), the deprecations page Google publishes as Markdown
 *     (https://ai.google.dev/gemini-api/docs/deprecations: shutdown dates and replacements), and
 *     countTokens per shipped Gemini ID, which is free and answers 404 "no longer available (to new
 *     users)" for a model Google's list still shows. The list alone is not enough for Google.
 *   - xAI, GET /v1/language-models, when XAI_API_KEY is set: absent = gone. No lifecycle field.
 *   - ChatGPT plan models are the Codex backend's, gated by model-compat's Codex catalogue check.
 *
 * WHAT FAILS (exit 1): a shipped ID that is retired, closed to new users, or missing from its
 * provider's catalogue, anywhere; a default that has any deprecation or shutdown date; a provider
 * with a key whose catalogue could not be read (a blind check must not pass), unless the provider
 * refused the check's own key for that key's limits (out of credit, a daily quota, a rate limit):
 * that is the provider's, listed under "refused" and never a failure (`refusedTheKey`). A model the lock
 * verifies with a future date is listed as a warning: people may pick it until the date, and the
 * lock refresh refuses it (scripts/model-compat.ts `lock --lifecycle`) the day it is retired.
 * A deprecations page that can't be read or yields no rows fails too, as a catalogue does.
 *
 * THE REPLACEMENT. Where the provider names one (Anthropic's, OpenAI's and Google's deprecations
 * pages), the verdict's words end `replacement: \`<id>\``, so the lock's refused reason carries it
 * and `replacementOf` (shared/model-lock.ts) reads it back for anything that moves a person on.
 *
 *   bun scripts/model-lifecycle.ts [--env-file .env] [--out lifecycle.json] [--summary file.md]
 *     [--listed] [--exit-zero] [--lock another-model-lock.json ...] [--defaults defaults.json ...]
 *
 * --lock adds another model lock in the same format, whose verified models are shipped too: the
 * backend runs this against its built-in agent's `server/model-lock.json`.
 *
 * --defaults adds model IDs hard-coded elsewhere (another repository's, or a deployment's own), as
 * defaults: a JSON array of `{ "model": "openai/gpt-6.1-terra", "where": "src/sign-in.ts: fallback" }`,
 * `model` as `vendor/id` or a bare ID of a known family. A scheduled shutdown of any of them fails
 * the check, so the alert comes before the provider's 404. An ID of no provider checked here (a
 * gateway's own name) is listed under "Not checked".
 *
 * --listed also classifies every chat model each provider lists, for the lock refresh: a model the
 * check's grandfathered key still gets an answer from is refused when its provider has retired it.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENDPOINT_PRESETS } from "../shared/ai-providers";
import type { LockProvider, ModelLock } from "../shared/model-lock";
import { sortProviderAnswer } from "../shared/model-retry";
import { fetchWithRetry, type RetryOptions } from "./fetch-retry";
import {
  cell,
  modelVendor,
  PROVIDERS,
  type ProviderId,
  readKeys,
  scrubber,
} from "./model-compat";

const ROOT = join(import.meta.dir, "..");

export const SOURCES = {
  anthropic:
    "https://api.anthropic.com/v1/models?limit=1000&lifecycle[]=active&lifecycle[]=deprecated&lifecycle[]=retired",
  openai: "https://api.openai.com/v1/models",
  google: "https://generativelanguage.googleapis.com/v1beta/models",
  // The Markdown form Google serves for agents (https://aistudio.google.com/llms.txt); the HTML
  // page at https://ai.google.dev/gemini-api/docs/deprecations redirects to its app.
  googleDeprecations: "https://aistudio.google.com/docs/deprecations.md",
  // The Markdown forms OpenAI and Anthropic serve for agents; the HTML pages
  // (platform.openai.com/docs/deprecations, platform.claude.com/.../model-deprecations) say the same.
  openaiDeprecations: "https://developers.openai.com/api/docs/deprecations.md",
  anthropicDeprecations:
    "https://platform.claude.com/docs/en/about-claude/model-deprecations.md",
  xai: "https://api.x.ai/v1/language-models",
} as const;

// ---------------------------------------------------------------------------------------------
// The model IDs OpenBot ships.
// ---------------------------------------------------------------------------------------------

export type Shipped = {
  provider: LockProvider;
  id: string;
  /** Where it is shipped: a file and the place in it. */
  where: string[];
  /** A default a Bot or a connection runs when nobody picked a model. */
  isDefault: boolean;
};

/**
 * Defaults written into source files other than the provider spec, found by pattern. A test holds
 * each file to at least one match, so moving a default out of one fails the test, not the watch.
 */
export const SOURCE_DEFAULTS: readonly { file: string; pattern: RegExp }[] = [
  // The model OpenBot Desktop gives Intelligence's learning for each key.
  {
    file: "desktop/src-tauri/src/learning_model.rs",
    pattern: /pub const \w*MODEL: &str = "([a-z]+\/[^"]+)"/g,
  },
  // The model a Cloudflare sign-in names, in the web app and in OpenBot Desktop.
  {
    file: "app/src/lib/ai-connection/providers.ts",
    pattern: /SIGN_IN_MODELS[^{]*\{([^}]*)\}/g,
  },
  {
    file: "desktop/src/ProviderPicker.tsx",
    pattern: /signInModels[^{]*\{([^}]*)\}/g,
  },
];

/** The example Bots' own defaults: `process.env.BOT_MODEL ?? "gpt-5.5"`, `os.environ.get("BOT_MODEL", "gpt-5.5")`. */
const EXAMPLE_DEFAULT = /BOT_MODEL["']?\)?\s*(?:\?\?|,)\s*["']([^"']+)["']/g;

const PROVIDER_OF_VENDOR: Record<string, ProviderId> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  xai: "xai",
};

/** The provider and bare ID of `vendor/id` or a bare ID by its family; undefined for any other vendor. */
export function providerOfModel(
  model: string,
): { provider: ProviderId; id: string } | undefined {
  const slash = model.indexOf("/");
  const id = slash > 0 ? model.slice(slash + 1) : model;
  const vendor = modelVendor(model);
  const provider = vendor ? PROVIDER_OF_VENDOR[vendor] : undefined;
  return provider ? { provider, id } : undefined;
}

/** A model ID hard-coded somewhere this repository can't read, handed in with `--defaults`. */
export type DefaultModel = { model: string; where: string };

/** A `--defaults` file: a JSON array of `{ model, where }`. Anything else is an error, not a skip. */
export function readDefaults(path: string): DefaultModel[] {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const ok =
    Array.isArray(parsed) &&
    parsed.every(
      (entry) =>
        typeof entry?.model === "string" &&
        entry.model.trim() &&
        typeof entry?.where === "string" &&
        entry.where.trim(),
    );
  if (!ok)
    throw new Error(
      `${path}: expected a JSON array of { "model": "<vendor/id>", "where": "<file: place>" }`,
    );
  return (parsed as DefaultModel[]).map(({ model, where }) => ({
    model: model.trim(),
    where: where.trim(),
  }));
}

/** The `--defaults` entries no provider checked here serves (a gateway's own names). */
export function uncheckedDefaults(
  defaults: readonly DefaultModel[],
): DefaultModel[] {
  return defaults.filter(({ model }) => !providerOfModel(model));
}

/**
 * Every model ID OpenBot ships. `locks` are more model locks in the same format, such as the
 * backend's `server/model-lock.json` for the built-in agent, whose verified models are shipped too.
 * `defaults` are model IDs hard-coded elsewhere (`--defaults`), shipped as defaults.
 */
export function shippedModels(
  root: string = ROOT,
  locks: readonly string[] = [],
  defaults: readonly DefaultModel[] = [],
): Shipped[] {
  const found = new Map<string, Shipped>();
  const add = (
    provider: LockProvider,
    id: string,
    where: string,
    isDefault: boolean,
  ) => {
    if (!id) return;
    const key = `${provider}/${id}`;
    const row = found.get(key) ?? { provider, id, where: [], isDefault };
    if (!row.where.includes(where)) row.where.push(where);
    row.isDefault ||= isDefault;
    found.set(key, row);
  };

  for (const path of [join(root, "shared/model-lock.json"), ...locks]) {
    const lock = JSON.parse(readFileSync(path, "utf8")) as ModelLock;
    for (const [engine, entry] of Object.entries(lock.engines))
      for (const [provider, pair] of Object.entries(entry.providers))
        for (const id of pair?.verified ?? [])
          add(provider as LockProvider, id, `model lock: ${engine}`, false);
  }

  const spec = JSON.parse(
    readFileSync(join(root, "shared/model-providers.json"), "utf8"),
  ) as {
    providers: Record<string, { default_model?: string }>;
    bots: Record<string, { provider: string; model: string }>;
  };
  for (const [provider, row] of Object.entries(spec.providers))
    add(
      provider as LockProvider,
      row.default_model ?? "",
      `shared/model-providers.json: providers.${provider}`,
      true,
    );
  for (const [bot, row] of Object.entries(spec.bots))
    add(
      row.provider as LockProvider,
      row.model,
      `shared/model-providers.json: bots.${bot}`,
      true,
    );

  // A named address row whose address is a provider's own; a gateway's names are its own.
  for (const [name, preset] of Object.entries(ENDPOINT_PRESETS)) {
    const own = PROVIDERS.find((row) => row.baseUrl === preset.baseUrl);
    if (own && preset.model)
      add(own.id, preset.model, `shared/ai-providers.ts: ${name}`, true);
  }

  for (const { file, pattern } of SOURCE_DEFAULTS)
    for (const model of defaultsIn(
      readFileSync(join(root, file), "utf8"),
      pattern,
    )) {
      const known = providerOfModel(model);
      if (known) add(known.provider, known.id, file, true);
    }

  for (const { model, where } of defaults) {
    const known = providerOfModel(model);
    if (known) add(known.provider, known.id, where, true);
  }

  const examples = join(root, "examples");
  for (const example of readdirSync(examples, { withFileTypes: true })) {
    if (!example.isDirectory()) continue;
    for (const file of sourceFiles(join(examples, example.name, "src")))
      for (const model of defaultsIn(
        readFileSync(file, "utf8"),
        EXAMPLE_DEFAULT,
      )) {
        const known = providerOfModel(model);
        if (known)
          add(known.provider, known.id, file.slice(root.length + 1), true);
      }
  }

  return [...found.values()].sort(
    (a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id),
  );
}

function sourceFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /\.(ts|tsx|py)$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name));
  } catch {
    return [];
  }
}

/** The model IDs a pattern finds in a file: its first group, or every quoted `vendor/id` in it. */
export function defaultsIn(text: string, pattern: RegExp): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(new RegExp(pattern.source, "g"))) {
    const group = match[1] ?? "";
    const quoted = [...group.matchAll(/["']([a-z]+\/[a-z0-9.-]+)["']/g)].map(
      (inner) => inner[1] ?? "",
    );
    found.push(...(quoted.length ? quoted : [group]));
  }
  return found.filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// What each provider says. Pure: a payload in, a verdict out.
// ---------------------------------------------------------------------------------------------

/**
 * - `retired`: nobody can use it.
 * - `closed`: closed to new users; keys that used it before still get answers.
 * - `missing`: not in the provider's catalogue.
 * - `deprecated`: still open, with a shutdown or retirement announced, or silently answered by
 *   another model.
 * - `active`: none of these.
 * - `unknown`: not checked (no key, or a provider with no catalogue here).
 */
export type Status =
  | "retired"
  | "closed"
  | "missing"
  | "deprecated"
  | "active"
  | "unknown";

export type Verdict = { status: Status; date?: string; said: string };

const RANK: Record<Status, number> = {
  retired: 5,
  closed: 4,
  missing: 3,
  deprecated: 2,
  active: 1,
  unknown: 0,
};

/** The worse of two verdicts; on a tie, the first. */
export function worse(a: Verdict, b: Verdict): Verdict {
  return RANK[b.status] > RANK[a.status] ? b : a;
}

function isoDay(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at)
    ? new Date(at).toISOString().slice(0, 10)
    : undefined;
}

function past(day: string | undefined, now: number): boolean {
  return !!day && Date.parse(day) <= now;
}

/** A listed ID, or the dated snapshot a bare alias names (`claude-haiku-4-5` is `claude-haiku-4-5-20251001`). */
function findListed<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  id: string,
): T | undefined {
  const exact = items.find((item) => idOf(item) === id);
  if (exact) return exact;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const snapshot = new RegExp(`^${escaped}-(\\d{8}|\\d{4}-\\d{2}-\\d{2})$`);
  return items
    .filter((item) => snapshot.test(idOf(item)))
    .sort((a, b) => idOf(b).localeCompare(idOf(a)))[0];
}

/** One model row of a provider's deprecations page. */
export type Scheduled = {
  id: string;
  /** `YYYY-MM-DD`, when the page gives a date. */
  shutdown?: string;
  /** The date cell as the page says it. */
  shutdownSaid: string;
  /** The replacement cell as the page says it: "`gpt-6.1-terra`", "No one-to-one replacement". */
  replacement: string;
};

/**
 * The model tables of a deprecations page served as Markdown (OpenAI's and Anthropic's): every pipe
 * table with a shutdown or retirement date column, a model column and a replacement column, one
 * row per model ID in backticks. The first row naming an ID wins (both pages list newest first).
 * Endpoints (`/v1/edits`) and fine-tuning rows are not models.
 */
export function parseDeprecationTables(page: string): Scheduled[] {
  const rows: Scheduled[] = [];
  const seen = new Set<string>();
  const cellsOf = (line: string) =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  const lines = page.split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    const header = lines[i] ?? "";
    if (!/^\s*\|/.test(header) || !/^\s*\|\s*:?-{3,}/.test(lines[i + 1] ?? ""))
      continue;
    const names = cellsOf(header);
    const date = names.findIndex((name) =>
      /shutdown date|retirement date/i.test(name),
    );
    const model = names.findIndex(
      (name) => /model/i.test(name) && !/replacement/i.test(name),
    );
    const replacement = names.findIndex((name) => /replacement/i.test(name));
    i += 1;
    if (date < 0 || model < 0 || replacement < 0) continue;
    while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1] ?? "")) {
      i += 1;
      const cells = cellsOf(lines[i] ?? "");
      const modelCell = cells[model] ?? "";
      if (/^fine-tuning/i.test(modelCell)) continue;
      const shutdownSaid = (cells[date] ?? "").replace(/\*\*/g, "").trim();
      const shutdown = dayOf(shutdownSaid);
      for (const [, id] of modelCell.matchAll(/`([a-z0-9][a-z0-9.:-]*)`/gi)) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        rows.push({
          id,
          shutdownSaid,
          ...(shutdown ? { shutdown } : {}),
          replacement: (cells[replacement] ?? "").trim(),
        });
      }
    }
  }
  return rows;
}

/**
 * A catalogue's verdict with what the provider's deprecations page adds: a retirement the
 * catalogue no longer shows (Anthropic drops a retired model from its list), a date it doesn't
 * give yet, and the replacement the provider names, in the provider's words.
 */
function withSchedule(
  verdict: Verdict,
  schedule: readonly Scheduled[],
  id: string,
  now: number,
  bySnapshot: boolean,
): Verdict {
  // Anthropic's bare alias names one dated snapshot. OpenAI's page lists the aliases it means, so a
  // bare alias reads a snapshot's row only when the catalogue gives it the same shutdown date
  // (`gpt-4o` and "GPT-4o (`gpt-4o-2024-08-06`, `gpt-4o-2024-11-20`)", both 2027-01-14).
  const snapshot = findListed(schedule, (entry) => entry.id, id);
  const row =
    bySnapshot ||
    snapshot?.id === id ||
    (!!verdict.date && snapshot?.shutdown === verdict.date)
      ? snapshot
      : undefined;
  if (!row) return verdict;
  const fromPage: Verdict | undefined = row.shutdown
    ? {
        status: past(row.shutdown, now) ? "retired" : "deprecated",
        date: row.shutdown,
        said: verdict.said,
      }
    : undefined;
  const next = fromPage ? worse(verdict, fromPage) : verdict;
  if (next.status === "active") return verdict;
  const said = [
    next.said,
    next === fromPage ? `deprecations page: ${row.shutdownSaid}` : "",
    row.replacement ? `replacement: ${row.replacement}` : "",
  ]
    .filter(Boolean)
    .join("; ");
  return { ...next, said };
}

type AnthropicModel = {
  id: string;
  lifecycle?: string;
  deprecated_at?: string | null;
  retires_at?: string | null;
};

/** `schedule` is Anthropic's deprecations page (parseDeprecationTables). */
export function classifyAnthropic(
  body: unknown,
  id: string,
  now: number,
  schedule: readonly Scheduled[] = [],
): Verdict {
  return withSchedule(
    catalogueAnthropic(body, id, now),
    schedule,
    id,
    now,
    true,
  );
}

function catalogueAnthropic(body: unknown, id: string, now: number): Verdict {
  const data = ((body as { data?: AnthropicModel[] })?.data ?? []).filter(
    (row) => typeof row?.id === "string",
  );
  const model = findListed(data, (row) => row.id, id);
  if (!model)
    return {
      status: "missing",
      said: "not in Anthropic's model list (GET /v1/models, every lifecycle)",
    };
  const retires = isoDay(model.retires_at);
  const named = model.id === id ? "" : ` (as ${model.id})`;
  if (model.lifecycle === "retired")
    return {
      status: "retired",
      date: retires,
      said: `lifecycle: retired${named}`,
    };
  if (model.lifecycle === "deprecated")
    return {
      status: "closed",
      date: retires,
      said: `lifecycle: deprecated${named}, closed to new adopters; deprecated_at ${isoDay(model.deprecated_at) ?? "?"}, retires_at ${retires ?? "not set"}`,
    };
  if (retires)
    return {
      status: past(retires, now) ? "retired" : "deprecated",
      date: retires,
      said: `retires_at ${retires}${named}`,
    };
  return {
    status: "active",
    said: `lifecycle: ${model.lifecycle ?? "active"}${named}`,
  };
}

type OpenAIModel = { id: string; shutdown_date?: string | null };

/** `schedule` is OpenAI's deprecations page (parseDeprecationTables). */
export function classifyOpenAI(
  body: unknown,
  id: string,
  now: number,
  schedule: readonly Scheduled[] = [],
): Verdict {
  return withSchedule(catalogueOpenAI(body, id, now), schedule, id, now, false);
}

function catalogueOpenAI(body: unknown, id: string, now: number): Verdict {
  const data = ((body as { data?: OpenAIModel[] })?.data ?? []).filter(
    (row) => typeof row?.id === "string",
  );
  const model = findListed(data, (row) => row.id, id);
  if (!model)
    return {
      status: "missing",
      said: "not in OpenAI's model list (GET /v1/models)",
    };
  const shutdown = isoDay(model.shutdown_date);
  if (!shutdown) return { status: "active", said: "shutdown_date: null" };
  return {
    status: past(shutdown, now) ? "retired" : "deprecated",
    date: shutdown,
    said: `shutdown_date ${shutdown}`,
  };
}

/** One row of Google's deprecations page. */
export type GoogleSchedule = {
  id: string;
  /** `YYYY-MM-DD`, when the page gives a date. */
  shutdown?: string;
  /** The shutdown cell as the page says it ("No shutdown date announced", "N/A", a date). */
  shutdownSaid: string;
  replacement: string;
  /** Listed under a "Deprecated models" heading. */
  inDeprecatedSection: boolean;
};

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** `YYYY-MM-DD` of "December 1, 2026" (Google's, Anthropic's) or "Dec 11, 2026" (OpenAI's). */
function dayOf(text: string): string | undefined {
  const match = /([A-Za-z]+)\.?\s+(\d{1,2}),\s*(\d{4})/.exec(text);
  const name = (match?.[1] ?? "").toLowerCase();
  const month =
    name.length >= 3 ? MONTHS.findIndex((full) => full.startsWith(name)) : -1;
  if (!match || month < 0) return undefined;
  return `${match[3]}-${String(month + 1).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
}

/**
 * Google's deprecations page, as Google serves it (Markdown with Markdoc `{% table %}` blocks): one
 * row per model, four cells (model, release date, shutdown date, replacement).
 */
export function parseGoogleDeprecations(page: string): GoogleSchedule[] {
  const rows: GoogleSchedule[] = [];
  let heading = "";
  let inTable = false;
  let cells: string[] = [];
  const flush = () => {
    const id = /^`([^`]+)`/.exec(cells[0] ?? "")?.[1];
    if (id && cells.length >= 3) {
      const shutdownSaid = (cells[2] ?? "").trim();
      rows.push({
        id,
        shutdownSaid,
        ...(dayOf(shutdownSaid) ? { shutdown: dayOf(shutdownSaid) } : {}),
        replacement: (cells[3] ?? "").trim(),
        inDeprecatedSection: /deprecated models/i.test(heading),
      });
    }
    cells = [];
  };
  for (const line of page.split("\n")) {
    if (/^#{1,6}\s/.test(line)) heading = line;
    else if (/\{%\s*table\s*%\}/.test(line)) {
      inTable = true;
      cells = [];
    } else if (/\{%\s*\/table\s*%\}/.test(line)) {
      flush();
      inTable = false;
    } else if (inTable && /^\s*---\s*$/.test(line)) flush();
    else if (inTable && /^\s*\*\s?/.test(line))
      cells.push(line.replace(/^\s*\*\s?/, ""));
    else if (inTable && cells.length && line.trim())
      cells[cells.length - 1] += ` ${line.trim()}`;
  }
  return rows;
}

/** What countTokens answered for one model: its status and error message. */
export type CountTokens = { status: number; message?: string };

export type GoogleEvidence = {
  /** v1beta/models' `models`. */
  listed: readonly { name: string }[];
  schedule: readonly GoogleSchedule[];
  countTokens?: CountTokens;
};

export function classifyGoogle(
  evidence: GoogleEvidence,
  id: string,
  now: number,
): Verdict {
  let verdict: Verdict = {
    status: "active",
    said: "listed; no shutdown announced",
  };
  const listed = evidence.listed.some(
    (model) => model.name.replace(/^models\//, "") === id,
  );
  if (!listed)
    verdict = worse(verdict, {
      status: "missing",
      said: "not in Google's model list (v1beta/models)",
    });
  const row = evidence.schedule.find((entry) => entry.id === id);
  if (row) {
    const words = [
      `shutdown: ${row.shutdownSaid || "?"}`,
      row.replacement ? `replacement: ${row.replacement}` : "",
    ]
      .filter(Boolean)
      .join("; ");
    if (row.shutdown)
      verdict = worse(verdict, {
        status: past(row.shutdown, now) ? "retired" : "deprecated",
        date: row.shutdown,
        said: words,
      });
    else if (
      row.inDeprecatedSection ||
      /no longer available|is deprecated|route/i.test(row.replacement)
    )
      verdict = worse(verdict, { status: "deprecated", said: words });
  }
  const counted = evidence.countTokens;
  if (counted && counted.status === 404) {
    const message = counted.message ?? "";
    verdict = worse(verdict, {
      status: /no longer available to new users/i.test(message)
        ? "closed"
        : /no longer available/i.test(message)
          ? "retired"
          : "missing",
      said: `countTokens 404: ${message}`,
    });
  }
  return verdict;
}

type XaiModel = { id: string; aliases?: string[] };

export function classifyXai(body: unknown, id: string): Verdict {
  const models = ((body as { models?: XaiModel[] })?.models ?? []).filter(
    (row) => typeof row?.id === "string",
  );
  const found = models.find(
    (model) => model.id === id || (model.aliases ?? []).includes(id),
  );
  return found
    ? { status: "active", said: "listed (xAI gives no lifecycle field)" }
    : {
        status: "missing",
        said: "not in xAI's model list (GET /v1/language-models)",
      };
}

// ---------------------------------------------------------------------------------------------
// The report.
// ---------------------------------------------------------------------------------------------

export type Row = Shipped & Verdict;

export type Report = {
  checkedAt: string;
  rows: Row[];
  /** Providers not checked, and why. */
  notes: string[];
  /** Catalogues that could not be read with a key that was there: the check is blind there. */
  errors: string[];
  /**
   * Catalogues the provider would not serve the check's own key for that key's limits (out of
   * credit, a daily quota, a rate limit): the provider's, so listed and never failed (`refusedTheKey`).
   */
  refused: string[];
};

/** Whether the check fails: a failing row, or a catalogue it could not read for a reason of its own. */
export function isRed(report: Report): boolean {
  return report.rows.some(failing) || report.errors.length > 0;
}

/** Whether a row fails the check: see the header. */
export function failing(row: Row): boolean {
  if (
    row.status === "retired" ||
    row.status === "closed" ||
    row.status === "missing"
  )
    return !row.where.every((where) => where === LISTED);
  return row.status === "deprecated" && row.isDefault;
}

/** Whether a row is worth a line without failing: a date set on a model only the lock offers. */
export function warning(row: Row): boolean {
  return (
    row.status === "deprecated" &&
    !row.isDefault &&
    !row.where.every((w) => w === LISTED)
  );
}

/** The models the lock must refuse, by provider: retired or closed to new users. */
export function retiredModels(
  report: Pick<Report, "rows">,
): Partial<Record<LockProvider, Record<string, string>>> {
  const retired: Partial<Record<LockProvider, Record<string, string>>> = {};
  for (const row of report.rows) {
    if (row.status !== "retired" && row.status !== "closed") continue;
    // Worded so model-compat's RETIRED rule reads it as a retirement, which keeps it refused.
    const said = `${row.status === "closed" ? "This model is no longer available to new users" : "This model has been retired"}, by its provider's catalogue${row.date ? ` (${row.date})` : ""}: ${row.said}`;
    retired[row.provider] = {
      ...(retired[row.provider] ?? {}),
      [row.id]: said,
    };
  }
  return retired;
}

/** Where an ID is shipped, grouped by file: `model lock (13): agent-adk, agent-ag2, ...`. */
function whereCell(where: readonly string[]): string {
  const groups = new Map<string, string[]>();
  for (const place of where) {
    if (place === LISTED) continue;
    const split = place.indexOf(": ");
    const file = split > 0 ? place.slice(0, split) : place;
    const part = split > 0 ? place.slice(split + 2) : "";
    groups.set(file, [...(groups.get(file) ?? []), ...(part ? [part] : [])]);
  }
  const parts = [...groups].map(([file, inside]) =>
    inside.length
      ? `${file} (${inside.length}): ${inside.slice(0, 4).join(", ")}${inside.length > 4 ? ", ..." : ""}`
      : file,
  );
  return cell(parts.join("; ") || LISTED);
}

export function renderReport(report: Report): string {
  const failed = report.rows.filter(failing);
  const warned = report.rows.filter(warning);
  const table = (rows: readonly Row[]) => [
    "| Model | Provider | Shipped in | Status | Date | Provider's words |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| \`${row.id}\` | ${row.provider} | ${whereCell(row.where)} | ${row.status} | ${row.date ?? ""} | ${cell(row.said)} |`,
    ),
  ];
  const shipped = report.rows.filter(
    (row) => !row.where.every((w) => w === LISTED),
  );
  const lines = [
    "## Model lifecycle",
    "",
    failed.length || report.errors.length
      ? `**${failed.length} shipped model ID${failed.length === 1 ? " is" : "s are"} retired, closed to new users, missing, or a default with a shutdown date.** A person set to one gets the provider's refusal, or will. Take it out of the lock and the defaults (docs/releasing.md, "Model lifecycle").`
      : `Every one of the ${shipped.length} model IDs OpenBot ships is current with its provider.`,
    "",
  ];
  if (report.errors.length)
    lines.push(
      "### Could not read",
      "",
      ...report.errors.map((error) => `- ${cell(error)}`),
      "",
    );
  if (failed.length) lines.push(...table(failed), "");
  if (warned.length)
    lines.push(
      "### Shutdown announced (offered until the date; the lock refuses it then)",
      "",
      ...table(warned),
      "",
    );
  if (report.refused.length)
    lines.push(
      "### The provider refused the check's own key",
      "",
      "The provider's limit on this key, not OpenBot's: these models are unchecked until it serves the key again. Not a failure.",
      "",
      ...report.refused.map((line) => `- ${cell(line)}`),
      "",
    );
  if (report.notes.length)
    lines.push(
      "### Not checked",
      "",
      ...report.notes.map((note) => `- ${note}`),
      "",
    );
  lines.push(
    `<details><summary>Every shipped model ID (${shipped.length})</summary>`,
    "",
    ...table(shipped),
    "",
    "</details>",
  );
  return lines.join("\n");
}

/** One line for #staging-alerts. */
export function alertLine(report: Report): string {
  const failed = report.rows.filter(failing);
  const ids = failed.map(
    (row) => `${row.id} (${row.status}${row.date ? ` ${row.date}` : ""})`,
  );
  const shown =
    ids.slice(0, 8).join(", ") +
    (ids.length > 8 ? `, +${ids.length - 8} more` : "");
  return [
    failed.length
      ? `Model lifecycle: ${failed.length} shipped model ID${failed.length === 1 ? "" : "s"} retired or going: ${shown}.`
      : "",
    report.errors.length ? `Could not read: ${report.errors.join("; ")}.` : "",
    report.refused.length
      ? `Unchecked, the provider's limit on the check's key (not a failure): ${report.refused.join("; ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------------------------
// The run.
// ---------------------------------------------------------------------------------------------

const LISTED = "listed by the provider";

/**
 * Why a provider turned the check's own key away for its account's limits, or undefined when it
 * did not: out of credit or at its spending limit, its daily quota used up, or rate limited. Sorted
 * by OpenBot's one reader of a provider's answer (shared/model-retry.ts, tested on real answers).
 *
 * That is the provider's day for this key, not a fact about any model OpenBot ships, so it is
 * reported and never fails the check. On 2026-12-12 xAI's "used all available credits" 403 on the
 * CI key turned four unrelated pull requests red. A key the provider
 * won't take at all (401, 403 without a limit) is the check's own setup, and stays an error.
 */
export function refusedTheKey(
  status: number | undefined,
  text: string,
): string | undefined {
  if (status === undefined) return undefined;
  const sorted = sortProviderAnswer({ status, text });
  if (sorted.class === "needs_person") {
    if (sorted.reason === "spend" || sorted.reason === "billing")
      return "out of credit or at its spending limit";
    if (sorted.reason === "daily_quota") return "its daily quota is used up";
    return undefined;
  }
  if (sorted.class === "temporary" && sorted.kind === "throttled")
    return "rate limited";
  return undefined;
}

export type Got =
  | { ok: true; body: unknown }
  | { ok: false; error: string; refused?: string };

export async function getJson(
  url: string,
  headers: Record<string, string>,
  scrub: (text: string) => string,
  retry: RetryOptions = {},
): Promise<Got> {
  try {
    const response = await fetchWithRetry(url, { headers }, retry);
    const text = await response.text();
    if (!response.ok) {
      const refused = refusedTheKey(response.status, text);
      return {
        ok: false,
        error: scrub(`HTTP ${response.status}: ${text.slice(0, 300)}`),
        ...(refused ? { refused } : {}),
      };
    }
    return { ok: true, body: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: scrub(String(error)) };
  }
}

/**
 * A catalogue that could not be read: an error (the check is blind there, and fails), or, when the
 * provider refused the check's own key for its limits, a line under `refused`, which does not fail.
 */
export function blindTo(
  label: string,
  got: Extract<Got, { ok: false }>,
  report: Pick<Report, "errors" | "refused">,
): void {
  if (got.refused)
    report.refused.push(
      `${label}: the provider refused the check's own key (${got.refused}): ${got.error}`,
    );
  else report.errors.push(`${label}: ${got.error}`);
}

async function countTokens(key: string, id: string): Promise<CountTokens> {
  try {
    // A count changes nothing, so a POST that failed to connect is safe to send again.
    const response = await fetchWithRetry(
      `${SOURCES.google}/${encodeURIComponent(id)}:countTokens`,
      {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: "OK" }] }] }),
      },
    );
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    return { status: response.status, message: body.error?.message };
  } catch (error) {
    return { status: 0, message: String(error) };
  }
}

async function googleListing(
  key: string,
  scrub: (text: string) => string,
): Promise<
  | {
      ok: true;
      models: { name: string; supportedGenerationMethods?: string[] }[];
    }
  | Extract<Got, { ok: false }>
> {
  const models: { name: string; supportedGenerationMethods?: string[] }[] = [];
  let token = "";
  for (let page = 0; page < 20; page++) {
    const got = await getJson(
      `${SOURCES.google}?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`,
      { "x-goog-api-key": key },
      scrub,
    );
    if (!got.ok) return got;
    const body = got.body as { models?: typeof models; nextPageToken?: string };
    models.push(...(body.models ?? []));
    token = body.nextPageToken ?? "";
    if (!token) break;
  }
  return { ok: true, models };
}

async function pool<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await work(items[index] as T);
      }
    }),
  );
  return out;
}

/**
 * A provider's deprecations page, parsed. A page that can't be read, or that yields no rows, is an
 * error: the replacement and the dates would be missing, and a blind check must not pass.
 */
export async function readSchedule<T>(
  label: string,
  url: string,
  parse: (page: string) => T[],
  errors: string[],
): Promise<T[]> {
  try {
    const page = await fetchWithRetry(url);
    const text = await page.text();
    const rows = page.ok ? parse(text) : [];
    if (!rows.length)
      errors.push(
        `${label} (${url}): HTTP ${page.status}, no schedule rows found; its format may have changed`,
      );
    return rows;
  } catch (error) {
    errors.push(`${label} (${url}): ${String(error)}`);
    return [];
  }
}

export async function run(options: {
  envFile?: string;
  listed?: boolean;
  now?: number;
  locks?: readonly string[];
  defaults?: readonly DefaultModel[];
}): Promise<Report> {
  const now = options.now ?? Date.now();
  const keys = readKeys(options.envFile);
  const scrub = scrubber(keys);
  const shipped = shippedModels(ROOT, options.locks, options.defaults);
  const notes: string[] = uncheckedDefaults(options.defaults ?? []).map(
    ({ model, where }) =>
      `\`${model}\` (${where}): no provider catalogue checked here serves this name.`,
  );
  const errors: string[] = [];
  const refused: string[] = [];
  const rows: Row[] = [];
  const byProvider = (provider: LockProvider) =>
    shipped.filter((row) => row.provider === provider);
  const extra = (provider: LockProvider, ids: readonly string[]): Shipped[] =>
    options.listed
      ? ids
          .filter(
            (id) =>
              !shipped.some(
                (row) => row.provider === provider && row.id === id,
              ),
          )
          .map((id) => ({ provider, id, where: [LISTED], isDefault: false }))
      : [];
  const unknown = (list: readonly Shipped[], said: string) =>
    rows.push(
      ...list.map((row) => ({ ...row, status: "unknown" as const, said })),
    );

  // Anthropic and OpenAI: one list each, every field there.
  for (const provider of ["anthropic", "openai"] as const) {
    const key = keys.get(provider);
    const row = PROVIDERS.find((one) => one.id === provider);
    const label = row?.label ?? provider;
    if (!key) {
      notes.push(`${label}: no key (${row?.secret}).`);
      unknown(byProvider(provider), "no key");
      continue;
    }
    const got = await getJson(
      SOURCES[provider],
      provider === "anthropic"
        ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${key}` },
      scrub,
    );
    if (!got.ok) {
      blindTo(`${label} model list`, got, { errors, refused });
      unknown(byProvider(provider), got.error);
      continue;
    }
    const schedule = await readSchedule(
      `${label}'s deprecations page`,
      provider === "anthropic"
        ? SOURCES.anthropicDeprecations
        : SOURCES.openaiDeprecations,
      parseDeprecationTables,
      errors,
    );
    const listedIds = (
      (got.body as { data?: { id: string }[] }).data ?? []
    ).map((m) => m.id);
    for (const model of [
      ...byProvider(provider),
      ...extra(provider, listedIds),
    ])
      rows.push({
        ...model,
        ...(provider === "anthropic"
          ? classifyAnthropic(got.body, model.id, now, schedule)
          : classifyOpenAI(got.body, model.id, now, schedule)),
      });
  }

  // Google: the list, the published schedule, and countTokens per model.
  const googleKey = keys.get("google");
  if (!googleKey) {
    notes.push("Google: no key (GEMINI_API_KEY).");
    unknown(byProvider("google"), "no key");
  } else {
    const listing = await googleListing(googleKey, scrub);
    const schedule = await readSchedule(
      "Google's deprecations page",
      SOURCES.googleDeprecations,
      parseGoogleDeprecations,
      errors,
    );
    if (!listing.ok) {
      blindTo("Google model list", listing, { errors, refused });
      unknown(byProvider("google"), listing.error);
    } else {
      const chat = listing.models
        .filter((model) =>
          (model.supportedGenerationMethods ?? []).includes("generateContent"),
        )
        .map((model) => model.name.replace(/^models\//, ""));
      const models = [...byProvider("google"), ...extra("google", chat)];
      const counted = await pool(models, 4, (model) =>
        countTokens(googleKey, model.id),
      );
      models.forEach((model, index) => {
        const tokens = counted[index];
        if (tokens && tokens.status !== 200 && tokens.status !== 404)
          notes.push(
            `Google countTokens for \`${model.id}\`: HTTP ${tokens.status} ${cell(scrub(tokens.message ?? ""))}`,
          );
        rows.push({
          ...model,
          ...classifyGoogle(
            { listed: listing.models, schedule, countTokens: tokens },
            model.id,
            now,
          ),
        });
      });
    }
  }

  // xAI: a list, when there is a key.
  const xaiKey = keys.get("xai");
  if (!xaiKey) {
    if (byProvider("xai").length)
      notes.push(
        `xAI: no key (XAI_API_KEY), so ${byProvider("xai")
          .map((row) => `\`${row.id}\``)
          .join(
            ", ",
          )} ${byProvider("xai").length === 1 ? "is" : "are"} not checked.`,
      );
    unknown(byProvider("xai"), "no key");
  } else {
    const got = await getJson(
      SOURCES.xai,
      { authorization: `Bearer ${xaiKey}` },
      scrub,
    );
    if (!got.ok) {
      blindTo("xAI model list", got, { errors, refused });
      unknown(byProvider("xai"), got.error);
    } else
      for (const model of byProvider("xai"))
        rows.push({ ...model, ...classifyXai(got.body, model.id) });
  }

  if (byProvider("chatgpt").length) {
    notes.push(
      "ChatGPT plan: the Codex backend's models, held to the Codex client version by the model check (scripts/model-compat.ts).",
    );
    unknown(byProvider("chatgpt"), "not checked here");
  }
  notes.push(
    "Gateways and proxies (OpenRouter, TrustedRouter, LiteLLM, Privatemode AI, Amazon Bedrock) serve their own names, not a provider's catalogue.",
  );

  return {
    checkedAt: new Date(now).toISOString().slice(0, 10),
    rows,
    notes,
    errors,
    refused,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  let envFile: string | undefined;
  let out: string | undefined;
  let summary: string | undefined;
  let alert: string | undefined;
  let listed = false;
  let exitZero = false;
  const locks: string[] = [];
  const defaults: DefaultModel[] = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--env-file") envFile = argv[++i];
    else if (flag === "--lock") locks.push(argv[++i]);
    else if (flag === "--defaults") defaults.push(...readDefaults(argv[++i]));
    else if (flag === "--out") out = argv[++i];
    else if (flag === "--summary") summary = argv[++i];
    else if (flag === "--alert") alert = argv[++i];
    else if (flag === "--listed") listed = true;
    else if (flag === "--exit-zero") exitZero = true;
    else throw new Error(`Unknown option ${flag}`);
  }
  const report = await run({ envFile, listed, locks, defaults });
  const markdown = renderReport(report);
  // `retired` is what `bun scripts/model-compat.ts lock --lifecycle <out>` refuses.
  if (out)
    writeFileSync(
      out,
      `${JSON.stringify({ ...report, retired: retiredModels(report) }, null, 2)}\n`,
    );
  if (summary) writeFileSync(summary, `${markdown}\n`);
  else console.log(markdown);
  const red = isRed(report);
  if (alert) writeFileSync(alert, red ? `${alertLine(report)}\n` : "");
  process.exit(red && !exitZero ? 1 : 0);
}
