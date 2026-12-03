/**
 * Checks a running serve.sh the way OpenBot sees it: over MCP Streamable HTTP.
 *
 *   bash examples/business-intelligence/sample-data/serve.sh &
 *   bun examples/business-intelligence/sample-data/live-check.ts [http://127.0.0.1:8765/mcp]
 *
 * It confirms every tool is marked read-only (annotations.readOnlyHint), that a write and a
 * read outside the database are refused, that overlapping queries all answer, and that the
 * question the demo asks returns the figures computed from the CSVs. Not part of CI: it needs the
 * server, which needs uv and the network to fetch it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const url = process.argv[2] ?? "http://127.0.0.1:8765/mcp";
let session: string | undefined;
let nextId = 1;

type RpcResult = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

async function rpc(method: string, params: unknown = {}): Promise<RpcResult> {
  const id = nextId++;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  session ??= response.headers.get("mcp-session-id") ?? undefined;
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${method}: HTTP ${response.status} ${text}`);
  const messages = (response.headers.get("content-type") ?? "").includes(
    "text/event-stream",
  )
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => JSON.parse(line.slice(5)))
    : [JSON.parse(text)];
  const reply = messages.find((message) => message.id === id);
  if (!reply) throw new Error(`${method}: no reply in ${text}`);
  return reply;
}

async function notify(method: string) {
  await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", method }),
  });
}

type ToolCall = { isError: boolean; text: string };

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCall> {
  const reply = await rpc("tools/call", { name, arguments: args });
  if (reply.error) return { isError: true, text: reply.error.message };
  const result = reply.result as {
    isError?: boolean;
    content: { text: string }[];
  };
  return {
    isError: result.isError === true,
    text: result.content.map((c) => c.text).join("\n"),
  };
}

const failures: string[] = [];
function check(label: string, ok: boolean, detail = "") {
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`,
  );
  if (!ok) failures.push(label);
}

const init = await rpc("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "sample-data-live-check", version: "1.0.0" },
});
const serverInfo = (
  init.result as { serverInfo: { name: string; version: string } }
).serverInfo;
console.log(`server: ${serverInfo.name} ${serverInfo.version}`);
await notify("notifications/initialized");

const tools = (
  (await rpc("tools/list")).result as {
    tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
  }
).tools;
for (const tool of tools)
  check(
    `${tool.name} is marked read-only`,
    tool.annotations?.readOnlyHint === true,
    JSON.stringify(tool.annotations),
  );
check(
  "the four tools, and no others",
  tools
    .map((t) => t.name)
    .sort()
    .join() === "execute_query,list_columns,list_databases,list_tables",
  tools.map((t) => t.name).join(", "),
);

const write = await call("execute_query", { sql: "CREATE TABLE x (a INT)" });
check(
  "a write is refused",
  write.isError && /read-only/i.test(write.text),
  firstLine(write.text),
);

for (const sql of [
  "SELECT * FROM read_csv('/etc/hosts')",
  "SELECT * FROM read_parquet('https://example.com/data.parquet')",
  "ATTACH '/tmp/other.duckdb' AS other",
  "COPY (SELECT 1) TO '/tmp/out.csv'",
  "INSTALL httpfs",
  "SET enable_external_access = true",
]) {
  const refused = await call("execute_query", { sql });
  check(`refused: ${sql}`, refused.isError, firstLine(refused.text));
}

const columns = await call("list_columns", { table: "bookings" });
check(
  "list_columns describes the bookings view",
  !columns.isError && columns.text.includes("annual contract value"),
);
const tables = await call("list_tables", {});
check(
  "list_tables labels the data as sample data",
  !tables.isError && (tables.text.match(/SAMPLE DATA/g) ?? []).length >= 4,
);

// The demo's question: bookings by region, Q3 2026 against Q2 2026.
const byRegion = await call("execute_query", {
  sql: `SELECT region,
          sum(amount_usd) FILTER (WHERE booking_quarter = '2026-Q3') AS q3_2026,
          sum(amount_usd) FILTER (WHERE booking_quarter = '2026-Q2') AS q2_2026
        FROM bookings GROUP BY region ORDER BY region`,
});
const served = new Map<string, [number, number]>(
  (JSON.parse(byRegion.text) as { rows: [string, number, number][] }).rows.map(
    ([r, a, b]) => [r, [Number(a), Number(b)]],
  ),
);
const expected = bookingsFromCsv();
for (const [region, [q3, q2]] of expected) {
  const got = served.get(region);
  check(
    `${region}: Q3 2026 ${q3}, Q2 2026 ${q2}`,
    got?.[0] === q3 && got?.[1] === q2,
    `served ${got?.join(", ")}`,
  );
}

// OpenBot may call tools in parallel: overlapping queries must all answer.
const overlapping = await Promise.all(
  Array.from({ length: 6 }, (_, i) =>
    call("execute_query", { sql: `SELECT count(*) + ${i} FROM opportunities` }),
  ),
);
check(
  "six overlapping queries all answer",
  overlapping.every((r) => !r.isError),
  overlapping
    .filter((r) => r.isError)
    .map((r) => firstLine(r.text))
    .join(" | "),
);

console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);

/** The database's own error message, out of the server's JSON error, on one line. */
function firstLine(text: string): string {
  const match = text.match(/"error":\s*("(?:[^"\\]|\\.)*")/);
  const message = match ? (JSON.parse(match[1]) as string) : text;
  return message.split("\n")[0].slice(0, 160);
}

function bookingsFromCsv(): Map<string, [number, number]> {
  const [header, ...lines] = readFileSync(
    join(import.meta.dir, "data", "opportunities.csv"),
    "utf8",
  )
    .trimEnd()
    .split("\n");
  const columns = header.split(",");
  const at = (name: string) => columns.indexOf(name);
  const totals = new Map<string, [number, number]>();
  for (const line of lines) {
    const cells = line.split(",");
    if (cells[at("status")] !== "Won") continue;
    const close = cells[at("close_date")];
    const slot =
      close >= "2026-07-01" && close <= "2026-09-30"
        ? 0
        : close >= "2026-04-01" && close <= "2026-06-30"
          ? 1
          : -1;
    if (slot < 0) continue;
    const region = cells[at("region")];
    const pair = totals.get(region) ?? [0, 0];
    pair[slot] += Number(cells[at("amount_usd")]);
    totals.set(region, pair);
  }
  return totals;
}
