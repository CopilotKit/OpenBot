/**
 * OpenBot's color scheme: every color every app draws with, light and dark, in one place.
 *
 * This is the source. `bun run tokens:generate` writes it into each app's copy (the list is in
 * `targets.ts`), and `tokens/tests/generated.test.ts` fails when a copy differs. Change a color
 * here, never in a copy. A new color is a change to the scheme: agree it first, then add it here
 * with a light and a dark value (docs/app-guidelines.md).
 *
 * The names are shadcn's, so a stock shadcn theme drops in, plus `success`, `warning`,
 * `in-progress` and the empty-state pattern's color.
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
  "in-progress":
    "What is under way and has no outcome yet: a run, a task or a step that hasn't finished.",
  border: "Lines between things.",
  input: "A field's border.",
  ring: "Focus.",
  "chart-1": "A chart's first series.",
  "chart-2": "A chart's second series.",
  "chart-3": "A chart's third series.",
  "chart-4": "A chart's fourth series.",
  "chart-5": "A chart's fifth series.",
  "empty-pattern-color": "The pattern behind an empty state.",
  sidebar: "The frame: the sidebar, and the window edge it shares a tint with.",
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
 * Three surfaces, darkest to lightest: the frame (the sidebar's tint, which the window edge shares),
 * the panel the page sits in, and the white cards on it. The values are the light mode of the
 * Figma UI Kit's `Semantic` collection (2026-12-03): a neutral near-white panel, blue-gray fills on
 * Tailwind slate's hues, and a near-black blue for text and the main action. Secondary and accent
 * are one pale blue; muted is a step deeper and is the frame's tint too. CopilotKit's lavender is
 * kept for what it marks: the ring is the kit's lavender, and the selected sidebar row is a lilac
 * tint.
 */
const light: Palette = {
  background: "oklch(0.985 0 0)",
  foreground: "oklch(0.179 0.02 252.2)",
  card: "oklch(1 0 0)",
  "card-foreground": "oklch(0.179 0.02 252.2)",
  popover: "oklch(1 0 0)",
  "popover-foreground": "oklch(0.179 0.02 252.2)",
  primary: "oklch(0.179 0.02 252.2)",
  "primary-foreground": "oklch(1 0 0)",
  secondary: "oklch(0.962 0.011 252.1)",
  "secondary-foreground": "oklch(0.179 0.02 252.2)",
  muted: "oklch(0.936 0.009 264.5)",
  "muted-foreground": "oklch(0.46 0.014 248.1)",
  accent: "oklch(0.962 0.011 252.1)",
  "accent-foreground": "oklch(0.179 0.02 252.2)",
  destructive: "oklch(0.46 0.173 22.6)",
  success: "oklch(0.461 0.0903 168.6)",
  /*
   * The kit's warning/25, a step deeper than its warning (warning/30, #a84900): a badge draws its
   * words in the status color on its 10% tint, and #a84900 reads at 4.20:1 there over a muted row.
   */
  warning: "oklch(0.492 0.143 44)",
  "in-progress": "oklch(0.448 0.189 261.7)",
  /*
   * Every line (`border`, `input`, `sidebar-border`) is one opaque gray, the design's `Lines/border`:
   * #E7E7E8 here, #2B323A in dark. That is about 1.24:1 against a card in light and 1.38:1 in dark;
   * on a gray fill it is fainter: 1.11:1 on `secondary` in light, and 1.03:1 on `muted` and the
   * sidebar, which are nearly its own gray. A line is never the only cue of a control: a
   * checkbox's or a radio's edge is `muted-foreground` (docs/design-system.md).
   */
  border: "oklch(0.928 0.001 252)",
  input: "oklch(0.928 0.001 252)",
  ring: "oklch(0.607 0.09 271.7)",
  /*
   * The chart series are the design's chart colours (its Semantic set's colors/charts): blue,
   * apricot, green, rose and lavender, first to fifth; its sixth, turquoise, is too gray for a
   * series here and is left out. Each is clearly colourful and at least 3:1 against the card in its
   * mode, and the order keeps neighbours apart for protan, deutan and tritan colour vision
   * (tokens/tests/chart.test.ts holds both).
   */
  "chart-1": "oklch(0.5313 0.1593 263.29)",
  "chart-2": "oklch(0.6251 0.1529 55.75)",
  "chart-3": "oklch(0.6036 0.1335 160.69)",
  "chart-4": "oklch(0.6296 0.112 330.17)",
  "chart-5": "oklch(0.6327 0.151 286.12)",
  "empty-pattern-color": "oklch(0.746 0.117 279.9)",
  sidebar: "oklch(0.936 0.009 264.5)",
  "sidebar-foreground": "oklch(0.179 0.02 252.2)",
  "sidebar-primary": "oklch(0.179 0.02 252.2)",
  "sidebar-primary-foreground": "oklch(1 0 0)",
  "sidebar-accent": "oklch(0.832 0.085 281.4 / 30%)",
  "sidebar-accent-foreground": "oklch(0.179 0.02 252.2)",
  "sidebar-border": "oklch(0.928 0.001 252)",
  "sidebar-ring": "oklch(0.607 0.09 271.7)",
};

/*
 * The same three surfaces on a near-black blue-gray ground, from the dark mode of the same
 * `Semantic` collection: the frame darkest, the cards lightest. Every gray sits on one hue, 252,
 * with a faint tint: slate's own dark leans indigo, which reads as purple.
 * The fills are lighter than the cards, as shadcn's dark fills are, so a button or badge never
 * reads as a hole: secondary a step above the card, muted and accent a step above that.
 */
const dark: Palette = {
  background: "oklch(0.179 0.02 252.2)",
  foreground: "oklch(0.962 0.011 252.1)",
  card: "oklch(0.206 0.019 252.1)",
  "card-foreground": "oklch(0.962 0.011 252.1)",
  popover: "oklch(0.206 0.019 252.1)",
  "popover-foreground": "oklch(0.962 0.011 252.1)",
  primary: "oklch(0.962 0.011 252.1)",
  "primary-foreground": "oklch(0.179 0.02 252.2)",
  secondary: "oklch(0.253 0.016 252.4)",
  "secondary-foreground": "oklch(0.962 0.011 252.1)",
  muted: "oklch(0.33 0.015 252.3)",
  "muted-foreground": "oklch(0.719 0.012 252.1)",
  accent: "oklch(0.33 0.015 252.3)",
  "accent-foreground": "oklch(0.962 0.011 252.1)",
  /*
   * A red, not a pink. The kit's pale #f6a8af, laid at a tint over these blue-gray surfaces, came
   * out a violet gray, and every delete confirmation and destructive card lost its red. This one
   * is as saturated as a red can be while its words still read at 4.5:1 on the page, a card, and
   * a badge's 10% and 12% tint over a muted row, and on a button's 20% and 25% fill (shadcn's
   * dark red, oklch(0.704 0.191 22.2), falls to 3.7:1 there). In dark, a destructive or warning
   * fill is 20%, as shadcn's is, where light's is 10% (docs/design-system.md, "Status fills");
   * tokens/tests/status-fill.test.ts holds the fill red and its words readable.
   */
  destructive: "oklch(0.77 0.135 22)",
  success: "oklch(0.782 0.1307 173)",
  warning: "oklch(0.783 0.156 60.7)",
  "in-progress": "oklch(0.821 0.089 262.1)",
  border: "oklch(0.314 0.017 251.8)",
  input: "oklch(0.314 0.017 251.8)",
  ring: "oklch(0.607 0.09 271.7)",
  "chart-1": "oklch(0.708 0.1227 242.84)",
  "chart-2": "oklch(0.7969 0.1241 64.37)",
  "chart-3": "oklch(0.7933 0.1081 158.73)",
  "chart-4": "oklch(0.7051 0.1077 12.04)",
  "chart-5": "oklch(0.855 0.107 315.97)",
  "empty-pattern-color": "oklch(0.832 0.085 281.4)",
  sidebar: "oklch(0.113 0.011 251.8)",
  "sidebar-foreground": "oklch(0.962 0.011 252.1)",
  "sidebar-primary": "oklch(0.962 0.011 252.1)",
  "sidebar-primary-foreground": "oklch(0.179 0.02 252.2)",
  "sidebar-accent": "oklch(0.832 0.085 281.4 / 12%)",
  "sidebar-accent-foreground": "oklch(0.962 0.011 252.1)",
  "sidebar-border": "oklch(0.314 0.017 251.8)",
  "sidebar-ring": "oklch(0.607 0.09 271.7)",
};

export const scheme = { light, dark } as const;

export type Mode = keyof typeof scheme;

export const TOKENS = Object.keys(MEANING) as Token[];
