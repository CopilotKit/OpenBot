import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
  HttpAgent,
} from "@copilotkit/react-core/v2";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { MetricsCard } from "@/components/gallery/cards";
import { BarChartCard } from "@/components/gallery/charts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";

/**
 * A conversation with the business-intelligence answers a Bot draws, as a page of its own for
 * a2ui-bi.test.tsx to bundle and load in a real browser. Each answer arrives the way the runtime
 * delivers it, as a `generative-ui-surface` activity, and CopilotKit's renderer draws it from
 * OpenBot's catalog. The figures are made up.
 *
 * `?only=<surface>` draws one of them. `?gallery=1` draws the gallery's own bar chart and metrics
 * card under the conversation, to set the two side by side.
 */
const THREAD = "thread-a2ui-bi";

type Component = Record<string, unknown> & { id: string; component: string };

const REGIONS = [
  { region: "North America", q3: 4_580_000, q2: 4_210_000 },
  { region: "EMEA", q3: 3_120_000, q2: 2_890_000 },
  { region: "APAC", q3: 1_500_000, q2: 1_380_000 },
  { region: "Latin America", q3: 1_000_000, q2: 790_000 },
];

const SURFACES: Record<string, Component[]> = {
  /** The answer the BI Bot gives: filters, the headline, ranked bars, the exact values, the source. */
  bookings: [
    {
      id: "root",
      component: "Column",
      children: ["filters", "kpis", "bars", "table", "source"],
    },
    {
      id: "filters",
      component: "FilterBar",
      filters: [
        {
          id: "period",
          label: "Period",
          kind: "date",
          value: "2026-q3",
          options: [
            { label: "Q3 2026", value: "2026-q3" },
            { label: "Q2 2026", value: "2026-q2" },
            { label: "Last 12 months", value: "ltm" },
          ],
        },
        {
          id: "segment",
          label: "Segment",
          value: "all",
          options: [
            { label: "All", value: "all" },
            { label: "Enterprise", value: "enterprise" },
            { label: "Mid-market", value: "mid-market" },
          ],
        },
      ],
      onChange: {
        event: { name: "filter", userMessage: "Apply the new filters" },
      },
    },
    { id: "kpis", component: "Grid", columns: 2, children: ["kpi", "rate"] },
    {
      id: "kpi",
      component: "KpiCard",
      label: "Bookings",
      period: "Q3 2026",
      value: 10_200_000,
      previous: 9_289_617,
      previousLabel: "vs Q2 2026",
      format: "currency",
      currency: "USD",
    },
    {
      id: "rate",
      component: "KpiCard",
      label: "Win rate",
      period: "Q3 2026",
      numerator: 312,
      denominator: 1_150,
      previous: 0.245,
      previousLabel: "vs Q2 2026",
    },
    {
      id: "bars",
      component: "Chart",
      title: "Bookings by region",
      chartType: "bar",
      layout: "horizontal",
      xKey: "region",
      series: [
        { key: "q3", label: "Q3 2026" },
        { key: "q2", label: "Q2 2026" },
      ],
      format: "currency",
      data: REGIONS,
    },
    {
      id: "table",
      component: "Table",
      caption: "Bookings by region",
      columns: [
        "Region",
        { label: "Q3 2026 (USD)", align: "end" },
        { label: "Q2 2026 (USD)", align: "end" },
      ],
      rows: REGIONS.map((row) => [
        row.region,
        row.q3.toLocaleString("en-US"),
        row.q2.toLocaleString("en-US"),
      ]),
    },
    {
      id: "source",
      component: "SourceNote",
      source: "revops.bookings",
      dateRange: "1 Jul – 30 Sep 2026",
      units: "USD",
      filters: [{ label: "Segment", value: "All" }],
      sample: true,
    },
  ],
  /** Columns a few percent apart, in money: the axis starts at zero and keeps its decimal. */
  money: [
    {
      id: "root",
      component: "Chart",
      title: "Pipeline by quarter",
      chartType: "bar",
      xKey: "quarter",
      series: ["pipeline"],
      format: "currency",
      data: [
        { quarter: "Q1", pipeline: 1_500_000 },
        { quarter: "Q2", pipeline: 1_650_000 },
        { quarter: "Q3", pipeline: 1_845_000 },
      ],
    },
  ],
  /** Two series lying down, in the order the Bot gave them. */
  quarters: [
    {
      id: "root",
      component: "Chart",
      chartType: "bar",
      layout: "horizontal",
      xKey: "region",
      series: [
        { key: "q3", label: "Q3" },
        { key: "q2", label: "Q2" },
      ],
      data: REGIONS,
    },
  ],
  /** A chart in a Card. */
  card: [
    { id: "root", component: "Card", child: "body" },
    { id: "body", component: "Column", children: ["title", "chart"] },
    { id: "title", component: "Text", text: "Bookings trend", strong: true },
    {
      id: "chart",
      component: "Chart",
      chartType: "line",
      xKey: "month",
      series: [{ key: "bookings", label: "Bookings" }],
      format: "currency",
      data: [
        { month: "Jul", bookings: 3_100_000 },
        { month: "Aug", bookings: 3_420_000 },
        { month: "Sep", bookings: 3_680_000 },
      ],
    },
  ],
};

const params = new URLSearchParams(location.search);
const only = params.get("only");
const messages: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "What were bookings by region last quarter, and what changed?",
  },
  ...Object.entries(SURFACES)
    .filter(([name]) => !only || name === only)
    .map(
      ([surfaceId, components]): Message => ({
        id: `activity-${surfaceId}`,
        role: "activity",
        activityType: "generative-ui-surface",
        content: {
          surfaceId,
          target: "chat",
          catalogId: OPENBOT_UI.id,
          status: "ready",
          rejected: [],
          operations: [
            {
              version: "1.0",
              createSurface: { surfaceId, catalogId: OPENBOT_UI.id },
            },
            {
              version: "1.0",
              updateComponents: { surfaceId, components },
            },
          ],
        },
      }),
    ),
];

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

/**
 * The Bot the conversation is with: a stock AG-UI agent at /agui that knows nothing of OpenBot. What
 * a person does in an answer (a filter picked) reaches it as an ordinary AG-UI run.
 */
const bot = new HttpAgent({ url: "/agui", threadId: THREAD });

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        agents__unsafe_dev_only={{ default: bot }}
        {...generativeUiProviderOptions(true)}
      >
        <CopilotChatConfigurationProvider agentId="default" threadId={THREAD}>
          <TooltipProvider>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                minHeight: "100vh",
              }}
            >
              <ChatTranscript messages={messages} restoring={false} />
              {params.get("gallery") ? (
                <div
                  className="mx-auto w-full max-w-2xl px-4 pb-8"
                  data-gallery=""
                >
                  <MetricsCard
                    caption="Q3 2026"
                    metrics={[
                      {
                        label: "Bookings",
                        value: "$10.2M",
                        change: "+9.8% vs Q2",
                        changeTone: "positive",
                      },
                    ]}
                    title="Headline"
                  />
                  <BarChartCard
                    basis="given"
                    points={REGIONS.map((row) => ({
                      label: row.region,
                      value: row.q3,
                    }))}
                    title="Bookings by region"
                  />
                </div>
              ) : null}
            </div>
          </TooltipProvider>
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
