import type { Slide, SlideLayout, ThemeOverride } from "./kinds";

/**
 * The look a typed artifact gets when nobody set a theme: "Ink and blue".
 *
 * WHY. A deck, dashboard or document with no theme was drawn in the app's own tokens, and the app's
 * `primary` is ink, so it came out black and white (a Bot's business deck, Dec 2026). Every leading
 * assistant draws a designed deck by default and lets the person change it after: Gemini Canvas
 * builds slides "complete with a theme" (Google Workspace Updates, 2025-10-28), Claude for
 * PowerPoint uses "professional defaults" on a blank deck (claude.com/docs/office-agents), Gamma
 * picks a theme for the content (help.gamma.app). Three options were compared on the same deck and
 * this one was picked.
 *
 * WHAT IT IS. Ink title slides (in light and in dark), sections and every brand mark (the title's rule, buttons, links) on
 * the brand blue, quotes on a quiet fill, and charts in the scheme's own series (blue, then amber). Every colour is one of the design system's own tokens, named here and resolved
 * against `@openbot/tokens/scheme` by whoever draws (the app's renderer, the PowerPoint export), so a
 * change to the scheme reaches the default and this file holds no colour of its own. Greys, lines,
 * corners and type stay the design system's.
 *
 * WHO GETS IT. It is applied where the artifact is drawn and exported, never in a Bot's
 * instructions, so every Bot gets it, built-in or connected over AG-UI. A theme the Bot or the
 * person sets wins over it, whole: a brand is never mixed with the default.
 */
export const DEFAULT_ARTIFACT_DESIGN = {
  id: "ink-and-blue",
  name: "Ink and blue",
  /** Which scheme token each theme colour takes, in light and in dark alike. */
  tokens: {
    primary: "chart-1",
  },
  /** The background a slide of this layout takes when the slide names none. */
  backgrounds: {
    title: "inverse",
    section: "primary",
    quote: "muted",
  } satisfies Partial<Record<SlideLayout, NonNullable<Slide["background"]>>>,
} as const;

export type DefaultArtifactDesign = typeof DEFAULT_ARTIFACT_DESIGN;

/** The scheme tokens the default reads, by name: `chart-1` and the like. */
export type DefaultDesignToken =
  (typeof DEFAULT_ARTIFACT_DESIGN.tokens)[keyof typeof DEFAULT_ARTIFACT_DESIGN.tokens];

/**
 * The default's theme, its colours resolved from the scheme's light and dark palettes. Passed the
 * scheme so this file needs no dependency on the tokens package.
 */
export function defaultDesignTheme(palettes: {
  light: Record<DefaultDesignToken, string>;
  dark: Record<DefaultDesignToken, string>;
}): ThemeOverride {
  const { primary } = DEFAULT_ARTIFACT_DESIGN.tokens;
  return {
    colors: { primary: palettes.light[primary] },
    dark: { primary: palettes.dark[primary] },
  };
}

/**
 * Whether an artifact is drawn in the default: only when no theme was set, by its content (the Bot
 * or a person's restyle saved into it) or by whoever shows it.
 */
export function usesDefaultDesign(
  ...themes: (ThemeOverride | undefined)[]
): boolean {
  return themes.every((theme) => theme === undefined);
}

/**
 * The background a slide is drawn on: its own, else the default's for its layout, else plain.
 *
 * The title slide is ink in both modes. `inverse` is ink on a light page, but on a dark page it is
 * the light text colour, which drew a bright, pale title slide in the middle of a dark app; there the
 * plain dark ground is already ink, so the title slide takes it. An export is always light.
 */
export function slideBackground(
  slide: Pick<Slide, "layout" | "background">,
  inDefault: boolean,
  dark = false,
): NonNullable<Slide["background"]> {
  if (slide.background) return slide.background;
  if (!inDefault) return "default";
  const backgrounds: Partial<
    Record<SlideLayout, NonNullable<Slide["background"]>>
  > = DEFAULT_ARTIFACT_DESIGN.backgrounds;
  const background = backgrounds[slide.layout] ?? "default";
  return dark && background === "inverse" ? "default" : background;
}
