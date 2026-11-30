import type {
  ThemeColors,
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import { cn } from "@/lib/utils";

/**
 * A person's restyling of an artifact, laid over OpenBot's tokens.
 *
 * The override sets the scheme's own custom properties (`--primary`, `--chart-1`, `--radius`) on
 * the artifact's root, so every primitive and gallery component inside it follows, exactly as a
 * skin or a customer's theme does for the whole app. Nothing set means nothing changes: an
 * artifact with no theme is drawn in OpenBot's design system as it is, in light and in dark.
 */

const TOKENS: Record<Exclude<keyof ThemeColors, "chart">, string[]> = {
  primary: ["--primary", "--ring", "--sidebar-primary"],
  primaryForeground: ["--primary-foreground"],
  background: ["--background"],
  foreground: ["--foreground", "--popover-foreground"],
  card: ["--card", "--popover"],
  cardForeground: ["--card-foreground"],
  muted: ["--muted", "--secondary"],
  mutedForeground: ["--muted-foreground"],
  accent: ["--accent"],
  accentForeground: ["--accent-foreground"],
  border: ["--border", "--input"],
  success: ["--success"],
  warning: ["--warning"],
  destructive: ["--destructive"],
};

/** The custom properties an override sets, for light or for dark. */
export function themeVariables(
  theme: ThemeOverride | undefined,
  dark: boolean,
): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!theme) return vars;
  const layers = [theme.colors, dark ? theme.dark : undefined];
  for (const colors of layers) {
    if (!colors) continue;
    for (const [key, names] of Object.entries(TOKENS)) {
      const value = colors[key as keyof typeof TOKENS];
      if (value) for (const name of names) vars[name] = value;
    }
    colors.chart?.forEach((value, index) => {
      vars[`--chart-${index + 1}`] = value;
    });
  }
  if (theme.radius !== undefined) vars["--radius"] = `${theme.radius}rem`;
  if (theme.headingFontFamily ?? theme.fontFamily) {
    vars["--artifact-heading-font"] = (theme.headingFontFamily ??
      theme.fontFamily) as string;
  }
  return vars;
}

/** Overrides layered in order: the content's own theme first, then one the viewer passes. */
export function mergeThemes(
  ...themes: (ThemeOverride | undefined)[]
): ThemeOverride | undefined {
  const present = themes.filter((theme): theme is ThemeOverride => !!theme);
  if (present.length === 0) return undefined;
  const merged: ThemeOverride = {};
  for (const theme of present) {
    Object.assign(merged, theme, {
      colors: { ...merged.colors, ...theme.colors },
      dark: { ...merged.dark, ...theme.dark },
    });
  }
  return merged;
}

/** Whether the page is dark right now: the app's `dark` class on the root, live. */
function subscribeToDark(changed: () => void) {
  if (typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

function isDark() {
  return document.documentElement.classList.contains("dark");
}

export function useDarkMode(): boolean {
  return useSyncExternalStore(subscribeToDark, isDark, () => false);
}

/** How an asset reference (`asset:<sha256>`) becomes an address the viewer can load. */
export type AssetResolver = (sha256: string) => string | undefined;

export const ArtifactAssetsContext = createContext<AssetResolver | undefined>(
  undefined,
);

/** An image source as the browser should load it, or nothing when it can't be shown. */
export function useImageSource(src: string): string | undefined {
  const resolve = useContext(ArtifactAssetsContext);
  if (src.startsWith("asset:")) return resolve?.(src.slice("asset:".length));
  if (
    /^https:\/\//i.test(src) ||
    /^data:image\/(png|jpeg|gif|webp);/i.test(src)
  )
    return src;
  return undefined;
}

/**
 * The root every typed artifact draws inside: the theme's properties, and the font when one is
 * named. Headings inside read `--artifact-heading-font` through `HEADING_FONT`.
 */
export function ArtifactThemeScope({
  theme,
  className,
  children,
  style,
}: {
  theme: ThemeOverride | undefined;
  className?: string;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const dark = useDarkMode();
  const vars = themeVariables(theme, dark);
  return (
    <div
      className={cn("text-foreground", className)}
      data-slot="artifact-theme"
      data-themed={theme ? "" : undefined}
      style={{
        ...vars,
        ...(theme?.fontFamily ? { fontFamily: theme.fontFamily } : {}),
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** The heading font: the theme's, or the body's. */
export const HEADING_FONT: CSSProperties = {
  fontFamily: "var(--artifact-heading-font, inherit)",
};
