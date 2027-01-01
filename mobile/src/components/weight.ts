import type { TextStyle } from "react-native";
import type { RedesignWeight } from "../redesign-weights";

/**
 * The new design's type at its exact weights: 560 for a Bot's name and Take over, 535, 550 and the
 * rest of tokens/src/redesign.ts's WEIGHTS, never the nearest of today's four.
 *
 * Inter's variable face (assets/fonts/InterVariable.ttf, made by scripts/inter-variable.py from the
 * same Inter the web app draws) carries every weight on one axis. React Native draws a position on
 * it with `fontVariationSettings` (0.88 and later, iOS and Android): `fontWeight` alone gives only
 * the face's named weights on iOS (100, 200 ... 900). Android would also thicken a face asked for
 * bold on its own, so `fontWeight` stays normal and the axis carries the weight.
 *
 * Today's screens keep the four static faces (`font-medium`, `font-semibold`; global.css): only
 * the new design's components, which are drawn under the `redesign` switch, ask for a weight here.
 * Write it on the app's Text, `<Text weight={560}>`, or spread it on another component's text style.
 */
export const INTER_VARIABLE = "InterVariable";

/** The text style that draws Inter at one of the new design's weights. */
export function weightStyle(weight: RedesignWeight): TextStyle {
  return {
    fontFamily: INTER_VARIABLE,
    fontWeight: "normal",
    fontVariationSettings: `'wght' ${weight}`,
  };
}
