/**
 * An AI provider's own mark, beside its name wherever the app lists providers (./connect-ai.tsx).
 *
 * Each mark is its owner's own file (shared/marks/<id>.svg, the one shared/ai-provider-brands.ts names), drawn here
 * from the phone's copy of its text by react-native-svg, unchanged: never redrawn or recoloured, as the web app and
 * OpenBot Desktop draw the same files. A mark set in `currentColor` is drawn black, as an `<img>` of the file is in
 * the web app.
 *
 * The one file besides ./orb-palette.ts with color values in it (docs/app-guidelines.md): a brand's mark is the
 * brand's, not the scheme's. Every mark is drawn for a light ground, so in dark mode it sits on a white tile, as the
 * web app's (app/src/components/agents/harness-mark.tsx), rather than in other colors.
 *
 * A provider whose owner gives no mark we may use (Google Gemini, Grok, Amazon Bedrock) is named alone: its room is
 * kept, so its name lines up with the rest, and nothing is drawn in it. The row that stands for every address of the
 * person's own, and a provider this app doesn't know, get a quiet glyph from the app's own set.
 */
import { View } from "react-native";
import { SvgXml } from "react-native-svg";
import { useUniwind } from "uniwind";
import { Icon } from "./components";
import { IconPlug } from "./icons";
import {
  type BrandedProvider,
  PROVIDER_BRANDS,
} from "./shared-copy/ai-provider-brands";
import { PROVIDER_MARKS } from "./shared-copy/ai-provider-marks";

/** What an `<img>` of a mark draws `currentColor` in, and the tile a mark sits on in dark mode. */
const MARK_INK = "#000000";
const MARK_TILE = "#FFFFFF";

/** The provider's own mark, or undefined where it has none (named alone) or isn't a provider this app knows. */
function markOf(id: string): string | undefined {
  const brand = PROVIDER_BRANDS[id as BrandedProvider] as
    | { mark: string | null }
    | undefined;
  return brand?.mark ? PROVIDER_MARKS[brand.mark] : undefined;
}

/** Whether the provider is one OpenBot names alone, with no mark drawn beside it. */
export function namedAlone(id: string): boolean {
  return (
    id !== "openai-compatible" &&
    id in PROVIDER_BRANDS &&
    markOf(id) === undefined
  );
}

export function ProviderLogo({ id, size = 22 }: { id: string; size?: number }) {
  const { theme } = useUniwind();
  const xml = markOf(id);
  if (namedAlone(id))
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: size, height: size }}
      />
    );
  if (!xml) return <Icon icon={IconPlug} size={size} color="accent-muted" />;
  const dark = theme === "dark";
  // On the white tile, the mark keeps a little room from its edge, as the web app's tile does.
  const inset = dark ? Math.max(2, Math.round(size / 11)) : 0;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="items-center justify-center rounded-md"
      style={{
        width: size,
        height: size,
        backgroundColor: dark ? MARK_TILE : undefined,
      }}
    >
      <SvgXml
        xml={xml}
        width={size - inset * 2}
        height={size - inset * 2}
        color={MARK_INK}
      />
    </View>
  );
}
