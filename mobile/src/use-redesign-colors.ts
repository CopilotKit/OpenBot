import { useColorScheme } from "react-native";
import { type RedesignColors, redesignColors } from "./redesign-colors";
import { useRedesign } from "./use-redesign";

/**
 * The new design's neutrals for the scheme in use (./redesign-colors.ts), or null where the person doesn't have the
 * new design: then the screen draws with the scheme's classes, as before.
 */
export function useRedesignColors(): RedesignColors | null {
  const on = useRedesign().on;
  const scheme = useColorScheme();
  return redesignColors(on, scheme);
}
