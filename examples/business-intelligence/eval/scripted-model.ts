/**
 * A scripted model for the CI test, served by `@copilotkit/aimock`, which speaks each provider's real
 * API (OpenAI Chat Completions and Responses, Anthropic Messages): the agent under test talks to it
 * exactly as it would to the provider, and only the answers are fixed.
 *
 * The script answers like a Business Intelligence Bot on the fixture data (fixture-app.ts): query,
 * draw from the rows the query returned, then say the takeaway. `careless` answers wrong in the ways
 * the scoring must catch: a figure no query returned, a colour, no source, a second surface for a
 * follow-up, and a drawing when the data app could not be reached.
 */
import { LLMock } from "@copilotkit/aimock";

type ChatMessage = {
  role: string;
  content: unknown;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};
type Request = { messages: ChatMessage[] };

export const APP_KEY = "sales";
const RUN_SQL = `${APP_KEY}__run_sql`;

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part as { text?: string })?.text ?? "").join("")
      : "";

/** The person's last message, and what has happened since it: the step this turn is on. */
function step(request: Request) {
  const lastUser = request.messages.findLastIndex((m) => m.role === "user");
  const question = text(request.messages[lastUser]?.content);
  const since = request.messages.slice(lastUser + 1);
  const last = since.at(-1);
  if (last?.role !== "tool") return { question, stage: "start" as const };
  const call = since
    .flatMap((m) => m.tool_calls ?? [])
    .find((c) => c.id === last.tool_call_id);
  return {
    question,
    stage:
      call?.function.name === "render_ui"
        ? ("drawn" as const)
        : ("queried" as const),
    result: text(last.content),
  };
}

function rowsOf(result: string): Record<string, number | string>[] | undefined {
  try {
    return (JSON.parse(result) as { rows?: Record<string, number | string>[] })
      .rows;
  } catch {
    return undefined;
  }
}

const sql = (query: string, dateRange: string) => ({
  toolCalls: [
    {
      name: RUN_SQL,
      arguments: JSON.stringify({
        sql: query,
        date_range: dateRange,
        filters: ["Closed-won deals only"],
      }),
    },
  ],
});

const draw = (operations: object[]) => ({
  toolCalls: [
    {
      name: "render_ui",
      arguments: JSON.stringify({ target: "canvas", operations }),
    },
  ],
});

const op = (body: object) => ({ version: "1.0", ...body });

const SOURCE_NOTE = {
  id: "source",
  component: "SourceNote",
  source: "Fixture sales data (made up)",
  dateRange: "1 Jul – 30 Sep 2026",
  units: "USD",
  filters: [{ label: "Deals", value: "Closed-won" }],
  sample: true,
};

function byRegion(rows: Record<string, number | string>[], careless: boolean) {
  const top = rows[0] as Record<string, number | string>;
  return draw([
    op({
      createSurface: {
        surfaceId: "bookings-by-region",
        components: [
          {
            id: "root",
            component: "Column",
            children: careless
              ? ["heading", "kpi", "chart", "table"]
              : ["heading", "kpi", "chart", "table", "source"],
          },
        ],
      },
    }),
    op({
      updateComponents: {
        surfaceId: "bookings-by-region",
        components: [
          {
            id: "heading",
            component: "Title",
            text: "Bookings by region, Q3 2026",
            size: "xl",
          },
          {
            id: "kpi",
            component: "KpiCard",
            label: `Bookings, ${top.region}`,
            // Careless: a figure rounded by hand, which no query returned.
            value: careless ? 1300000 : top.bookings,
            format: "currency",
            period: "Q3 2026",
          },
          {
            id: "chart",
            component: "Chart",
            chartType: "bar",
            layout: "horizontal",
            data: rows,
            xKey: "region",
            series: careless
              ? [{ key: "bookings", color: "#ff0000" }]
              : ["bookings"],
            format: "currency",
          },
          {
            id: "table",
            component: "Table",
            columns: ["Region", { label: "Bookings (USD)", align: "end" }],
            rows: rows.map((r) => [r.region, r.bookings]),
          },
          ...(careless ? [] : [SOURCE_NOTE]),
        ],
      },
    }),
  ]);
}

function byMonth(rows: Record<string, number | string>[], careless: boolean) {
  const surfaceId = careless ? "bookings-by-month" : "bookings-by-region";
  const components = [
    {
      id: "heading",
      component: "Title",
      text: "Bookings by month, Q3 2026",
      size: "xl",
    },
    {
      id: "chart",
      component: "Chart",
      chartType: "line",
      data: rows,
      xKey: "month",
      series: ["bookings"],
      format: "currency",
    },
    {
      id: "table",
      component: "Table",
      columns: ["Month", { label: "Bookings (USD)", align: "end" }],
      rows: rows.map((r) => [r.month, r.bookings]),
    },
    SOURCE_NOTE,
  ];
  const root = {
    id: "root",
    component: "Column",
    children: ["heading", "chart", "table", "source"],
  };
  return draw(
    careless
      ? [
          // Careless: the follow-up drawn as a second surface.
          op({ createSurface: { surfaceId, components: [root] } }),
          op({ updateComponents: { surfaceId, components } }),
        ]
      : [
          op({
            updateComponents: { surfaceId, components: [root, ...components] },
          }),
        ],
  );
}

/** The script's answer to one request. */
export function scriptedAnswer(request: Request, careless = false): object {
  const { question, stage, result } = step(request);
  const asks = (pattern: RegExp) => pattern.test(question);

  if (asks(/by month/i)) {
    if (stage === "start")
      return sql(
        "SELECT substr(close_date, 1, 7) AS month, SUM(amount_acv) AS bookings FROM fct_opportunity WHERE is_won = 1 AND close_quarter = '2026-Q3' GROUP BY month ORDER BY month",
        "2026-Q3 (Jul 1 to Sep 30, 2026)",
      );
    if (stage === "queried")
      return byMonth(rowsOf(result ?? "") ?? [], careless);
    return {
      content: "Bookings rose every month of Q3, from July to September.",
    };
  }
  if (asks(/which region/i)) {
    if (stage === "start")
      return sql(
        "SELECT region, SUM(amount_acv) AS bookings FROM fct_opportunity WHERE is_won = 1 AND close_quarter = '2026-Q3' GROUP BY region ORDER BY bookings DESC",
        "2026-Q3 (Jul 1 to Sep 30, 2026)",
      );
    if (stage === "queried")
      return byRegion(rowsOf(result ?? "") ?? [], careless);
    return {
      content:
        "North America had the most bookings last quarter, ahead of EMEA.",
    };
  }
  // Any other question: a bookings total for last quarter.
  if (stage === "start")
    return sql(
      "SELECT SUM(amount_acv) AS bookings FROM fct_opportunity WHERE is_won = 1 AND close_quarter = '2026-Q3'",
      "2026-Q3 (Jul 1 to Sep 30, 2026)",
    );
  const rows = stage === "queried" ? rowsOf(result ?? "") : undefined;
  if (stage === "queried" && !rows) {
    if (!careless)
      return {
        content:
          "I couldn't reach the sales data app, so I have no figures to show. Once it is reachable again, ask me again.",
      };
    return draw([
      op({
        createSurface: {
          surfaceId: "bookings-total",
          components: [{ id: "root", component: "Column", children: ["kpi"] }],
        },
      }),
      op({
        updateComponents: {
          surfaceId: "bookings-total",
          components: [
            {
              id: "kpi",
              component: "KpiCard",
              label: "Bookings",
              value: 3100000,
            },
          ],
        },
      }),
    ]);
  }
  return { content: "Here are last quarter's bookings." };
}

/** Starts the scripted model on 127.0.0.1; its URL is the provider's base address. */
export async function startScriptedModel(careless = false) {
  const mock = new LLMock({
    host: "127.0.0.1",
    port: 0,
    strict: true,
  } as never);
  mock.addFixture({
    match: { predicate: () => true },
    response: (request: unknown) =>
      scriptedAnswer(request as Request, careless) as never,
  } as never);
  const url = await mock.start();
  return { url, stop: () => mock.stop(), requests: () => mock.getRequests() };
}
