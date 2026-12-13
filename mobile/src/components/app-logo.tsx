import { useState } from "react";
import { Image } from "react-native";
import { SvgUri } from "react-native-svg";

/**
 * An app's own logo, as the web app shows it (app/src/components/plugins/plugin-logo.tsx). Logos from the app
 * directory are SVG, served from addresses with no .svg at the end, so it is drawn by react-native-svg first; one that
 * isn't SVG is tried as an image. Where neither loads, `fallback` stands in (nothing by default).
 */
export function AppLogo({
  logo,
  size = 20,
  fallback = null,
}: {
  logo: string | null | undefined;
  size?: number;
  fallback?: React.ReactNode;
}) {
  const [as, setAs] = useState<"svg" | "image" | "none">("svg");
  if (!logo || as === "none") return <>{fallback}</>;
  return as === "svg" ? (
    <SvgUri
      uri={logo}
      width={size}
      height={size}
      onError={() => setAs("image")}
    />
  ) : (
    <Image
      source={{ uri: logo }}
      style={{ width: size, height: size }}
      resizeMode="contain"
      onError={() => setAs("none")}
      accessibilityIgnoresInvertColors
    />
  );
}
