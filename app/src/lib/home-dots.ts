/**
 * THE NEW DESIGN'S HOME FIELD: two sparse rings of dots round Home's message box, on a fixed
 * 1000-unit square (the design's `ring`). Opposite dots are pairs of the same size and tint, so the
 * brightest parts balance as the rings turn. Pure, so every Home draws the same field.
 */

export type HomeDot = { x: number; y: number; r: number; opacity: number };

/** The same stable noise the design's field uses: 0 to 1 for any number. */
function hash(n: number): number {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

const round = (value: number) => Math.round(value * 100) / 100;

/** Ring `k` (0, the inner and fuller, or 1, the outer and fainter): its dots, in pairs. */
export function homeRing(k: 0 | 1): HomeDot[] {
  const pairs = k ? 18 : 24;
  const weight = k ? 0.62 : 1;
  const dots: HomeDot[] = [];
  for (let i = 0; i < pairs; i++) {
    const j = i + 97 * k;
    const a = ((i + k * 0.37 + 0.23 * (hash(j + 2) - 0.5)) * Math.PI) / pairs;
    const radius = 386 + 60 * k + 5 * (hash(j) - 0.5);
    const r = 1.2 + 1.42 * weight * hash(j * 1.7);
    const opacity = weight * (0.11 + 0.19 * hash(j * 3.3));
    for (const sign of [1, -1]) {
      dots.push({
        x: round(500 + sign * Math.cos(a) * radius),
        y: round(500 + sign * Math.sin(a) * radius),
        r: round(r),
        opacity: round(opacity),
      });
    }
  }
  return dots;
}

/** Both rings, inner first. */
export const HOME_RINGS: readonly HomeDot[][] = [homeRing(0), homeRing(1)];
