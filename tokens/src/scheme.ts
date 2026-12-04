/**
 * OpenBot's color scheme: every color every app draws with, light and dark, in one place.
 *
 * This is the source. `bun run tokens:generate` writes it into each app's copy (the list is in
 * `targets.ts`), and `tokens/tests/generated.test.ts` fails when a copy differs. Change a color
 * here, never in a copy. A new color is a change to the scheme: agree it first, then add it here
 * with a light and a dark value (docs/app-guidelines.md).
 *
 * The names are shadcn's, so a stock shadcn theme drops in, plus `success`, `warning`, the
 * empty-state pattern's color and the window the sidebar and the page lie on.
 *
 * A color is never renamed or removed. A customer's theme (brand.yaml's `skin.stylesheet`) sets
 * these names, and a theme that sets one the scheme no longer has would quietly stop working. Change
 * a value; add a color; never take a name away.
 */

/** What each color is for. A color that doesn't mean one of these is no color. */
export const MEANING = {
  background: "The panel a page sits in.",
  foreground: "Text on the background.",
  card: "A card on the panel: the lightest surface.",
  "card-foreground": "Text on a card.",
  popover: "Menus, pickers and popovers.",
  "popover-foreground": "Text in a popover.",
  primary: "The main action.",
  "primary-foreground": "Text on the main action.",
  secondary: "A quieter action, or a badge.",
  "secondary-foreground": "Text on a secondary fill.",
  muted: "A quiet fill.",
  "muted-foreground": "Quieter text: descriptions, hints, times.",
  accent: "The highlighted row in a menu or a list.",
  "accent-foreground": "Text on the highlighted row.",
  destructive: "What deletes, or what failed.",
  success: "What worked, or is working.",
  warning:
    "What needs the person: something waits on them, or may not go as they expect. Never decoration.",
  border: "Lines between things.",
  input: "A field's border.",
  ring: "Focus.",
  "chart-1": "A chart's first series.",
  "chart-2": "A chart's second series.",
  "chart-3": "A chart's third series.",
  "chart-4": "A chart's fourth series.",
  "chart-5": "A chart's fifth series.",
  "empty-pattern-color": "The pattern behind an empty state.",
  window:
    "The window the sidebar and the page lie on: its edges, and the seam between the two.",
  "window-foreground":
    "What is drawn on the window: its dots, and the bar in the notch that marks what is open.",
  sidebar:
    "The frame: the sidebar, the strip and the row of the window's buttons.",
  "sidebar-foreground": "Text in the sidebar.",
  "sidebar-primary": "The main action in the sidebar.",
  "sidebar-primary-foreground": "Text on the sidebar's main action.",
  "sidebar-accent": "The selected sidebar row.",
  "sidebar-accent-foreground": "Text on the selected sidebar row.",
  "sidebar-border": "Lines in the sidebar.",
  "sidebar-ring": "Focus in the sidebar.",
} as const;

export type Token = keyof typeof MEANING;

export type Palette = Record<Token, string>;

/*
 * Four surfaces, darkest to lightest: the window, dark in light too, which the sidebar and the page
 * lie on; the frame (the sidebar's tint); the panel the page sits in; and the white cards on it,
 * the way Linear draws the last three. Every gray is Tailwind's slate at the gray's own lightness.
 * CopilotKit's lavender is kept for what it marks: the ring is its periwinkle, and the selected
 * sidebar row is a lilac tint.
 */
const light: Palette = {
  background: "oklch(0.983 0.003 247.9)",
  foreground: "oklch(0.108 0.042 264.7)",
  card: "oklch(1 0 0)",
  "card-foreground": "oklch(0.108 0.042 264.7)",
  popover: "oklch(1 0 0)",
  "popover-foreground": "oklch(0.108 0.042 264.7)",
  primary: "oklch(0.108 0.042 264.7)",
  "primary-foreground": "oklch(1 0 0)",
  secondary: "oklch(0.956 0.009 250.2)",
  "secondary-foreground": "oklch(0.108 0.042 264.7)",
  muted: "oklch(0.956 0.009 250.2)",
  "muted-foreground": "oklch(0.506 0.045 257.4)",
  accent: "oklch(0.956 0.009 250.2)",
  "accent-foreground": "oklch(0.108 0.042 264.7)",
  destructive: "oklch(0.46 0.173 22.6)",
  success: "oklch(0.514 0.1 167.2)",
  warning: "oklch(0.521 0.143 47.7)",
  /*
   * Every line (`border`, `input`, `sidebar-border`) is the text color at one strength: 10% here,
   * 12% in dark. That is about 1.25:1 against a card in light and 1.38:1 in dark, as light as the
   * lines in ChatGPT, Claude and Grok. A line is never the only cue of a control: a checkbox's or a
   * radio's edge is `muted-foreground` (docs/design-system.md).
   */
  border: "oklch(0.108 0.042 264.7 / 10%)",
  input: "oklch(0.108 0.042 264.7 / 10%)",
  ring: "oklch(0.638 0.167 276.1)",
  /*
   * The chart series are OpenBot's own hues: the brand blue, warning's amber, success's teal,
   * destructive's rose and the sidebar's violet. Each is clearly colourful and at least 3:1 against
   * the card in its mode, and the order keeps neighbours apart for protan, deutan and tritan
   * colour vision (tokens/tests/chart.test.ts holds both).
   */
  "chart-1": "oklch(0.46 0.2 264)",
  "chart-2": "oklch(0.66 0.146 66)",
  "chart-3": "oklch(0.62 0.122 170)",
  "chart-4": "oklch(0.5 0.2 18)",
  "chart-5": "oklch(0.6 0.2 286)",
  "empty-pattern-color": "oklch(0.746 0.117 279.9)",
  // The design's window, #0B121A, with its dots in white.
  window: "oklch(0.179 0.02 252.2)",
  "window-foreground": "oklch(1 0 0)",
  sidebar: "oklch(0.948 0.01 251.8)",
  "sidebar-foreground": "oklch(0.108 0.042 264.7)",
  "sidebar-primary": "oklch(0.108 0.042 264.7)",
  "sidebar-primary-foreground": "oklch(1 0 0)",
  "sidebar-accent": "oklch(0.832 0.085 281.4 / 30%)",
  "sidebar-accent-foreground": "oklch(0.108 0.042 264.7)",
  "sidebar-border": "oklch(0.108 0.042 264.7 / 10%)",
  "sidebar-ring": "oklch(0.638 0.167 276.1)",
};

/*
 * The same surfaces on a near-black blue-gray ground: the frame darkest, the cards lightest. The
 * window is the one out of that order: the design lifts it above the slabs here, a violet-gray
 * (#4A4E66, the one gray with a tint of its own in dark), so the dark slabs stand out on it.
 * The grays are slate with its hue moved from 265 to 252 and 40% of its tint: slate's own dark
 * leans indigo, which reads as purple.
 * Secondary and muted fills are lighter than the cards, as shadcn's dark fills are, so a button or
 * badge never reads as a hole.
 */
const dark: Palette = {
  background: "oklch(0.182 0.017 252)",
  foreground: "oklch(0.956 0.004 252)",
  card: "oklch(0.212 0.017 252)",
  "card-foreground": "oklch(0.956 0.004 252)",
  popover: "oklch(0.212 0.017 252)",
  "popover-foreground": "oklch(0.956 0.004 252)",
  primary: "oklch(0.956 0.004 252)",
  "primary-foreground": "oklch(0.108 0.017 252)",
  secondary: "oklch(0.253 0.017 252)",
  "secondary-foreground": "oklch(0.956 0.004 252)",
  muted: "oklch(0.253 0.017 252)",
  "muted-foreground": "oklch(0.69 0.016 252)",
  accent: "oklch(0.28 0.016 252)",
  "accent-foreground": "oklch(0.956 0.004 252)",
  destructive: "oklch(0.792 0.121 16.4)",
  success: "oklch(0.832 0.13 170.1)",
  warning: "oklch(0.828 0.189 84.4)",
  border: "oklch(0.956 0.004 252 / 12%)",
  input: "oklch(0.956 0.004 252 / 12%)",
  ring: "oklch(0.713 0.151 277.7)",
  "chart-1": "oklch(0.58 0.2 264)",
  "chart-2": "oklch(0.76 0.168 66)",
  "chart-3": "oklch(0.86 0.17 170)",
  "chart-4": "oklch(0.6 0.2 18)",
  "chart-5": "oklch(0.76 0.128 286)",
  "empty-pattern-color": "oklch(0.832 0.085 281.4)",
  // The design's window, #4A4E66, with its dots in the text's color.
  window: "oklch(0.43 0.04 277.2)",
  "window-foreground": "oklch(0.956 0.004 252)",
  sidebar: "oklch(0.156 0.017 252)",
  "sidebar-foreground": "oklch(0.956 0.004 252)",
  "sidebar-primary": "oklch(0.956 0.004 252)",
  "sidebar-primary-foreground": "oklch(0.108 0.017 252)",
  "sidebar-accent": "oklch(0.832 0.085 281.4 / 12%)",
  "sidebar-accent-foreground": "oklch(0.956 0.004 252)",
  "sidebar-border": "oklch(0.956 0.004 252 / 12%)",
  "sidebar-ring": "oklch(0.713 0.151 277.7)",
};

export const scheme = { light, dark } as const;

export type Mode = keyof typeof scheme;

export const TOKENS = Object.keys(MEANING) as Token[];
