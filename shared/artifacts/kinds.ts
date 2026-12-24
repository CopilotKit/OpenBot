/**
 * The content of every artifact kind: one Zod schema per kind, the theme a person can lay over a
 * typed kind, the JSON Schema a Bot's tool description carries, and the parse the server runs on
 * every save.
 *
 * WHO USES IT. The back end validates every save with `parseArtifactContent` before it writes a
 * version. The Bot tools describe content with `artifactContentJsonSchema`. The app's renderers take
 * the inferred types. Export maps the same shapes one to one onto PPTX, XLSX, DOCX and PDF. One
 * module, so a field means the same thing everywhere.
 *
 * SHAPES. Researched against Google Slides' predefined layouts (title, title and body, two
 * columns, section header, big number, blank), Gamma's and Genspark's card decks, Claude's
 * Dashboards (datasets plus a view that binds to them, filters that change the view and never the
 * data) and the spreadsheet column-type model. Typed kinds stay small enough for a Bot to write by
 * hand and edit with JSON Patch, and rich enough for a real business deck or dashboard: layouts,
 * speaker notes, charts with several series, tables with typed columns, images and a theme.
 *
 * STRICT ON SAVE. Every object rejects keys it does not know, so a Bot that writes `layot` hears
 * about it at once instead of seeing its slide drawn without a layout.
 */
import { z } from "zod";
import { ARTIFACT_ICONS } from "./icons";

/* ----------------------------------------------------------------------------------- Limits */

/** Bounds that keep a typed artifact drawable in a browser tab. Content beyond them is a page. */
export const ARTIFACT_LIMITS = {
  markdownChars: 1_000_000,
  slides: 300,
  blocksPerSlide: 40,
  notesChars: 20_000,
  textChars: 50_000,
  datasets: 50,
  widgets: 100,
  filters: 12,
  sheets: 50,
  columns: 200,
  rows: 50_000,
  seriesPerChart: 12,
  pointsPerChart: 2_000,
  diagramChars: 500_000,
  pageFiles: 200,
  pageFileChars: 2_000_000,
  packages: 100,
} as const;

/* ----------------------------------------------------------------------------------- Theme */

/**
 * A CSS colour a person can choose: hex, or a colour function such as `rgb()`, `hsl()` or
 * `oklch()`. No `url()`, no `var()`, nothing nested and no `;`, so a theme value can never carry
 * anything into a stylesheet but a colour.
 */
export const ThemeColor = z
  .string()
  .max(80)
  .regex(
    /^(#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([0-9a-zA-Z.,%/ +-]*\))$/,
    "Use a hex colour such as #1f6feb, or rgb(), hsl() or oklch()",
  )
  .describe("A colour: hex such as #1f6feb, or rgb(), hsl() or oklch()");

const themeColorFields = {
  primary: ThemeColor.optional().describe(
    "The main brand colour: buttons, highlights, accents",
  ),
  primaryForeground: ThemeColor.optional().describe("Text on the brand colour"),
  background: ThemeColor.optional().describe("The page or slide background"),
  foreground: ThemeColor.optional().describe("Body text"),
  card: ThemeColor.optional().describe("Cards and panels on the background"),
  cardForeground: ThemeColor.optional().describe("Text on cards"),
  muted: ThemeColor.optional().describe("Quiet fills, such as table stripes"),
  mutedForeground: ThemeColor.optional().describe(
    "Secondary text: captions, labels",
  ),
  accent: ThemeColor.optional().describe("A second highlight colour"),
  accentForeground: ThemeColor.optional().describe("Text on the accent colour"),
  border: ThemeColor.optional().describe("Lines and outlines"),
  success: ThemeColor.optional().describe("Good: up, done, on track"),
  warning: ThemeColor.optional().describe("Needs attention"),
  destructive: ThemeColor.optional().describe("Bad: down, failed, at risk"),
  chart: z
    .array(ThemeColor)
    .min(1)
    .max(5)
    .optional()
    .describe(
      "Up to five chart series colours, first series first. Further series repeat them",
    ),
};

export const ThemeColors = z
  .strictObject(themeColorFields)
  .describe("Colours laid over OpenBot's own. Leave out any to keep ours");
export type ThemeColors = z.infer<typeof ThemeColors>;

/** A font family stack. Letters, digits, spaces, commas, quotes and hyphens only. */
export const FontFamily = z
  .string()
  .min(1)
  .max(200)
  .regex(
    /^[A-Za-z0-9 ,'"-]+$/,
    "Name fonts with letters, digits, spaces, commas, quotes and hyphens only",
  );

/**
 * A typed artifact's look, laid over OpenBot's design tokens: the colours a Bot chose for its subject
 * (bot-prompt/artifacts.ts), or a person's restyling. Everything left out stays OpenBot's. An
 * artifact with no theme is drawn in the default design, Ink and blue (./default-design.ts), in light
 * and in dark.
 */
export const ThemeOverride = z
  .strictObject({
    colors: ThemeColors.optional().describe(
      "Colours used in light and dark. Set `dark` too when you change surfaces (background, card, foreground), or the artifact keeps these in dark",
    ),
    dark: ThemeColors.optional().describe(
      "Colours used only in dark mode, over `colors`",
    ),
    fontFamily: FontFamily.optional().describe(
      'Body font stack, e.g. "Georgia, serif". Fonts must be installed on the viewer\'s device; Inter is used otherwise',
    ),
    headingFontFamily: FontFamily.optional().describe(
      "Font stack for titles and headings. Defaults to fontFamily",
    ),
    radius: z
      .number()
      .min(0)
      .max(2)
      .optional()
      .describe(
        "Corner radius in rem. 0 is square, OpenBot's is 0.5, 1 is very round",
      ),
  })
  .describe(
    "This artifact's look over OpenBot's design system: colours chosen for its subject, a brand's own when it has one, or the person's when they name them. Left out, it is drawn in OpenBot's default look, Ink and blue.",
  );
export type ThemeOverride = z.infer<typeof ThemeOverride>;

/* ----------------------------------------------------------------------------- Data shapes */

/** One cell of a table, dataset or sheet. Dates are ISO 8601 strings in a `date` column. */
export const CellValue = z
  .union([z.string().max(10_000), z.number(), z.boolean(), z.null()])
  .describe("A string, number, true/false or null");
export type CellValue = z.infer<typeof CellValue>;

export const COLUMN_TYPES = [
  "text",
  "number",
  "currency",
  "percent",
  "date",
  "datetime",
  "boolean",
  "link",
] as const;
export const ColumnType = z
  .enum(COLUMN_TYPES)
  .describe(
    "How values are shown and sorted. percent takes a fraction (0.15 is 15%). date and datetime take ISO 8601 strings. link takes a web address",
  );
export type ColumnType = z.infer<typeof ColumnType>;

/** ISO 4217 code such as USD or EUR. */
export const CurrencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, "Use a three-letter currency code such as USD")
  .describe("Three-letter currency code, e.g. USD, EUR, GBP");

const formatFields = {
  currency: CurrencyCode.optional().describe(
    "Currency code for currency values. Defaults to USD",
  ),
  decimals: z
    .number()
    .int()
    .min(0)
    .max(6)
    .optional()
    .describe("Digits after the decimal point"),
};

/** A key a row value, filter, chart or widget refers to. */
export const FieldKey = z
  .string()
  .min(1)
  .max(100)
  .regex(
    /^[A-Za-z_][A-Za-z0-9_.-]*$/,
    "Start with a letter or _, then letters, digits, _, . or -",
  )
  .describe("The column's key, e.g. revenue or close_date");

export const Column = z.strictObject({
  key: FieldKey,
  label: z.string().min(1).max(200).describe("The column heading people read"),
  type: ColumnType.default("text"),
  ...formatFields,
  align: z.enum(["left", "right", "center"]).optional(),
  width: z
    .number()
    .int()
    .min(40)
    .max(800)
    .optional()
    .describe("Width in pixels. Leave out to fit"),
});
export type Column = z.infer<typeof Column>;

export const VALUE_FORMATS = [
  "number",
  "compact",
  "currency",
  "percent",
] as const;
/** How a figure is written: 1,234 / 1.2K / $1,234 / 12%. */
export const ValueFormat = z
  .enum(VALUE_FORMATS)
  .describe(
    "number: 1,234. compact: 1.2K. currency: $1,234. percent: takes a fraction, 0.12 is 12%",
  );
export type ValueFormat = z.infer<typeof ValueFormat>;

export const Source = z.strictObject({
  title: z.string().min(1).max(300).describe("The report, page or dataset"),
  url: z
    .string()
    .regex(/^https?:\/\//i, "Use a web address starting with https://")
    .max(2000)
    .optional(),
});
export type Source = z.infer<typeof Source>;

const provenanceFields = {
  sources: z
    .array(Source)
    .max(20)
    .optional()
    .describe("Where the figures came from"),
  asOf: z
    .string()
    .max(100)
    .optional()
    .describe("When the figures are from, e.g. 'Q3 2026'"),
};

/* --------------------------------------------------------------------------------- Images */

/**
 * Where an image comes from:
 * - `asset:<sha256>`: an image stored with the artifact (preferred; it never changes and needs no
 *   outside connection to show).
 * - `https://…`: a public image. The viewer fetches it without a referrer.
 * - `data:image/png|jpeg|gif|webp;base64,…`: a small inline raster image.
 * SVG only as an `asset:` or inside a diagram, so no script can ride in through an image address.
 */
export const ImageSource = z
  .string()
  .max(3_000_000)
  .regex(
    /^(asset:[0-9a-f]{64}|https:\/\/\S+|data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+)$/,
    "Use asset:<sha256> for an image stored with the artifact, an https:// address, or a base64 PNG, JPEG, GIF or WebP data: address",
  )
  .describe(
    "asset:<sha256> for an image stored with the artifact, an https:// address, or a data:image/png;base64 address",
  );

/* --------------------------------------------------------------------------------- Charts */

export const CHART_TYPES = ["bar", "line", "area", "pie", "progress"] as const;
export const ChartType = z
  .enum(CHART_TYPES)
  .describe(
    "bar: compare named things. line: change over time. area: totals building over time. pie: parts of a whole (six slices at most). progress: values against targets",
  );
export type ChartType = z.infer<typeof ChartType>;

export const ChartSeries = z.strictObject({
  name: z.string().min(1).max(200).describe("What this series is called"),
  values: z
    .array(z.number().nullable())
    .max(ARTIFACT_LIMITS.pointsPerChart)
    .describe("One value per label, in the same order; null for a gap"),
});
export type ChartSeries = z.infer<typeof ChartSeries>;

const chartFields = {
  chart: ChartType,
  title: z.string().max(300).optional(),
  caption: z
    .string()
    .max(1000)
    .optional()
    .describe("One line saying what the reader should take from it"),
  labels: z
    .array(z.string().max(200))
    .max(ARTIFACT_LIMITS.pointsPerChart)
    .describe("The categories or the x axis, e.g. months or teams"),
  series: z
    .array(ChartSeries)
    .min(1)
    .max(ARTIFACT_LIMITS.seriesPerChart)
    .describe("One or more series. pie and progress use the first series only"),
  targets: z
    .array(z.number())
    .max(ARTIFACT_LIMITS.pointsPerChart)
    .optional()
    .describe("progress only: one target per label"),
  stacked: z
    .boolean()
    .optional()
    .describe("bar and area: stack the series instead of side by side"),
  horizontal: z.boolean().optional().describe("bar only: lay the bars down"),
  format: ValueFormat.optional(),
  ...formatFields,
  ...provenanceFields,
};

type ChartShape = {
  chart: ChartType;
  labels: string[];
  series: { values: (number | null)[] }[];
  targets?: number[];
};

/** Every series has one value per label, and a progress chart one target per label. */
function withChartChecks<T extends z.ZodType<ChartShape>>(schema: T) {
  return schema.superRefine((chart, ctx) => {
    chart.series.forEach((line, index) => {
      if (line.values.length !== chart.labels.length) {
        ctx.addIssue({
          code: "custom",
          path: ["series", index, "values"],
          message: `has ${line.values.length} values for ${chart.labels.length} labels; give one value per label`,
        });
      }
    });
    if (chart.chart === "progress") {
      if (!chart.targets) {
        ctx.addIssue({
          code: "custom",
          path: ["targets"],
          message: "a progress chart needs one target per label",
        });
      } else if (chart.targets.length !== chart.labels.length) {
        ctx.addIssue({
          code: "custom",
          path: ["targets"],
          message: `has ${chart.targets.length} targets for ${chart.labels.length} labels`,
        });
      }
    }
  });
}

/** A chart drawn from figures written inline: on a slide, or in a document's ```chart fence. */
export const ChartSpec = withChartChecks(z.strictObject(chartFields));
export type ChartSpec = z.infer<typeof ChartSpec>;

/* --------------------------------------------------------------------------------- Blocks */

export const TitleBlock = z.strictObject({
  type: z.literal("title"),
  text: z.string().min(1).max(500).describe("The heading"),
  subtitle: z.string().max(1000).optional(),
  eyebrow: z
    .string()
    .max(200)
    .optional()
    .describe("A short label above the heading, e.g. 'Q3 review'"),
});

export const TextBlock = z.strictObject({
  type: z.literal("text"),
  text: z
    .string()
    .min(1)
    .max(ARTIFACT_LIMITS.textChars)
    .describe("Markdown: paragraphs, bold, links, inline code"),
  size: z
    .enum(["sm", "md", "lg"])
    .optional()
    .describe("lg for a lead paragraph, sm for a footnote"),
});

export const BulletItem = z.union([
  z.string().min(1).max(2000),
  z.strictObject({
    text: z.string().min(1).max(2000),
    items: z
      .array(z.string().min(1).max(2000))
      .max(20)
      .describe("Sub-points, one level deep"),
  }),
]);
export type BulletItem = z.infer<typeof BulletItem>;

export const BulletsBlock = z.strictObject({
  type: z.literal("bullets"),
  items: z
    .array(BulletItem)
    .min(1)
    .max(30)
    .describe("Points as Markdown strings, or {text, items} for sub-points"),
  ordered: z.boolean().optional().describe("Number the points"),
  style: z
    .enum(["list", "chips"])
    .optional()
    .describe(
      "chips: short items (a few words each) drawn as a row of rounded tags, such as channels or audiences. Defaults to list",
    ),
});

export const ImageBlock = z.strictObject({
  type: z.literal("image"),
  src: ImageSource,
  alt: z
    .string()
    .min(1)
    .max(1000)
    .describe("What the image shows, for people who can't see it"),
  caption: z.string().max(1000).optional(),
  fit: z
    .enum(["cover", "contain"])
    .optional()
    .describe("cover fills and crops, contain shows all of it"),
});

export const ChartBlock = withChartChecks(
  z.strictObject({ type: z.literal("chart"), ...chartFields }),
);

export const TableBlock = z.strictObject({
  type: z.literal("table"),
  columns: z.array(Column).min(1).max(ARTIFACT_LIMITS.columns),
  rows: z
    .array(z.array(CellValue))
    .max(1000)
    .describe("One array per row, one value per column in column order"),
  caption: z.string().max(1000).optional(),
});

export const QuoteBlock = z.strictObject({
  type: z.literal("quote"),
  text: z.string().min(1).max(5000).describe("The quotation, without marks"),
  attribution: z.string().max(300).optional().describe("Who said or wrote it"),
});

export const MetricBlock = z.strictObject({
  type: z.literal("metric"),
  label: z.string().min(1).max(200).describe("What the figure is, e.g. ARR"),
  value: z
    .union([z.number(), z.string().max(100)])
    .describe("The figure. A number is formatted with format"),
  format: ValueFormat.optional(),
  ...formatFields,
  change: z
    .number()
    .optional()
    .describe("Change as a fraction, e.g. 0.12 for up 12%, -0.05 for down 5%"),
  changeLabel: z
    .string()
    .max(100)
    .optional()
    .describe("What the change is against, e.g. 'vs Q2'"),
  higherIsBetter: z
    .boolean()
    .optional()
    .describe("false when a fall is good, e.g. churn. Defaults to true"),
});

export const CalloutBlock = z.strictObject({
  type: z.literal("callout"),
  tone: z
    .enum(["neutral", "positive", "caution", "negative"])
    .optional()
    .describe(
      "positive: good news. caution: needs attention. negative: a risk or a miss",
    ),
  title: z.string().max(300).optional(),
  text: z.string().min(1).max(5000).describe("Markdown"),
});

export const HtmlBlock = z.strictObject({
  type: z.literal("html"),
  html: z
    .string()
    .min(1)
    .max(200_000)
    .describe(
      "Static HTML or inline SVG. Scripts, styles that load anything, forms and event handlers are removed",
    ),
});

/**
 * DESIGNED LAYOUTS, NOT WALLS OF BULLETS (16 Dec 2026, David). Asked for "OpenBot's marketing
 * strategy", Claude's first deck drew nine of its ten slides as something to look at: a row of icon
 * cards with small tag chips, steps joined by arrows, a comparison with one option raised, concentric
 * rings of audiences, a visual on its title slide. OpenBot's Bots drew bullets, tables and bare
 * colour blocks, because no block could hold an icon, a tag, a step or a shape. These two blocks are
 * the layouts the leaders' first shots are made of (Gamma's smart layouts and diagrams, Claude's
 * slides, Gemini's and ChatGPT's decks), as data a Bot can write by hand, drawn by the app with its
 * own icons and tokens.
 */
export const CardItem = z.strictObject({
  icon: z
    .enum(ARTIFACT_ICONS)
    .optional()
    .describe("An icon by name, from the artifacts guide's list"),
  title: z.string().min(1).max(200).describe("A few words"),
  text: z
    .string()
    .max(1000)
    .optional()
    .describe("A line or two under the title, as plain text"),
  tag: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .describe(
      "A short chip on the card, e.g. 'Builders'. Cards with the same tag share its colour",
    ),
  highlight: z
    .boolean()
    .optional()
    .describe(
      "Fill this card with the lead colour: the recommended option, the goal, the step that matters",
    ),
});
export type CardItem = z.infer<typeof CardItem>;

export const CardsBlock = z.strictObject({
  type: z.literal("cards"),
  style: z
    .enum(["grid", "steps", "compare"])
    .optional()
    .describe(
      "grid: icon cards in rows (the default). steps: a process or timeline, cards in order, numbered and joined by arrows. compare: options side by side, the highlighted one raised",
    ),
  items: z.array(CardItem).min(1).max(8),
});

export const DiagramItem = z.strictObject({
  label: z
    .string()
    .min(1)
    .max(60)
    .describe("A word or two, drawn in the shape"),
  text: z
    .string()
    .max(300)
    .optional()
    .describe("A line beside the diagram that explains it"),
});

export const DiagramBlock = z.strictObject({
  type: z.literal("diagram"),
  style: z
    .enum(["rings", "funnel"])
    .describe(
      "rings: concentric circles, the first item in the middle (a core audience and the circles around it, TAM/SAM/SOM). funnel: stages narrowing from the first",
    ),
  items: z.array(DiagramItem).min(2).max(6),
});

export const Block = z.discriminatedUnion("type", [
  TitleBlock,
  TextBlock,
  BulletsBlock,
  ImageBlock,
  ChartBlock,
  TableBlock,
  QuoteBlock,
  MetricBlock,
  CalloutBlock,
  HtmlBlock,
  CardsBlock,
  DiagramBlock,
]);
export type Block = z.infer<typeof Block>;
export type BlockType = Block["type"];
export type TitleBlock = z.infer<typeof TitleBlock>;
export type TextBlock = z.infer<typeof TextBlock>;
export type BulletsBlock = z.infer<typeof BulletsBlock>;
export type ImageBlock = z.infer<typeof ImageBlock>;
export type ChartBlock = z.infer<typeof ChartBlock>;
export type TableBlock = z.infer<typeof TableBlock>;
export type QuoteBlock = z.infer<typeof QuoteBlock>;
export type MetricBlock = z.infer<typeof MetricBlock>;
export type CalloutBlock = z.infer<typeof CalloutBlock>;
export type HtmlBlock = z.infer<typeof HtmlBlock>;
export type CardsBlock = z.infer<typeof CardsBlock>;
export type DiagramBlock = z.infer<typeof DiagramBlock>;

/* ----------------------------------------------------------------------------------- Slides */

export const SLIDE_LAYOUTS = [
  "title",
  "section",
  "title-body",
  "two-column",
  "image",
  "chart",
  "table",
  "quote",
  "big-number",
  "blank",
] as const;
export const SlideLayout = z
  .enum(SLIDE_LAYOUTS)
  .describe(
    [
      "title: the opening slide, a title block and an optional text block, centred.",
      "section: a divider between parts of the deck.",
      "title-body: a title, then text, bullets, a callout or anything else stacked.",
      "two-column: a title, then blocks split into left and right by each block's column.",
      "image: a title and text beside one image (imagePosition picks the side).",
      "chart: a title and one large chart, with an optional takeaway text.",
      "table: a title and one table.",
      "quote: one large quotation.",
      "big-number: one to four metric blocks as large figures, with an optional title.",
      "blank: blocks stacked with no fixed arrangement.",
    ].join(" "),
  );
export type SlideLayout = z.infer<typeof SlideLayout>;

const column = z
  .enum(["left", "right"])
  .optional()
  .describe(
    "two-column layout only: which column this block goes in. Defaults to splitting in order",
  );

/**
 * A block on a slide: any block, plus `column` for the two-column layout. Each block extended with
 * `column`, so a typo in either is still a loud error.
 */
export const SlideBlock = z.discriminatedUnion("type", [
  TitleBlock.extend({ column }),
  TextBlock.extend({ column }),
  BulletsBlock.extend({ column }),
  ImageBlock.extend({ column }),
  withChartChecks(
    z.strictObject({ type: z.literal("chart"), ...chartFields, column }),
  ),
  TableBlock.extend({ column }),
  QuoteBlock.extend({ column }),
  MetricBlock.extend({ column }),
  CalloutBlock.extend({ column }),
  HtmlBlock.extend({ column }),
  CardsBlock.extend({ column }),
  DiagramBlock.extend({ column }),
]);
export type SlideBlock = z.infer<typeof SlideBlock>;

export const Slide = z.strictObject({
  id: z
    .string()
    .max(64)
    .optional()
    .describe("A stable id so edits can target this slide"),
  layout: SlideLayout,
  blocks: z.array(SlideBlock).max(ARTIFACT_LIMITS.blocksPerSlide),
  notes: z
    .string()
    .max(ARTIFACT_LIMITS.notesChars)
    .optional()
    .describe("Speaker notes, in Markdown. Shown to the presenter only"),
  background: z
    .enum(["default", "muted", "primary", "inverse"])
    .optional()
    .describe(
      "default: the theme background. muted: a quiet fill. primary: the brand colour. inverse: dark on light themes, light on dark",
    ),
  imagePosition: z
    .enum(["left", "right"])
    .optional()
    .describe(
      "image layout only: which side the image sits. Defaults to right",
    ),
});
export type Slide = z.infer<typeof Slide>;

export const SlidesContent = z
  .strictObject({
    theme: ThemeOverride.optional(),
    footer: z
      .string()
      .max(200)
      .optional()
      .describe("A line on every slide but the first, e.g. 'Confidential'"),
    slideNumbers: z
      .boolean()
      .optional()
      .describe("Number every slide but the first. Defaults to true"),
    slides: z.array(Slide).min(1).max(ARTIFACT_LIMITS.slides),
  })
  .describe("A 16:9 slide deck");
export type SlidesContent = z.infer<typeof SlidesContent>;

/* -------------------------------------------------------------------------------- Dashboard */

export const Dataset = z.strictObject({
  title: z.string().max(300).optional(),
  columns: z.array(Column).min(1).max(ARTIFACT_LIMITS.columns),
  rows: z
    .array(z.array(CellValue))
    .max(ARTIFACT_LIMITS.rows)
    .describe("One array per row, one value per column in column order"),
  ...provenanceFields,
});
export type Dataset = z.infer<typeof Dataset>;

export const AGGREGATES = [
  "sum",
  "avg",
  "min",
  "max",
  "count",
  "first",
  "last",
] as const;
export const Aggregate = z
  .enum(AGGREGATES)
  .describe(
    "How rows that share a label are combined. Defaults to sum; count counts rows",
  );
export type Aggregate = z.infer<typeof Aggregate>;

export const WIDGET_TYPES = [
  "metric",
  "bar",
  "line",
  "area",
  "pie",
  "table",
  "text",
  "progress",
] as const;
export const WidgetType = z.enum(WIDGET_TYPES);
export type WidgetType = z.infer<typeof WidgetType>;

const widgetBase = {
  id: FieldKey.describe("A stable id, unique in this dashboard"),
  title: z.string().max(300).optional(),
  caption: z.string().max(1000).optional(),
  span: z
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .describe(
      "Width on a 12-column grid. Defaults: metric 3, charts 6, table and text 12. Stacks to full width on narrow screens",
    ),
};

const datasetRef = FieldKey.describe("The key of a dataset in datasets");

export const MetricWidget = z.strictObject({
  ...widgetBase,
  type: z.literal("metric"),
  dataset: datasetRef,
  value: FieldKey.describe("The column to show"),
  aggregate: Aggregate.optional(),
  format: ValueFormat.optional(),
  ...formatFields,
  compare: z
    .enum(["previous"])
    .optional()
    .describe(
      "previous: show the change from the second-last row to the last row",
    ),
  compareField: FieldKey.optional().describe(
    "Or a column to compare against, aggregated the same way, e.g. target or last_year",
  ),
  changeLabel: z.string().max(100).optional().describe("e.g. 'vs last month'"),
  higherIsBetter: z.boolean().optional(),
});

export const ChartWidget = z.strictObject({
  ...widgetBase,
  type: z.enum(["bar", "line", "area", "pie"]),
  dataset: datasetRef,
  x: FieldKey.describe("The column for the labels or the x axis"),
  y: z
    .array(FieldKey)
    .min(1)
    .max(ARTIFACT_LIMITS.seriesPerChart)
    .describe("One or more value columns, one series each. pie uses the first"),
  seriesBy: FieldKey.optional().describe(
    "Instead of several y columns: split the first y column into one series per value of this column, e.g. region",
  ),
  aggregate: Aggregate.optional(),
  stacked: z.boolean().optional(),
  horizontal: z.boolean().optional(),
  format: ValueFormat.optional(),
  ...formatFields,
});

export const ProgressWidget = z.strictObject({
  ...widgetBase,
  type: z.literal("progress"),
  dataset: datasetRef,
  x: FieldKey.describe("The column naming each row"),
  value: FieldKey.describe("The column with the value so far"),
  target: FieldKey.describe("The column with the target"),
  format: ValueFormat.optional(),
  ...formatFields,
});

export const TableWidget = z.strictObject({
  ...widgetBase,
  type: z.literal("table"),
  dataset: datasetRef,
  columns: z
    .array(FieldKey)
    .max(ARTIFACT_LIMITS.columns)
    .optional()
    .describe("The columns to show, in order. Defaults to all"),
  sort: z
    .strictObject({
      field: FieldKey,
      direction: z.enum(["asc", "desc"]).optional(),
    })
    .optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});

export const TextWidget = z.strictObject({
  ...widgetBase,
  type: z.literal("text"),
  text: z.string().min(1).max(ARTIFACT_LIMITS.textChars).describe("Markdown"),
});

export const Widget = z.discriminatedUnion("type", [
  MetricWidget,
  ChartWidget,
  ProgressWidget,
  TableWidget,
  TextWidget,
]);
export type Widget = z.infer<typeof Widget>;
export type MetricWidget = z.infer<typeof MetricWidget>;
export type ChartWidget = z.infer<typeof ChartWidget>;
export type ProgressWidget = z.infer<typeof ProgressWidget>;
export type TableWidget = z.infer<typeof TableWidget>;
export type TextWidget = z.infer<typeof TextWidget>;

export const DashboardFilter = z.strictObject({
  id: FieldKey,
  label: z.string().min(1).max(100),
  field: FieldKey.describe(
    "The column filtered on. Applies to every dataset that has it",
  ),
  type: z
    .enum(["select", "search"])
    .optional()
    .describe("select: pick one value (the default). search: text contains"),
  default: z
    .string()
    .max(200)
    .optional()
    .describe("The value selected when the dashboard opens"),
});
export type DashboardFilter = z.infer<typeof DashboardFilter>;

export const DashboardContent = z
  .strictObject({
    theme: ThemeOverride.optional(),
    description: z.string().max(2000).optional(),
    datasets: z
      .record(FieldKey, Dataset)
      .describe("Named tables of data the widgets read, keyed by id"),
    filters: z
      .array(DashboardFilter)
      .max(ARTIFACT_LIMITS.filters)
      .optional()
      .describe(
        "Controls a viewer uses to narrow what the widgets show. They never change the data",
      ),
    widgets: z.array(Widget).min(1).max(ARTIFACT_LIMITS.widgets),
  })
  .superRefine((dashboard, ctx) => {
    const datasetKeys = Object.keys(dashboard.datasets);
    if (datasetKeys.length > ARTIFACT_LIMITS.datasets) {
      ctx.addIssue({
        code: "custom",
        path: ["datasets"],
        message: `has ${datasetKeys.length} datasets; ${ARTIFACT_LIMITS.datasets} at most`,
      });
    }
    for (const [key, dataset] of Object.entries(dashboard.datasets)) {
      checkRows(dataset.columns, dataset.rows, ["datasets", key], ctx);
    }
    const seen = new Set<string>();
    dashboard.widgets.forEach((widget, index) => {
      const at = ["widgets", index];
      if (seen.has(widget.id)) {
        ctx.addIssue({
          code: "custom",
          path: [...at, "id"],
          message: `"${widget.id}" is used by another widget; ids must be unique`,
        });
      }
      seen.add(widget.id);
      if (widget.type === "text") return;
      const dataset = dashboard.datasets[widget.dataset];
      if (!dataset) {
        ctx.addIssue({
          code: "custom",
          path: [...at, "dataset"],
          message: `no dataset "${widget.dataset}"; datasets are ${listOf(datasetKeys)}`,
        });
        return;
      }
      const keys = dataset.columns.map((column) => column.key);
      const need = (field: string | undefined, path: (string | number)[]) => {
        if (field !== undefined && !keys.includes(field)) {
          ctx.addIssue({
            code: "custom",
            path: [...at, ...path],
            message: `no column "${field}" in dataset "${widget.dataset}"; its columns are ${listOf(keys)}`,
          });
        }
      };
      switch (widget.type) {
        case "metric":
          need(widget.value, ["value"]);
          need(widget.compareField, ["compareField"]);
          break;
        case "progress":
          need(widget.x, ["x"]);
          need(widget.value, ["value"]);
          need(widget.target, ["target"]);
          break;
        case "table":
          widget.columns?.forEach((field, i) => {
            need(field, ["columns", i]);
          });
          need(widget.sort?.field, ["sort", "field"]);
          break;
        default:
          need(widget.x, ["x"]);
          widget.y.forEach((field, i) => {
            need(field, ["y", i]);
          });
          need(widget.seriesBy, ["seriesBy"]);
      }
    });
    dashboard.filters?.forEach((filter, index) => {
      const used = Object.values(dashboard.datasets).some((dataset) =>
        dataset.columns.some((column) => column.key === filter.field),
      );
      if (!used) {
        ctx.addIssue({
          code: "custom",
          path: ["filters", index, "field"],
          message: `no dataset has a column "${filter.field}"`,
        });
      }
    });
  })
  .describe("A dashboard: datasets, and widgets that read them");
export type DashboardContent = z.infer<typeof DashboardContent>;

/* ------------------------------------------------------------------------------------ Sheet */

/** A sheet cell: a value, or a value with the formula that produced it (kept for export). */
export const SheetCell = z.union([
  CellValue,
  z.strictObject({
    value: CellValue,
    formula: z
      .string()
      .regex(/^=/, "A formula starts with =")
      .max(2000)
      .optional()
      .describe(
        "The spreadsheet formula, e.g. =SUM(B2:B9). value holds its result",
      ),
    note: z.string().max(2000).optional(),
  }),
]);
export type SheetCell = z.infer<typeof SheetCell>;

export const SheetTab = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(31)
    .regex(/^[^\\/?*[\]:]+$/, "A tab name can't contain \\ / ? * [ ] or :")
    .describe("The tab's name (31 characters at most, as in Excel)"),
  columns: z.array(Column).min(1).max(ARTIFACT_LIMITS.columns),
  rows: z
    .array(z.array(SheetCell))
    .max(ARTIFACT_LIMITS.rows)
    .describe("One array per row, one cell per column in column order"),
  frozenColumns: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Columns that stay in view when scrolling sideways"),
});
export type SheetTab = z.infer<typeof SheetTab>;

export const SheetContent = z
  .strictObject({
    sheets: z.array(SheetTab).min(1).max(ARTIFACT_LIMITS.sheets),
  })
  .superRefine((content, ctx) => {
    const names = new Set<string>();
    content.sheets.forEach((sheet, index) => {
      const name = sheet.name.toLowerCase();
      if (names.has(name)) {
        ctx.addIssue({
          code: "custom",
          path: ["sheets", index, "name"],
          message: `"${sheet.name}" is the name of another tab; tab names must be unique`,
        });
      }
      names.add(name);
      checkRows(sheet.columns, sheet.rows, ["sheets", index], ctx);
    });
  })
  .describe("A spreadsheet: one or more tabs of typed columns and rows");
export type SheetContent = z.infer<typeof SheetContent>;

/* ---------------------------------------------------------------------------------- Diagram */

export const DiagramContent = z
  .strictObject({
    format: z
      .enum(["mermaid", "svg"])
      .describe("mermaid: Mermaid source. svg: an SVG document"),
    source: z.string().min(1).max(ARTIFACT_LIMITS.diagramChars),
  })
  .superRefine((diagram, ctx) => {
    if (diagram.format === "svg" && !/<svg[\s>]/i.test(diagram.source)) {
      ctx.addIssue({
        code: "custom",
        path: ["source"],
        message: "an svg diagram's source must be an <svg> document",
      });
    }
  })
  .describe("A diagram: Mermaid (flowchart, sequence, gantt, ...) or SVG");
export type DiagramContent = z.infer<typeof DiagramContent>;

/* --------------------------------------------------------------------------------- Document */

/**
 * The fences a document can draw as components instead of code:
 * - ```chart: a ChartSpec as JSON.
 * - ```table: a TableBlock without `type`, as JSON.
 * - ```metrics: an array of MetricBlock without `type`, drawn as a row of figures.
 * - ```callout: a CalloutBlock without `type`, as JSON.
 * - ```quote: a QuoteBlock without `type`, as JSON.
 * - ```mermaid: Mermaid source, drawn as a diagram.
 */
export const DOCUMENT_DIRECTIVES = [
  "chart",
  "table",
  "metrics",
  "callout",
  "quote",
  "mermaid",
] as const;
export type DocumentDirective = (typeof DOCUMENT_DIRECTIVES)[number];

/** The JSON body each component fence takes. Mermaid takes plain source. */
export const DIRECTIVE_SCHEMAS = {
  chart: ChartSpec,
  table: TableBlock.omit({ type: true }),
  metrics: z
    .array(MetricBlock.omit({ type: true }))
    .min(1)
    .max(6),
  callout: CalloutBlock.omit({ type: true }),
  quote: QuoteBlock.omit({ type: true }),
} as const;

export const DocumentContent = z
  .strictObject({
    markdown: z
      .string()
      .max(ARTIFACT_LIMITS.markdownChars)
      .describe(
        "GitHub-flavoured Markdown. Draw components with a fenced block whose language is chart, table, metrics, callout or quote and whose body is that component's JSON, or mermaid for a diagram",
      ),
    theme: ThemeOverride.optional(),
  })
  .superRefine((document, ctx) => {
    for (const directive of documentDirectives(document.markdown)) {
      if (directive.name === "mermaid") continue;
      let body: unknown;
      try {
        body = JSON.parse(directive.body);
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          path: ["markdown"],
          message: `the ${directive.name} block on line ${directive.line} is not valid JSON: ${(error as Error).message}`,
        });
        continue;
      }
      const parsed = DIRECTIVE_SCHEMAS[directive.name].safeParse(body, {
        error: artifactTypeError,
      });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            code: "custom",
            path: ["markdown"],
            message: `the ${directive.name} block on line ${directive.line}: ${jsonPath(issue.path) || "(the block)"} ${friendlyMessage(issue)}`,
          });
        }
      }
    }
  })
  .describe("A document in Markdown, with charts, tables and diagrams inline");
export type DocumentContent = z.infer<typeof DocumentContent>;

export type DocumentPart =
  | { kind: "markdown"; text: string }
  | { kind: "directive"; name: DocumentDirective; body: string; line: number };

/**
 * A document split into Markdown and component fences, in order. A fence opens with three or more
 * backticks or tildes and a directive name, and closes with a matching run of the same character,
 * as CommonMark has it. Any other fence stays Markdown.
 */
export function splitDocument(markdown: string): DocumentPart[] {
  const lines = markdown.split(/\r?\n/);
  const parts: DocumentPart[] = [];
  let prose: string[] = [];
  let index = 0;
  const flush = () => {
    if (prose.length > 0) {
      parts.push({ kind: "markdown", text: prose.join("\n") });
      prose = [];
    }
  };
  while (index < lines.length) {
    const line = lines[index] as string;
    const open = /^ {0,3}(`{3,}|~{3,})\s*([A-Za-z]+)\s*$/.exec(line);
    const name = open?.[2]?.toLowerCase();
    if (open && name && isDirective(name)) {
      const fence = open[1] as string;
      const body: string[] = [];
      let end = index + 1;
      const close = new RegExp(
        `^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`,
      );
      while (end < lines.length && !close.test(lines[end] as string)) {
        body.push(lines[end] as string);
        end += 1;
      }
      flush();
      parts.push({
        kind: "directive",
        name,
        body: body.join("\n"),
        line: index + 1,
      });
      index = end + 1;
      continue;
    }
    // Any other fence is skipped whole, so a directive name inside it stays code.
    const other = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (other) {
      const fence = other[1] as string;
      const close = new RegExp(
        `^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`,
      );
      prose.push(line);
      index += 1;
      while (index < lines.length) {
        const inner = lines[index] as string;
        prose.push(inner);
        index += 1;
        if (close.test(inner)) break;
      }
      continue;
    }
    prose.push(line);
    index += 1;
  }
  flush();
  return parts;
}

function isDirective(name: string): name is DocumentDirective {
  return (DOCUMENT_DIRECTIVES as readonly string[]).includes(name);
}

function documentDirectives(markdown: string) {
  return splitDocument(markdown).filter(
    (part): part is Extract<DocumentPart, { kind: "directive" }> =>
      part.kind === "directive",
  );
}

/* ------------------------------------------------------------------------------------- Page */

/** A path inside a page's files: relative, forward slashes, no `..`, no leading slash. */
export const PagePath = z
  .string()
  .min(1)
  .max(300)
  .regex(
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_.@\-/]+$/,
    "Use a relative path such as src/App.tsx: letters, digits, _ . @ - and /, no .. and no leading /",
  );

/** An npm package name, scoped or not. */
export const PackageName = z
  .string()
  .max(214)
  .regex(
    /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/,
    "Use an npm package name such as recharts or @tanstack/react-table",
  );

/** An exact version: no ranges, tags or URLs, so a page always builds from the same code. */
export const ExactVersion = z
  .string()
  .max(100)
  .regex(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
    "Pin an exact version such as 2.15.4; ranges, tags and URLs are not allowed",
  );

export const PageContent = z
  .strictObject({
    files: z
      .record(PagePath, z.string().max(ARTIFACT_LIMITS.pageFileChars))
      .describe(
        "The page's source files by path: HTML, CSS, JS, TS, JSX or TSX",
      ),
    entry: PagePath.describe(
      "The file the page starts from, e.g. index.html or src/main.tsx",
    ),
    packages: z
      .record(PackageName, ExactVersion)
      .optional()
      .describe(
        'npm packages the page imports, each at an exact version, e.g. {"recharts": "2.15.4"}',
      ),
  })
  .superRefine((page, ctx) => {
    const paths = Object.keys(page.files);
    if (paths.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message: "a page needs at least one file",
      });
    }
    if (paths.length > ARTIFACT_LIMITS.pageFiles) {
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message: `has ${paths.length} files; ${ARTIFACT_LIMITS.pageFiles} at most`,
      });
    }
    if (paths.length > 0 && !(page.entry in page.files)) {
      ctx.addIssue({
        code: "custom",
        path: ["entry"],
        message: `"${page.entry}" is not one of the files: ${listOf(paths)}`,
      });
    }
    const packages = Object.keys(page.packages ?? {});
    if (packages.length > ARTIFACT_LIMITS.packages) {
      ctx.addIssue({
        code: "custom",
        path: ["packages"],
        message: `names ${packages.length} packages; ${ARTIFACT_LIMITS.packages} at most`,
      });
    }
  })
  .describe(
    "A freeform HTML or React page, built on the server into one self-contained file",
  );
export type PageContent = z.infer<typeof PageContent>;

/* ------------------------------------------------------------------------------------ Kinds */

export const ARTIFACT_KINDS = [
  "document",
  "slides",
  "dashboard",
  "sheet",
  "diagram",
  "page",
] as const;
export const ArtifactKind = z.enum(ARTIFACT_KINDS);
export type ArtifactKind = z.infer<typeof ArtifactKind>;

/** The kinds drawn by OpenBot's own components, outside the sandbox. */
export const TYPED_ARTIFACT_KINDS = [
  "document",
  "slides",
  "dashboard",
  "sheet",
  "diagram",
] as const satisfies readonly ArtifactKind[];
export type TypedArtifactKind = (typeof TYPED_ARTIFACT_KINDS)[number];

export const ARTIFACT_CONTENT_SCHEMAS = {
  document: DocumentContent,
  slides: SlidesContent,
  dashboard: DashboardContent,
  sheet: SheetContent,
  diagram: DiagramContent,
  page: PageContent,
} as const satisfies Record<ArtifactKind, z.ZodType>;

export type ArtifactContentByKind = {
  document: DocumentContent;
  slides: SlidesContent;
  dashboard: DashboardContent;
  sheet: SheetContent;
  diagram: DiagramContent;
  page: PageContent;
};
export type ArtifactContent<K extends ArtifactKind = ArtifactKind> =
  ArtifactContentByKind[K];

/** A kind and its content together, for code that handles any artifact. */
export type AnyArtifactContent = {
  [K in ArtifactKind]: { kind: K; content: ArtifactContentByKind[K] };
}[ArtifactKind];

/* ------------------------------------------------------------------------------- Validation */

export type ArtifactContentIssue = {
  /** Where the problem is, as a JSON path such as `slides[3].blocks[0].src`. Empty for the root. */
  path: string;
  /** The same place as a JSON Pointer (RFC 6901), for a JSON Patch that fixes it. */
  pointer: string;
  message: string;
};

export type ArtifactContentResult<K extends ArtifactKind> =
  | { ok: true; content: ArtifactContentByKind[K] }
  | { ok: false; issues: ArtifactContentIssue[]; message: string };

/** At most this many issues are listed; a Bot fixes the first ones and saves again. */
const MAX_ISSUES = 20;

// Zod removes input from the finished issue. Distinguish missing fields here,
// while the parser can still see the value, and keep only its type in the error.
const artifactTypeError: z.core.$ZodErrorMap = (issue) => {
  if (issue.code !== "invalid_type") return;
  const { input, expected } = issue;
  if (input === undefined) return `is required (${expected})`;
  const received =
    input === null
      ? "null"
      : article(Array.isArray(input) ? "array" : typeof input);
  return `must be ${article(expected)} (received ${received}).`;
};

/**
 * Check content against its kind's schema, as the server does on every save.
 *
 * Returns the parsed content (defaults filled in) or every problem with its JSON path, plus one
 * message a Bot can act on, e.g. `slides[2].blocks[0].src: Use asset:<sha256> ...`.
 */
export function parseArtifactContent<K extends ArtifactKind>(
  kind: K,
  input: unknown,
): ArtifactContentResult<K> {
  const schema = ARTIFACT_CONTENT_SCHEMAS[kind] as z.ZodType;
  if (!schema) {
    const issue = {
      path: "",
      pointer: "",
      message: `"${String(kind)}" is not an artifact kind; kinds are ${listOf(ARTIFACT_KINDS)}`,
    };
    return { ok: false, issues: [issue], message: issue.message };
  }
  const parsed = schema.safeParse(input, { error: artifactTypeError });
  if (parsed.success) {
    return { ok: true, content: parsed.data as ArtifactContentByKind[K] };
  }
  const issues = artifactIssues(parsed.error);
  return { ok: false, issues, message: formatArtifactIssues(kind, issues) };
}

/** Zod's issues as JSON paths with friendly messages, deepest union branch first. */
export function artifactIssues(error: z.ZodError): ArtifactContentIssue[] {
  const flat: ArtifactContentIssue[] = [];
  const visit = (issues: z.core.$ZodIssue[], base: PropertyKey[]) => {
    for (const issue of issues) {
      const path = [...base, ...issue.path];
      if (issue.code === "invalid_union" && issue.errors.length > 0) {
        // The branch that got furthest says the most: a slide block that is a chart with a bad
        // value, rather than "is not a title, text, bullets, ...".
        const best = [...issue.errors].sort(
          (a, b) => depth(b) - depth(a) || a.length - b.length,
        )[0] as z.core.$ZodIssue[];
        if (depth(best) > 0) {
          visit(best, path);
          continue;
        }
      }
      flat.push({
        path: jsonPath(path),
        pointer: jsonPointer(path),
        message: friendlyMessage(issue),
      });
    }
  };
  visit(error.issues, []);
  const unique = new Map<string, ArtifactContentIssue>();
  for (const issue of flat) {
    unique.set(`${issue.path}|${issue.message}`, issue);
  }
  return [...unique.values()].slice(0, MAX_ISSUES);
}

function depth(issues: z.core.$ZodIssue[]): number {
  return Math.max(0, ...issues.map((issue) => issue.path.length));
}

function friendlyMessage(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "unrecognized_keys":
      return `has ${issue.keys.length === 1 ? "a field" : "fields"} this kind doesn't take: ${issue.keys.join(", ")}`;
    case "invalid_union": {
      // A discriminated union names the values it takes; say them the way every other enum is said.
      const expected = /Expected (.+)$/.exec(issue.message)?.[1];
      if (!expected) return issue.message;
      const values = expected
        .split("|")
        .map((value) => value.trim().replace(/^'(.*)'$/, '"$1"'));
      return `must be one of ${values.join(", ")}`;
    }
    case "invalid_value":
      return `must be one of ${listOf(issue.values.map((value) => JSON.stringify(value)))}`;
    case "too_small":
      return issue.origin === "array"
        ? `needs at least ${issue.minimum} item${Number(issue.minimum) === 1 ? "" : "s"}`
        : issue.origin === "string"
          ? Number(issue.minimum) === 1
            ? "can't be empty"
            : `needs at least ${issue.minimum} characters`
          : `must be at least ${issue.minimum}`;
    case "too_big":
      return issue.origin === "array"
        ? `has too many items (${issue.maximum} at most)`
        : issue.origin === "string"
          ? `is too long (${issue.maximum} characters at most)`
          : `must be at most ${issue.maximum}`;
    default:
      return issue.message;
  }
}

function article(expected: string): string {
  return /^[aeiou]/.test(expected) ? `an ${expected}` : `a ${expected}`;
}

/** One message naming the kind and every problem, for a tool result or an API error. */
export function formatArtifactIssues(
  kind: ArtifactKind,
  issues: ArtifactContentIssue[],
): string {
  const lines = issues.map(
    (issue) => `- ${issue.path || "(content)"}: ${issue.message}`,
  );
  return `The ${kind} content isn't valid:\n${lines.join("\n")}`;
}

/** `["slides", 3, "blocks", 0, "src"]` as `slides[3].blocks[0].src`. */
export function jsonPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(segment))) {
      out += out ? `.${String(segment)}` : String(segment);
    } else out += `[${JSON.stringify(String(segment))}]`;
  }
  return out;
}

/** `["slides", 3, "src"]` as `/slides/3/src`. */
export function jsonPointer(path: readonly PropertyKey[]): string {
  return path
    .map(
      (segment) =>
        `/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`,
    )
    .join("");
}

function checkRows(
  columns: readonly { key: string }[],
  rows: readonly unknown[][],
  at: (string | number)[],
  ctx: z.RefinementCtx,
) {
  const keys = new Set<string>();
  columns.forEach((column, index) => {
    if (keys.has(column.key)) {
      ctx.addIssue({
        code: "custom",
        path: [...at, "columns", index, "key"],
        message: `"${column.key}" is the key of another column; keys must be unique`,
      });
    }
    keys.add(column.key);
  });
  let reported = 0;
  rows.forEach((row, index) => {
    if (row.length !== columns.length && reported < 5) {
      reported += 1;
      ctx.addIssue({
        code: "custom",
        path: [...at, "rows", index],
        message: `has ${row.length} values for ${columns.length} columns; give one per column`,
      });
    }
  });
}

function listOf(items: readonly string[]): string {
  if (items.length === 0) return "(none)";
  return items.join(", ");
}

/* ------------------------------------------------------------------------------ JSON Schema */

const jsonSchemaCache = new Map<ArtifactKind, Record<string, unknown>>();

/**
 * The JSON Schema (draft 2020-12) of a kind's content, for a Bot tool's description or parameters.
 * Built from the same Zod schema the server checks with, so the two never disagree.
 */
export function artifactContentJsonSchema(
  kind: ArtifactKind,
): Record<string, unknown> {
  const cached = jsonSchemaCache.get(kind);
  if (cached) return cached;
  const schema = z.toJSONSchema(ARTIFACT_CONTENT_SCHEMAS[kind], {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  jsonSchemaCache.set(kind, schema);
  return schema;
}

/** The JSON Schema of a theme override, for a tool that restyles an artifact. */
export function themeOverrideJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(ThemeOverride, { io: "input" }) as Record<
    string,
    unknown
  >;
}
