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
 *   - A ChatGPT or Claude plan, and each gateway a connection can name: that route's own published
 *     list (scripts/model-routes.ts). A model can leave one route and stay on another: OpenAI took
 *     gpt-5.6-terra off ChatGPT plans in December 2026 and kept it on its API, and this check, which
 *     then read only the API's lists, said nothing.
 *
 * WHAT A PLAN IS HANDED. A default written for OpenAI's API (the provider's, a tenant package's
 * `default_model`) is also what a ChatGPT plan is given when nobody picked a model. So a model that
 * left the plan names those places too. It fails the check while the lock still offers the model on
 * a plan. Once the lock refuses it, a plan moves to a model of its own, and the places are listed
 * without failing: the default is still right for a key.
 *
 * WHAT FAILS (exit 1): a shipped ID that is retired, closed to new users, or missing from its
 * provider's catalogue, anywhere; a default that has any deprecation or shutdown date; a provider
 * with a key whose catalogue could not be read (a blind check must not pass). A model the lock
 * verifies with a future date is listed as a warning: people may pick it until the date, and the
 * lock refresh refuses it (scripts/model-compat.ts `lock --lifecycle`) the day it is retired.
 * A deprecations page that can't be read, or yields no rows or far fewer than it should
 * (MIN_SCHEDULE_ROWS), fails too, as a catalogue does, naming the provider and the address. Each
 * page is read by structure (parseSchedule: any table whose header cells name a model, a shutdown
 * date and a replacement, as Markdown, HTML or Markdoc), so a renamed heading, a new column or
 * a table in a new section still parses.
 *
 * THE REPLACEMENT. Where the provider names one (Anthropic's, OpenAI's and Google's deprecations
 * pages), the verdict's words end `replacement: \`<id>\``, so the lock's refused reason carries it
 * and `replacementOf` (shared/model-lock.ts) reads it back for anything that moves a person on.
 *
 * NO KEY IN CI. The keyed answers above (the four model lists and Google's countTokens) are read
 * from a recording, scripts/fixtures/model-lifecycle/catalogues.json, which a person refreshes on
 * their own machine with `record`; it refuses to run in CI. The deprecations pages need no key and
 * are read live on every run, so a shutdown a provider announces still turns the daily run red the
 * same day. A recording is only as fresh as its date, which the report names.
 *
 *   bun scripts/model-lifecycle.ts [--catalogues file.json] [--out lifecycle.json]
 *     [--summary file.md] [--listed] [--exit-zero] [--lock another-model-lock.json ...]
 *     [--defaults defaults.json ...]
 *   bun scripts/model-lifecycle.ts record --env-file .env [--catalogues file.json]   (never in CI)
 *   bun scripts/model-lifecycle.ts --live --env-file .env ...   (the catalogues today; never in CI)
 *
 * With no recording and no key, every shipped ID (the lock's, the defaults', and each `--defaults`
 * file's) is still checked against the three deprecations pages, so a shutdown date is flagged.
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

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { ENDPOINT_PRESETS } from "../shared/ai-providers";
import {
  type LockProvider,
  type ModelLock,
  replacementOf,
} from "../shared/model-lock";
import { fetchWithRetry } from "./fetch-retry";
import {
  cell,
  modelVendor,
  PROVIDERS,
  type ProviderId,
  readKeys,
  scrubber,
} from "./model-compat";
import { inCi } from "./model-replay";
import {
  LISTED_ROUTES,
  type ListedRoute,
  ROUTE_SOURCES,
  type Route,
  type RouteAddresses,
  readRoutes,
  routeLabel,
} from "./model-routes";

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
  provider: Route;
  id: string;
  /** Where it is shipped: a file and the place in it. */
  where: string[];
  /** A default a Bot or a connection runs when nobody picked a model. */
  isDefault: boolean;
  /** For a ChatGPT plan: the defaults written for OpenAI's API that a plan is handed as well. */
  handed?: string[];
};

/**
 * Defaults written into source files other than the provider spec, found by pattern. A test holds
 * each file to at least one match, so moving a default out of one fails the test, not the watch.
 */
export const SOURCE_DEFAULTS: readonly {
  file: string;
  pattern: RegExp;
  /** The gateway that serves the names, when it isn't the provider itself. */
  route?: ListedRoute;
}[] = [
  // The model OpenBot Desktop gives Intelligence's learning for each key.
  {
    file: "desktop/src-tauri/src/learning_model.rs",
    pattern: /pub const \w*MODEL: &str = "([a-z]+\/[^"]+)"/g,
  },
  // The model a Cloudflare sign-in names, in the web app and in OpenBot Desktop.
  {
    file: "app/src/lib/ai-connection/providers.ts",
    pattern: /SIGN_IN_MODELS[^{]*\{([^}]*)\}/g,
    route: "cloudflare",
  },
  {
    file: "desktop/src/ProviderPicker.tsx",
    pattern: /signInModels[^{]*\{([^}]*)\}/g,
    route: "cloudflare",
  },
];

/** The example Bots' own defaults: `process.env.BOT_MODEL ?? "gpt-5.5"`, `os.environ.get("BOT_MODEL", "gpt-5.5")`. */
const EXAMPLE_DEFAULT = /BOT_MODEL["']?\)?\s*(?:\?\?|,)\s*["']([^"']+)["']/g;

/** The engine a Claude plan runs every Bot through (docs/releasing.md, "Model lock"). */
const CLAUDE_PLAN_ENGINE = "agent-claude-sdk";

const PROVIDER_OF_VENDOR: Partial<Record<string, ProviderId>> = {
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
  const handed = new Map<string, string[]>();
  const add = (
    provider: Route,
    id: string,
    where: string,
    isDefault: boolean,
    plan = false,
  ) => {
    if (!id) return;
    if (plan && provider === "openai")
      handed.set(id, [...(handed.get(id) ?? []), where]);
    const key = `${provider}/${id}`;
    const row = found.get(key) ?? { provider, id, where: [], isDefault };
    if (!row.where.includes(where)) row.where.push(where);
    row.isDefault ||= isDefault;
    found.set(key, row);
  };

  // The engines that run a ChatGPT plan: the ones a lock checks on it.
  const planEngines = new Set<string>();
  for (const path of [join(root, "shared/model-lock.json"), ...locks]) {
    const lock = JSON.parse(readFileSync(path, "utf8")) as ModelLock;
    for (const [engine, entry] of Object.entries(lock.engines)) {
      if (entry.providers.chatgpt) planEngines.add(engine);
      for (const [provider, pair] of Object.entries(entry.providers))
        for (const id of pair?.verified ?? []) {
          add(provider as LockProvider, id, `model lock: ${engine}`, false);
          if (engine === CLAUDE_PLAN_ENGINE && provider === "anthropic")
            add("claude-plan", id, `model lock: ${engine}`, false);
        }
    }
  }

  const spec = JSON.parse(
    readFileSync(join(root, "shared/model-providers.json"), "utf8"),
  ) as {
    providers: Record<string, { default_model?: string }>;
    bots: Record<string, { provider: string; model: string }>;
  };
  for (const [provider, row] of Object.entries(spec.providers)) {
    const where = `shared/model-providers.json: providers.${provider}`;
    add(provider as LockProvider, row.default_model ?? "", where, true, true);
    if (provider === "anthropic")
      add("claude-plan", row.default_model ?? "", where, true);
  }
  for (const [bot, row] of Object.entries(spec.bots))
    add(
      row.provider as LockProvider,
      row.model,
      `shared/model-providers.json: bots.${bot}`,
      true,
      planEngines.has(bot),
    );

  // A named address row: a provider's own address, or a gateway's, whose names are its own.
  for (const [name, preset] of Object.entries(ENDPOINT_PRESETS)) {
    const route =
      PROVIDERS.find((row) => row.baseUrl === preset.baseUrl)?.id ??
      LISTED_ROUTES.find((one) => one === name);
    if (route && preset.model)
      add(route, preset.model, `shared/ai-providers.ts: ${name}`, true);
  }

  for (const { file, pattern, route } of SOURCE_DEFAULTS)
    for (const model of defaultsIn(
      readFileSync(join(root, file), "utf8"),
      pattern,
    )) {
      const known = providerOfModel(model);
      if (!known) continue;
      add(known.provider, known.id, file, true);
      if (route) add(route, model, file, true);
    }

  for (const { model, where } of defaults) {
    const known = providerOfModel(model);
    if (known) add(known.provider, known.id, where, true, true);
  }

  const examples = join(root, "examples");
  for (const example of readdirSync(examples, { withFileTypes: true })) {
    if (!example.isDirectory()) continue;
    // A tenant package: the model its deployment's Bots start on.
    const tenant = join(examples, example.name, "model.yaml");
    if (existsSync(tenant)) {
      const { model } = (parseYaml(readFileSync(tenant, "utf8")) ?? {}) as {
        model?: { provider?: string; default_model?: string };
      };
      const provider = PROVIDER_OF_VENDOR[model?.provider ?? ""];
      if (provider)
        add(
          provider,
          model?.default_model ?? "",
          `examples/${example.name}/model.yaml`,
          true,
          true,
        );
    }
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

  // What a ChatGPT plan is handed. A model no lock offers there has no place of its own (`where`).
  for (const [id, places] of planEngines.size ? handed : []) {
    const key = `chatgpt/${id}`;
    const row = found.get(key);
    found.set(key, {
      provider: "chatgpt",
      id,
      where: row?.where ?? [],
      isDefault: !!row,
      handed: places,
    });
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

export function past(day: string | undefined, now: number): boolean {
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

/** One table of a page: the heading it sits under, its header cells and its body rows. */
export type PageTable = { heading: string; header: string[]; rows: string[][] };

/**
 * Markdoc's list table (`{% table %}`: a `* cell` per cell, `---` between rows, the first row the
 * header), which Google served until 2026-12, as the HTML table it stands for. Other Markdoc tags
 * (`{% callout %}`, a heading's `{% id="..." %}`) carry no schedule and are dropped.
 */
function markdocTablesToHtml(page: string): string {
  return page
    .replace(/\{%\s*table\s*%\}([\s\S]*?)\{%\s*\/table\s*%\}/g, (_, body) => {
      const rows = String(body)
        .split(/^\s*---\s*$/m)
        .map((row) =>
          row
            .split(/^\s*\*\s?/m)
            .slice(1)
            .map((cell) => cell.replace(/\s+/g, " ").trim()),
        )
        .filter((cells) => cells.length);
      const tr = (cells: string[]) =>
        `<tr>${cells.map((cell) => `<td>\n\n${cell}\n\n</td>`).join("")}</tr>`;
      return `\n<table>\n${rows.map(tr).join("\n")}\n</table>\n`;
    })
    .replace(/\{%[^%]*%\}/g, "");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code =
      name[1] === "x" || name[1] === "X"
        ? Number.parseInt(name.slice(2), 16)
        : Number.parseInt(name.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });
}

/**
 * Every table on a page, whatever form the provider serves it in: GitHub-flavoured Markdown pipe
 * tables, HTML tables written into the Markdown, or Markdoc list tables. The page is rendered to
 * HTML by Bun's own Markdown parser (Bun.markdown, CommonMark and GFM tables) and walked with Bun's
 * HTMLRewriter (Cloudflare's lol-html), so nothing here depends on line layout. The first row of a
 * table is its header, `th` or `td`; a cell's code spans keep their backticks, which is how a page
 * marks a model ID.
 */
export function pageTables(page: string): PageTable[] {
  const html = Bun.markdown.html(markdocTablesToHtml(page));
  const tables: PageTable[] = [];
  let heading = "";
  let headingText: string | undefined;
  let table: { heading: string; rows: string[][] } | undefined;
  let row: string[] | undefined;
  let cell: string | undefined;
  const append = (text: string) => {
    if (cell !== undefined) cell += text;
    else if (headingText !== undefined) headingText += text;
  };
  const tidy = (text: string) =>
    decodeEntities(text).replace(/\s+/g, " ").trim();
  new HTMLRewriter()
    .on("h1, h2, h3, h4, h5, h6", {
      element(element) {
        if (table) return;
        headingText = "";
        element.onEndTag(() => {
          heading = tidy(headingText ?? "");
          headingText = undefined;
        });
      },
    })
    .on("table", {
      element(element) {
        const open = { heading, rows: [] as string[][] };
        table = open;
        element.onEndTag(() => {
          const [header = [], ...rows] = open.rows;
          if (header.length)
            tables.push({ heading: open.heading, header, rows });
          table = undefined;
        });
      },
    })
    .on("tr", {
      element(element) {
        const open: string[] = [];
        row = open;
        element.onEndTag(() => {
          if (open.length) table?.rows.push(open);
          row = undefined;
        });
      },
    })
    .on("th, td", {
      element(element) {
        cell = "";
        element.onEndTag(() => {
          row?.push(tidy(cell ?? ""));
          cell = undefined;
        });
      },
    })
    .on("code", {
      element(element) {
        append("`");
        element.onEndTag(() => append("`"));
      },
    })
    .on("br, p, li", {
      element() {
        append(" ");
      },
    })
    .onDocument({
      text(chunk) {
        append(chunk.text);
      },
    })
    .transform(html);
  return tables;
}

/**
 * A header cell naming the model column: "Model", "Affected model", "Deprecated model", and
 * Google's managed "Agent" table, which it schedules the same way.
 */
const MODEL_HEADER = /\b(models?|agents?)\b/i;
/** The shutdown column: "Shutdown date", "Retirement date", "Sunset", "End of life". */
const SHUTDOWN_HEADER =
  /shut\s*-?\s*down|retire|sunset|end[\s-]of[\s-]life|discontinu|removal/i;
/** The replacement column: "Recommended replacement", "Listed replacement", "Migrate to". */
const REPLACEMENT_HEADER =
  /replace|instead|alternative|successor|migrat|upgrade to/i;
/** A model ID as the pages write it, in a code span. Endpoints (`/v1/edits`) are not models. */
const MODEL_ID = /`([a-z0-9][a-z0-9.:-]*)`/gi;

/** A table's model, shutdown and replacement columns, found by their header cells; undefined if it has none. */
function scheduleColumns(
  header: readonly string[],
): { model: number; date: number; replacement: number } | undefined {
  const replacement = header.findIndex((name) => REPLACEMENT_HEADER.test(name));
  const date = header.findIndex(
    (name, at) => at !== replacement && SHUTDOWN_HEADER.test(name),
  );
  const model = header.findIndex(
    (name, at) => at !== replacement && at !== date && MODEL_HEADER.test(name),
  );
  return model < 0 || date < 0 || replacement < 0
    ? undefined
    : { model, date, replacement };
}

/** One model row of a deprecations page, with the heading its table sits under. */
export type ScheduledRow = Scheduled & { section: string };

/**
 * The schedule on a provider's deprecations page, read by structure: every table whose header
 * cells name a model column, a shutdown or retirement date column and a replacement column, in
 * any order and among any other columns, under any heading. One row per model ID in a code span
 * in the model cell. The first row naming an ID wins (the pages list newest first). Fine-tuning
 * rows are not models. A table with no replacement column (Anthropic's model status table, whose
 * dates are "Not sooner than") is not a schedule.
 */
export function parseSchedule(page: string): ScheduledRow[] {
  const rows: ScheduledRow[] = [];
  const seen = new Set<string>();
  for (const table of pageTables(page)) {
    const columns = scheduleColumns(table.header);
    if (!columns) continue;
    for (const cells of table.rows) {
      const modelCell = cells[columns.model] ?? "";
      if (/^fine-tuning/i.test(modelCell)) continue;
      const shutdownSaid = (cells[columns.date] ?? "")
        .replace(/\*\*/g, "")
        .trim();
      const shutdown = dayOf(shutdownSaid);
      for (const [, id] of modelCell.matchAll(MODEL_ID)) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        rows.push({
          id,
          shutdownSaid,
          ...(shutdown ? { shutdown } : {}),
          replacement: (cells[columns.replacement] ?? "").trim(),
          section: table.heading,
        });
      }
    }
  }
  return rows;
}

/** OpenAI's and Anthropic's deprecations pages (parseSchedule). */
export function parseDeprecationTables(page: string): Scheduled[] {
  return parseSchedule(page).map(({ section: _, ...row }) => row);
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

/**
 * A model checked against its provider's deprecations page alone, for a provider whose catalogue
 * there is none of (no recording, no key): a shutdown date the page gives is still flagged. A bare
 * alias reads the newest dated snapshot's row, as Anthropic's catalogue does.
 */
export function classifyBySchedule(
  id: string,
  now: number,
  schedule: readonly Scheduled[],
): Verdict {
  return withSchedule(
    { status: "unknown", said: "no catalogue; the deprecations page only" },
    schedule,
    id,
    now,
    true,
  );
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
export function dayOf(text: string): string | undefined {
  const match = /([A-Za-z]+)\.?\s+(\d{1,2}),\s*(\d{4})/.exec(text);
  const name = (match?.[1] ?? "").toLowerCase();
  const month =
    name.length >= 3 ? MONTHS.findIndex((full) => full.startsWith(name)) : -1;
  if (!match || month < 0) return undefined;
  return `${match[3]}-${String(month + 1).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
}

/**
 * Google's deprecations page (parseSchedule): a table per model family, under headings; the
 * models already shut down sit under a "Deprecated models" heading. Google served the tables as
 * Markdoc list tables until 2026-12, and as HTML tables since.
 */
export function parseGoogleDeprecations(page: string): GoogleSchedule[] {
  return parseSchedule(page).map(({ section, ...row }) => ({
    ...row,
    inDeprecatedSection: /deprecated|shut\s*-?\s*down|retired/i.test(section),
  }));
}

/** What countTokens answered for one model: its status and error message. */
export type CountTokens = { status: number; message?: string };

export type GoogleEvidence = {
  /** v1beta/models' `models`; absent when there is no catalogue, so only the page is read. */
  listed?: readonly { name: string }[];
  schedule: readonly GoogleSchedule[];
  countTokens?: CountTokens;
};

export function classifyGoogle(
  evidence: GoogleEvidence,
  id: string,
  now: number,
): Verdict {
  let verdict: Verdict = evidence.listed
    ? { status: "active", said: "listed; no shutdown announced" }
    : { status: "unknown", said: "no catalogue; the deprecations page only" };
  const listed = (evidence.listed ?? []).some(
    (model) => model.name.replace(/^models\//, "") === id,
  );
  if (evidence.listed && !listed)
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
};

/** Whether a row fails the check: see the header. */
export function failing(row: Row): boolean {
  // No lock offers it on the plan, so a plan never runs it: `handedOnly` lists the ones that left.
  if (row.provider === "chatgpt" && !row.where.length) return false;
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
    !handedOnly(row) &&
    !row.where.every((w) => w === LISTED)
  );
}

/** The providers a model lock names; a gateway is never locked. */
const isLocked = (route: Route): route is LockProvider =>
  route === "chatgpt" || route in PROVIDER_OF_VENDOR;

/** A model that left a ChatGPT plan, that no lock offers there, and that a default still hands one. */
export function handedOnly(row: Row): boolean {
  return (
    !row.where.length &&
    !!row.handed?.length &&
    (row.status === "retired" || row.status === "deprecated")
  );
}

/** The models the lock must refuse, by provider: retired or closed to new users. */
export function retiredModels(
  report: Pick<Report, "rows">,
): Partial<Record<LockProvider, Record<string, string>>> {
  const retired: Partial<Record<LockProvider, Record<string, string>>> = {};
  for (const row of report.rows) {
    if (row.status !== "retired" && row.status !== "closed") continue;
    if (row.provider === "chatgpt") {
      // It left the plan, not the API: worded so nothing reads it as the ID's retirement.
      const next = replacementOf(row.said);
      retired.chatgpt = {
        ...retired.chatgpt,
        [row.id]: `This model left ChatGPT plans${row.date ? ` on ${row.date}` : ""}, by OpenAI's published word${next ? `; replacement: \`${next}\`` : ""}`,
      };
      continue;
    }
    if (!isLocked(row.provider)) continue;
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
function places(row: Shipped): string {
  const groups = new Map<string, string[]>();
  for (const place of [...row.where, ...(row.handed ?? [])]) {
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
  return parts.join("; ") || LISTED;
}

export function renderReport(report: Report): string {
  const failed = report.rows.filter(failing);
  const warned = report.rows.filter(warning);
  const table = (rows: readonly Row[]) => [
    "| Model | Provider | Shipped in | Status | Date | Provider's words |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| \`${row.id}\` | ${routeLabel(row.provider)} | ${cell(places(row))} | ${row.status} | ${row.date ?? ""} | ${cell(row.said)} |`,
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
      "### Announced (still offered; the lock refuses a model on the day it is retired)",
      "",
      ...table(warned),
      "",
    );
  const handed = report.rows.filter(handedOnly);
  if (handed.length)
    lines.push(
      "### Defaults a ChatGPT plan is handed and can't run",
      "",
      "Each is right for an API key. On a plan the lock refuses it, so a model of the plan's own answers instead.",
      "",
      ...table(handed),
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
  const ids = failed.map((row) => {
    const when = `${row.status}${row.date ? ` ${row.date}` : ""}`;
    // A provider's API is what a bare ID means; any other route is named, with what still names the
    // model there.
    if (isProvider(row.provider)) return `${row.id} (${when})`;
    const next = replacementOf(row.said);
    return `${row.id} on ${routeLabel(row.provider)} (${when}${next ? `, use ${next}` : ""}; named in ${places(row)})`;
  });
  const shown =
    ids.slice(0, 8).join(", ") +
    (ids.length > 8 ? `, +${ids.length - 8} more` : "");
  return [
    failed.length
      ? `Model lifecycle: ${failed.length} shipped model ID${failed.length === 1 ? "" : "s"} retired or going: ${shown}.`
      : "",
    report.errors.length ? `Could not read: ${report.errors.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------------------------
// The run.
// ---------------------------------------------------------------------------------------------

const LISTED = "listed by the provider";

async function getJson(
  url: string,
  headers: Record<string, string>,
  scrub: (text: string) => string,
): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> {
  try {
    const response = await fetchWithRetry(url, { headers });
    const text = await response.text();
    if (!response.ok)
      return {
        ok: false,
        error: scrub(`HTTP ${response.status}: ${text.slice(0, 300)}`),
      };
    return { ok: true, body: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: scrub(String(error)) };
  }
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
  | { ok: false; error: string }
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
 * The fewest schedule rows each provider's deprecations page can sensibly yield: about half of
 * what it gave on 2026-12-16 (Anthropic 21, OpenAI 173, Google 100). Providers add rows and seldom
 * remove them, so far fewer means the parse lost a table, not that the provider dropped models.
 */
export const MIN_SCHEDULE_ROWS = {
  anthropic: 10,
  openai: 80,
  google: 50,
} as const;

/**
 * A provider's deprecations page, parsed. A page that can't be read, that yields no rows, or that
 * yields far fewer than it should (`minRows`), is an error naming the provider and the address:
 * the replacements and the dates would be missing, and a blind check must not pass.
 */
export async function readSchedule<T>(
  label: string,
  url: string,
  parse: (page: string) => T[],
  errors: string[],
  minRows = 1,
): Promise<T[]> {
  try {
    const page = await fetchWithRetry(url);
    const text = await page.text();
    if (!page.ok) {
      errors.push(`${label} (${url}): HTTP ${page.status}`);
      return [];
    }
    const rows = parse(text);
    if (!rows.length)
      errors.push(
        `${label} (${url}): HTTP ${page.status}, no schedule rows found; its format may have changed`,
      );
    else if (rows.length < minRows)
      errors.push(
        `${label} (${url}): only ${rows.length} schedule rows found, fewer than the ${minRows} expected; its format may have changed`,
      );
    return rows;
  } catch (error) {
    errors.push(`${label} (${url}): ${String(error)}`);
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// Where the catalogues come from: recorded (CI) or asked with keys (a person recording them).
// ---------------------------------------------------------------------------------------------

/**
 * The providers' catalogues as one recording read them: what each keyed endpoint answered. CI reads
 * this file and never a provider's API, so no check reads a provider key (David, 2026-12-11: no
 * test calls a real model provider). `bun scripts/model-lifecycle.ts record` rewrites it, on a
 * person's machine, with their keys.
 */
export type Catalogues = {
  /** The day it was recorded, `YYYY-MM-DD`. */
  recordedAt: string;
  anthropic?: unknown;
  openai?: unknown;
  google?: { name: string; supportedGenerationMethods?: string[] }[];
  /** Google's countTokens answer per model ID. */
  countTokens?: Record<string, CountTokens>;
  xai?: unknown;
};

export const CATALOGUES = join(
  ROOT,
  "scripts/fixtures/model-lifecycle/catalogues.json",
);

type Got = { ok: true; body: unknown } | { ok: false; error: string };

/** One provider catalogue reader. `undefined` is "nothing to read": no key, or not recorded. */
export type CatalogueSource = {
  /** Why a provider has nothing, for the report's notes. */
  missing: (provider: "anthropic" | "openai" | "google" | "xai") => string;
  list: (provider: "anthropic" | "openai" | "xai") => Promise<Got | undefined>;
  google: () => Promise<
    | {
        ok: true;
        models: { name: string; supportedGenerationMethods?: string[] }[];
      }
    | { ok: false; error: string }
    | undefined
  >;
  countTokens: (id: string) => Promise<CountTokens | undefined>;
};

/** The catalogues a recording holds. */
export function recordedSource(catalogues: Catalogues): CatalogueSource {
  return {
    missing: (provider) =>
      `${provider}: not in the recorded catalogues (${catalogues.recordedAt}); record them with a key (docs/releasing.md, "Model lifecycle").`,
    list: async (provider) =>
      catalogues[provider] === undefined
        ? undefined
        : { ok: true, body: catalogues[provider] },
    google: async () =>
      catalogues.google === undefined
        ? undefined
        : { ok: true, models: catalogues.google },
    countTokens: async (id) => catalogues.countTokens?.[id],
  };
}

/** The providers' own APIs, with keys: only for `record`, which refuses to run in CI. */
function keyedSource(
  keys: Map<ProviderId, string>,
  scrub: (text: string) => string,
): CatalogueSource {
  const secretOf = (id: string) =>
    PROVIDERS.find((row) => row.id === id)?.secret ?? id;
  return {
    missing: (provider) => `${provider}: no key (${secretOf(provider)}).`,
    list: async (provider) => {
      const key = keys.get(provider);
      if (!key) return undefined;
      return getJson(
        SOURCES[provider],
        provider === "anthropic"
          ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
          : { authorization: `Bearer ${key}` },
        scrub,
      );
    },
    google: async () => {
      const key = keys.get("google");
      return key ? googleListing(key, scrub) : undefined;
    },
    countTokens: async (id) => {
      const key = keys.get("google");
      return key ? countTokens(key, id) : undefined;
    },
  };
}

const isProvider = (route: Route) => PROVIDERS.some((one) => one.id === route);

/** Whether xAI's recorded list knows a name as another model's alias. */
function xaiAlias(got: Got | undefined, id: string): boolean {
  if (!got?.ok) return false;
  const models = (got.body as { models?: XaiModel[] })?.models ?? [];
  return models.some((model) => (model.aliases ?? []).includes(id));
}

export async function run(options: {
  source: CatalogueSource;
  listed?: boolean;
  now?: number;
  locks?: readonly string[];
  defaults?: readonly DefaultModel[];
  /** Every countTokens answer the run read, by model ID, for `record`. */
  counted?: Record<string, CountTokens>;
  /** The deprecations pages' addresses; the providers' own unless a test serves copies. */
  pages?: {
    anthropic: string;
    openai: string;
    google: string;
  };
  /** The other routes' addresses: their own unless `pages` or this says otherwise. */
  routes?: Partial<RouteAddresses>;
}): Promise<Report> {
  const now = options.now ?? Date.now();
  const pages = options.pages ?? {
    anthropic: SOURCES.anthropicDeprecations,
    openai: SOURCES.openaiDeprecations,
    google: SOURCES.googleDeprecations,
  };
  const routes = options.routes ?? (options.pages ? {} : ROUTE_SOURCES);
  const source = options.source;
  const shipped = shippedModels(ROOT, options.locks, options.defaults);
  const notes: string[] = uncheckedDefaults(options.defaults ?? []).map(
    ({ model, where }) =>
      `\`${model}\` (${where}): no provider catalogue checked here serves this name.`,
  );
  const errors: string[] = [];
  const rows: Row[] = [];
  const byProvider = (provider: Route) =>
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
    const label =
      PROVIDERS.find((one) => one.id === provider)?.label ?? provider;
    // The published schedule needs no key, so it is read on every run, catalogue or not: a
    // shutdown the provider announces is flagged for every shipped ID even with nothing recorded.
    const schedule = await readSchedule(
      `${label}'s deprecations page`,
      pages[provider],
      parseDeprecationTables,
      errors,
      MIN_SCHEDULE_ROWS[provider],
    );
    const got = await source.list(provider);
    if (!got?.ok) {
      if (got) errors.push(`${label} model list: ${got.error}`);
      else
        notes.push(
          `${source.missing(provider)} Checked against ${label}'s deprecations page only.`,
        );
      for (const model of byProvider(provider))
        rows.push({ ...model, ...classifyBySchedule(model.id, now, schedule) });
      continue;
    }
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
  const googleSchedule = await readSchedule(
    "Google's deprecations page",
    pages.google,
    parseGoogleDeprecations,
    errors,
    MIN_SCHEDULE_ROWS.google,
  );
  const listing = await source.google();
  if (!listing?.ok) {
    if (listing) errors.push(`Google model list: ${listing.error}`);
    else
      notes.push(
        `${source.missing("google")} Checked against Google's deprecations page only.`,
      );
    for (const model of byProvider("google"))
      rows.push({
        ...model,
        ...classifyGoogle({ schedule: googleSchedule }, model.id, now),
      });
  } else {
    const chat = listing.models
      .filter((model) =>
        (model.supportedGenerationMethods ?? []).includes("generateContent"),
      )
      .map((model) => model.name.replace(/^models\//, ""));
    const models = [...byProvider("google"), ...extra("google", chat)];
    const counted = await pool(models, 4, (model) =>
      source.countTokens(model.id),
    );
    models.forEach((model, index) => {
      const tokens = counted[index];
      if (tokens && options.counted) options.counted[model.id] = tokens;
      if (tokens && tokens.status !== 200 && tokens.status !== 404)
        notes.push(
          `Google countTokens for \`${model.id}\`: HTTP ${tokens.status} ${cell(tokens.message ?? "")}`,
        );
      rows.push({
        ...model,
        ...classifyGoogle(
          {
            listed: listing.models,
            schedule: googleSchedule,
            countTokens: tokens,
          },
          model.id,
          now,
        ),
      });
    });
  }

  // xAI: a list, when there is one.
  const xai = await source.list("xai");
  if (!xai) {
    if (byProvider("xai").length)
      notes.push(
        `${source.missing("xai")} So ${byProvider("xai")
          .map((row) => `\`${row.id}\``)
          .join(
            ", ",
          )} ${byProvider("xai").length === 1 ? "is" : "are"} not checked.`,
      );
    unknown(byProvider("xai"), "no catalogue");
  } else if (!xai.ok) {
    errors.push(`xAI model list: ${xai.error}`);
    unknown(byProvider("xai"), xai.error);
  } else
    for (const model of byProvider("xai"))
      rows.push({ ...model, ...classifyXai(xai.body, model.id) });

  // The plans and the gateways, each by its own published list, and xAI's page over its recording.
  const onRoutes = shipped.filter(
    (row) => row.provider === "xai" || !isProvider(row.provider),
  );
  const said = await readRoutes(onRoutes, routes, now, errors);
  for (const model of onRoutes) {
    const verdict = said(model);
    if (model.provider === "xai") {
      const row = rows.find(
        (one) => one.provider === "xai" && one.id === model.id,
      );
      // The page lists no aliases, so it only settles a name the recording doesn't know as one.
      if (row && verdict.status !== "unknown" && !xaiAlias(xai, model.id))
        Object.assign(row, worse(row, verdict));
    } else rows.push({ ...model, ...verdict });
  }
  notes.push(
    "Claude plan: Anthropic publishes no list of the models a plan can run. Its Claude Code page is read for the ones it says left the plans' model list; one it doesn't mention is only known to be on the API.",
    "ChatGPT plan: OpenAI publishes removals in words, for most users. What one plan, workspace or region still has is in no public list.",
    "TrustedRouter, Cloudflare, Privatemode AI and xAI publish what they serve and no end dates: a model there is seen the day it goes, not before.",
    "LiteLLM and any OpenAI-compatible address serve the names their owner set up. No list is published.",
  );

  return {
    checkedAt: new Date(now).toISOString().slice(0, 10),
    rows,
    notes,
    errors,
  };
}

/**
 * Asks every provider with a key and writes the catalogues CI reads. Refuses in CI: no check reads a
 * provider key. Exits 1 when a provider with a key could not be read, and keeps the old file.
 */
async function record(
  envFile: string | undefined,
  out: string,
): Promise<number> {
  if (inCi()) {
    console.error(
      'model-lifecycle record reads the providers\' catalogues with real keys, and never runs in CI. Run it on your own machine: docs/releasing.md, "Model lifecycle".',
    );
    return 2;
  }
  const keys = readKeys(envFile);
  const scrub = scrubber(keys);
  const source = keyedSource(keys, scrub);
  const counted: Record<string, CountTokens> = {};
  // --listed, so every model a provider lists has its countTokens answer recorded too.
  const report = await run({ source, listed: true, counted });
  const catalogues: Catalogues = { recordedAt: report.checkedAt };
  const failures: string[] = [];
  for (const provider of ["anthropic", "openai", "xai"] as const) {
    const got = await source.list(provider);
    if (got?.ok) catalogues[provider] = got.body;
    else if (got) failures.push(`${provider}: ${got.error}`);
  }
  const google = await source.google();
  if (google?.ok) catalogues.google = google.models;
  else if (google) failures.push(`google: ${google.error}`);
  if (Object.keys(counted).length)
    catalogues.countTokens = Object.fromEntries(
      Object.entries(counted).sort(([a], [b]) => a.localeCompare(b)),
    );
  if (failures.length) {
    console.error(
      `Not recorded, the file is unchanged:\n${failures.join("\n")}`,
    );
    return 1;
  }
  writeFileSync(out, `${JSON.stringify(catalogues, null, 2)}\n`);
  console.error(
    `Recorded ${["anthropic", "openai", "google", "xai"].filter((p) => catalogues[p as keyof Catalogues] !== undefined).join(", ")} to ${out}.`,
  );
  return 0;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const recording = argv[0] === "record";
  if (recording) argv.shift();
  let envFile: string | undefined;
  let out: string | undefined;
  let summary: string | undefined;
  let alert: string | undefined;
  let catalogues = CATALOGUES;
  let listed = false;
  let exitZero = false;
  let live = false;
  const locks: string[] = [];
  const defaults: DefaultModel[] = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--env-file") envFile = argv[++i];
    else if (flag === "--live") live = true;
    else if (flag === "--catalogues") catalogues = argv[++i] ?? CATALOGUES;
    else if (flag === "--lock") locks.push(argv[++i]);
    else if (flag === "--defaults") defaults.push(...readDefaults(argv[++i]));
    else if (flag === "--out") out = argv[++i];
    else if (flag === "--summary") summary = argv[++i];
    else if (flag === "--alert") alert = argv[++i];
    else if (flag === "--listed") listed = true;
    else if (flag === "--exit-zero") exitZero = true;
    else throw new Error(`Unknown option ${flag}`);
  }
  if (recording) process.exit(await record(envFile, catalogues));
  /*
   * `--live` reads the keyed catalogues today instead of the recording: the same code `record`
   * runs. It refuses in CI while no check may read a provider key; allowing a daily keyed
   * catalogue read (free, no model call) again is this one condition and the workflow's env.
   */
  if (live && inCi()) {
    console.error(
      '--live reads the providers\' catalogues with real keys, and never runs in CI: the check reads the recording. See docs/releasing.md, "Model lifecycle".',
    );
    process.exit(2);
  }
  // No recording at all (another checkout, a first run) leaves every provider to its schedule.
  const recorded: Catalogues = existsSync(catalogues)
    ? (JSON.parse(readFileSync(catalogues, "utf8")) as Catalogues)
    : { recordedAt: "never" };
  const keys = live ? readKeys(envFile) : new Map<ProviderId, string>();
  const report = await run({
    source: live ? keyedSource(keys, scrubber(keys)) : recordedSource(recorded),
    listed,
    locks,
    defaults,
  });
  report.notes.unshift(
    live
      ? "The providers' catalogues were read today with keys (`--live`); their deprecation schedules too."
      : `The providers' catalogues are as recorded on ${recorded.recordedAt} (\`bun scripts/model-lifecycle.ts record\`, outside CI); their deprecation schedules were read today.`,
  );
  const markdown = renderReport(report);
  // `retired` is what `bun scripts/model-compat.ts lock --lifecycle <out>` refuses.
  if (out)
    writeFileSync(
      out,
      `${JSON.stringify({ ...report, retired: retiredModels(report) }, null, 2)}\n`,
    );
  if (summary) writeFileSync(summary, `${markdown}\n`);
  else console.log(markdown);
  const red = report.rows.some(failing) || report.errors.length > 0;
  if (alert) writeFileSync(alert, red ? `${alertLine(report)}\n` : "");
  process.exit(red && !exitZero ? 1 : 0);
}
