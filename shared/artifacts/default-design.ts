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
 * person sets wins over it, whole: a brand is never mixed with the default. Since 16 Dec 2026 a Bot
 * is told to set one on every artifact, chosen for its subject as Claude does (bot-prompt/artifacts.ts),
 * so this is the fallback for an artifact nobody themed.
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
 * An inverse slide is ink in both modes. `inverse` is ink on a light page, but on a dark page it is
 * the light text colour, which drew a bright, pale title slide in the middle of a dark app; there the
 * plain dark ground is already ink, so the slide takes it. `dark` is whether the deck is drawn dark:
 * its theme's own surface when it sets one, else the app's mode. An export is always light.
 *
 * WHATEVER SET IT (16 Dec 2026). This held only for the default's own title slides. Told to choose a
 * deck's look for its subject, GPT-6.2 Sol set a dark layer on a finance deck and `"background":
 * "inverse"` on its title slide, as the artifacts guide suggests, and in dark mode that title slide
 * drew pale, the one light slide in a dark deck (live, by hand). So a slide that names inverse
 * itself takes the same rule.
 */
export function slideBackground(
  slide: Pick<Slide, "layout" | "background">,
  inDefault: boolean,
  dark = false,
): NonNullable<Slide["background"]> {
  const backgrounds: Partial<
    Record<SlideLayout, NonNullable<Slide["background"]>>
  > = DEFAULT_ARTIFACT_DESIGN.backgrounds;
  const background =
    slide.background ??
    (inDefault ? (backgrounds[slide.layout] ?? "default") : "default");
  return dark && background === "inverse" ? "default" : background;
}
