import type { CopilotKitProviderProps } from "@copilotkit/react-core/v2";
import {
  createGenerativeUI,
  type GenerativeUITheme,
  standardUI,
} from "@copilotkit/react-core/v2/generative-ui";
import { z } from "zod";
import { SERIES_COLOURS, seriesColour } from "@/components/gallery/palette";
import {
  A2UIFilterBar,
  A2UIKpiCard,
  A2UISourceNote,
  FILTER_BAR_DESCRIPTION,
  filterBarProps,
  KPI_CARD_DESCRIPTION,
  kpiCardProps,
  SOURCE_NOTE_DESCRIPTION,
  sourceNoteProps,
} from "./a2ui-bi";
import {
  A2UIBreakdown,
  BREAKDOWN_DESCRIPTION,
  breakdownProps,
} from "./a2ui-breakdown";
import { A2UIChart, CHART_DESCRIPTION, STANDARD_CHART } from "./a2ui-chart";
import { A2UICode, A2UIMarkdown } from "./a2ui-markdown";
import { overridesWithoutOutsideLoads, withoutOutsideCss } from "./a2ui-media";
import { A2UITable, A2UITableCell } from "./a2ui-table";
import { A2UITextField } from "./a2ui-text-field";

/**
 * The standard components a Bot is not given.
 *
 * - Map needs maplibre-gl, which OpenBot does not ship. Without it the SDK draws a list of places,
 *   which the model would then be promising as a map.
 * - Favicon, LinkCard and Citation load site icons from Google's favicon service, which would send
 *   every linked domain to Google.
 */
export const OMITTED_STANDARD_COMPONENTS = [
  "Map",
  "Favicon",
  "LinkCard",
  "Citation",
] as const;

/**
 * What a Bot is told a Card is for, in place of the standard words.
 *
 * WHY. The conversation draws every interface inside a card of its own (the SDK's chat card), and
 * the standard Card is "only for an interactive panel", so a Bot wrapped every interactive answer
 * in one: a frame inside a frame. Measured on the trip budget, GPT-5.6 Terra did 10 times in 10 and
 * Claude Sonnet 5.5 5 in 5. Told the conversation already frames the interface, neither does, and
 * cards side by side in a Grid stay cards. The native guidance says the same (`a2ui-guidance.ts`).
 *
 * This is a prompt, written for a model, not copy a person reads.
 */
export const CARD_DESCRIPTION =
  'A bordered panel for one of several panels side by side, such as cards in a Grid or a Row. The conversation already draws every interface inside a card of its own, so a Card around the whole interface is a frame inside a frame: start the surface with a Column instead, also for an interactive panel. Give a Card a Title and a Caption. Separate groups with a Divider or the gap, never a nested Card or bordered Box. Variant "section": no box; "outline": always a box.';

/**
 * The standard Card, everything as the SDK declares it but its description: the same React
 * component, props, slots, events and order of parameters, so what a Bot writes draws exactly as
 * before. `overrides` can replace only the component, never the words, hence the Card is omitted from
 * the standard catalog and declared again here.
 */
const STANDARD_CARD = (() => {
  const card = standardUI.components.get("Card");
  if (!card) throw new Error("The standard catalog has no Card.");
  const { component, props, events, slots, parameterOrder } = card;
  return { component, props, events, slots, parameterOrder };
})();

/**
 * The components a Bot can draw an interface from: CopilotKit's standard catalog, which carries the
 * A2UI 1.0 basic components under their A2UI names, less the ones above. These are declarative
 * primitives, not the separately granted OpenBot gallery components.
 *
 * `Code` and `Markdown` are drawn by OpenBot rather than the SDK, through the renderer a reply uses,
 * so code and prose in an interface look exactly as they do in a reply; see a2ui-markdown.tsx. An
 * override replaces only the React component: the model sees the standard `Code` and `Markdown` with
 * their descriptions and props unchanged, so what a Bot already writes keeps drawing.
 *
 * `Table` and `TableCell` are the standard ones, except that the inline markdown in a text cell is
 * drawn, links and all, rather than shown as its source; see a2ui-table.tsx. The model sees them
 * unchanged too.
 *
 * `TextField` is the standard one, except that a number field writes a number into the data model,
 * so a total a Bot computes from the fields adds rather than joins text; see a2ui-text-field.tsx.
 *
 * `Breakdown` is OpenBot's own: amounts that add up to a total, each editable and in its own colour,
 * with a bar of how the total splits; see a2ui-breakdown.tsx.
 *
 * `Chart` takes the standard props, so what a Bot already writes keeps drawing, and is drawn by
 * OpenBot in the gallery's look, with the standard Chart's display bugs fixed (compact money that
 * dropped its decimal, bars that did not start at zero, a key in the wrong order); its words add when
 * to use which shape. See a2ui-chart.tsx.
 *
 * `KpiCard`, `FilterBar` and `SourceNote` are OpenBot's business-intelligence components: the
 * headline figure and its change, worked out from raw numbers; the filters of an answer, always
 * showing what they are set to; and where its figures came from. See a2ui-bi.tsx.
 */
export const OPENBOT_UI = createGenerativeUI({
  id: "openbot/ui@1",
  extends: [standardUI.omit([...OMITTED_STANDARD_COMPONENTS, "Card", "Chart"])],
  // Every component, so that nothing a Bot writes loads from another host before the person asks
  // (a picture, a video, a colour that is a `url()`); see a2ui-media.tsx.
  overrides: overridesWithoutOutsideLoads(
    [...OMITTED_STANDARD_COMPONENTS, "Card", "Chart"],
    {
      Code: A2UICode,
      Markdown: A2UIMarkdown,
      Table: A2UITable,
      TableCell: A2UITableCell,
      TextField: A2UITextField,
    },
  ),
  components: {
    Card: {
      ...STANDARD_CARD,
      component: withoutOutsideCss(STANDARD_CARD.component),
      description: CARD_DESCRIPTION,
    },
    Chart: {
      ...STANDARD_CHART,
      component: withoutOutsideCss(A2UIChart),
      description: CHART_DESCRIPTION,
    },
    Breakdown: {
      description: BREAKDOWN_DESCRIPTION,
      component: withoutOutsideCss(A2UIBreakdown),
      props: breakdownProps,
      writable: ["items"],
    },
    KpiCard: {
      description: KPI_CARD_DESCRIPTION,
      component: withoutOutsideCss(A2UIKpiCard),
      props: kpiCardProps,
    },
    FilterBar: {
      description: FILTER_BAR_DESCRIPTION,
      component: withoutOutsideCss(A2UIFilterBar),
      props: filterBarProps,
      events: {
        onChange: {
          description:
            "Sent when the person picks another option of a filter, with the filter's id, the value and label picked, and every filter's value.",
          parameters: z.object({
            filter: z.string(),
            value: z.string(),
            label: z.string(),
            filters: z.record(z.string(), z.string()),
          }),
        },
      },
    },
    SourceNote: {
      description: SOURCE_NOTE_DESCRIPTION,
      component: withoutOutsideCss(A2UISourceNote),
      props: sourceNoteProps,
    },
  },
});

const radius = (scale: number) => `calc(var(--radius) * ${scale})`;

/**
 * OpenBot's tokens, by reference. They switch under `.dark` themselves, so one set covers both
 * schemes, and set at the top level they outrank the SDK's built-in dark values. Status tints,
 * highlights and shadows have no OpenBot token and keep the SDK's light and dark values.
 *
 * The font is spelled out rather than `var(--font-sans)`: that one lives in `@theme inline`, which
 * Tailwind inlines into utilities instead of emitting as a variable.
 */
export const OPENBOT_UI_THEME: GenerativeUITheme = {
  "--a2ui-font-family":
    '"Inter Variable", ui-sans-serif, system-ui, sans-serif',
  "--a2ui-color-text-default": "var(--foreground)",
  "--a2ui-color-text-prose": "var(--foreground)",
  "--a2ui-color-text-primary": "var(--foreground)",
  "--a2ui-color-text-emphasis": "var(--foreground)",
  "--a2ui-color-text-secondary": "var(--muted-foreground)",
  "--a2ui-color-text-tertiary": "var(--muted-foreground)",
  "--a2ui-color-text-success": "var(--success)",
  "--a2ui-color-text-danger": "var(--destructive)",
  "--a2ui-color-surface": "var(--card)",
  "--a2ui-color-surface-secondary": "var(--muted)",
  "--a2ui-color-surface-tertiary": "var(--accent)",
  "--a2ui-color-surface-elevated": "var(--popover)",
  "--a2ui-color-surface-elevated-secondary": "var(--muted)",
  "--a2ui-color-surface-inverted": "var(--foreground)",
  "--a2ui-color-surface-soft": "var(--muted)",
  "--a2ui-color-success-solid": "var(--success)",
  "--a2ui-color-danger-solid": "var(--destructive)",
  "--a2ui-color-border-default": "var(--border)",
  "--a2ui-color-border-subtle": "var(--border)",
  "--a2ui-color-border-strong": "var(--input)",
  "--a2ui-color-border-control": "var(--input)",
  "--a2ui-color-border-success": "var(--success)",
  "--a2ui-color-border-danger": "var(--destructive)",
  "--a2ui-color-accent": "var(--primary)",
  "--a2ui-color-on-accent": "var(--primary-foreground)",
  "--a2ui-color-panel": "var(--popover)",
  "--a2ui-color-control": "var(--background)",
  "--a2ui-color-focus": "var(--ring)",
  "--a2ui-color-badge-secondary": "var(--secondary)",
  "--a2ui-radius-sm": radius(0.6),
  "--a2ui-radius-md": radius(0.8),
  "--a2ui-radius-lg": radius(1),
  "--a2ui-radius-xl": radius(1.4),
  "--a2ui-radius-2xl": radius(1.8),
  "--a2ui-radius-3xl": radius(2.2),
  "--a2ui-radius-4xl": radius(2.6),
  // The gallery's fixed series colours, so a series reads the same in either kind of chart.
  "--a2ui-chart-1": SERIES_COLOURS[0],
  "--a2ui-chart-2": SERIES_COLOURS[1],
  "--a2ui-chart-3": SERIES_COLOURS[2],
  "--a2ui-chart-4": SERIES_COLOURS[3],
  "--a2ui-chart-5": SERIES_COLOURS[4],
  "--a2ui-chart-6": seriesColour(5),
};

const GENERATIVE_UI = {
  ui: OPENBOT_UI,
  theme: OPENBOT_UI_THEME,
} satisfies NonNullable<CopilotKitProviderProps["generativeUI"]>;

/**
 * Prop presence is what makes the browser send the catalog: CopilotKit puts it on each run as the run
 * starts, and only while the provider has it. So it is left out only where the server has said it
 * doesn't draw generated interfaces (`false`), never while the answer isn't in (`undefined`).
 *
 * WHY NOT UNTIL THE ANSWER IS IN. Every turn must be able to draw. The signed-in gate reads what the
 * server can do before the app is drawn, but a read that failed left the answer out for the rest of
 * the visit, and every message sent meanwhile went without the catalog: the Bot drew nothing
 * (tests/generative-ui-every-turn.test.tsx). Sending it while the answer isn't in is safe where
 * generated interfaces are off: the server switches its half off explicitly, so a run's catalog can't
 * turn it back on (`generativeUiMiddlewares`, openbot-backend server/src/copilot.ts), and without that
 * half no interface reaches the browser to draw.
 */
export function generativeUiProviderOptions(enabled: boolean | undefined) {
  return enabled === false ? {} : { generativeUI: GENERATIVE_UI };
}
