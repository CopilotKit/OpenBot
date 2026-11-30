import type {
  ThemeColors,
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import { createContext, type CSSProperties, useContext } from "react";
import { SERIES_COLOURS } from "@/components/gallery/palette";

/**
 * A person's theme laid over OpenBot's tokens, as CSS custom properties on the print root.
 *
 * Only shadcn's own variables are set, so every primitive and gallery component under the root
 * follows them with no change of its own (docs/design-system.md: "a stock shadcn theme restyles
 * everything"). The page is always light, so only `colors` applies; `dark` is for the viewer.
 */
const TOKEN_FOR: Record<Exclude<keyof ThemeColors, "chart">, string[]> = {
  primary: ["--primary"],
  primaryForeground: ["--primary-foreground"],
  background: ["--background"],
  foreground: ["--foreground"],
  card: ["--card", "--popover"],
  cardForeground: ["--card-foreground", "--popover-foreground"],
  muted: ["--muted", "--secondary"],
  mutedForeground: ["--muted-foreground"],
  accent: ["--accent"],
  accentForeground: ["--accent-foreground"],
  border: ["--border", "--input"],
  success: ["--success"],
  warning: ["--warning"],
  destructive: ["--destructive"],
};

export function themeStyle(theme: ThemeOverride | undefined): CSSProperties {
  const style: Record<string, string> = {};
  for (const [field, tokens] of Object.entries(TOKEN_FOR)) {
    const value = theme?.colors?.[field as keyof typeof TOKEN_FOR];
    if (typeof value !== "string") continue;
    for (const token of tokens) style[token] = value;
  }
  if (theme?.radius !== undefined) style["--radius"] = `${theme.radius}rem`;
  if (theme?.fontFamily) style.fontFamily = theme.fontFamily;
  const heading = theme?.headingFontFamily ?? theme?.fontFamily;
  if (heading) style["--print-heading-font"] = heading;
  return style as CSSProperties;
}

/** Series colours: the theme's when it names them, else the gallery's own palette. */
export function chartPalette(theme: ThemeOverride | undefined): string[] {
  const named = theme?.colors?.chart;
  return named && named.length > 0 ? [...named] : [...SERIES_COLOURS];
}

export const PaletteContext = createContext<string[]>([...SERIES_COLOURS]);

/** The colour of the `index`th series, in the palette the artifact's theme chose. */
export function useSeriesColour(): (index: number) => string {
  const palette = useContext(PaletteContext);
  return (index) => palette[index % palette.length] as string;
}
