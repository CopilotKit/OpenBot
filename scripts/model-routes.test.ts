import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_LOCK, replacementOf } from "../shared/model-lock";
import { buildLock, retiredByProvider } from "./model-compat";
import {
  alertLine,
  failing,
  handedOnly,
  recordedSource,
  renderReport,
  retiredModels,
  run,
  shippedModels,
} from "./model-lifecycle";
import {
  type Asked,
  claudeNames,
  departuresIn,
  LISTED_ROUTES,
  openaiNames,
  type RouteAddresses,
  readRoutes,
} from "./model-routes";

// It serves pages over loopback (scripts/test-timeouts.ts): well over its slowest test.
setDefaultTimeout(15_000);

/*
 * What each route's provider published, as it served it. OpenAI's Codex models page is its Markdown
 * form on 2026-12-18 (web.archive.org/web/20261218102818), whole; Codex's catalogue is the file in
 * openai/codex since 2026-12-11, cut to the fields read: it still lists gpt-5.6-terra. The rest were read on 2026-12-29
 * and cut to what the check reads.
 */
const PAGES = join(import.meta.dir, "fixtures/model-routes");
const LISTS = join(import.meta.dir, "fixtures/model-lifecycle");
const DECEMBER = Date.parse("2026-12-18T12:00:00Z");
const PLAN_PAGE = "chatgpt-models-2026-12-18.md";
const planPage = readFileSync(join(PAGES, PLAN_PAGE), "utf8");

const FILES: Record<keyof RouteAddresses, string> = {
  chatgpt: PLAN_PAGE,
  codexCatalogue: "codex-models-2026-12-11.json",
  "claude-plan": "claude-code-models.md",
  xai: "xai-models.md",
  openrouter: "openrouter-models.json",
  trustedrouter: "trustedrouter-models.json",
  cloudflare: "cloudflare-models.md",
  privatemode: "privatemode-models.html",
  bedrock: "",
};

/** Serves the pages; `changed` replaces one page's text, or its answer. */
let changed: Record<string, string | Response> = {};
afterEach(() => {
  changed = {};
});
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const [, folder, name = ""] = new URL(request.url).pathname.split("/");
    const instead = changed[name];
    if (instead instanceof Response) return instead.clone();
    if (instead !== undefined) return new Response(instead);
    return new Response(
      readFileSync(join(folder === "lists" ? LISTS : PAGES, name), "utf8"),
    );
  },
});
const base = `http://127.0.0.1:${server.port}`;
const routes = Object.fromEntries(
  Object.entries(FILES).map(([route, file]) => [
    route,
    `${base}/routes${file ? `/${file}` : ""}`,
  ]),
) as RouteAddresses;

/** The plans' own pages; a gateway's default can move without touching these tests. */
const planRoutes: Partial<RouteAddresses> = {
  chatgpt: routes.chatgpt,
  codexCatalogue: routes.codexCatalogue,
  "claude-plan": routes["claude-plan"],
};

/** The lock's ChatGPT plan as it stood in December, before the check read the plan's own page. */
const dir = mkdtempSync(join(tmpdir(), "model-routes-"));
const decemberLock = join(dir, "model-lock.json");
const DECEMBER_PLAN = [
  "gpt-5.5",
  "gpt-5.6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-6-sol",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
];
writeFileSync(
  decemberLock,
  JSON.stringify({
    checkedAt: "2026-12-12",
    engines: {
      "agent-langgraph-agui": {
        clients: {},
        providers: { chatgpt: { verified: DECEMBER_PLAN, refused: {} } },
      },
    },
  }),
);
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await server.stop(true);
});

const catalogues = JSON.parse(
  readFileSync(join(LISTS, "catalogues.json"), "utf8"),
);
const TERRA = "gpt-5.6-terra";
/** A deployment's own package, whose Bots start on the model OpenAI's API still serves. */
const TENANT = "tenants/acme/model.yaml";
const check = (
  options: {
    now?: number;
    locks?: string[];
    routes?: Partial<RouteAddresses>;
  } = {},
) =>
  run({
    source: recordedSource(catalogues),
    now: options.now ?? DECEMBER,
    locks: options.locks ?? [decemberLock],
    pages: {
      openai: `${base}/lists/openai-deprecations-2026-12-16.md`,
      anthropic: `${base}/lists/anthropic-deprecations.md`,
      google: `${base}/lists/google-deprecations-2026-12-16.md`,
    },
    defaults: [{ model: `openai/${TERRA}`, where: TENANT }],
    routes: options.routes ?? planRoutes,
  });

test("gpt-5.6-terra leaving ChatGPT plans in December is named, with its route, its date, its replacement and every place", async () => {
  // The API's lists alone, which is all the check read then: gpt-5.6-terra is current, and no line.
  const before = await check({ routes: {} });
  expect(before.rows.filter((row) => row.id === TERRA && failing(row))).toEqual(
    [],
  );
  expect(alertLine(before)).not.toContain(TERRA);

  const report = await check();
  expect(report.errors).toEqual([]);
  const on = (provider: string) =>
    report.rows.find((row) => row.provider === provider && row.id === TERRA);
  const plan = on("chatgpt");
  expect(plan).toMatchObject({ status: "retired", date: "2026-12-02" });
  expect(plan && failing(plan)).toBe(true);
  expect(replacementOf(plan?.said ?? "")).toBe("gpt-6.1-terra");
  expect(plan?.where).toEqual(["model lock: agent-langgraph-agui"]);
  expect(plan?.handed).toContain(TENANT);
  // An API key keeps it.
  expect(on("openai")?.status).toBe("active");

  // The one line #staging-alerts gets.
  const line = alertLine(report);
  expect(line).toContain(
    "gpt-5.6-terra on ChatGPT plan (retired 2026-12-02, use gpt-6.1-terra; named in model lock (1): agent-langgraph-agui",
  );
  expect(line).toContain(TENANT);
  // The two others the page says left, and nothing it doesn't.
  expect(
    report.rows
      .filter((row) => row.provider === "chatgpt" && row.status === "retired")
      .map((row) => row.id),
  ).toEqual(["gpt-5.5", "gpt-5.6-sol", TERRA]);
});

test("a removal the page announces ahead of time fails a default with the days still in hand", async () => {
  changed = {
    [PLAN_PAGE]: planPage.replaceAll("December 2, 2026", "January 20, 2027"),
  };
  const report = await check();
  const row = report.rows.find(
    (one) => one.provider === "chatgpt" && one.id === TERRA,
  );
  expect(row).toMatchObject({ status: "deprecated", date: "2027-01-20" });
  expect(row && failing(row)).toBe(true);
  // Not refused before its day.
  expect(retiredModels(report).chatgpt?.[TERRA]).toBeUndefined();
});

test("once the lock refuses it on a plan, the places that still hand it over are listed and the check passes", async () => {
  const report = await check({ locks: [] });
  const terra = report.rows.find(
    (row) => row.provider === "chatgpt" && row.id === TERRA,
  );
  expect(terra && handedOnly(terra)).toBe(true);
  expect(
    report.rows.filter(
      (row) =>
        row.provider === "chatgpt" && row.status === "retired" && failing(row),
    ),
  ).toEqual([]);
  expect(renderReport(report)).toContain(
    "### Defaults a ChatGPT plan is handed and can't run",
  );
});

test("the lock refuses what left the plan, keeps it refused, and never calls the ID itself retired", async () => {
  const retired = retiredModels(await check());
  const december = JSON.parse(readFileSync(decemberLock, "utf8"));
  const pairOf = (lock: ReturnType<typeof buildLock>) =>
    lock.engines["agent-langgraph-agui"]?.providers.chatgpt;
  const next = buildLock(december, [], "2026-12-18", retired);
  expect(pairOf(next)?.verified).not.toContain(TERRA);
  const words = pairOf(next)?.refused[TERRA] ?? "";
  expect(replacementOf(words)).toBe("gpt-6.1-terra");
  expect(retiredByProvider(words)).toBe(false);
  // Codex's catalogue goes on listing it, so a later run that reads only that passes it.
  const later = buildLock(
    next,
    [
      {
        results: [
          {
            harness: "agent-langgraph-agui",
            tag: "latest",
            provider: "ChatGPT plan",
            providerId: "chatgpt",
            model: TERRA,
            status: "pass",
            detail: "OK",
          },
        ],
      },
    ],
    "2026-12-19",
  );
  expect(pairOf(later)?.refused[TERRA]).toBe(words);
  // What ships today.
  const today = MODEL_LOCK.engines["agent-langgraph-agui"]?.providers.chatgpt;
  for (const id of ["gpt-5.5", "gpt-5.6-sol", TERRA]) {
    expect(today?.verified).not.toContain(id);
    expect(today?.refused[id]).toStartWith("This model left ChatGPT plans on ");
  }
});

/** One model on each route, pinned here so a default that moves changes no test. */
const ASKED: Asked[] = [
  { provider: "chatgpt", id: "gpt-6.2-sol" },
  { provider: "claude-plan", id: "claude-sonnet-4-6" },
  { provider: "claude-plan", id: "claude-opus-5-6" },
  { provider: "xai", id: "grok-4.7" },
  { provider: "openrouter", id: "anthropic/claude-sonnet-5.5" },
  { provider: "trustedrouter", id: "anthropic/claude-sonnet-5.5" },
  { provider: "cloudflare", id: "openai/gpt-5.5" },
  { provider: "privatemode", id: "glm-latest" },
  { provider: "bedrock", id: "global.anthropic.claude-sonnet-5-5" },
];
const CARD = "model-card-anthropic-claude-sonnet-5-5.md";
/** Every route's answer on a day, with some pages replaced. */
async function ask(now: number, pages: typeof changed = {}) {
  changed = pages;
  const errors: string[] = [];
  const said = await readRoutes(ASKED, routes, now, errors);
  const verdicts = Object.fromEntries(
    ASKED.map((one) => [`${one.provider}: ${one.id}`, said(one)]),
  );
  return { errors, verdicts };
}

test("each plan and gateway is read on its own list", async () => {
  const { errors, verdicts } = await ask(DECEMBER);
  expect(errors).toEqual([]);
  expect(
    Object.fromEntries(
      Object.entries(verdicts).map(([name, { status }]) => [name, status]),
    ),
  ).toEqual({
    "chatgpt: gpt-6.2-sol": "active",
    "claude-plan: claude-sonnet-4-6": "deprecated",
    // Nobody publishes that a Claude plan has it, so it isn't called current.
    "claude-plan: claude-opus-5-6": "unknown",
    "xai: grok-4.7": "active",
    "openrouter: anthropic/claude-sonnet-5.5": "active",
    "trustedrouter: anthropic/claude-sonnet-5.5": "active",
    "cloudflare: openai/gpt-5.5": "active",
    "privatemode: glm-latest": "active",
    "bedrock: global.anthropic.claude-sonnet-5-5": "active",
  });
  expect(verdicts["claude-plan: claude-sonnet-4-6"]?.date).toBe("2026-12-17");
});

test("every route a connection's default names is checked, a tenant package's model on both of its routes", () => {
  const shipped = shippedModels(join(import.meta.dir, ".."));
  expect(
    [...new Set<string>(shipped.map((one) => one.provider))].sort(),
  ).toEqual(
    [
      ...["anthropic", "chatgpt", "google", "openai", "xai"],
      ...["claude-plan", ...LISTED_ROUTES],
    ].sort(),
  );
  const where = "examples/fintech/model.yaml";
  const model = /default_model:\s*"?([\w.-]+)/.exec(
    readFileSync(join(import.meta.dir, "..", where), "utf8"),
  )?.[1];
  const on = (provider: string) =>
    shipped.find((one) => one.provider === provider && one.id === model);
  expect(on("openai")?.where).toContain(where);
  expect(on("chatgpt")?.handed).toContain(where);
});

test("a gateway that drops a model, or dates its end, says so", async () => {
  const id = "anthropic/claude-sonnet-5.5";
  const list = JSON.parse(
    readFileSync(join(PAGES, FILES.openrouter), "utf8"),
  ) as { data: { id: string }[] };
  const { verdicts } = await ask(DECEMBER, {
    [FILES.openrouter]: JSON.stringify({
      data: list.data.map((row) =>
        row.id === id ? { ...row, expiration_date: "2027-02-01" } : row,
      ),
    }),
    [FILES.trustedrouter]: readFileSync(
      join(PAGES, FILES.trustedrouter),
      "utf8",
    ).replaceAll(id, "anthropic/other"),
    [CARD]: readFileSync(join(PAGES, CARD), "utf8").replace(
      "lifecycle:** Active",
      "lifecycle:** Legacy",
    ),
  });
  expect(verdicts[`openrouter: ${id}`]).toMatchObject({
    status: "deprecated",
    date: "2027-02-01",
  });
  expect(verdicts[`trustedrouter: ${id}`]?.status).toBe("missing");
  expect(verdicts["bedrock: global.anthropic.claude-sonnet-5-5"]?.status).toBe(
    "closed",
  );
});

test("a list that can't be read, or that changed shape, is an error naming its address, on every route", async () => {
  for (const file of [...Object.values(FILES).filter(Boolean), CARD])
    for (const [how, answer] of [
      ["gone", new Response("Not found", { status: 404 })],
      ["another page", "<!doctype html><html><body>Welcome</body></html>"],
    ] as const) {
      const { errors } = await ask(DECEMBER, { [file]: answer });
      expect(errors, `${file}: ${how}`).toHaveLength(1);
      expect(errors[0], `${file}: ${how}`).toContain(file);
    }
  // A heading about a retirement whose text no longer names the models.
  changed = {
    [PLAN_PAGE]: planPage.replace(
      /(## GPT-5\.6 Sol and Terra retirement\n)[\s\S]*?(?=\n## )/,
      "$1\nSee the announcement.\n",
    ),
  };
  const report = await check();
  expect(report.errors.join()).toContain(
    '"GPT-5.6 Sol and Terra retirement" names no model',
  );
  // An error is what the daily run fails on and posts.
  expect(alertLine(report)).toContain(PLAN_PAGE);
});

test("a page's own wording: what left, not what replaces it or what isn't affected", () => {
  const { departures, unread } = departuresIn(planPage, openaiNames([]));
  expect(unread).toEqual([]);
  const left = Object.fromEntries(
    departures.map((one) => [one.id, [one.date, one.replacement]]),
  );
  expect(left).toMatchObject({
    "gpt-5.6-sol": ["2026-12-02", "gpt-6.2-sol"],
    "gpt-5.6-terra": ["2026-12-02", "gpt-6.1-terra"],
    "gpt-5.5": ["2026-10-14", "gpt-6.2-sol"],
    "gpt-5.4": ["2026-08-31", "gpt-6-sol"],
    "gpt-5.4-mini": ["2026-08-31", "gpt-6-luna"],
  });
  for (const id of ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna"])
    expect(left[id], id).toBeUndefined();
  expect(claudeNames("Sonnet 4.6 and Claude Opus 5, claude-opus-5-6")).toBe(
    "⟦claude-sonnet-4-6⟧ and ⟦claude-opus-5⟧, ⟦claude-opus-5-6⟧",
  );
});
