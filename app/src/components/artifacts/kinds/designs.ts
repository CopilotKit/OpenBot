import {
  DEFAULT_ARTIFACT_DESIGN,
  defaultDesignTheme,
  usesDefaultDesign,
} from "@openbot/shared/artifacts/default-design";
import type { ThemeOverride } from "@openbot/shared/artifacts/kinds";
import { scheme } from "@openbot/tokens/scheme";
import { createContext, useContext } from "react";

/**
 * The default look ("Ink and blue", @openbot/shared/artifacts/default-design) as the app draws it:
 * its theme resolved from the scheme, and whether the slides inside are drawn in it.
 */

/** The default's theme, from the scheme this app was built with. */
export const DEFAULT_THEME: ThemeOverride = defaultDesignTheme(scheme);

/**
 * The theme an artifact is drawn in, and whether that is the default: the themes set (the content's,
 * then the viewer's), or the default when none is.
 */
export function artifactTheme(...themes: (ThemeOverride | undefined)[]): {
  theme: ThemeOverride | undefined;
  inDefault: boolean;
} {
  if (usesDefaultDesign(...themes)) {
    return { theme: DEFAULT_THEME, inDefault: true };
  }
  const set = themes.filter((theme): theme is ThemeOverride => !!theme);
  const merged: ThemeOverride = {};
  for (const theme of set) {
    Object.assign(merged, theme, {
      colors: { ...merged.colors, ...theme.colors },
      dark: { ...merged.dark, ...theme.dark },
    });
  }
  return { theme: merged, inDefault: false };
}

/** Set by a deck drawn in the default, so each slide takes the default's backgrounds. */
export const DefaultDesignContext = createContext(false);

export function useInDefaultDesign(): boolean {
  return useContext(DefaultDesignContext);
}

/** What a drawn artifact says it is drawn in, for tests and tools that read the page. */
export function designAttribute(inDefault: boolean): string | undefined {
  return inDefault ? DEFAULT_ARTIFACT_DESIGN.id : undefined;
}
