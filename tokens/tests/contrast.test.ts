import { describe, expect, test } from "bun:test";
import { contrast, hexToRgb, oklchToRgb, over, type Rgb } from "../src/color";
import { type Mode, scheme, type Token } from "../src/scheme";

/*
 * Every text color can be read on the surfaces it is set on, and the focus ring can be seen, in
 * light and in dark (docs/design-system.md, "Check contrast before you choose a color"): 4.5:1 for
 * text, 3:1 for the ring. A color that fails here is changed in the scheme, never answered with a
 * second token for "the same color, as text".
 *
 * WCAG 2's relative luminance and contrast ratio (tokens/src/color.ts), on the scheme's sRGB
 * values. A translucent color (the selected sidebar row's tint, an invalid field's
 * `destructive/10`, a badge's `success/10`) is laid over the surface it sits on first.
 */

const TEXT = 4.5;
const NON_TEXT = 3;

/** A surface: a token, or a token at an opacity as Tailwind writes it (`destructive/10`). */
type Layer = Token | `${Token}/${number}`;

/** [what is read, the surfaces it is read on (a translucent one over the one after it), minimum] */
const PAIRS: [Token, Layer[], number][] = [
  ["foreground", ["background"], TEXT],
  ["card-foreground", ["card"], TEXT],
  ["popover-foreground", ["popover"], TEXT],
  ["primary-foreground", ["primary"], TEXT],
  ["secondary-foreground", ["secondary"], TEXT],
  ["accent-foreground", ["accent"], TEXT],
  ["muted-foreground", ["background"], TEXT],
  ["muted-foreground", ["card"], TEXT],
  ["muted-foreground", ["muted"], TEXT],
  ["destructive", ["background"], TEXT],
  ["destructive", ["card"], TEXT],
  ["success", ["background"], TEXT],
  ["success", ["card"], TEXT],
  ["warning", ["background"], TEXT],
  ["warning", ["card"], TEXT],
  ["in-progress", ["background"], TEXT],
  ["in-progress", ["card"], TEXT],
  // A conversation's "Working" in the sidebar's panel, on its row and on the row's fill when the row
  // is open or under the pointer.
  ["in-progress", ["sidebar-accent", "background"], TEXT],
  ["sidebar-foreground", ["sidebar"], TEXT],
  ["sidebar-primary-foreground", ["sidebar-primary"], TEXT],
  ["sidebar-accent-foreground", ["sidebar-accent", "sidebar"], TEXT],
  // A read-only field is filled with `muted`.
  ["foreground", ["muted"], TEXT],
  // An alert's words on its tint, and its icon on its tile (the tint again, over the tint), wherever
  // an alert stands: the page, a card, a menu, a muted row.
  ...(["background", "card", "popover", "muted"] as const).flatMap(
    (ground): [Token, Layer[], number][] =>
      (["destructive", "success", "warning"] as const).flatMap(
        (tone): [Token, Layer[], number][] => [
          ["foreground", [`${tone}/10`, ground], TEXT],
          [tone, [`${tone}/10`, `${tone}/10`, ground], NON_TEXT],
        ],
      ),
  ),
  // A status badge's words, in the status's color on its 10% tint, and on the 12% a badge drawn as
  // a chip (a link or a button) deepens to under the pointer, wherever a badge stands: the page, a
  // card, a menu, a muted row, the sidebar.
  ...(["background", "card", "popover", "muted", "sidebar"] as const).flatMap(
    (ground): [Token, Layer[], number][] =>
      (["success", "warning", "destructive", "in-progress"] as const).flatMap(
        (tone): [Token, Layer[], number][] => [
          [tone, [`${tone}/10`, ground], TEXT],
          [tone, [`${tone}/12`, ground], TEXT],
        ],
      ),
  ),
  ["ring", ["background"], NON_TEXT],
  ["ring", ["card"], NON_TEXT],
  // A control's ring is drawn outside it, on whatever it stands on: a dialog, a muted row.
  ["ring", ["popover"], NON_TEXT],
  ["ring", ["muted"], NON_TEXT],
  ["sidebar-ring", ["sidebar"], NON_TEXT],
  // The bar in the notch that marks what is open, and the dots, on the window.
  ["window-foreground", ["window"], TEXT],
];

function color(mode: Mode, layer: Layer): Rgb {
  const [token, percent] = layer.split("/") as [Token, string | undefined];
  const rgb = oklchToRgb(scheme[mode][token]);
  return percent === undefined
    ? rgb
    : { ...rgb, alpha: (rgb.alpha * Number(percent)) / 100 };
}

function surface(mode: Mode, layers: Layer[]): Rgb {
  const colors = layers.map((layer) => color(mode, layer));
  return colors.reduceRight((under, top) => over(top, under));
}

describe("the scheme's contrast", () => {
  test("the measure agrees with WCAG's own examples", () => {
    expect(contrast(hexToRgb("#000000"), hexToRgb("#ffffff"))).toBeCloseTo(
      21,
      5,
    );
    expect(contrast(hexToRgb("#767676"), hexToRgb("#ffffff"))).toBeCloseTo(
      4.54,
      2,
    );
  });

  for (const mode of ["light", "dark"] as const) {
    test.each(PAIRS)(
      `${mode}: %s on %p reaches %d:1`,
      (text, layers, minimum) => {
        const ground = surface(mode, layers);
        const ink = over(oklchToRgb(scheme[mode][text]), ground);
        expect(contrast(ink, ground)).toBeGreaterThanOrEqual(minimum);
      },
    );
  }
});
