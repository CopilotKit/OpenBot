import type { ThemeOverride } from "@openbot/shared/artifacts/kinds";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import { cn } from "@/lib/utils";
import { isOwnAddress } from "@/lib/web-resources";
import { useArtifactMedium } from "./medium";
import { fillScheme, resolveThemeVariables } from "./theme-colors";

/**
 * A person's restyling of an artifact, laid over OpenBot's tokens.
 *
 * The override sets the scheme's own custom properties (`--primary`, `--chart-1`, `--radius`) on
 * the artifact's root, so every primitive and gallery component inside it follows, exactly as a
 * skin or a customer's theme does for the whole app. An artifact nobody set a theme for is drawn in
 * the default design ("Ink and blue", ./designs.ts), itself a theme made of the scheme's tokens.
 *
 * The colours are resolved by `theme-colors.ts`: the person's colours exactly, the theme's surfaces
 * in both modes, and every text colour it leaves out derived readable on them.
 *
 * ONLY THE ARTIFACT. The scope wraps the artifact's own content (a slide, a dashboard, a document),
 * never the viewer's controls around it: the deck's stepper, Notes and Present, the presenter's
 * bar, the version bar and Share keep the app's own tokens.
 */

/**
 * A theme's font stack, ending in the app's own sans face.
 *
 * FOUND LIVE (16 Dec 2026). Told to choose a look for the subject, Opus 5.5 set `fontFamily:
 * "Inter"` on a deck, and the deck drew in the browser's default serif: the app loads Inter as
 * "Inter Variable", so "Inter" named a font this device doesn't have, and a stack with no font the
 * browser has and no generic family falls to the browser's own default font, which is why CSS asks
 * every stack to end in a generic family (MDN, "font-family"). The theme says "Inter
 * is used otherwise", so every theme stack now ends in the app's own (`--font-sans`, Inter Variable
 * then the system's sans): a font the viewer has is used, any other falls to Inter. A stack that
 * already ends in a generic family ("Georgia, serif") says what it falls to, and is kept as written.
 */
export function themeFontStack(fonts: string): string {
  const last = fonts.split(",").at(-1)?.trim().toLowerCase() ?? "";
  return GENERIC_FAMILIES.has(last) ? fonts : `${fonts}, var(--font-sans)`;
}

/** CSS's generic font families (CSS Fonts 4), which every browser draws with a font it has. */
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/** The custom properties an override sets, for light or for dark. */
export function themeVariables(
  theme: ThemeOverride | undefined,
  dark: boolean,
): Record<string, string> {
  if (!theme) return {};
  const vars = resolveThemeVariables(theme, dark ? "dark" : "light");
  if (theme.radius !== undefined) vars["--radius"] = `${theme.radius}rem`;
  const heading = theme.headingFontFamily ?? theme.fontFamily;
  if (heading) vars["--artifact-heading-font"] = themeFontStack(heading);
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

/**
 * An image source as the browser should load it, or nothing when it can't be shown. A picture
 * stored with the artifact, an inline one and one of this OpenBot's own load at once. One from
 * another host is `held`: drawn as Show image, never loaded before the click
 * (lib/web-resources.ts). On paper nothing is fetched: a picture from the web is its placeholder.
 */
export function useImageSource(src: string): {
  src?: string;
  held?: string;
} {
  const resolve = useContext(ArtifactAssetsContext);
  const medium = useArtifactMedium();
  if (src.startsWith("asset:"))
    return { src: resolve?.(src.slice("asset:".length)) };
  if (/^data:image\/(png|jpeg|gif|webp);/i.test(src)) return { src };
  if (/^https:\/\//i.test(src)) {
    if (medium === "print") return {};
    return isOwnAddress(src) ? { src } : { held: src };
  }
  return {};
}

/**
 * The root every typed artifact's content draws inside: the theme's properties, and the font when
 * one is named. Headings inside read `--artifact-heading-font` through `HEADING_FONT`.
 *
 * When the theme's surface belongs to the other scheme (a cream deck in dark mode), the scope says
 * so with `data-color-scheme`, so the app's `dark:` styles and the browser's own controls inside it
 * follow the artifact's scheme, not the page's.
 */
export function ArtifactThemeScope({
  theme,
  design,
  className,
  surfaceClassName,
  children,
  style,
}: {
  theme: ThemeOverride | undefined;
  /** The default design's id when the artifact is drawn in it (`data-design`), else nothing. */
  design?: string;
  className?: string;
  /**
   * Classes for when the theme brings a page of its own (a background, or the other scheme): a
   * dashboard or a document then sits on its own ground, not the app's.
   */
  surfaceClassName?: string;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const dark = useDarkMode();
  const vars = themeVariables(theme, dark);
  const mode = dark ? "dark" : "light";
  const scheme = theme ? fillScheme(theme, mode) : mode;
  const ownSurface = vars["--background"] !== undefined;
  return (
    <div
      className={cn(
        "text-foreground",
        ownSurface && surfaceClassName,
        className,
      )}
      data-own-surface={ownSurface ? "" : undefined}
      data-color-scheme={scheme !== mode ? scheme : undefined}
      data-design={design}
      data-slot="artifact-theme"
      data-themed={theme ? "" : undefined}
      style={{
        ...vars,
        ...(scheme !== mode ? { colorScheme: scheme } : {}),
        ...(theme?.fontFamily
          ? { fontFamily: themeFontStack(theme.fontFamily) }
          : {}),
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
