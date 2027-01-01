/**
 * What each way of connecting an AI can still answer on, by that provider's own published word.
 *
 * WHY. In December 2026 OpenAI took gpt-5.6-sol and gpt-5.6-terra off ChatGPT plans and kept both on
 * its API. scripts/model-lifecycle.ts read the API's model list and deprecations page for every
 * OpenAI model, and neither says anything about a plan, so the check stayed green while calls made on
 * a plan were refused. A model's retirement belongs to a ROUTE (an API key, a plan, a gateway), not
 * to its ID. This reads, for each route OpenBot offers, a list that is true for that route.
 *
 * WHERE THE ANSWER COMES FROM, all public pages or lists, none with a key, none a model call:
 *   - a ChatGPT plan: OpenAI's Codex models page (https://learn.chatgpt.com/docs/models), which says in
 *     words which models left "Codex with ChatGPT sign-in", when, and what replaces each; and the
 *     catalogue Codex ships (openai/codex models.json), for a model it no longer lists or gives a
 *     `retirement_at`. The catalogue alone is not enough: it still listed gpt-5.6-terra four weeks
 *     after the plans lost it, and the page said so within a day.
 *   - a Claude plan: Anthropic publishes no list of what a plan can run. Its Claude Code page
 *     (https://code.claude.com/docs/en/model-config) says when it takes a model off the plans' own
 *     model list, and that is read. A model it says nothing about is only known to be on the API.
 *   - xAI, with a key or a Grok sign-in (both call api.x.ai): its models page.
 *   - OpenRouter: its public model list, with each model's `expiration_date`.
 *   - TrustedRouter: its public model list. It gives no dates, so a model is seen only once gone.
 *   - Cloudflare's AI Gateway: its public model catalogue. No dates either.
 *   - Privatemode AI: the model table in its docs. No dates either.
 *   - Amazon Bedrock: the model's own card in AWS's docs (its lifecycle state and end-of-life date).
 *   - LiteLLM and any OpenAI-compatible address serve what their owner set up: nothing to read.
 *
 * A source that can't be read, or no longer has the shape this reads, is an error, which turns the
 * check red (a blind check must not pass).
 */

import type { LockProvider } from "../shared/model-lock";
import { fetchWithRetry } from "./fetch-retry";
import { CODEX_CATALOGUE } from "./model-compat";
import { dayOf, pageTables, past, type Verdict } from "./model-lifecycle";

/** The routes with a published list of their own names, by the provider's id in the pickers. */
export const LISTED_ROUTES = [
  "openrouter",
  "trustedrouter",
  "cloudflare",
  "privatemode",
  "bedrock",
] as const;
export type ListedRoute = (typeof LISTED_ROUTES)[number];

/** Who a model is asked of: a provider's API, a plan, or a gateway. */
export type Route = LockProvider | "claude-plan" | ListedRoute;

const LABELS: Partial<Record<Route, string>> = {
  chatgpt: "ChatGPT plan",
  "claude-plan": "Claude plan",
  openrouter: "OpenRouter",
  trustedrouter: "TrustedRouter",
  cloudflare: "Cloudflare",
  privatemode: "Privatemode AI",
  bedrock: "Amazon Bedrock",
};
export const routeLabel = (route: Route): string => LABELS[route] ?? route;

export type RouteAddresses = {
  chatgpt: string;
  codexCatalogue: string;
  "claude-plan": string;
  xai: string;
  openrouter: string;
  trustedrouter: string;
  cloudflare: string;
  privatemode: string;
  /** The folder of AWS's model cards; a card is `model-card-<vendor>-<model>.md` in it. */
  bedrock: string;
};

export const ROUTE_SOURCES: RouteAddresses = {
  chatgpt: "https://learn.chatgpt.com/docs/models.md",
  codexCatalogue: CODEX_CATALOGUE,
  "claude-plan": "https://code.claude.com/docs/en/model-config.md",
  xai: "https://docs.x.ai/docs/models.md",
  openrouter: "https://openrouter.ai/api/v1/models",
  trustedrouter: "https://api.trustedrouter.com/v1/models",
  cloudflare: "https://developers.cloudflare.com/ai/models/index.md",
  privatemode: "https://docs.privatemode.ai/models/overview",
  bedrock: "https://docs.aws.amazon.com/bedrock/latest/userguide",
};

/**
 * The fewest entries each source can sensibly give, well under what it gave on 2026-12-29 (in
 * brackets): fewer means its shape changed, not that the provider dropped that many models.
 */
export const MIN_ENTRIES = {
  chatgpt: 3, // models the page says left the plans (8)
  codexCatalogue: 4, // models listed (12)
  xai: 3, // (7)
  openrouter: 100, // (491)
  trustedrouter: 100, // (1075)
  cloudflare: 50, // (323)
  privatemode: 3, // (15)
} as const;

// ---------------------------------------------------------------------------------------------
// A page that says in words which models left a plan.
// ---------------------------------------------------------------------------------------------

/** A model a page says left, or will leave, a plan. */
export type Departure = {
  id: string;
  /** `YYYY-MM-DD`, when the page gives one. */
  date?: string;
  /** Said of the future, with no date to compare. */
  ahead: boolean;
  /** The page's own sentence. */
  said: string;
  replacement?: string;
};

type Section = { heading: string; blocks: string[] };

/** A Markdown page's sections: each heading's paragraphs and list items, as plain text. */
function sectionsOf(page: string): Section[] {
  const sections: Section[] = [{ heading: "", blocks: [] }];
  const plain = page
    .replace(/^```[\s\S]*?^```/gm, "")
    .replace(/<[^<>]*>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "");
  let open = false;
  for (const raw of plain.split("\n")) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(line)?.[1];
    if (heading !== undefined) {
      sections.push({ heading, blocks: [] });
      open = false;
      continue;
    }
    if (!line) {
      open = false;
      continue;
    }
    const blocks = sections.at(-1)?.blocks ?? [];
    const item = /^[-*+]\s+/.test(line);
    if (open && !item) blocks[blocks.length - 1] += ` ${line}`;
    else blocks.push(line.replace(/^[-*+]\s+/, ""));
    open = true;
  }
  return sections;
}

/** Marks every model a text names as `⟦its-id⟧`, however the page writes it. */
type Marker = (text: string) => string;

const OPENAI_LINES = [
  "sol",
  "terra",
  "luna",
  "astra",
  "mini",
  "nano",
  "pro",
  "codex",
];

/**
 * OpenAI's names: `gpt-5.6-terra`, "GPT-5.6 Terra", and "GPT-5.6 Sol and Terra" for both. A line's
 * name is known from `ids` too, so a line OpenAI names tomorrow is read once a lock or default has it.
 */
export function openaiNames(ids: readonly string[]): Marker {
  const lines = new Set(OPENAI_LINES);
  for (const id of ids)
    for (const word of /^gpt-[\d.]+-([a-z-]+)$/.exec(id)?.[1]?.split("-") ?? [])
      if (word) lines.add(word);
  const line = `(?:${[...lines].join("|")})`;
  const name = new RegExp(
    `\\bgpt-(\\d+(?:\\.\\d+)?)((?:-[a-z0-9]+)*)((?: ${line}\\b)*)`,
    "gi",
  );
  const shared = new RegExp(
    `⟦(gpt-[\\d.]+)-([a-z-]+)⟧(,? and |, )(${line})\\b`,
    "gi",
  );
  return (text) => {
    let marked = text.replace(
      name,
      (_, version: string, dashed: string, spaced: string) =>
        `⟦gpt-${version}${dashed}${spaced.replaceAll(" ", "-")}⟧`.toLowerCase(),
    );
    for (let before = ""; before !== marked; ) {
      before = marked;
      marked = marked.replace(
        shared,
        (_, base: string, first: string, and: string, next: string) =>
          `⟦${base}-${first}⟧${and}⟦${base}-${next.toLowerCase()}⟧`,
      );
    }
    return marked;
  };
}

/** Anthropic's names: `claude-sonnet-4-6`, "Claude Sonnet 4.6", "Sonnet 4.6". */
export const claudeNames: Marker = (text) =>
  text.replace(
    /\b(?:claude[- ])?(opus|sonnet|haiku|fable)[- ](\d+)(?:[.-](\d{1,2}))?(?![\d.]*\d)/gi,
    (_, family: string, major: string, minor?: string) =>
      `⟦claude-${family.toLowerCase()}-${major}${minor ? `-${minor}` : ""}⟧`,
  );

const idsIn = (marked: string) =>
  [...marked.matchAll(/⟦([^⟧]+)⟧/g)].map((match) => match[1] as string);

const LEAVES =
  /\b(?:retired?|retires|retiring|removed?|removes|deprecated|discontinued|sunset|no longer (?:be )?available)\b/i;
/** What follows names where to go, not what left. */
const INSTEAD =
  /→|\b(?:replaced? (?:by|with)|in favou?r of|use|choose|switch)\b/i;
const GOING_HEADING = /retire|deprecat|remov|sunset|discontinu/i;

/**
 * The models a page says left a plan. A sentence counts when it names a model and says it was
 * retired, removed or deprecated. `unread` holds each heading about a retirement whose models the
 * text under it didn't give: the page says something this no longer understands.
 */
export function departuresIn(
  page: string,
  mark: Marker,
  counts: (sentence: string, heading: string) => boolean = () => true,
): { departures: Departure[]; unread: string[] } {
  const found = new Map<string, Departure>();
  const replacements = new Map<string, string>();
  const unread: string[] = [];
  for (const section of sectionsOf(page)) {
    const heading = mark(section.heading);
    const blocks = section.blocks.map(mark);
    const here = new Set<string>();
    for (const said of section.blocks.flatMap((block) =>
      block.split(/(?<=[.!?])\s+/),
    )) {
      const sentence = mark(said);
      if (!LEAVES.test(sentence) || !counts(sentence, section.heading))
        continue;
      const at = sentence.search(INSTEAD);
      const before = at < 0 ? sentence : sentence.slice(0, at);
      const date = dayOf(said);
      for (const id of idsIn(before)) {
        here.add(id);
        const earlier = found.get(id);
        if (earlier && (earlier.date || !date)) continue;
        found.set(id, {
          id,
          said,
          ahead: /\bwill\b|\bretires\b|\bscheduled\b/i.test(sentence),
          ...(date ? { date } : {}),
        });
      }
    }
    const about = idsIn(heading);
    for (const block of blocks)
      for (const [, from, to] of block.matchAll(
        /⟦([^⟧]+)⟧ (?:→|with) ⟦([^⟧]+)⟧/g,
      ))
        if (from && to && !replacements.has(from)) replacements.set(from, to);
    // A section about one model names its replacement in words: "choose GPT-6.2 Sol".
    if (about.length === 1 && here.has(about[0] as string)) {
      const next = blocks
        .map((block) => /\b(?:choose|use) ⟦([^⟧]+)⟧/i.exec(block)?.[1])
        .find(Boolean);
      if (next && !replacements.has(about[0] as string))
        replacements.set(about[0] as string, next);
    }
    if (
      GOING_HEADING.test(section.heading) &&
      (!here.size || about.some((id) => !here.has(id)))
    )
      unread.push(section.heading);
  }
  const departures = [...found.values()].map((one) => {
    const replacement = replacements.get(one.id);
    return replacement ? { ...one, replacement } : one;
  });
  return { departures, unread };
}

const withReplacement = (said: string, replacement?: string) =>
  replacement ? `${said}; replacement: \`${replacement}\`` : said;

// ---------------------------------------------------------------------------------------------
// What each source says of one model. Pure: a payload in, a verdict out.
// ---------------------------------------------------------------------------------------------

export type CodexModel = {
  slug: string;
  visibility?: string;
  upgrade?: { model?: string; retirement_at?: string | null } | null;
};

/** The models Codex's published catalogue lists in its picker. */
export function codexListed(body: unknown): CodexModel[] {
  const models = (body as { models?: unknown })?.models;
  return Array.isArray(models)
    ? models.filter(
        (row): row is CodexModel =>
          typeof row?.slug === "string" && row.visibility === "list",
      )
    : [];
}

/** `sources` leaves out what couldn't be read, which is already an error. */
export function classifyChatgptPlan(
  id: string,
  now: number,
  sources: {
    departures?: readonly Departure[];
    catalogue?: readonly CodexModel[];
  },
): Verdict {
  const left = sources.departures?.find((one) => one.id === id);
  if (left) {
    const gone = left.date ? past(left.date, now) : !left.ahead;
    return {
      status: gone ? "retired" : "deprecated",
      ...(left.date ? { date: left.date } : {}),
      said: withReplacement(
        `OpenAI's Codex models page: "${left.said}"`,
        left.replacement,
      ),
    };
  }
  if (sources.catalogue) {
    const row = sources.catalogue.find((one) => one.slug === id);
    if (!row)
      return {
        status: "missing",
        said: "not among the models Codex's published catalogue lists",
      };
    const date = row.upgrade?.retirement_at?.slice(0, 10);
    if (date)
      return {
        status: past(date, now) ? "retired" : "deprecated",
        date,
        said: withReplacement(
          `Codex's published catalogue: retirement_at ${row.upgrade?.retirement_at}`,
          row.upgrade?.model,
        ),
      };
  }
  return sources.departures
    ? {
        status: "active",
        said: "OpenAI's Codex models page announces no removal",
      }
    : { status: "unknown", said: "OpenAI's Codex models page not read" };
}

/**
 * A model Anthropic took off the plans' model list. Never `retired`: Anthropic says such a model
 * still runs when it is asked for by ID, which is how OpenBot asks, so this is a warning unless
 * the model is a default.
 */
export function classifyClaudePlan(
  id: string,
  departures: readonly Departure[],
): Verdict {
  const alias = id.replace(/-\d{8}$/, "");
  const left = departures.find((one) => one.id === alias);
  return left
    ? {
        status: "deprecated",
        ...(left.date ? { date: left.date } : {}),
        said: withReplacement(
          `Anthropic's Claude Code page: "${left.said}"`,
          left.replacement,
        ),
      }
    : {
        status: "unknown",
        said: "no removal from the plans announced; Anthropic publishes no list of what a plan can run",
      };
}

/** One model a route lists, with its end date where the route gives one. */
export type RouteModel = { id: string; ends?: string };

export function classifyListed(
  route: Route,
  id: string,
  now: number,
  models: readonly RouteModel[],
): Verdict {
  const row = models.find((one) => one.id === id);
  const label = routeLabel(route);
  if (!row)
    return { status: "missing", said: `not in ${label}'s published models` };
  if (!row.ends) return { status: "active", said: `listed by ${label}` };
  return {
    status: past(row.ends, now) ? "retired" : "deprecated",
    date: row.ends,
    said: `${label}'s published models: expires ${row.ends}`,
  };
}

/** OpenRouter's and TrustedRouter's lists, in OpenAI's `{ data: [{ id }] }` shape. */
export function parseRouterList(body: string): RouteModel[] {
  const data = (JSON.parse(body) as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data
    .filter((row) => typeof row?.id === "string")
    .map((row) => ({
      id: row.id as string,
      ...(typeof row.expiration_date === "string"
        ? { ends: row.expiration_date.slice(0, 10) }
        : {}),
    }));
}

/** Cloudflare's catalogue: each model is a link to its own page, `/ai/models/openai/gpt-5.5/`. */
export function parseCloudflare(page: string): RouteModel[] {
  const ids = [
    ...page.matchAll(/\/ai\/models\/((?:@cf\/)?[\w.-]+\/[\w.:-]+)\/?\)/g),
  ].map((match) => match[1] as string);
  return [...new Set(ids)].map((id) => ({ id }));
}

/** Privatemode AI's table: every name in its "Model ID" column. */
export function parsePrivatemode(page: string): RouteModel[] {
  const tables = page.match(/<table[\s\S]*?<\/table>/g) ?? [];
  return tables.flatMap((html) =>
    pageTables(html).flatMap(({ header, rows }) => {
      const column = header.findIndex((name) => /^model id$/i.test(name));
      return column < 0
        ? []
        : rows.flatMap((cells) =>
            [...(cells[column] ?? "").matchAll(/`([^`]+)`/g)].map((match) => ({
              id: match[1] as string,
            })),
          );
    }),
  );
}

/** xAI's text models: the first word of each row's "Model" cell ("grok-4.7 (< 200k prompt tokens)"). */
export function parseXaiModels(page: string): RouteModel[] {
  const ids = pageTables(page)
    .filter(({ header }) => /^model$/i.test(header[0] ?? ""))
    .flatMap(({ rows }) => rows.map((cells) => cells[0] ?? ""))
    .map((name) => /^`?(grok-[\w.-]+)/.exec(name)?.[1])
    .filter((id): id is string => !!id);
  return [...new Set(ids)].map((id) => ({ id }));
}

/** The card a Bedrock model or inference profile has: `global.anthropic.claude-x` is Anthropic's `claude-x`. */
export function bedrockCard(folder: string, id: string): string {
  const [vendor = "", ...model] = id
    .replace(/^(?:global|us|eu|apac|au|ca|jp)\./, "")
    .split(".");
  return `${folder}/model-card-${vendor}-${model.join("-").replace(/[.:]/g, "-")}.md`;
}

/** What a model card says; undefined when it has no lifecycle line or doesn't name the model. */
export function classifyBedrock(
  id: string,
  now: number,
  card: string,
): Verdict | undefined {
  const field = (name: string) =>
    new RegExp(`\\*\\*${name}:?\\*\\*:?\\s*([^\\n]+)`, "i")
      .exec(card)?.[1]
      ?.trim();
  const state = field("Model lifecycle");
  if (!state || !card.includes(id)) return undefined;
  const eol = field("Model EOL date");
  const date = eol ? dayOf(eol) : undefined;
  const said = `AWS's model card: ${state}${eol ? `, EOL date ${eol}` : ""}`;
  if (/^active/i.test(state) && !date) return { status: "active", said };
  if (/end.of.life|\beol\b/i.test(state) || past(date, now))
    return { status: "retired", ...(date ? { date } : {}), said };
  // AWS closes a Legacy model to new customers the day it becomes one.
  return {
    status: /^legacy/i.test(state) ? "closed" : "deprecated",
    ...(date ? { date } : {}),
    said,
  };
}

// ---------------------------------------------------------------------------------------------
// Reading them.
// ---------------------------------------------------------------------------------------------

/** A source's text, or undefined with an error naming it. */
async function readText(
  label: string,
  url: string,
  errors: string[],
): Promise<string | undefined> {
  try {
    const response = await fetchWithRetry(url);
    if (response.ok) return await response.text();
    errors.push(`${label} (${url}): HTTP ${response.status}`);
  } catch (error) {
    errors.push(`${label} (${url}): ${String(error)}`);
  }
  return undefined;
}

/** A source's entries, or undefined with an error when it can't be read or gives too few. */
async function readEntries<T>(
  label: string,
  url: string,
  parse: (text: string) => T[],
  min: number,
  errors: string[],
): Promise<T[] | undefined> {
  const text = await readText(label, url, errors);
  if (text === undefined) return undefined;
  let entries: T[];
  try {
    entries = parse(text);
  } catch (error) {
    errors.push(`${label} (${url}): ${String(error)}`);
    return undefined;
  }
  if (entries.length >= min) return entries;
  errors.push(
    `${label} (${url}): ${entries.length} entries found, fewer than the ${min} expected; its format may have changed`,
  );
  return undefined;
}

/** A model to ask a route about. */
export type Asked = { provider: Route; id: string };

/**
 * A verdict for each model on a plan or a gateway, reading only the sources those models need.
 * Every source that couldn't be read adds to `errors`, and its models are `unknown`.
 */
export async function readRoutes(
  asked: readonly Asked[],
  addresses: Partial<RouteAddresses>,
  now: number,
  errors: string[],
): Promise<(one: Asked) => Verdict> {
  const has = (route: Route) => asked.some((one) => one.provider === route);
  const verdicts = new Map<string, Verdict>();
  const keyOf = (one: Asked) => `${one.provider}/${one.id}`;
  const put = (route: Route, verdict: (id: string) => Verdict) => {
    for (const one of asked)
      if (one.provider === route) verdicts.set(keyOf(one), verdict(one.id));
  };

  const chatgpt = async () => {
    const page = addresses.chatgpt;
    if (!page || !has("chatgpt")) return;
    const catalogue = addresses.codexCatalogue
      ? await readEntries(
          "Codex's published catalogue",
          addresses.codexCatalogue,
          (text) => codexListed(JSON.parse(text)),
          MIN_ENTRIES.codexCatalogue,
          errors,
        )
      : undefined;
    const mark = openaiNames([
      ...asked.filter((one) => one.provider === "chatgpt").map(({ id }) => id),
      ...(catalogue ?? []).map(({ slug }) => slug),
    ]);
    const label = "OpenAI's Codex models page";
    const departures = await readEntries(
      label,
      page,
      (text) => {
        const read = departuresIn(text, mark);
        for (const heading of read.unread)
          errors.push(
            `${label} (${page}): "${heading}" names no model this can read; its format may have changed`,
          );
        return read.departures;
      },
      MIN_ENTRIES.chatgpt,
      errors,
    );
    put("chatgpt", (id) =>
      classifyChatgptPlan(id, now, { departures, catalogue }),
    );
  };

  const claude = async () => {
    const url = addresses["claude-plan"];
    if (!url || !has("claude-plan")) return;
    const label = "Anthropic's Claude Code models page";
    const page = await readText(label, url, errors);
    if (page === undefined) return;
    // The page may announce no removal at all, so its shape is held by the table that gives each
    // plan its default model.
    const plans = pageTables(page).some(({ rows }) =>
      rows.some(
        ([who = "", model = ""]) =>
          /\bPro\b.*\bMax\b/.test(who) && idsIn(claudeNames(model)).length > 0,
      ),
    );
    if (!plans) {
      errors.push(
        `${label} (${url}): no table giving the plans' default model; its format may have changed`,
      );
      return;
    }
    const { departures } = departuresIn(page, claudeNames, (sentence) =>
      /\bplans?\b/i.test(sentence),
    );
    put("claude-plan", (id) => classifyClaudePlan(id, departures));
  };

  const lists = (
    [
      ["openrouter", parseRouterList],
      ["trustedrouter", parseRouterList],
      ["cloudflare", parseCloudflare],
      ["privatemode", parsePrivatemode],
      ["xai", parseXaiModels],
    ] as const
  ).map(async ([route, parse]) => {
    const url = addresses[route];
    if (!url || !has(route)) return;
    const models = await readEntries<RouteModel>(
      `${route === "xai" ? "xAI" : routeLabel(route)}'s published models`,
      url,
      parse,
      MIN_ENTRIES[route],
      errors,
    );
    if (models) put(route, (id) => classifyListed(route, id, now, models));
  });

  const bedrock = asked
    .filter((one) => one.provider === "bedrock")
    .map(async (one) => {
      if (!addresses.bedrock) return;
      const url = bedrockCard(addresses.bedrock, one.id);
      const label = `AWS's model card for ${one.id}`;
      const card = await readText(label, url, errors);
      if (card === undefined) return;
      const verdict = classifyBedrock(one.id, now, card);
      if (verdict) verdicts.set(keyOf(one), verdict);
      else
        errors.push(
          `${label} (${url}): no lifecycle for that model; its format may have changed`,
        );
    });

  await Promise.all([chatgpt(), claude(), ...lists, ...bedrock]);
  return (one) =>
    verdicts.get(keyOf(one)) ?? { status: "unknown", said: "not read" };
}
