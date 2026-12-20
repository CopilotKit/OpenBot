import { describe, expect, test } from "bun:test";
import {
  EXAMPLE_DASHBOARD,
  EXAMPLE_DECK,
  EXAMPLE_DOCUMENT,
  EXAMPLE_FLOWCHART,
  EXAMPLE_PAGE,
  EXAMPLE_SHEET,
  EXAMPLE_SVG_DIAGRAM,
} from "./examples";
import {
  ARTIFACT_KINDS,
  artifactContentJsonSchema,
  parseArtifactContent,
  SLIDE_LAYOUTS,
  splitDocument,
  ThemeOverride,
} from "./kinds";
import { artifactCreateParameters, artifactRewriteParameters } from "./tools";

const clone = <T>(value: T): T => structuredClone(value);

function issuesOf(
  kind: Parameters<typeof parseArtifactContent>[0],
  input: unknown,
) {
  const result = parseArtifactContent(kind, input);
  if (result.ok) throw new Error("expected the content to be refused");
  return result;
}

describe("real-world content parses", () => {
  test("a 12-slide board deck using every layout but blank", () => {
    const result = parseArtifactContent("slides", EXAMPLE_DECK);
    expect(result.ok).toBe(true);
    expect(EXAMPLE_DECK.slides).toHaveLength(12);
    const used = new Set(EXAMPLE_DECK.slides.map((slide) => slide.layout));
    for (const layout of SLIDE_LAYOUTS) {
      if (layout !== "blank") expect(used.has(layout)).toBe(true);
    }
    expect(
      EXAMPLE_DECK.slides.filter((slide) => slide.notes).length,
    ).toBeGreaterThan(3);
  });

  test("a sales dashboard with three datasets, a filter and every widget type", () => {
    const result = parseArtifactContent("dashboard", EXAMPLE_DASHBOARD);
    expect(result.ok).toBe(true);
    const types = new Set(
      EXAMPLE_DASHBOARD.widgets.map((widget) => widget.type),
    );
    for (const type of [
      "metric",
      "bar",
      "line",
      "pie",
      "table",
      "text",
      "progress",
    ]) {
      expect(types.has(type as never)).toBe(true);
    }
  });

  test("a three-tab planning sheet with formulas and notes", () => {
    const result = parseArtifactContent("sheet", EXAMPLE_SHEET);
    expect(result.ok).toBe(true);
    expect(EXAMPLE_SHEET.sheets.map((sheet) => sheet.name)).toEqual([
      "Pipeline",
      "Forecast",
      "Assumptions",
    ]);
  });

  test("a Mermaid flowchart and an SVG diagram", () => {
    expect(parseArtifactContent("diagram", EXAMPLE_FLOWCHART).ok).toBe(true);
    expect(parseArtifactContent("diagram", EXAMPLE_SVG_DIAGRAM).ok).toBe(true);
  });

  test("a memo with metrics, a chart, a callout and a diagram inline", () => {
    expect(parseArtifactContent("document", EXAMPLE_DOCUMENT).ok).toBe(true);
  });

  test("a React page pinned to exact versions", () => {
    expect(parseArtifactContent("page", EXAMPLE_PAGE).ok).toBe(true);
  });

  test("column type defaults to text", () => {
    const result = parseArtifactContent("sheet", {
      sheets: [
        { name: "One", columns: [{ key: "a", label: "A" }], rows: [["x"]] },
      ],
    });
    expect(result.ok && result.content.sheets[0]?.columns[0]?.type).toBe(
      "text",
    );
  });
});

describe("mistakes a Bot makes are refused with a path it can fix", () => {
  const barChart = (axes: { x: unknown; y?: unknown }) => ({
    datasets: {
      monthly: {
        columns: [
          { key: "month", label: "Month" },
          { key: "sales", label: "Sales", type: "currency" },
        ],
        rows: [["Jan", 10]],
      },
    },
    widgets: [{ id: "trend", type: "bar", dataset: "monthly", ...axes }],
  });

  test("the chart axes shown to a Bot for both create and rewrite pass the save check", () => {
    const axes = { x: "month", y: ["sales"] };
    for (const tool of [artifactCreateParameters, artifactRewriteParameters]) {
      expect(tool.shape.content.description).toContain(JSON.stringify(axes));
    }
    expect(parseArtifactContent("dashboard", barChart(axes)).ok).toBe(true);
  });

  test("a bar chart needs a single label key and an array of series keys", () => {
    const first = issuesOf("dashboard", barChart({ x: "month", y: "sales" }));
    expect(first.issues).toEqual([
      {
        path: "widgets[0].y",
        pointer: "/widgets/0/y",
        message: "must be an array (received a string).",
      },
    ]);
    const retry = issuesOf(
      "dashboard",
      barChart({ x: ["month"], y: ["sales"] }),
    );
    expect(retry.message).toContain(
      "widgets[0].x: must be a string (received an array)",
    );
    expect(retry.issues).toHaveLength(1);
  });

  test("missing, null and mistyped fields stay distinct without echoing their values", () => {
    const missing = issuesOf("dashboard", barChart({ x: "month" }));
    expect(missing.message).toContain("widgets[0].y: is required (array)");
    const wrong = issuesOf(
      "dashboard",
      barChart({ x: null, y: { private: "secret" } }),
    );
    expect(wrong.message).toContain(
      "widgets[0].x: must be a string (received null)",
    );
    expect(wrong.message).toContain(
      "widgets[0].y: must be an array (received an object)",
    );
    expect(wrong.message).not.toContain("secret");
  });

  test("a typo in a slide field names the field and where it is", () => {
    const deck = clone(EXAMPLE_DECK) as unknown as {
      slides: Record<string, unknown>[];
    };
    (deck.slides[2] as Record<string, unknown>).layot = "chart";
    const result = issuesOf("slides", deck);
    expect(result.issues[0]?.path).toBe("slides[2]");
    expect(result.issues[0]?.pointer).toBe("/slides/2");
    expect(result.issues[0]?.message).toContain("layot");
    expect(result.message).toContain("The slides content isn't valid");
  });

  test("a series with the wrong number of values deep in a slide", () => {
    const deck = clone(EXAMPLE_DECK);
    const chart = deck.slides[4]?.blocks[1];
    if (chart?.type !== "chart") throw new Error("fixture moved");
    chart.series[1]?.values.pop();
    const result = issuesOf("slides", deck);
    expect(result.issues[0]?.path).toBe("slides[4].blocks[1].series[1].values");
    expect(result.issues[0]?.message).toContain("3 values for 4 labels");
  });

  test("an unknown block type lists the types there are", () => {
    const deck = clone(EXAMPLE_DECK) as unknown as {
      slides: { blocks: Record<string, unknown>[] }[];
    };
    (deck.slides[1]?.blocks[0] as Record<string, unknown>).type = "heading";
    const result = issuesOf("slides", deck);
    expect(result.issues[0]?.path).toBe("slides[1].blocks[0].type");
    expect(result.issues[0]?.message).toContain('"title"');
  });

  test("an image from a javascript: or svg data address is refused", () => {
    for (const src of [
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "http://example.com/a.png",
    ]) {
      const deck = clone(EXAMPLE_DECK);
      const image = deck.slides[9]?.blocks[1];
      if (image?.type !== "image") throw new Error("fixture moved");
      image.src = src;
      const result = issuesOf("slides", deck);
      expect(result.issues[0]?.path).toBe("slides[9].blocks[1].src");
      expect(result.issues[0]?.message).toContain("asset:");
    }
  });

  test("a progress chart with no targets", () => {
    const deck = clone(EXAMPLE_DECK);
    const chart = deck.slides[11]?.blocks[2];
    if (chart?.type !== "chart") throw new Error("fixture moved");
    delete chart.targets;
    const result = issuesOf("slides", deck);
    expect(result.issues[0]?.path).toBe("slides[11].blocks[2].targets");
  });

  test("a widget reading a column its dataset lacks names the columns there are", () => {
    const dashboard = clone(EXAMPLE_DASHBOARD);
    const trend = dashboard.widgets[4];
    if (trend?.type !== "line") throw new Error("fixture moved");
    trend.y = ["bookings", "quota"];
    const result = issuesOf("dashboard", dashboard);
    expect(result.issues[0]?.path).toBe("widgets[4].y[1]");
    expect(result.issues[0]?.message).toContain('no column "quota"');
    expect(result.issues[0]?.message).toContain("bookings");
  });

  test("a widget naming a dataset that isn't there", () => {
    const dashboard = clone(EXAMPLE_DASHBOARD);
    const widget = dashboard.widgets[0];
    if (widget?.type !== "metric") throw new Error("fixture moved");
    widget.dataset = "monthy";
    const result = issuesOf("dashboard", dashboard);
    expect(result.issues[0]?.path).toBe("widgets[0].dataset");
    expect(result.issues[0]?.message).toContain("monthly, reps, stages");
  });

  test("duplicate widget ids and a filter on a column nobody has", () => {
    const dashboard = clone(EXAMPLE_DASHBOARD);
    (dashboard.widgets[1] as { id: string }).id = "total_bookings";
    dashboard.filters = [{ id: "team", label: "Team", field: "team" }];
    const paths = issuesOf("dashboard", dashboard).issues.map(
      (issue) => issue.path,
    );
    expect(paths).toContain("widgets[1].id");
    expect(paths).toContain("filters[0].field");
  });

  test("a sheet row with too few cells, and two tabs with one name", () => {
    const sheet = clone(EXAMPLE_SHEET);
    sheet.sheets[0]?.rows[2]?.pop();
    (sheet.sheets[2] as { name: string }).name = "pipeline";
    const paths = issuesOf("sheet", sheet).issues.map((issue) => issue.path);
    expect(paths).toContain("sheets[0].rows[2]");
    expect(paths).toContain("sheets[2].name");
  });

  test("an svg diagram that is not svg", () => {
    const result = issuesOf("diagram", {
      format: "svg",
      source: "<script>alert(1)</script>",
    });
    expect(result.issues[0]?.path).toBe("source");
  });

  test("bad JSON in a document's chart fence says which line", () => {
    const result = issuesOf("document", {
      markdown: "# Title\n\n```chart\n{ not json }\n```\n",
    });
    expect(result.issues[0]?.path).toBe("markdown");
    expect(result.issues[0]?.message).toContain("chart block on line 3");
  });

  test("a document fence with a bad chart field names the field", () => {
    const result = issuesOf("document", {
      markdown:
        '```chart\n{"chart":"donut","labels":["a"],"series":[{"name":"x","values":[1]}]}\n```',
    });
    expect(result.issues[0]?.message).toContain(
      "chart block on line 1: chart must be one of",
    );
  });

  test("a chart in a document also reports the type of a misplaced label", () => {
    const result = issuesOf("document", {
      markdown:
        '```chart\n{"chart":"bar","labels":"Jan","series":[{"name":"Sales","values":[10]}]}\n```',
    });
    expect(result.message).toContain(
      "labels must be an array (received a string)",
    );
  });

  test("a page with a range version and a path escaping its folder", () => {
    const paths = issuesOf("page", {
      files: { "../etc/passwd": "x", "index.html": "<p>hi</p>" },
      entry: "index.html",
      packages: { react: "^19.0.0" },
    }).issues.map((issue) => issue.path);
    expect(paths).toContain('files["../etc/passwd"]');
    expect(paths).toContain("packages.react");
  });

  test("a page whose entry is not one of its files", () => {
    const result = issuesOf("page", {
      files: { "index.html": "<p>hi</p>" },
      entry: "main.tsx",
    });
    expect(result.issues[0]?.path).toBe("entry");
    expect(result.issues[0]?.message).toContain("index.html");
  });

  test("an unknown kind", () => {
    const result = parseArtifactContent("video" as never, {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("document, slides");
  });
});

describe("theme override", () => {
  test("takes colours, fonts and a radius", () => {
    const theme = ThemeOverride.parse({
      colors: {
        primary: "#0b5fff",
        chart: ["#0b5fff", "oklch(0.7 0.15 150)", "rgb(255 120 0)"],
      },
      dark: { primary: "hsl(220 100% 70%)" },
      fontFamily: '"IBM Plex Sans", system-ui, sans-serif',
      radius: 0.25,
    });
    expect(theme.colors?.chart).toHaveLength(3);
  });

  test("refuses anything that could carry more than a colour into a stylesheet", () => {
    for (const color of [
      "red; background: url(https://evil.example/x)",
      "url(https://evil.example/x)",
      "var(--primary)",
      "rgb(calc(1) 0 0)",
      "expression(alert(1))",
    ]) {
      expect(
        ThemeOverride.safeParse({ colors: { primary: color } }).success,
      ).toBe(false);
    }
    expect(
      ThemeOverride.safeParse({ fontFamily: "x; } body { display:none" })
        .success,
    ).toBe(false);
  });
});

describe("document fences", () => {
  test("component fences split out; other code and nested names stay Markdown", () => {
    const parts = splitDocument(EXAMPLE_DOCUMENT.markdown);
    expect(
      parts
        .filter((part) => part.kind === "directive")
        .map((part) => (part as { name: string }).name),
    ).toEqual(["metrics", "chart", "callout", "mermaid"]);
    const prose = parts
      .filter((part) => part.kind === "markdown")
      .map((part) => (part as { text: string }).text)
      .join("\n");
    expect(prose).toContain("```ts");
  });

  test("a chart fence inside a longer code fence stays code", () => {
    const parts = splitDocument("````md\n```chart\n{}\n```\n````");
    expect(parts).toEqual([
      { kind: "markdown", text: "````md\n```chart\n{}\n```\n````" },
    ]);
  });
});

describe("JSON Schema for tool descriptions", () => {
  test("every kind has one, strict about unknown keys", () => {
    for (const kind of ARTIFACT_KINDS) {
      const schema = artifactContentJsonSchema(kind);
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);
    }
  });

  test("the slides schema lists every layout and block type with descriptions", () => {
    const text = JSON.stringify(artifactContentJsonSchema("slides"));
    for (const layout of SLIDE_LAYOUTS) expect(text).toContain(`"${layout}"`);
    for (const block of [
      "title",
      "text",
      "bullets",
      "image",
      "chart",
      "table",
      "quote",
      "metric",
      "callout",
      "html",
    ]) {
      expect(text).toContain(`"const":"${block}"`);
    }
    expect(text).toContain("Speaker notes");
  });
});
