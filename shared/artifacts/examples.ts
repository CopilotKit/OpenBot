/**
 * Real-world content for every typed kind: what a Bot writes for a business review, a sales
 * dashboard, a planning sheet and a process diagram. The schema tests parse them, the renderer tests
 * draw them, and export can map them, so all three agree on what real content looks like.
 *
 * The company and figures are invented.
 */
import type {
  DashboardContent,
  DiagramContent,
  DocumentContent,
  PageContent,
  SheetContent,
  SlidesContent,
} from "./kinds";

export const EXAMPLE_DECK: SlidesContent = {
  footer: "Northwind Analytics · Q3 2026 business review",
  slides: [
    {
      id: "cover",
      layout: "title",
      blocks: [
        {
          type: "title",
          eyebrow: "Board meeting",
          text: "Q3 2026 business review",
          subtitle: "Growth, retention and the plan for Q4",
        },
        { type: "text", text: "Prepared for the board · 14 October 2026" },
      ],
      notes:
        "Welcome everyone. Twenty minutes, then questions. The headline: we beat plan on revenue and churn, and missed on hiring.",
    },
    {
      id: "agenda",
      layout: "title-body",
      blocks: [
        { type: "title", text: "Agenda" },
        {
          type: "bullets",
          ordered: true,
          items: [
            "Headline numbers",
            "Revenue and pipeline",
            "Customers and retention",
            { text: "Operations", items: ["Hiring", "Infrastructure cost"] },
            "Q4 plan and asks",
          ],
        },
      ],
    },
    {
      id: "headline",
      layout: "big-number",
      blocks: [
        { type: "title", text: "The quarter in four numbers" },
        {
          type: "metric",
          label: "ARR",
          value: 18_400_000,
          format: "currency",
          currency: "USD",
          change: 0.14,
          changeLabel: "vs Q2",
        },
        {
          type: "metric",
          label: "Net revenue retention",
          value: 1.18,
          format: "percent",
          change: 0.03,
          changeLabel: "vs Q2",
        },
        {
          type: "metric",
          label: "Gross churn",
          value: 0.021,
          format: "percent",
          decimals: 1,
          change: -0.004,
          changeLabel: "vs Q2",
          higherIsBetter: false,
        },
        {
          type: "metric",
          label: "Customers",
          value: 1_284,
          format: "number",
          change: 0.09,
          changeLabel: "vs Q2",
        },
      ],
      notes:
        "ARR is up 14% quarter on quarter. Churn fell for the third quarter running.",
    },
    {
      id: "part-1",
      layout: "section",
      background: "primary",
      blocks: [
        { type: "title", eyebrow: "Part 1", text: "Revenue and pipeline" },
      ],
    },
    {
      id: "arr-trend",
      layout: "chart",
      blocks: [
        { type: "title", text: "ARR grew 14% in the quarter" },
        {
          type: "chart",
          chart: "area",
          labels: ["Q4 25", "Q1 26", "Q2 26", "Q3 26"],
          series: [
            { name: "New business", values: [9.1, 10.4, 11.6, 13.0] },
            { name: "Expansion", values: [3.2, 3.9, 4.5, 5.4] },
          ],
          stacked: true,
          format: "number",
          decimals: 1,
          caption: "ARR in $M, by source",
          sources: [{ title: "Billing system export, 1 October 2026" }],
          asOf: "30 September 2026",
        },
        {
          type: "text",
          text: "Expansion is now **29%** of ARR, up from 26% a year ago.",
          size: "sm",
        },
      ],
      notes: "Expansion is the story here. The platform tier is landing.",
    },
    {
      id: "pipeline",
      layout: "two-column",
      blocks: [
        { type: "title", text: "Pipeline is healthy for Q4" },
        {
          type: "chart",
          column: "left",
          chart: "bar",
          labels: ["Discovery", "Evaluation", "Proposal", "Negotiation"],
          series: [
            { name: "Q3", values: [4.2, 3.1, 2.4, 1.6] },
            { name: "Q4", values: [5.0, 3.8, 2.9, 2.1] },
          ],
          format: "number",
          decimals: 1,
          caption: "Pipeline by stage, $M",
        },
        {
          type: "bullets",
          column: "right",
          items: [
            "**$13.8M** open pipeline, 3.1x Q4 target",
            "Win rate steady at 27%",
            "Average deal up 11% to $48K",
            "Two seven-figure deals in negotiation",
          ],
        },
      ],
    },
    {
      id: "top-deals",
      layout: "table",
      blocks: [
        { type: "title", text: "Largest open deals" },
        {
          type: "table",
          columns: [
            { key: "account", label: "Account", type: "text" },
            { key: "stage", label: "Stage", type: "text" },
            {
              key: "amount",
              label: "Amount",
              type: "currency",
              currency: "USD",
              decimals: 0,
            },
            { key: "probability", label: "Probability", type: "percent" },
            { key: "close", label: "Expected close", type: "date" },
          ],
          rows: [
            ["Contoso Retail", "Negotiation", 1_250_000, 0.7, "2026-11-20"],
            ["Fabrikam Health", "Negotiation", 1_020_000, 0.6, "2026-12-05"],
            ["Tailspin Logistics", "Proposal", 640_000, 0.4, "2026-12-15"],
            ["Wingtip Energy", "Proposal", 510_000, 0.35, "2026-12-19"],
            ["Adventure Works", "Evaluation", 380_000, 0.25, "2027-01-10"],
          ],
          caption: "Top five by amount, from the CRM on 1 October",
        },
      ],
    },
    {
      id: "part-2",
      layout: "section",
      blocks: [
        { type: "title", eyebrow: "Part 2", text: "Customers and retention" },
        { type: "text", text: "What our customers say, and why they stay." },
      ],
    },
    {
      id: "customer-quote",
      layout: "quote",
      blocks: [
        {
          type: "quote",
          text: "Northwind turned our quarterly close from three weeks into four days. We are not going back.",
          attribution: "VP Finance, a retail customer",
        },
      ],
    },
    {
      id: "retention",
      layout: "image",
      imagePosition: "left",
      blocks: [
        { type: "title", text: "Retention is a product outcome" },
        {
          type: "image",
          src: "data:image/png;base64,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",
          alt: "Retention cohort heat map",
          fit: "contain",
        },
        {
          type: "bullets",
          items: [
            "Teams that connect three or more sources keep 96% of seats",
            "Onboarding time is down from 21 to 9 days",
            "Support tickets per account fell 18%",
          ],
        },
      ],
    },
    {
      id: "risks",
      layout: "title-body",
      blocks: [
        { type: "title", text: "What went less well" },
        {
          type: "callout",
          tone: "caution",
          title: "Hiring is behind plan",
          text: "We hired 14 of 22 planned engineers. Two senior roles have been open for over 90 days.",
        },
        {
          type: "callout",
          tone: "negative",
          title: "Infrastructure cost rose 22%",
          text: "Growth in large tenants outpaced the savings from the storage migration. A fix ships in November.",
        },
      ],
      notes:
        "Be direct about these two. The board will ask about the cost line.",
    },
    {
      id: "q4-plan",
      layout: "two-column",
      blocks: [
        { type: "title", text: "Q4 plan and asks" },
        {
          type: "bullets",
          column: "left",
          items: [
            "Close the two seven-figure deals",
            "Ship usage-based pricing",
            "Cut infrastructure cost per tenant by 15%",
          ],
        },
        {
          type: "chart",
          column: "right",
          chart: "progress",
          labels: ["Revenue", "Hiring", "Cost per tenant"],
          series: [{ name: "Done", values: [0.62, 0.64, 0.3] }],
          targets: [1, 1, 1],
          format: "percent",
          caption: "Progress on annual goals",
        },
      ],
      notes:
        "The ask: approve the two senior hires above band, and the reserved-capacity commitment.",
    },
  ],
};

export const EXAMPLE_DASHBOARD: DashboardContent = {
  description:
    "Bookings, pipeline and rep performance for the sales team. Updated every Monday.",
  datasets: {
    monthly: {
      title: "Bookings by month",
      columns: [
        { key: "month", label: "Month", type: "text" },
        { key: "region", label: "Region", type: "text" },
        {
          key: "bookings",
          label: "Bookings",
          type: "currency",
          currency: "USD",
        },
        { key: "target", label: "Target", type: "currency", currency: "USD" },
        { key: "deals", label: "Deals won", type: "number" },
      ],
      rows: [
        ["Jan", "Americas", 410_000, 400_000, 12],
        ["Jan", "EMEA", 220_000, 250_000, 7],
        ["Feb", "Americas", 455_000, 420_000, 14],
        ["Feb", "EMEA", 260_000, 250_000, 8],
        ["Mar", "Americas", 520_000, 450_000, 15],
        ["Mar", "EMEA", 240_000, 270_000, 7],
        ["Apr", "Americas", 480_000, 470_000, 13],
        ["Apr", "EMEA", 310_000, 280_000, 9],
        ["May", "Americas", 560_000, 480_000, 16],
        ["May", "EMEA", 335_000, 300_000, 10],
        ["Jun", "Americas", 610_000, 500_000, 18],
        ["Jun", "EMEA", 350_000, 320_000, 11],
      ],
      sources: [{ title: "CRM closed-won report" }],
      asOf: "30 June 2026",
    },
    reps: {
      title: "Reps",
      columns: [
        { key: "rep", label: "Rep", type: "text" },
        { key: "region", label: "Region", type: "text" },
        { key: "closed", label: "Closed", type: "currency", currency: "USD" },
        { key: "quota", label: "Quota", type: "currency", currency: "USD" },
        { key: "win_rate", label: "Win rate", type: "percent" },
      ],
      rows: [
        ["Avery Chen", "Americas", 980_000, 900_000, 0.31],
        ["Jordan Patel", "Americas", 860_000, 900_000, 0.28],
        ["Sam Rivera", "Americas", 1_120_000, 1_000_000, 0.34],
        ["Noor Haddad", "EMEA", 640_000, 700_000, 0.24],
        ["Lena Fischer", "EMEA", 720_000, 650_000, 0.29],
        ["Tomás Silva", "EMEA", 355_000, 600_000, 0.19],
      ],
    },
    stages: {
      title: "Open pipeline by stage",
      columns: [
        { key: "stage", label: "Stage", type: "text" },
        { key: "region", label: "Region", type: "text" },
        { key: "amount", label: "Amount", type: "currency", currency: "USD" },
      ],
      rows: [
        ["Discovery", "Americas", 1_400_000],
        ["Discovery", "EMEA", 700_000],
        ["Evaluation", "Americas", 1_100_000],
        ["Evaluation", "EMEA", 520_000],
        ["Proposal", "Americas", 800_000],
        ["Proposal", "EMEA", 410_000],
        ["Negotiation", "Americas", 450_000],
        ["Negotiation", "EMEA", 260_000],
      ],
    },
  },
  filters: [{ id: "region", label: "Region", field: "region" }],
  widgets: [
    {
      id: "total_bookings",
      type: "metric",
      title: "Bookings, H1",
      dataset: "monthly",
      value: "bookings",
      format: "currency",
    },
    {
      id: "june_bookings",
      type: "metric",
      title: "Bookings, latest month",
      dataset: "monthly",
      value: "bookings",
      aggregate: "sum",
      compare: "previous",
      changeLabel: "vs May",
      format: "compact",
    },
    {
      id: "deals",
      type: "metric",
      title: "Deals won",
      dataset: "monthly",
      value: "deals",
      format: "number",
    },
    {
      id: "vs_target",
      type: "metric",
      title: "Bookings vs target",
      dataset: "monthly",
      value: "bookings",
      compareField: "target",
      changeLabel: "vs target",
      format: "compact",
    },
    {
      id: "trend",
      type: "line",
      title: "Bookings against target",
      dataset: "monthly",
      x: "month",
      y: ["bookings", "target"],
      format: "compact",
      span: 8,
    },
    {
      id: "by_stage",
      type: "pie",
      title: "Pipeline by stage",
      dataset: "stages",
      x: "stage",
      y: ["amount"],
      span: 4,
    },
    {
      id: "by_region",
      type: "bar",
      title: "Bookings by region",
      dataset: "monthly",
      x: "month",
      y: ["bookings"],
      seriesBy: "region",
      stacked: true,
      format: "compact",
      span: 6,
    },
    {
      id: "quota",
      type: "progress",
      title: "Quota attainment",
      dataset: "reps",
      x: "rep",
      value: "closed",
      target: "quota",
      format: "compact",
      span: 6,
    },
    {
      id: "reps_table",
      type: "table",
      title: "Rep leaderboard",
      dataset: "reps",
      columns: ["rep", "region", "closed", "quota", "win_rate"],
      sort: { field: "closed", direction: "desc" },
    },
    {
      id: "notes",
      type: "text",
      title: "Notes",
      text: "EMEA missed target in **January** and **March** after two reps left. Both roles are filled from July.",
    },
  ],
};

export const EXAMPLE_SHEET: SheetContent = {
  sheets: [
    {
      name: "Pipeline",
      frozenColumns: 1,
      columns: [
        { key: "account", label: "Account", type: "text", width: 180 },
        { key: "owner", label: "Owner", type: "text" },
        { key: "stage", label: "Stage", type: "text" },
        {
          key: "amount",
          label: "Amount",
          type: "currency",
          currency: "USD",
          decimals: 0,
        },
        { key: "probability", label: "Probability", type: "percent" },
        {
          key: "weighted",
          label: "Weighted",
          type: "currency",
          currency: "USD",
          decimals: 0,
        },
        { key: "close", label: "Close date", type: "date" },
        { key: "won", label: "Won", type: "boolean" },
        { key: "link", label: "CRM", type: "link" },
      ],
      rows: [
        [
          "Contoso Retail",
          "Avery Chen",
          "Negotiation",
          1_250_000,
          0.7,
          { value: 875_000, formula: "=D2*E2" },
          "2026-11-20",
          false,
          "https://crm.example.com/deals/1001",
        ],
        [
          "Fabrikam Health",
          "Sam Rivera",
          "Negotiation",
          1_020_000,
          0.6,
          { value: 612_000, formula: "=D3*E3" },
          "2026-12-05",
          false,
          "https://crm.example.com/deals/1002",
        ],
        [
          "Tailspin Logistics",
          "Jordan Patel",
          "Proposal",
          640_000,
          0.4,
          { value: 256_000, formula: "=D4*E4" },
          "2026-12-15",
          false,
          "https://crm.example.com/deals/1003",
        ],
        [
          "Wingtip Energy",
          "Lena Fischer",
          "Proposal",
          510_000,
          0.35,
          { value: 178_500, formula: "=D5*E5" },
          "2026-12-19",
          false,
          "https://crm.example.com/deals/1004",
        ],
        [
          "Adventure Works",
          "Noor Haddad",
          "Evaluation",
          380_000,
          0.25,
          { value: 95_000, formula: "=D6*E6" },
          "2027-01-10",
          false,
          "https://crm.example.com/deals/1005",
        ],
        [
          "Litware Inc",
          "Avery Chen",
          "Closed won",
          290_000,
          1,
          { value: 290_000, formula: "=D7*E7" },
          "2026-09-28",
          true,
          "https://crm.example.com/deals/1006",
        ],
        [
          "Proseware",
          "Tomás Silva",
          "Discovery",
          150_000,
          0.1,
          { value: 15_000, formula: "=D8*E8" },
          "2027-02-01",
          false,
          null,
        ],
      ],
    },
    {
      name: "Forecast",
      columns: [
        { key: "month", label: "Month", type: "text" },
        {
          key: "commit",
          label: "Commit",
          type: "currency",
          currency: "USD",
          decimals: 0,
        },
        {
          key: "best_case",
          label: "Best case",
          type: "currency",
          currency: "USD",
          decimals: 0,
        },
        {
          key: "target",
          label: "Target",
          type: "currency",
          currency: "USD",
          decimals: 0,
        },
        { key: "coverage", label: "Coverage", type: "number", decimals: 2 },
      ],
      rows: [
        [
          "October",
          820_000,
          1_100_000,
          900_000,
          { value: 1.22, formula: "=C2/D2" },
        ],
        [
          "November",
          1_150_000,
          1_640_000,
          1_000_000,
          { value: 1.64, formula: "=C3/D3" },
        ],
        [
          "December",
          1_480_000,
          2_050_000,
          1_200_000,
          { value: 1.71, formula: "=C4/D4" },
        ],
        [
          "Total",
          { value: 3_450_000, formula: "=SUM(B2:B4)" },
          { value: 4_790_000, formula: "=SUM(C2:C4)" },
          { value: 3_100_000, formula: "=SUM(D2:D4)" },
          { value: 1.55, formula: "=C5/D5" },
        ],
      ],
    },
    {
      name: "Assumptions",
      columns: [
        { key: "assumption", label: "Assumption", type: "text", width: 260 },
        { key: "value", label: "Value", type: "text" },
        { key: "note", label: "Note", type: "text", width: 320 },
      ],
      rows: [
        ["Win rate, negotiation", "70%", "Trailing four quarters"],
        [
          "Win rate, proposal",
          "38%",
          {
            value: "Trailing four quarters",
            note: "Excludes the two partner-led deals",
          },
        ],
        ["Sales cycle", "74 days", "Median, new business"],
        ["FX rate EUR/USD", "1.09", "Planning rate for H2"],
      ],
    },
  ],
};

export const EXAMPLE_FLOWCHART: DiagramContent = {
  format: "mermaid",
  source: [
    "flowchart TD",
    "  A[Order received] --> B{Over $10,000?}",
    "  B -- No --> C[Auto-approve]",
    "  B -- Yes --> D{Existing customer?}",
    "  D -- Yes --> E[Manager approval]",
    "  D -- No --> F[Credit check]",
    "  F --> G{Credit OK?}",
    "  G -- Yes --> E",
    "  G -- No --> H[Ask for prepayment]",
    "  E --> I[Invoice and ship]",
    "  C --> I",
    "  H --> I",
  ].join("\n"),
};

export const EXAMPLE_SVG_DIAGRAM: DiagramContent = {
  format: "svg",
  source:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><rect x="10" y="30" width="120" height="60" rx="8" fill="none" stroke="currentColor"/><text x="70" y="65" text-anchor="middle" font-size="14" fill="currentColor">Request</text><path d="M130 60 H190" stroke="currentColor" marker-end="url(#a)"/><defs><marker id="a" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="currentColor"/></marker></defs><rect x="190" y="30" width="120" height="60" rx="8" fill="none" stroke="currentColor"/><text x="250" y="65" text-anchor="middle" font-size="14" fill="currentColor">Approval</text></svg>',
};

export const EXAMPLE_DOCUMENT: DocumentContent = {
  markdown: [
    "# Q3 sales memo",
    "",
    "Bookings reached **$3.45M** in the quarter, 11% over target. The detail is below.",
    "",
    "```metrics",
    JSON.stringify([
      {
        label: "Bookings",
        value: 3_450_000,
        format: "currency",
        change: 0.11,
        changeLabel: "vs target",
      },
      { label: "Win rate", value: 0.27, format: "percent" },
      {
        label: "Average deal",
        value: 48_000,
        format: "currency",
        change: 0.11,
        changeLabel: "vs Q2",
      },
    ]),
    "```",
    "",
    "## By region",
    "",
    "```chart",
    JSON.stringify({
      chart: "bar",
      title: "Bookings by region",
      labels: ["Americas", "EMEA", "APAC"],
      series: [
        { name: "Q2", values: [1.6, 0.9, 0.4] },
        { name: "Q3", values: [1.9, 1.1, 0.45] },
      ],
      format: "number",
      decimals: 2,
      caption: "$M",
    }),
    "```",
    "",
    "```callout",
    JSON.stringify({
      tone: "caution",
      title: "EMEA hiring",
      text: "Two open roles are slowing EMEA. Both close in July.",
    }),
    "```",
    "",
    "## Approval flow",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[Quote] --> B{Discount over 20%?}",
    "  B -- Yes --> C[VP approval]",
    "  B -- No --> D[Send]",
    "  C --> D",
    "```",
    "",
    "A code sample stays code:",
    "",
    "```ts",
    "const total = deals.reduce((sum, deal) => sum + deal.amount, 0);",
    "```",
  ].join("\n"),
};

export const EXAMPLE_PAGE: PageContent = {
  entry: "index.html",
  files: {
    "index.html":
      '<!doctype html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
    "src/main.tsx":
      'import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<h1>Hello</h1>);',
  },
  packages: { react: "19.2.0", "react-dom": "19.2.0" },
};
