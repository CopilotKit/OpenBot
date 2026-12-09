/**
 * An AI provider's own mark, in its own colors, beside its name wherever the app lists providers
 * (./connect-ai.tsx). The marks are Lobe Icons' (@lobehub/icons-static-svg, MIT), drawn here with react-native-svg.
 *
 * The one file besides ./orb-palette.ts with color values in it (docs/app-guidelines.md): a brand's mark is the
 * brand's, and is drawn in its colors, not the scheme's. OpenAI's and xAI's marks are black on white, so they are
 * drawn in the text color and follow light and dark. A provider with no mark of its own (TrustedRouter,
 * Privatemode AI, an endpoint of the person's own) gets a quiet glyph from the app's own set.
 */
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { useCSSVariable } from "uniwind";
import { Icon } from "./components";
import { IconPlug, IconRoute, IconShieldLock } from "./icons";

const OPENAI =
  "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";
const ANTHROPIC =
  "M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z";
const XAI =
  "M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z";
const GEMINI =
  "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";

/** Anthropic's clay, the color its own marks are set in. */
const ANTHROPIC_CLAY = "#D97757";

export function ProviderLogo({ id, size = 22 }: { id: string; size?: number }) {
  const ink = useCSSVariable("--color-foreground") as string | undefined;
  const mark = (d: string, fill?: string) => (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={d} fill={fill ?? ink} fillRule="evenodd" />
    </Svg>
  );
  if (id === "openai") return mark(OPENAI);
  if (id === "anthropic") return mark(ANTHROPIC, ANTHROPIC_CLAY);
  if (id === "xai") return mark(XAI);
  if (id === "google")
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Defs>
          <LinearGradient
            id="gemini-green"
            x1="7"
            x2="11"
            y1="15.5"
            y2="12"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor="#08B962" />
            <Stop offset="1" stopColor="#08B962" stopOpacity="0" />
          </LinearGradient>
          <LinearGradient
            id="gemini-red"
            x1="8"
            x2="11.5"
            y1="5.5"
            y2="11"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor="#F94543" />
            <Stop offset="1" stopColor="#F94543" stopOpacity="0" />
          </LinearGradient>
          <LinearGradient
            id="gemini-yellow"
            x1="3.5"
            x2="17.5"
            y1="13.5"
            y2="12"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor="#FABC12" />
            <Stop offset="0.46" stopColor="#FABC12" stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Path d={GEMINI} fill="#3186FF" />
        <Path d={GEMINI} fill="url(#gemini-green)" />
        <Path d={GEMINI} fill="url(#gemini-red)" />
        <Path d={GEMINI} fill="url(#gemini-yellow)" />
      </Svg>
    );
  const glyph =
    id === "trustedrouter"
      ? IconRoute
      : id === "privatemode"
        ? IconShieldLock
        : IconPlug;
  return <Icon icon={glyph} size={size} color="accent-muted" />;
}
