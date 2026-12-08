/**
 * A small read-only data app for the CI test: made-up sales data in SQLite, served over MCP with the
 * same four tools and result shape as the sample RevOps data app the live eval uses (list_tables,
 * describe_table, get_metric_definitions, run_sql; every result carries a `source` block; rows as
 * objects; an error is `isError` with one sentence). Every tool says it only reads (`readOnlyHint`).
 *
 * The figures are fixed, so the answers are known (`KNOWN`). "Today" for this data is 2026-10-15:
 * last quarter is 2026-Q3.
 *
 * Served with `@copilotkit/aimock`'s MCP server, the protocol implementation the repository's other
 * MCP fixtures use (scripts/mock-knowledge-mcp.ts).
 */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCPMock } from "@copilotkit/aimock/mcp";

export const FIXTURE_TODAY = new Date("2026-10-15T16:00:00Z");

const REGIONS = ["North America", "EMEA", "APJ", "LATAM"] as const;
const MONTHS = [
  "2026-04",
  "2026-05",
  "2026-06",
  "2026-07",
  "2026-08",
  "2026-09",
];
/** Won bookings per region and month, one deal each. */
const WON: Record<(typeof REGIONS)[number], number[]> = {
  "North America": [410000, 380000, 450000, 395000, 420000, 465000],
  EMEA: [300000, 310000, 290000, 360000, 385000, 410000],
  APJ: [150000, 170000, 160000, 140000, 155000, 175000],
  LATAM: [90000, 85000, 95000, 80000, 70000, 65000],
};
/** One lost deal a month, which bookings must leave out. */
const LOST_AMOUNT = 999000;

/** The answers, as the data holds them. */
export const KNOWN = {
  q3ByRegion: [
    { region: "North America", bookings: 1280000 },
    { region: "EMEA", bookings: 1155000 },
    { region: "APJ", bookings: 470000 },
    { region: "LATAM", bookings: 215000 },
  ],
  q3Total: 3120000,
  q2Total: 2890000,
  q3ByMonth: [
    { month: "2026-07", bookings: 975000 },
    { month: "2026-08", bookings: 1030000 },
    { month: "2026-09", bookings: 1115000 },
  ],
} as const;

const SOURCE = {
  label: "Fixture sales data (made up)",
  dataset: "sales (fixture)",
  isSampleData: true,
  currency: "USD",
  today: "2026-10-15",
  coverage: "Closed deals from 2026-04-01 to 2026-09-30.",
};

const quarterOf = (month: string) =>
  `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5, 7)) / 3)}`;

/** The database file, written once and then opened read-only. */
function build(dir: string): Database {
  const path = join(dir, "sales.sqlite");
  const writer = new Database(path, { create: true });
  writer.run(
    "CREATE TABLE fct_opportunity (id INTEGER PRIMARY KEY, region TEXT, close_date TEXT, close_quarter TEXT, amount_acv REAL, is_won INTEGER)",
  );
  const insert = writer.prepare(
    "INSERT INTO fct_opportunity (region, close_date, close_quarter, amount_acv, is_won) VALUES (?, ?, ?, ?, ?)",
  );
  MONTHS.forEach((month, index) => {
    for (const region of REGIONS)
      insert.run(
        region,
        `${month}-15`,
        quarterOf(month),
        WON[region][index] as number,
        1,
      );
    insert.run("EMEA", `${month}-20`, quarterOf(month), LOST_AMOUNT, 0);
  });
  writer.close();
  return new Database(path, { readonly: true });
}

const DESCRIBED = {
  name: "fct_opportunity",
  description: "One row per closed deal.",
  columns: [
    {
      name: "region",
      type: "TEXT",
      unit: null,
      description: "Sales region: North America, EMEA, APJ or LATAM.",
    },
    {
      name: "close_date",
      type: "TEXT",
      unit: null,
      description: "The day the deal closed, 'YYYY-MM-DD'.",
    },
    {
      name: "close_quarter",
      type: "TEXT",
      unit: null,
      description: "The quarter it closed, '2026-Q3'.",
    },
    {
      name: "amount_acv",
      type: "REAL",
      unit: "USD",
      description: "Annual contract value.",
    },
    {
      name: "is_won",
      type: "INTEGER",
      unit: "flag (1 = yes, 0 = no)",
      description: "1 when won.",
    },
  ],
};

const METRICS = [
  {
    id: "bookings",
    name: "Bookings",
    description: "Closed-won ACV, by close quarter.",
    grain: "quarter",
    sql: "SELECT close_quarter AS quarter, SUM(amount_acv) AS bookings FROM fct_opportunity WHERE is_won = 1 GROUP BY close_quarter ORDER BY close_quarter",
  },
];

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export type FixtureApp = { url: string; stop: () => Promise<void> };

/** Serves the fixture on 127.0.0.1 at a free port. */
export async function startFixtureApp(): Promise<FixtureApp> {
  const dir = mkdtempSync(join(tmpdir(), "bi-eval-fixture-"));
  const db = build(dir);
  const mock = new MCPMock({ host: "127.0.0.1", port: 0 });
  const tool = (def: Record<string, unknown>) =>
    mock.addTool({ ...def, annotations: READ_ONLY } as never);
  const answer = (body: object) => JSON.stringify({ source: SOURCE, ...body });

  tool({
    name: "list_tables",
    description: "List every table with what it holds. Start here.",
    inputSchema: { type: "object", properties: {} },
  });
  mock.onToolCall("list_tables", () =>
    answer({
      tables: [
        {
          name: DESCRIBED.name,
          description: DESCRIBED.description,
          rowCount: MONTHS.length * 5,
        },
      ],
    }),
  );
  tool({
    name: "describe_table",
    description: "Show one table's columns, their types and units.",
    inputSchema: {
      type: "object",
      properties: { table: { type: "string" } },
      required: ["table"],
    },
  });
  mock.onToolCall("describe_table", (args) => {
    const table = (args as { table?: string })?.table;
    if (table !== DESCRIBED.name)
      throw new Error(`No table named ${table}. Tables: ${DESCRIBED.name}.`);
    return answer({ table: DESCRIBED });
  });
  tool({
    name: "get_metric_definitions",
    description:
      "The agreed definition of each business metric, with SQL that runs as-is.",
    inputSchema: {
      type: "object",
      properties: { metric_ids: { type: "array", items: { type: "string" } } },
    },
  });
  mock.onToolCall("get_metric_definitions", () => answer({ metrics: METRICS }));
  tool({
    name: "run_sql",
    description:
      "Run one read-only SQLite SELECT or WITH statement and get the rows back. Declare the period and filters it covers.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string" },
        date_range: { type: "string" },
        filters: { type: "array", items: { type: "string" } },
      },
      required: ["sql"],
    },
  });
  mock.onToolCall("run_sql", (args) => {
    const {
      sql = "",
      date_range,
      filters = [],
    } = (args ?? {}) as {
      sql?: string;
      date_range?: string;
      filters?: string[];
    };
    if (!/^\s*(select|with)\b/i.test(sql) || /;\s*\S/.test(sql))
      throw new Error(
        "SQL error: only read-only queries are allowed: send one SELECT or WITH statement.",
      );
    let rows: Record<string, unknown>[];
    try {
      rows = db.query(sql).all() as Record<string, unknown>[];
    } catch (error) {
      throw new Error(`SQL error: ${(error as Error).message}`);
    }
    return answer({
      query: { sql, dateRange: date_range ?? null, filters },
      rows,
      rowCount: rows.length,
    });
  });

  const url = await mock.start();
  return {
    url,
    stop: async () => {
      await mock.stop();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
