import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Request } from "playwright-core";
import { compile } from "tailwindcss";
import type { TokenCounts, TokenUsageReport } from "@/lib/api/generated/model";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Admin's Usage and a person's own Usage in Settings, in a real browser.
 *
 * An admin opens Usage from Admin's sidebar and reads the organization's totals as tiles, a bar
 * chart of each day stacked by the five largest people with the rest as Other, and every person
 * largest first, a page at a time. They switch to weeks and to teams, each asked of the server
 * again, and export the same days as a CSV file, told when the file stopped short. A member opens
 * their own in Settings, which asks only for theirs and offers Bots and models. Every step in light
 * and dark, in a wide window and at a phone's width: the page never scrolls sideways, every control
 * is whole inside the window, and a row's words are never under its numbers.
 *
 * The server is the one at the API's addresses: its reports are summed here from rows shaped like
 * the ones OpenBot keeps (one per model call: the person, their teams, the Bot, the model and the
 * counts), by the days, interval and grouping each request names, as getTokenUsage describes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/token-usage-screens-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as <step>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) =>
  new Date(Date.parse(`${today()}T00:00:00Z`) - days * DAY)
    .toISOString()
    .slice(0, 10);

/** The people the rows are for: seven, so five are charted and two are Other. */
const PEOPLE = [
  { id: "dana", name: "Dana Whitfield", email: "dana@northwind.example" },
  { id: "sam", name: "Sam Ortiz", email: "sam@northwind.example" },
  { id: "priya", name: "Priya Raman", email: "priya@northwind.example" },
  { id: "lee", name: "Lee Chen", email: "lee@northwind.example" },
  { id: "ana", name: "Ana Souza", email: "ana@northwind.example" },
  {
    id: "maximilian",
    name: "Maximilian Alexander Featherstonehaugh-Montgomery",
    email: "maximilian.featherstonehaugh@northwind.example",
  },
  { id: "jo", name: "Jo Park", email: "jo@northwind.example" },
] as const;
const TEAMS: Record<string, string> = {
  team_sales: "Sales",
  team_eng: "Engineering",
};
const BOTS: Record<string, string> = {
  atlas: "Atlas",
  scout: "Scout",
};

/** One row as OpenBot keeps it: who, where, and the counts, never what was said. */
type Row = {
  day: string;
  user: string | null;
  teams: string[];
  bot: string | null;
  provider: string | null;
  model: string | null;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  reported: boolean;
};

/** Twenty days of calls: each person on most days, more for the first people than the last. */
function rows(): Row[] {
  const kept: Row[] = [];
  for (let back = 0; back < 20; back += 1) {
    PEOPLE.forEach((person, rank) => {
      if ((back + rank) % 3 === 2) return;
      const weight = PEOPLE.length - rank;
      kept.push({
        day: daysAgo(back),
        user: person.id,
        teams:
          rank < 3
            ? ["team_sales"]
            : rank < 5
              ? ["team_eng", "team_sales"]
              : [],
        bot: rank % 2 === 0 ? "atlas" : "scout",
        provider: "anthropic",
        model: rank % 2 === 0 ? "claude-sonnet-4-5" : "claude-haiku-4-5",
        input: 1_200 * weight,
        cacheRead: 9_000 * weight,
        cacheWrite: 400 * weight,
        output: 800 * weight,
        reasoning: 100 * weight,
        reported: true,
      });
    });
  }
  // A run whose Bot reported nothing, for nobody.
  kept.push({
    day: daysAgo(1),
    user: null,
    teams: [],
    bot: "atlas",
    provider: null,
    model: null,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
    reported: false,
  });
  return kept;
}

const ZERO = (): TokenCounts => ({
  requests: 0,
  unreportedRequests: 0,
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
});

function add(counts: TokenCounts, row: Row) {
  counts.requests += 1;
  if (!row.reported) counts.unreportedRequests += 1;
  counts.inputTokens += row.input;
  counts.cacheReadTokens += row.cacheRead;
  counts.cacheWriteTokens += row.cacheWrite;
  counts.outputTokens += row.output;
  counts.reasoningTokens += row.reasoning;
  counts.totalTokens += row.input + row.cacheRead + row.cacheWrite + row.output;
}

/** The period a day falls in: itself, its week's Monday, or its month's first day. */
function periodOf(day: string, interval: string): string {
  if (interval === "month") return `${day.slice(0, 7)}-01`;
  if (interval === "week") {
    const at = new Date(`${day}T00:00:00Z`);
    const back = (at.getUTCDay() + 6) % 7;
    return new Date(at.getTime() - back * DAY).toISOString().slice(0, 10);
  }
  return day;
}

/** Each group's key for a row: one person, Bot or model, or each team the person was in. */
function keysOf(row: Row, groupBy: string): (string | null)[] {
  if (groupBy === "team") return row.teams.length ? row.teams : [null];
  if (groupBy === "bot") return [row.bot];
  if (groupBy === "model") return [row.model];
  return [row.user];
}

function nameOf(key: string | null, groupBy: string): string {
  if (key === null) return "";
  if (groupBy === "person")
    return PEOPLE.find((person) => person.id === key)?.name ?? key;
  if (groupBy === "team") return TEAMS[key] ?? key;
  if (groupBy === "bot") return BOTS[key] ?? key;
  return key;
}

/** How many groups a page of the fake server holds: fewer than there are people, so Show more shows. */
const PAGE = 6;

/** The report getTokenUsage answers for these rows and this request, summed as the server sums. */
function report(all: Row[], url: URL): TokenUsageReport {
  const to = url.searchParams.get("to") ?? today();
  const from = url.searchParams.get("from") ?? daysAgo(29);
  const interval = url.searchParams.get("interval") ?? "day";
  const groupBy = url.searchParams.get("groupBy") ?? "person";
  const person = url.searchParams.get("person");
  const kept = all.filter(
    (row) =>
      row.day >= from &&
      row.day <= to &&
      (person === null || row.user === (person === "me" ? "sam" : person)),
  );
  const totals = ZERO();
  for (const row of kept) add(totals, row);
  const groups = new Map<
    string | null,
    { totals: TokenCounts; people: Set<string> }
  >();
  for (const row of kept)
    for (const key of keysOf(row, groupBy)) {
      const group = groups.get(key) ?? { totals: ZERO(), people: new Set() };
      add(group.totals, row);
      if (row.user) group.people.add(row.user);
      groups.set(key, group);
    }
  const ranked = [...groups.entries()].sort(
    (a, b) =>
      b[1].totals.totalTokens - a[1].totals.totalTokens ||
      String(a[0]).localeCompare(String(b[0])),
  );
  const top = ranked.slice(0, 5).map(([key]) => key);
  const starts: string[] = [];
  for (let day = from; day <= to; ) {
    const start = periodOf(day, interval);
    if (!starts.includes(start)) starts.push(start);
    day = new Date(Date.parse(`${day}T00:00:00Z`) + DAY)
      .toISOString()
      .slice(0, 10);
  }
  const periods = starts.map((start) => {
    const inPeriod = kept.filter(
      (row) => periodOf(row.day, interval) === start,
    );
    const periodTotals = ZERO();
    for (const row of inPeriod) add(periodTotals, row);
    const byKey = new Map<string | null, number>();
    for (const row of inPeriod)
      for (const key of keysOf(row, groupBy))
        byKey.set(
          key,
          (byKey.get(key) ?? 0) +
            row.input +
            row.cacheRead +
            row.cacheWrite +
            row.output,
        );
    return {
      start,
      totals: periodTotals,
      groups: top.map((key) => ({ key, totalTokens: byKey.get(key) ?? 0 })),
      otherTokens: [...byKey.entries()]
        .filter(([key]) => !top.includes(key))
        .reduce((sum, [, value]) => sum + value, 0),
    };
  });
  const offset = Number(url.searchParams.get("cursor")?.replace("p", "") ?? 0);
  const page = ranked.slice(offset, offset + PAGE);
  return {
    from,
    to,
    people: new Set(kept.flatMap((row) => (row.user ? [row.user] : []))).size,
    totals,
    periods,
    groups: page.map(([key, group]) => ({
      key,
      name: nameOf(key, groupBy),
      email:
        groupBy === "person"
          ? (PEOPLE.find((one) => one.id === key)?.email ?? null)
          : null,
      provider: groupBy === "model" && key ? "anthropic" : null,
      people: group.people.size,
      totals: group.totals,
    })),
    nextCursor: offset + PAGE < ranked.length ? `p${offset + PAGE}` : null,
  };
}

type Answer = {
  status: number;
  json?: unknown;
  body?: string;
  headers?: Record<string, string>;
};

/** One organization as the server keeps it, for one page. */
class World {
  readonly rows = rows();
  /** Every report and export asked for, by its query. */
  reports: URLSearchParams[] = [];
  exports: URLSearchParams[] = [];
  constructor(readonly persona: "admin" | "member") {}

  answer(request: Request): Answer {
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === `${ORGANIZATION}/deployment`)
      return {
        status: 200,
        json: { ...deploymentBody({ edition: "team" }), tokenUsage: true },
      };
    if (path === `${ORGANIZATION}/people/me`) {
      const me = this.persona === "admin" ? PEOPLE[0] : PEOPLE[1];
      return {
        status: 200,
        json: {
          person: personBody({
            ...me,
            role: this.persona === "admin" ? "admin" : "member",
          }),
          openbotVersion: "v1.2.0",
        },
      };
    }
    if (path === `${ORGANIZATION}/token-usage`) {
      this.reports.push(url.searchParams);
      // Everybody's is an admin's; a member reads only their own.
      if (this.persona === "member" && url.searchParams.get("person") !== "me")
        return { status: 403, json: { detail: "Only an admin can do that." } };
      return { status: 200, json: report(this.rows, url) };
    }
    if (path === `${ORGANIZATION}/token-usage/export`) {
      this.exports.push(url.searchParams);
      return {
        status: 200,
        body: "periodStart,personId,personName,personEmail,teams,botId,botName,provider,model,requests,inputTokens,cacheReadTokens,cacheWriteTokens,outputTokens,reasoningTokens,totalTokens\n2026-12-01,dana,Dana Whitfield,dana@northwind.example,Sales,atlas,Atlas,anthropic,claude-sonnet-4-5,1,8400,63000,2800,5600,700,79800\n",
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="token-usage.csv"',
          "openbot-export-truncated": "50000",
        },
      };
    }
    if (path === `${ORGANIZATION}/model-catalogue`)
      return {
        status: 200,
        json: {
          provider: "anthropic",
          source: "anthropic",
          exposure: "allowed",
          default: "claude-sonnet-4-5",
          listed: true,
          choosable: true,
          imageModels: [],
          imageModel: null,
          models: [
            {
              id: "claude-sonnet-4-5",
              label: "Claude Sonnet 4.5",
              vendor: "anthropic",
            },
            {
              id: "claude-haiku-4-5",
              label: "Claude Haiku 4.5",
              vendor: "anthropic",
            },
          ],
        },
      };
    if (
      path === `${ORGANIZATION}/organizations` ||
      path === "/api/v2/organizations"
    )
      return {
        status: 200,
        json: {
          organizations: [
            {
              id: "default",
              name: "Northwind",
              slug: "default",
              role: "admin",
            },
          ],
          nextCursor: null,
        },
      };
    return { status: 404, json: { detail: "Not found." } };
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "token-usage-screens.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** A page at `path`, served by `world`, once `ready` says it is there to look at. */
async function open(
  world: World,
  path: string,
  engine: string,
  theme: Theme,
  window: Window,
  ready: (page: Page) => Promise<unknown>,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    acceptDownloads: true,
    locale: "en-US",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, pathname.split("/").pop() ?? "");
    if (pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (pathname.startsWith("/api/")) {
      const { status, json, body, headers } = world.answer(route.request());
      if (body !== undefined)
        return route.fulfill({ status, body, ...(headers ? { headers } : {}) });
      return json === undefined
        ? route.fulfill({ status })
        : route.fulfill({ status, json });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await ready(page);
  await restyle(page);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Styles what the page draws now: a click drew something the last stylesheet was not built for. */
async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...(element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean),
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

/** What a person would see wrong: sideways scroll, a control cut off, words under a number. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(element).visibility !== "hidden" &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [
      ...document.querySelectorAll("button, a, [role=combobox], [role=tab]"),
    ]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const numbers = actions.getBoundingClientRect();
      const apart =
        words.right <= numbers.left + 0.5 ||
        numbers.right <= words.left + 0.5 ||
        words.bottom <= numbers.top + 0.5 ||
        numbers.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    // Every tile and the chart whole inside the column.
    const outside = [
      ...document.querySelectorAll(
        "[data-slot=usage-tile], [data-slot=usage-chart]",
      ),
    ]
      .filter((box) => !inside(box.getBoundingClientRect()))
      .map((box) => box.getAttribute("data-slot") ?? "");
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      outside,
    };
  });
}

const FINE = { sideways: false, cut: [], overlapping: [], outside: [] };

/** Looks at what the page shows now: saved when screenshots are asked for, and held to FINE. */
async function look(page: Page, name: string) {
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
  }
  expect(await measured(page)).toEqual(FINE);
}

/** A tile's figure, and the exact count it says when pointed at. */
async function tile(page: Page, label: string) {
  const box = page.locator("[data-slot=usage-tile]").filter({ hasText: label });
  const figure = box.locator("span[title]");
  return {
    shown: (await figure.textContent())?.trim(),
    exact: await figure.getAttribute("title"),
  };
}

const usageRows = (page: Page) => page.locator("[data-usage-group]");

describe.skipIf(!asked)("token usage", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE]) {
        const tag = `${engine}-${theme}-${window.width}`;

        test(`an admin reads the organization's usage, by day and by person, in ${tag}`, async () => {
          const world = new World("admin");
          const page = await open(
            world,
            "/admin/usage",
            engine,
            theme,
            window,
            (one) => one.getByText("Total tokens").waitFor(),
          );
          try {
            await usageRows(page).first().waitFor();
            await restyle(page);
            // The last 30 days by day, everybody's, people first.
            const first = world.reports[0];
            expect(first?.get("interval")).toBe("day");
            expect(first?.get("groupBy")).toBe("person");
            expect(first?.get("person")).toBeNull();
            expect(first?.get("to")).toBe(today());
            expect(first?.get("from")).toBe(daysAgo(29));

            // The tiles are the server's totals: compact, and exact when pointed at.
            const answered = report(world.rows, new URL(`${ORIGIN}/?${first}`));
            const total = await tile(page, "Total tokens");
            expect(total.exact).toBe(
              answered.totals.totalTokens.toLocaleString("en-US"),
            );
            expect(total.shown).toBe(
              new Intl.NumberFormat("en-US", {
                notation: "compact",
                maximumFractionDigits: 1,
              }).format(answered.totals.totalTokens),
            );
            expect((await tile(page, "People")).shown).toBe("7");
            await page
              .getByText("1 request didn't say how many tokens it used.")
              .waitFor();

            // A bar for each day the people used, stacked by five people and Other.
            const legend = page.locator("[data-slot=chart-legend]");
            for (const name of [
              ...PEOPLE.slice(0, 5).map((one) => one.name),
              "Other",
            ])
              await legend.getByText(name, { exact: true }).waitFor();
            await expectSettled(() =>
              page.locator(".recharts-bar-rectangle").count(),
            ).toBeGreaterThan(20);

            // Largest first, a page at a time, each with its share of the whole.
            await expectSettled(() => usageRows(page).count()).toBe(PAGE);
            const top = usageRows(page).first();
            await expectSettled(() => top.textContent()).toContain(
              PEOPLE[0].name,
            );
            await expectSettled(() => top.textContent()).toContain(
              PEOPLE[0].email,
            );
            await expectSettled(() => top.textContent()).toMatch(/\d+(\.\d)?%/);
            await look(page, `usage-admin-${tag}`);

            await page.getByRole("button", { name: "Show more" }).click();
            await usageRows(page).nth(PAGE).waitFor();
            // Every person, and OpenBot's own work, which was for nobody.
            await expectSettled(() => usageRows(page).count()).toBe(
              PEOPLE.length + 1,
            );
            await usageRows(page).filter({ hasText: "OpenBot" }).waitFor();
            expect(world.reports.at(-1)?.get("cursor")).toBe(`p${PAGE}`);
          } finally {
            await page.context().close();
          }
        }, 90_000);

        test(`an admin switches to weeks and teams, and exports the same days, in ${tag}`, async () => {
          const world = new World("admin");
          const page = await open(
            world,
            "/admin/usage",
            engine,
            theme,
            window,
            (one) => one.getByText("Total tokens").waitFor(),
          );
          try {
            await page.getByRole("tab", { name: "Week" }).click();
            await page.waitForFunction(() =>
              location.search.includes("interval=week"),
            );
            await page.getByRole("combobox", { name: "Group by" }).click();
            await page.getByRole("option", { name: "By team" }).click();
            await page
              .getByText("A person in two teams counts in both", {
                exact: false,
              })
              .waitFor();
            const asked = world.reports.at(-1);
            expect(asked?.get("interval")).toBe("week");
            expect(asked?.get("groupBy")).toBe("team");
            // Sales, Engineering, and the people in no team.
            await usageRows(page).filter({ hasText: "No team" }).waitFor();
            await expectSettled(() => usageRows(page).count()).toBe(3);
            await restyle(page);
            await look(page, `usage-admin-teams-${tag}`);

            // The export asks for the same days and interval, and says when the file stopped short.
            const download = page.waitForEvent("download");
            await page.getByRole("button", { name: "Export CSV" }).click();
            const file = await download;
            expect(file.suggestedFilename()).toBe(
              `token-usage-${asked?.get("from")}-to-${asked?.get("to")}.csv`,
            );
            const exported = world.exports.at(-1);
            expect(exported?.get("from")).toBe(asked?.get("from") ?? null);
            expect(exported?.get("interval")).toBe("week");
            expect(exported?.get("person")).toBeNull();
            await page
              .getByText("The file has the first 50,000 rows", { exact: false })
              .waitFor();
          } finally {
            await page.context().close();
          }
        }, 90_000);

        test(`by model over a year, months name their year and a group with no tokens draws no bar, in ${tag}`, async () => {
          const world = new World("admin");
          const page = await open(
            world,
            "/admin/usage?range=12m&groupBy=model",
            engine,
            theme,
            window,
            (one) => one.getByText("Total tokens").waitFor(),
          );
          try {
            const unnamed = usageRows(page).filter({
              hasText: "Model not reported",
            });
            await unnamed.waitFor();
            expect(world.reports.at(-1)?.get("interval")).toBe("month");
            // The run that reported nothing says so, rather than "0 input · 0 output".
            await expectSettled(() => unnamed.textContent()).toContain(
              "1 request didn't say how many tokens it used",
            );
            await expectSettled(() => unnamed.textContent()).not.toContain(
              "0 input",
            );
            // It drew no bar, so the legend doesn't name it.
            const legend = page.locator("[data-slot=chart-legend]");
            await legend
              .getByText("Claude Sonnet 4.5", { exact: true })
              .waitFor();
            await expectSettled(() =>
              legend.getByText("Model not reported").count(),
            ).toBe(0);
            // "Dec 26" under a month's bar read as the 26th of December: a month names its year.
            // The axis' ticks that are not figures: the bottom axis, the side one being counts.
            const ticks = (
              await page
                .locator("[data-slot=usage-chart] svg text")
                .allTextContents()
            )
              .map((tick) => tick.trim())
              .filter((tick) => /[A-Za-z]{3}/.test(tick));
            expect(ticks.length).toBeGreaterThan(0);
            for (const tick of ticks)
              expect(tick).toMatch(/^[A-Z][a-z]{2}\s\d{4}$/);
          } finally {
            await page.context().close();
          }
        }, 90_000);

        test(`a member reads their own usage in Settings, by Bot or model, in ${tag}`, async () => {
          const world = new World("member");
          const page = await open(
            world,
            "/settings/usage",
            engine,
            theme,
            window,
            (one) => one.getByText("Total tokens").waitFor(),
          );
          try {
            await usageRows(page).first().waitFor();
            await restyle(page);
            // Only theirs is asked for, grouped by Bot.
            expect(
              world.reports.every((query) => query.get("person") === "me"),
            ).toBe(true);
            expect(world.reports[0]?.get("groupBy")).toBe("bot");
            expect((await tile(page, "Requests")).shown).toBeTruthy();
            await usageRows(page).filter({ hasText: "Scout" }).waitFor();
            await look(page, `usage-member-${tag}`);

            await page.getByRole("combobox", { name: "Group by" }).click();
            await page.getByRole("option").first().waitFor();
            await expectSettled(() =>
              page.getByRole("option").allTextContents(),
            ).toEqual(["By Bot", "By model"]);
            await page.getByRole("option", { name: "By model" }).click();
            // A model by the name its provider lists it under.
            await usageRows(page)
              .filter({ hasText: "Claude Haiku 4.5" })
              .waitFor();
          } finally {
            await page.context().close();
          }
        }, 90_000);
      }
});
