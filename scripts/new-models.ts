/**
 * Has a provider released a model that OpenBot's model picker still hides?
 *
 * WHY. OpenAI released GPT-6.3 Astra (`gpt-6.3-astra`) on 2026-12-11. The next day a person with a
 * ChatGPT plan, and one with an OpenAI key, looked for it in the picker and it wasn't there. The
 * picker lists each provider's models live, then hides every model the model lock
 * (shared/model-lock.json) has no word on for the Bot's engine, and the lock only grows when a person
 * runs the live check on their own machine (docs/releasing.md, "Refreshing the lock"). The daily job
 * that used to find new models and open a lock pull request (model-compat.yml) went with the rule
 * that no CI job calls a model provider (#3704, 2026-12-12), and its pull request had sat unmerged
 * since 2026-11-19. For a ChatGPT plan there was a second gate: OpenAI's Codex backend lists a model
 * only to a Codex client at least as new as the model's `minimal_client_version` (0.177.0 for GPT-6.3
 * Astra), and the LangGraph harness named 0.167.0, a pin nobody moved after 2026-11-06. Nothing said
 * any of this, so a model released yesterday reached nobody.
 *
 * WHAT IT CHECKS, with no provider key and no model call:
 *   - each provider's chat models, through the picker's own filter (`usableModels`), from
 *       - models.dev (https://models.dev/api.json), read live: the open catalogue the server
 *         already reads for thinking levels, kept current from the providers' own model lists by
 *         its sync job every six hours (sst/models.dev, .github/workflows/sync-models.yml). Only
 *         models it says were released in the last `--days` (30) count, so a model a provider
 *         retired long ago that models.dev still describes is not news;
 *       - the providers' own model lists as last recorded (scripts/fixtures/model-lifecycle/
 *         catalogues.json, `bun scripts/model-lifecycle.ts record`), every model in them;
 *   - the ChatGPT plan's models from Codex's published catalogue
 *     (openai/codex codex-rs/models-manager/models.json), read live, against the Codex client
 *     version the LangGraph harness sends (`DEFAULT_CLIENT_VERSION` in
 *     agent-langgraph-agui/src/chatgpt_models.py).
 *
 * WHAT IS NEW. A model a provider lists that some engine the lock covers for that provider has no
 * word on (neither verified nor refused): the picker hides it from every Bot on that engine. For a
 * ChatGPT plan, also a listed model that needs a newer Codex client than the harness sends: OpenAI
 * holds it back from the plan's list whatever the lock says.
 *
 * WHAT TO DO. Refresh the lock with keys (docs/releasing.md, "Refreshing the lock, on your own
 * machine"), or move the Codex client version, and open one pull request. The daily run fails while
 * anything is new, and its failure posts one line naming the models to #staging-alerts
 * (.github/workflows/model-lifecycle.yml), so a release never lags a provider by more than a day.
 *
 *   bun scripts/new-models.ts [--lock another-model-lock.json ...] [--days 30]
 *     [--models-dev file.json] [--codex file.json] [--catalogues file.json]
 *     [--summary file.md] [--alert file.txt] [--exit-zero]
 *
 * --lock adds another lock in the same format (the backend's built-in agent's server/model-lock.json).
 * --models-dev and --codex read a saved copy instead of the live source (tests). Exits 1 when a model
 * is new or a source could not be read (a blind check must not pass), unless --exit-zero.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LockProvider, ModelLock } from "../shared/model-lock";
import { fetchWithRetry } from "./fetch-retry";
import {
  type Capabilities,
  cell,
  compareVersions,
  parseCapabilities,
  type ProviderId,
  type Source,
  usableModels,
} from "./model-compat";
import { CATALOGUES, type Catalogues } from "./model-lifecycle";

const ROOT = join(import.meta.dir, "..");
const DAY = 86_400_000;

export const MODELS_DEV = "https://models.dev/api.json";
export const CODEX_CATALOGUE =
  "https://raw.githubusercontent.com/openai/codex/main/codex-rs/models-manager/models.json";
/** Where the LangGraph harness names the Codex client version it sends a ChatGPT plan. */
export const CODEX_CLIENT_FILE = "agent-langgraph-agui/src/chatgpt_models.py";
export const WINDOW_DAYS = 30;

const PROVIDER_IDS: readonly ProviderId[] = [
  "openai",
  "anthropic",
  "google",
  "xai",
];
const SOURCE_OF: Record<ProviderId, Source> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  xai: "xai",
};

/** One model a provider lists, and where that was read. */
export type Listed = {
  provider: LockProvider;
  id: string;
  /** `models.dev` or `recorded <day>` or `Codex catalogue`. */
  from: string;
  /** The day it was released, when the source says. */
  released?: string;
  /** For a ChatGPT plan model: the Codex client version it needs. */
  needsCodex?: string;
};

export type NewModel = Listed & {
  /** The engines the picker hides it on: locked for this provider, with no word on the model. */
  hiddenOn: string[];
  /** Why the plan's own list holds it back, when it does. */
  heldBack?: string;
};

/** The Codex client version the LangGraph harness sends, as its source names it. */
export function codexClientVersion(root: string = ROOT): string | undefined {
  const text = readFileSync(join(root, CODEX_CLIENT_FILE), "utf8");
  return /^DEFAULT_CLIENT_VERSION\s*=\s*"([^"]+)"/m.exec(text)?.[1];
}

/** The engines a lock covers for one provider. */
function lockedEngines(
  locks: readonly ModelLock[],
  provider: LockProvider,
): { engine: string; known: Set<string> }[] {
  const out: { engine: string; known: Set<string> }[] = [];
  for (const lock of locks)
    for (const [engine, entry] of Object.entries(lock.engines)) {
      const pair = entry.providers[provider];
      if (!pair) continue;
      out.push({
        engine,
        known: new Set([...pair.verified, ...Object.keys(pair.refused)]),
      });
    }
  return out;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The chat models models.dev says each provider released within `days` of `now`, through the
 * picker's own filter.
 */
export function fromModelsDev(
  body: unknown,
  now: number,
  days: number = WINDOW_DAYS,
): Listed[] {
  const capabilities: Capabilities = parseCapabilities(body);
  const out: Listed[] = [];
  for (const provider of PROVIDER_IDS) {
    const models = (body as Record<string, { models?: unknown }>)?.[provider]
      ?.models;
    if (!models || typeof models !== "object") continue;
    const recent = Object.entries(models as Record<string, unknown>)
      .map(([id, raw]) => ({
        id,
        released: (raw as { release_date?: unknown })?.release_date,
      }))
      .filter(
        (row): row is { id: string; released: string } =>
          typeof row.released === "string" &&
          Date.parse(row.released) >= now - days * DAY,
      );
    const offered = new Set(
      usableModels(
        SOURCE_OF[provider],
        {
          data: recent.map((row) => ({
            id: row.id,
            created: Date.parse(row.released) / 1000,
          })),
        },
        capabilities,
        now,
      ),
    );
    for (const row of recent)
      if (offered.has(row.id))
        out.push({
          provider,
          id: row.id,
          from: "models.dev",
          released: row.released,
        });
  }
  return out;
}

/** When a provider's own list says a model was made: OpenAI's `created`, Anthropic's `created_at`. */
function createdDay(item: unknown): string | undefined {
  const raw = item as { created?: unknown; created_at?: unknown };
  const at =
    typeof raw?.created === "number"
      ? raw.created * 1000
      : typeof raw?.created_at === "string"
        ? Date.parse(raw.created_at)
        : Number.NaN;
  return Number.isFinite(at) ? day(at) : undefined;
}

/** Every chat model each provider's own list held when it was last recorded. */
export function fromRecording(
  catalogues: Catalogues,
  capabilities: Capabilities,
  now: number,
): Listed[] {
  const out: Listed[] = [];
  for (const provider of PROVIDER_IDS) {
    const body =
      provider === "google"
        ? catalogues.google && { models: catalogues.google }
        : catalogues[provider];
    if (!body) continue;
    const items = ((body as { data?: unknown[]; models?: unknown[] }).data ??
      (body as { models?: unknown[] }).models ??
      []) as { id?: string; name?: string }[];
    const created = new Map(
      items.map((item) => [
        (item.id ?? item.name ?? "").replace(/^models\//, ""),
        createdDay(item),
      ]),
    );
    for (const id of usableModels(SOURCE_OF[provider], body, capabilities, now))
      out.push({
        provider,
        id,
        from: `recorded ${catalogues.recordedAt}`,
        released: created.get(id),
      });
  }
  return out;
}

/** The models the Codex picker lists, with the client version each needs. */
export function fromCodex(catalogue: unknown): Listed[] {
  const models = (catalogue as { models?: unknown })?.models;
  if (!Array.isArray(models)) return [];
  return models
    .filter(
      (row): row is { slug: string; minimal_client_version?: string } =>
        !!row && row.visibility === "list" && typeof row.slug === "string",
    )
    .map((row) => ({
      provider: "chatgpt" as const,
      id: row.slug,
      from: "Codex catalogue",
      needsCodex: row.minimal_client_version ?? "0.0.0",
    }));
}

/**
 * What the picker hides, of what the providers list. One row per provider and model.
 *
 * Only a model released within `days` of `now` counts (by models.dev's date or the provider's own
 * `created`): a provider's list also holds models it has closed to new users or serves on another
 * API only, which the lifecycle check and the lock refresh deal with, and which are not news. The
 * ChatGPT plan's catalogue has no dates, and is small: every model in it counts.
 */
export function newModels(
  listed: readonly Listed[],
  locks: readonly ModelLock[],
  codexClient: string | undefined,
  now: number,
  days: number = WINDOW_DAYS,
): NewModel[] {
  const merged = new Map<string, Listed>();
  for (const row of listed) {
    const key = `${row.provider}/${row.id}`;
    const earlier = merged.get(key);
    if (!earlier) {
      merged.set(key, { ...row });
      continue;
    }
    earlier.from = [...new Set([...earlier.from.split(", "), row.from])].join(
      ", ",
    );
    earlier.released ??= row.released;
    earlier.needsCodex ??= row.needsCodex;
  }
  const found: NewModel[] = [];
  for (const row of merged.values()) {
    const recent =
      row.provider === "chatgpt" ||
      (row.released !== undefined &&
        Date.parse(row.released) >= now - days * DAY);
    if (!recent) continue;
    const hiddenOn = lockedEngines(locks, row.provider)
      .filter(({ known }) => !known.has(row.id))
      .map(({ engine }) => engine);
    const heldBack =
      row.needsCodex &&
      codexClient &&
      compareVersions(codexClient, row.needsCodex) < 0
        ? `needs Codex ${row.needsCodex}, the harness sends ${codexClient} (${CODEX_CLIENT_FILE})`
        : undefined;
    if (hiddenOn.length || heldBack)
      found.push({ ...row, hiddenOn, ...(heldBack ? { heldBack } : {}) });
  }
  return found.sort(
    (a, b) =>
      a.provider.localeCompare(b.provider) ||
      (b.released ?? "").localeCompare(a.released ?? "") ||
      a.id.localeCompare(b.id),
  );
}

function engines(list: readonly string[]): string {
  return list.length > 4
    ? `${list.length} engines (${list.slice(0, 3).join(", ")}, ...)`
    : list.join(", ");
}

export function renderNewModels(
  found: readonly NewModel[],
  errors: readonly string[],
): string {
  const lines = ["## New models the picker hides", ""];
  lines.push(
    found.length
      ? `**${found.length} model${found.length === 1 ? "" : "s"} a provider lists ${found.length === 1 ? "is" : "are"} not offered by OpenBot.** Refresh the model lock with keys, or move the Codex client version (docs/releasing.md, "Model lock").`
      : "Every model the providers list is in the model lock, verified or refused, on every engine.",
    "",
  );
  if (errors.length)
    lines.push(
      "### Could not read",
      "",
      ...errors.map((error) => `- ${cell(error)}`),
      "",
    );
  if (found.length)
    lines.push(
      "| Model | Provider | Released | Listed in | Hidden on | Held back |",
      "| --- | --- | --- | --- | --- | --- |",
      ...found.map(
        (row) =>
          `| \`${row.id}\` | ${row.provider} | ${row.released ?? ""} | ${cell(row.from)} | ${cell(engines(row.hiddenOn))} | ${cell(row.heldBack ?? "")} |`,
      ),
      "",
    );
  return lines.join("\n");
}

/** One line for #staging-alerts. */
export function newModelsAlert(
  found: readonly NewModel[],
  errors: readonly string[],
): string {
  const ids = found.map((row) =>
    row.provider === "chatgpt" ? `${row.id} (ChatGPT plan)` : row.id,
  );
  const shown =
    ids.slice(0, 8).join(", ") +
    (ids.length > 8 ? `, +${ids.length - 8} more` : "");
  return [
    found.length
      ? `New models: ${found.length} model${found.length === 1 ? "" : "s"} a provider lists ${found.length === 1 ? "is" : "are"} hidden from OpenBot's picker: ${shown}. Refresh the model lock (docs/releasing.md, "Model lock").`
      : "",
    errors.length ? `Could not read: ${errors.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

async function readJson(
  label: string,
  pathOrUrl: string,
  errors: string[],
): Promise<unknown> {
  try {
    if (!/^https?:/.test(pathOrUrl))
      return JSON.parse(readFileSync(pathOrUrl, "utf8"));
    const response = await fetchWithRetry(pathOrUrl);
    if (!response.ok) {
      errors.push(`${label} (${pathOrUrl}): HTTP ${response.status}`);
      return undefined;
    }
    return await response.json();
  } catch (error) {
    errors.push(`${label} (${pathOrUrl}): ${String(error)}`);
    return undefined;
  }
}

export async function check(options: {
  locks: readonly ModelLock[];
  modelsDev: string;
  codex: string;
  catalogues: string;
  codexClient: string | undefined;
  now: number;
  days: number;
}): Promise<{ found: NewModel[]; errors: string[] }> {
  const errors: string[] = [];
  const dev = await readJson("models.dev", options.modelsDev, errors);
  const codex = await readJson("Codex's catalogue", options.codex, errors);
  const listed: Listed[] = [];
  if (dev !== undefined) {
    listed.push(...fromModelsDev(dev, options.now, options.days));
    // models.dev lists every provider; none at all means its format changed under us.
    if (!parseCapabilities(dev).size)
      errors.push("models.dev: no models found; its format may have changed");
  }
  if (existsSync(options.catalogues))
    listed.push(
      ...fromRecording(
        JSON.parse(readFileSync(options.catalogues, "utf8")) as Catalogues,
        dev === undefined ? new Map() : parseCapabilities(dev),
        options.now,
      ),
    );
  if (codex !== undefined) {
    const plan = fromCodex(codex);
    if (!plan.length)
      errors.push(
        "Codex's catalogue: no listed models found; its format may have changed",
      );
    listed.push(...plan);
  }
  if (!options.codexClient)
    errors.push(`no DEFAULT_CLIENT_VERSION found in ${CODEX_CLIENT_FILE}`);
  return {
    found: newModels(
      listed,
      options.locks,
      options.codexClient,
      options.now,
      options.days,
    ),
    errors,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const lockFiles = [join(ROOT, "shared/model-lock.json")];
  let modelsDev = MODELS_DEV;
  let codex = CODEX_CATALOGUE;
  let catalogues = CATALOGUES;
  let days = WINDOW_DAYS;
  let summary: string | undefined;
  let alert: string | undefined;
  let exitZero = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${flag} needs a value`);
      return next;
    };
    if (flag === "--lock") lockFiles.push(value());
    else if (flag === "--models-dev") modelsDev = value();
    else if (flag === "--codex") codex = value();
    else if (flag === "--catalogues") catalogues = value();
    else if (flag === "--days") days = Number(value()) || WINDOW_DAYS;
    else if (flag === "--summary") summary = value();
    else if (flag === "--alert") alert = value();
    else if (flag === "--exit-zero") exitZero = true;
    else throw new Error(`Unknown option ${flag}`);
  }
  const { found, errors } = await check({
    locks: lockFiles.map(
      (file) => JSON.parse(readFileSync(file, "utf8")) as ModelLock,
    ),
    modelsDev,
    codex,
    catalogues,
    codexClient: codexClientVersion(),
    now: Date.now(),
    days,
  });
  const markdown = renderNewModels(found, errors);
  if (summary) writeFileSync(summary, `${markdown}\n`);
  else console.log(markdown);
  const red = found.length > 0 || errors.length > 0;
  if (alert)
    writeFileSync(alert, red ? `${newModelsAlert(found, errors)}\n` : "");
  console.error(
    `as of ${day(Date.now())}: ${found.length} new, ${errors.length} unread`,
  );
  process.exit(red && !exitZero ? 1 : 0);
}
