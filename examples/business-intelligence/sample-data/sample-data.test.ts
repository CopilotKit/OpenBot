/**
 * The SAMPLE RevOps data the Business Intelligence Bot demo reads, and the README's answers to it.
 *
 * A person checks the Bot's answer against the README's "Expected answers", so every figure there
 * is recomputed here from the committed CSVs, in plain TypeScript and without DuckDB, and must
 * match to the dollar. And the CSVs must be exactly what generate.ts writes, so regenerating them
 * never silently changes the answers.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { csvFiles } from "./generate";

const here = import.meta.dir;
const read = (path: string) => readFileSync(join(here, path), "utf8");

type Row = Record<string, string>;

function parseCsv(text: string): Row[] {
  const [header, ...lines] = text.trimEnd().split("\n");
  const columns = header.split(",");
  return lines.map((line) => {
    const cells = line.split(",");
    // The data has no quoted fields; a row that splits wrong is a change this parser must learn.
    expect(cells.length).toBe(columns.length);
    return Object.fromEntries(columns.map((c, i) => [c, cells[i]]));
  });
}

const deals = parseCsv(read("data/opportunities.csv"));
const amount = (row: Row) => Number(row.amount_usd);
const inRange = (date: string, from: string, to: string) =>
  date >= from && date <= to;
const Q3_2026: [string, string] = ["2026-07-01", "2026-09-30"];
const Q2_2026: [string, string] = ["2026-04-01", "2026-06-30"];
const Q3_2025: [string, string] = ["2025-07-01", "2025-09-30"];

const won = (row: Row, [from, to]: [string, string]) =>
  row.status === "Won" && inRange(row.close_date, from, to);
const sum = (rows: Row[]) =>
  rows.reduce((total, row) => total + amount(row), 0);
const bookings = (
  period: [string, string],
  keep: (row: Row) => boolean = () => true,
) => sum(deals.filter((row) => won(row, period) && keep(row)));

const money = (n: number) => `$${Math.abs(n).toLocaleString("en-US")}`;
const signedMoney = (n: number) => `${n < 0 ? "-" : "+"}${money(n)}`;
const percentChange = (now: number, before: number) => {
  const change = ((now - before) / before) * 100;
  return `${change < 0 ? "-" : "+"}${Math.abs(change).toFixed(1)}%`;
};

/** The rows of the README table after `<!-- expected:<name> -->`, keyed by their first cell. */
function readmeTable(name: string): Map<string, string[]> {
  const readme = read("README.md");
  const marker = `<!-- expected:${name} -->`;
  const start = readme.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const lines = readme
    .slice(start + marker.length)
    .trimStart()
    .split("\n");
  const table: string[] = [];
  for (const line of lines) {
    if (!line.startsWith("|")) break;
    table.push(line);
  }
  const rows = new Map<string, string[]>();
  // Past the header and the separator.
  for (const line of table.slice(2)) {
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim().replaceAll("**", "").replaceAll("`", ""));
    rows.set(cells[0], cells.slice(1));
  }
  return rows;
}

function expectTable(name: string, computed: [string, string[]][]) {
  const readme = readmeTable(name);
  expect([...readme.keys()]).toEqual(computed.map(([label]) => label));
  for (const [label, cells] of computed) {
    expect({ table: name, row: label, cells: readme.get(label) }).toEqual({
      table: name,
      row: label,
      cells,
    });
  }
}

const REGIONS = ["North America", "EMEA", "APAC", "LATAM"];
const PRODUCTS = [
  "Privileged Access",
  "Endpoint Privilege",
  "Secure Remote Access",
  "Identity Threat Detection",
];

describe("the sample RevOps data", () => {
  test("generate.ts writes the committed CSVs, byte for byte", () => {
    for (const [name, content] of Object.entries(csvFiles())) {
      expect({ file: name, same: content === read(`data/${name}`) }).toEqual({
        file: name,
        same: true,
      });
    }
  });

  test("the README's expected answers are the CSVs' answers, to the dollar", () => {
    // (a) Bookings by region, Q3 2026 against Q2 2026.
    const regionRow = (
      label: string,
      keep: (row: Row) => boolean,
    ): [string, string[]] => {
      const now = bookings(Q3_2026, keep);
      const before = bookings(Q2_2026, keep);
      return [
        label,
        [
          money(now),
          money(before),
          signedMoney(now - before),
          percentChange(now, before),
        ],
      ];
    };
    expectTable("bookings-by-region", [
      ...REGIONS.map((region) =>
        regionRow(region, (row) => row.region === region),
      ),
      regionRow("Total", () => true),
    ]);

    // (b) The headline: the quarter against the one before and the same quarter last year.
    const total = bookings(Q3_2026);
    const headline = (
      label: string,
      period: [string, string],
    ): [string, string[]] => {
      const before = bookings(period);
      return [
        label,
        [
          money(before),
          money(total),
          signedMoney(total - before),
          percentChange(total, before),
        ],
      ];
    };
    expectTable("headline", [
      headline("Q2 2026", Q2_2026),
      headline("Q3 2025", Q3_2025),
    ]);

    // (c) Follow-ups: Q3 2026 by month, EMEA by product, and the win rate.
    const months: [string, [string, string]][] = [
      ["July 2026", ["2026-07-01", "2026-07-31"]],
      ["August 2026", ["2026-08-01", "2026-08-31"]],
      ["September 2026", ["2026-09-01", "2026-09-30"]],
    ];
    const count = (
      period: [string, string],
      keep: (row: Row) => boolean = () => true,
    ) => deals.filter((row) => won(row, period) && keep(row)).length;
    expectTable("bookings-by-month", [
      ...months.map(([label, period]): [string, string[]] => [
        label,
        [money(bookings(period)), String(count(period))],
      ]),
      ["Total", [money(bookings(Q3_2026)), String(count(Q3_2026))]],
    ]);

    const emea = (product?: string) => (row: Row) =>
      row.region === "EMEA" &&
      (product === undefined || row.product === product);
    expectTable("emea-by-product", [
      ...PRODUCTS.map((product): [string, string[]] => [
        product,
        [
          money(bookings(Q3_2026, emea(product))),
          String(count(Q3_2026, emea(product))),
        ],
      ]).sort(
        ([, a], [, b]) =>
          Number(b[0].replace(/\D/g, "")) - Number(a[0].replace(/\D/g, "")),
      ),
      [
        "Total",
        [money(bookings(Q3_2026, emea())), String(count(Q3_2026, emea()))],
      ],
    ]);

    const closed = deals.filter(
      (row) => row.status !== "Open" && inRange(row.close_date, ...Q3_2026),
    );
    const wins = closed.filter((row) => row.status === "Won").length;
    const losses = closed.filter((row) => row.status === "Lost").length;
    expectTable("win-rate", [
      [
        "Q3 2026",
        [
          String(wins),
          String(losses),
          `${((wins / (wins + losses)) * 100).toFixed(1)}%`,
        ],
      ],
    ]);
  });

  test("the deals the README names are in the data as it says", () => {
    const named = readmeTable("story-deals");
    expect(named.size).toBe(4);
    for (const [
      id,
      [account, region, status, amountCell, original, close],
    ] of named) {
      const deal = deals.find((row) => row.opportunity_id === id);
      expect({
        id,
        account: deal?.account_name,
        region: deal?.region,
        status: deal?.status,
        amount: deal && money(amount(deal)),
        original: deal?.original_close_date,
        close: deal?.close_date,
      }).toEqual({
        id,
        account,
        region,
        status,
        amount: amountCell,
        original,
        close,
      });
    }
  });
});
