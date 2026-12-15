import {
  EXAMPLE_DASHBOARD,
  EXAMPLE_DECK,
  EXAMPLE_DOCUMENT,
  EXAMPLE_FLOWCHART,
  EXAMPLE_SHEET,
  EXAMPLE_SVG_DIAGRAM,
} from "@openbot/shared/artifacts/examples";
import type {
  DashboardContent,
  SlidesContent,
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { MetricsCard, NoticeCard } from "@/components/gallery/cards";
import { BarChartCard, LineChartCard } from "@/components/gallery/charts";
import { QuoteCard } from "@/components/gallery/quote";
import { DataTable } from "@/components/gallery/table";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Every typed artifact kind as a page of its own, for artifact-kinds-browser.test.tsx to bundle
 * and load in a real browser.
 *
 *   ?kind=slides|document|dashboard|sheet|diagram|svg   the kind, drawn from shared/artifacts/examples
 *   ?kind=thumbnails                                     every kind's thumbnail
 *   ?kind=themed                                         the dashboard and deck with a person's theme
 *   ?kind=cream                                          the deck and dashboard on a cream theme
 *   ?kind=hostile                                        HTML and SVG that try to run script
 *   ?kind=reference                                      the app's own gallery cards, to compare with
 *   ?theme=dark                                          the dark theme
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const kind = params.get("kind") ?? "slides";

const BRAND: ThemeOverride = {
  colors: {
    primary: "#0b5fff",
    primaryForeground: "#ffffff",
    chart: ["#0b5fff", "#ff7a00", "#00a676"],
  },
  dark: { primary: "#6ea8ff", chart: ["#6ea8ff", "#ffa64d", "#3ddc97"] },
  fontFamily: "Georgia, serif",
  radius: 1,
};

/**
 * The theme a Bot wrote for "a serif font and dark green" in the end-to-end test: a cream page, a
 * dark green brand and accent, and no text colour, which left white text on cream in dark mode.
 */
const CREAM: ThemeOverride = {
  fontFamily: "Georgia, serif",
  colors: { primary: "#173d2a", background: "#f7f6ef", accent: "#597b61" },
};

const HOSTILE_DECK: SlidesContent = {
  slides: [
    {
      layout: "title-body",
      blocks: [
        { type: "title", text: "Hostile content" },
        {
          type: "html",
          html: '<p id="kept">Kept text</p><img src="x" onerror="window.__ran=1"><script>window.__ran=2</script><a href="javascript:window.__ran=3">bad link</a><a href="https://example.com">good link</a><div style="background:url(https://tracker.example/p.gif)">styled</div><form action="https://evil.example"><input name="q"></form><iframe src="https://evil.example"></iframe>',
        },
      ],
    },
  ],
};

function Reference() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
      <MetricsCard
        metrics={[
          {
            label: "Bookings",
            value: "$3.45M",
            change: "+11% vs target",
            changeTone: "positive",
          },
          { label: "Win rate", value: "27%" },
          {
            label: "Average deal",
            value: "$48K",
            change: "+11% vs Q2",
            changeTone: "positive",
          },
        ]}
        title="This quarter"
      />
      <BarChartCard
        basis="given"
        points={[
          { label: "Americas", value: 1.9 },
          { label: "EMEA", value: 1.1 },
          { label: "APAC", value: 0.45 },
        ]}
        title="Bookings by region"
      />
      <LineChartCard
        basis="given"
        labels={["Jan", "Feb", "Mar", "Apr", "May", "Jun"]}
        series={[
          { name: "Bookings", values: [630, 715, 760, 790, 895, 960] },
          { name: "Target", values: [650, 670, 720, 750, 780, 820] },
        ]}
        title="Bookings against target"
      />
      <DataTable
        columns={["Rep", "Region", "Closed"]}
        rows={[
          { cells: ["Sam Rivera", "Americas", 1120000] },
          { cells: ["Avery Chen", "Americas", 980000] },
        ]}
        title="Rep leaderboard"
      />
      <NoticeCard
        body="Two open roles are slowing EMEA."
        title="EMEA hiring"
        tone="caution"
      />
      <QuoteCard attribution="VP Finance" quote="We are not going back." />
    </div>
  );
}

function Surface() {
  switch (kind) {
    case "slides":
      return (
        <ArtifactKindView content={EXAMPLE_DECK} kind="slides" mode="view" />
      );
    case "document":
      return (
        <ArtifactKindView
          content={EXAMPLE_DOCUMENT}
          kind="document"
          mode="view"
        />
      );
    case "dashboard":
      return (
        <ArtifactKindView
          content={EXAMPLE_DASHBOARD}
          kind="dashboard"
          mode="view"
        />
      );
    case "sheet":
      return (
        <ArtifactKindView content={EXAMPLE_SHEET} kind="sheet" mode="view" />
      );
    case "diagram":
      return (
        <ArtifactKindView
          content={EXAMPLE_FLOWCHART}
          kind="diagram"
          mode="view"
        />
      );
    case "svg":
      return (
        <ArtifactKindView
          content={EXAMPLE_SVG_DIAGRAM}
          kind="diagram"
          mode="view"
        />
      );
    case "themed":
      return (
        <div className="flex flex-col gap-6">
          <ArtifactKindView
            content={{ ...EXAMPLE_DASHBOARD, theme: BRAND } as DashboardContent}
            kind="dashboard"
            mode="view"
          />
          <ArtifactKindView
            content={EXAMPLE_DECK}
            kind="slides"
            mode="view"
            theme={BRAND}
          />
        </div>
      );
    case "cream":
      return (
        <div className="flex flex-col gap-6">
          <ArtifactKindView
            content={{ ...EXAMPLE_DECK, theme: CREAM } as SlidesContent}
            kind="slides"
            mode="view"
          />
          <ArtifactKindView
            content={{ ...EXAMPLE_DASHBOARD, theme: CREAM } as DashboardContent}
            kind="dashboard"
            mode="view"
          />
        </div>
      );
    case "hostile":
      return (
        <div className="flex flex-col gap-6">
          <ArtifactKindView content={HOSTILE_DECK} kind="slides" mode="view" />
          <ArtifactKindView
            content={{
              format: "svg",
              source:
                '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__ran=4"><script>window.__ran=5</script><image href="javascript:alert(1)"/><circle cx="10" cy="10" r="5" fill="currentColor"/></svg>',
            }}
            kind="diagram"
            mode="view"
          />
        </div>
      );
    case "thumbnails":
      return (
        <div className="grid grid-cols-2 gap-4">
          <ArtifactKindView
            content={EXAMPLE_DECK}
            kind="slides"
            mode="thumbnail"
          />
          <ArtifactKindView
            content={EXAMPLE_DASHBOARD}
            kind="dashboard"
            mode="thumbnail"
          />
          <ArtifactKindView
            content={EXAMPLE_SHEET}
            kind="sheet"
            mode="thumbnail"
          />
          <ArtifactKindView
            content={EXAMPLE_DOCUMENT}
            kind="document"
            mode="thumbnail"
          />
          <ArtifactKindView
            content={EXAMPLE_FLOWCHART}
            kind="diagram"
            mode="thumbnail"
          />
        </div>
      );
    case "reference":
      return <Reference />;
    default:
      return null;
  }
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <TooltipProvider>
      <main
        className="min-h-svh bg-background p-4 text-foreground"
        data-surface={kind}
      >
        <Surface />
      </main>
    </TooltipProvider>,
  );
}
