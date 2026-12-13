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
  "border-lit":
    "The top edge of a raised surface (a card, a menu, a dialog, the message box), lit from above.",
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
 * Three surfaces, darkest to lightest: the frame (the sidebar, which the window edge shares), the
 * panel the page sits in, and the white cards on it. Each mode's grays are worked out from one base,
 * the sidebar's color, with one contrast level, the way Linear builds its themes (the color
 * sandbox, 2026-12-10: light base #e0e1e6, dark base #09090a, contrast 50). Here the panel is
 * 1.25:1 from the sidebar, on a cool hue (272) with the faintest tint; the panel itself is neutral,
 * since a tint under a 10% warning fill turns its orange gray. Text and the main action are a
 * near-black, so buttons stay black and white. Focus and the selected sidebar row are Linear's
 * indigo, #5e6ad2.
 */
const light: Palette = {
  background: "oklch(0.986 0 0)",
  foreground: "oklch(0.179 0.0108 272)",
  card: "oklch(1 0 0)",
  "card-foreground": "oklch(0.179 0.0108 272)",
  popover: "oklch(1 0 0)",
  "popover-foreground": "oklch(0.179 0.0108 272)",
  primary: "oklch(0.179 0.0108 272)",
  "primary-foreground": "oklch(1 0 0)",
  secondary: "oklch(0.963 0.006 272)",
  "secondary-foreground": "oklch(0.179 0.0108 272)",
  muted: "oklch(0.937 0.0054 272)",
  "muted-foreground": "oklch(0.46 0.0078 272)",
  accent: "oklch(0.963 0.006 272)",
  "accent-foreground": "oklch(0.179 0.0108 272)",
  destructive: "oklch(0.46 0.173 22.6)",
  success: "oklch(0.451 0.0903 168.6)",
  /*
   * Deeper than the kit's warning (#a84900), as success is a step deeper than the kit's: a badge
   * draws its words in the status color on its 10% tint, and has to read at 4.5:1 there on the
   * sidebar too.
   */
  warning: "oklch(0.477 0.143 44)",
  "in-progress": "oklch(0.448 0.189 261.7)",
  /*
   * Every line (`border`, `input`, `sidebar-border`) is the text color, seen through: 10% here, 12%
   * in dark, as Linear draws its lines. Laid over whatever it is drawn on, a line is always the same
   * small step from it: about 1.23:1 on every surface in light, and 1.30:1 (the sidebar) to 1.42:1
   * (a gray fill) in dark, where an opaque gray vanished on `muted` (1.03:1). A line is never the
   * only cue of a control: a checkbox's or a radio's edge is `muted-foreground`
   * (docs/design-system.md).
   *
   * `border-lit` is a raised surface's top edge. Light falls from above: in dark the top edge is the
   * text color at 20%, brighter than the sides; in light it is 6%, fainter than them.
   */
  border: "oklch(0.179 0.0108 272 / 10%)",
  input: "oklch(0.179 0.0108 272 / 10%)",
  "border-lit": "oklch(0.179 0.0108 272 / 6%)",
  ring: "oklch(0.567 0.1585 275.2)",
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
  "empty-pattern-color": "oklch(0.746 0.1268 275.2)",
  sidebar: "oklch(0.911 0.006 272)",
  "sidebar-foreground": "oklch(0.179 0.0108 272)",
  "sidebar-primary": "oklch(0.179 0.0108 272)",
  "sidebar-primary-foreground": "oklch(1 0 0)",
  "sidebar-accent": "oklch(0.767 0.0951 275.2 / 30%)",
  "sidebar-accent-foreground": "oklch(0.179 0.0108 272)",
  "sidebar-border": "oklch(0.179 0.0108 272 / 10%)",
  "sidebar-ring": "oklch(0.567 0.1585 275.2)",
};

/*
 * The same three surfaces in Linear's dark, measured from its app: the sidebar #09090a, the panel
 * 1.05:1 above it and the cards 1.05:1 above that, every gray on one hue (286) with almost no tint.
 * Dark steps are smaller than light's, as Linear's are. The fills are lighter than the cards, as
 * shadcn's dark fills are, so a button or badge never reads as a hole: secondary a step above the
 * card, muted and accent a step above that. The ring is Linear's indigo lifted to L 0.61, so it
 * reaches 3:1 on `muted`.
 */
const dark: Palette = {
  background: "oklch(0.172 0.0032 286)",
  foreground: "oklch(0.962 0.002 286)",
  card: "oklch(0.203 0.0031 286)",
  "card-foreground": "oklch(0.962 0.002 286)",
  popover: "oklch(0.203 0.0031 286)",
  "popover-foreground": "oklch(0.962 0.002 286)",
  primary: "oklch(0.962 0.002 286)",
  "primary-foreground": "oklch(0.172 0.0032 286)",
  secondary: "oklch(0.246 0.0028 286)",
  "secondary-foreground": "oklch(0.962 0.002 286)",
  muted: "oklch(0.323 0.0026 286)",
  "muted-foreground": "oklch(0.719 0.0022 286)",
  accent: "oklch(0.323 0.0026 286)",
  "accent-foreground": "oklch(0.962 0.002 286)",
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
  border: "oklch(0.962 0.002 286 / 12%)",
  input: "oklch(0.962 0.002 286 / 12%)",
  "border-lit": "oklch(0.962 0.002 286 / 20%)",
  ring: "oklch(0.61 0.1585 275.2)",
  "chart-1": "oklch(0.58 0.2 264)",
  "chart-2": "oklch(0.76 0.168 66)",
  "chart-3": "oklch(0.86 0.17 170)",
  "chart-4": "oklch(0.6 0.2 18)",
  "chart-5": "oklch(0.76 0.128 286)",
  "empty-pattern-color": "oklch(0.832 0.0951 275.2)",
  sidebar: "oklch(0.14 0.002 286)",
  "sidebar-foreground": "oklch(0.962 0.002 286)",
  "sidebar-primary": "oklch(0.962 0.002 286)",
  "sidebar-primary-foreground": "oklch(0.172 0.0032 286)",
  "sidebar-accent": "oklch(0.832 0.0951 275.2 / 14%)",
  "sidebar-accent-foreground": "oklch(0.962 0.002 286)",
  "sidebar-border": "oklch(0.962 0.002 286 / 12%)",
  "sidebar-ring": "oklch(0.61 0.1585 275.2)",
};

export const scheme = { light, dark } as const;

export type Mode = keyof typeof scheme;

export const TOKENS = Object.keys(MEANING) as Token[];
