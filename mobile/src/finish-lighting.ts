// Written by `bun run tokens:generate` from tokens/src/finish-lighting.ts. Don't edit it: change the lighting there.

import type { Finish, FinishName, FinishPaint } from "./finishes";

/**
 * The lighting a material's orb (Marble and the metals) is drawn with, over the orb every finish
 * shares. THE DESIGN'S OWN VALUES, EXACTLY: its per-material constants and its layers, ported as data.
 *
 * Over the orb's ground, in this order:
 * - `sweep`: a broad curved reflection, below the silk.
 * - the silk folds, taken to grey (`silkContrast`), so the silk's lavender dye can't turn a silver or
 *   black orb purple. The grey silk is drawn ahead of time, one picture per silk size
 *   (shared/orb-silk/metal-<contrast×100>/, app/scripts/metal-silk.ts), so no orb carries a filter.
 * - over the glow: `glint`, a small light at the top, and `bevel`, the edge catching the light.
 *
 * Each layer's place is a radial gradient over the orb's 100-unit box (objectBoundingBox units), as
 * an SVG `gradientTransform`, or none for a gradient centred on the orb.
 */

export type MaterialName = Extract<
  FinishName,
  "white" | "silver" | "gold" | "bronze" | "black"
>;

export type LightingStop = {
  offset: number;
  color: string;
  opacity: number;
};

export type LightingLayer = {
  /** The radial gradient's `gradientTransform`, or undefined for one centred on the orb. */
  transform?: string;
  stops: LightingStop[];
  /** The layer's own opacity. */
  opacity: number;
};

export type FinishLighting = {
  /** How far the grey silk's folds are spread around middle grey: 1 leaves them as they are. */
  silkContrast: number;
  sweep: LightingLayer;
  glint: LightingLayer;
  bevel: LightingLayer;
};

type Material = {
  shine: string;
  shadow: string;
  rim: string;
  strength: number;
  edge: number;
  silkContrast: number;
};

/** The design's constants for each material. */
const MATERIALS: Record<MaterialName, Material> = {
  white: {
    shine: "#FFFFFF",
    shadow: "#9FA6BA",
    rim: "#A7AEBB",
    strength: 0.44,
    edge: 0.58,
    silkContrast: 1.18,
  },
  silver: {
    shine: "#FFFFFF",
    shadow: "#263347",
    rim: "#E1E7F0",
    strength: 0.86,
    edge: 0.63,
    silkContrast: 0.96,
  },
  gold: {
    shine: "#FFFACD",
    shadow: "#703502",
    rim: "#FFF0BD",
    strength: 0.9,
    edge: 0.79,
    silkContrast: 0.96,
  },
  bronze: {
    shine: "#FFDEBF",
    shadow: "#481A0B",
    rim: "#FFD0A0",
    strength: 0.87,
    edge: 0.73,
    silkContrast: 0.96,
  },
  black: {
    shine: "#F6F8FF",
    shadow: "#000005",
    rim: "#A9B3C3",
    strength: 0.42,
    edge: 0.57,
    silkContrast: 1.18,
  },
};

/** Every contrast a material's grey silk is drawn at: one set of pictures each. */
export const SILK_CONTRASTS = [
  ...new Set(Object.values(MATERIALS).map((m) => m.silkContrast)),
].sort((a, b) => a - b);

/** The grey silk's intercept: folds spread around middle grey, so the material's colours hold. */
export function silkIntercept(contrast: number): number {
  return Number(((1 - contrast) / 2).toFixed(3));
}

const isMaterial = (name: FinishName): name is MaterialName =>
  Object.hasOwn(MATERIALS, name);

type Mark = "shine" | "shadow" | "rim";
const stops = (
  material: Material,
  list: readonly (readonly [number, Mark, number])[],
): LightingStop[] =>
  list.map(([offset, mark, opacity]) => ({
    offset,
    color: material[mark],
    opacity,
  }));

/** Onyx's band is mostly shadow with one bright line; every other material's mostly shine. */
const LUSTER_BLACK = [
  [0, "shadow", 0.65],
  [0.15, "shadow", 0.84],
  [0.255, "shine", 0.3],
  [0.31, "shine", 0.67],
  [0.36, "shine", 0.26],
  [0.47, "shadow", 0.58],
  [0.79, "shadow", 0.76],
  [0.92, "shine", 0.25],
  [1, "shadow", 0.85],
] as const;
const LUSTER = [
  [0, "shine", 0.7],
  [0.15, "shadow", 0.22],
  [0.245, "shadow", 0.57],
  [0.375, "shine", 0.54],
  [0.422, "shine", 1],
  [0.466, "shine", 0.75],
  [0.545, "shine", 0.08],
  [0.643, "shadow", 0.87],
  [0.76, "shadow", 0.44],
  [0.89, "shine", 0.58],
  [1, "shadow", 0.44],
] as const;

/**
 * The lighting a finish's orb is drawn with in `paint` (its light or dark one), or undefined for a
 * colour, which has none.
 */
export function finishLighting(
  finish: Pick<Finish, "name" | "finish">,
  paint: Pick<FinishPaint, "power">,
): FinishLighting | undefined {
  if (!finish.finish || !isMaterial(finish.name)) return undefined;
  const material = MATERIALS[finish.name];
  const power = paint.power ?? 1;
  const black = finish.name === "black";
  return {
    silkContrast: material.silkContrast,
    sweep: {
      transform: "matrix(2.1 .88 -.79 1.78 .05 -1.30)",
      stops: stops(material, black ? LUSTER_BLACK : LUSTER),
      opacity: power * material.strength,
    },
    glint: {
      transform: "matrix(.43 -.18 .066 .165 .056 .236)",
      stops: stops(material, [
        [0, "shine", 1],
        [0.48, "shine", 0.47],
        [1, "shine", 0],
      ]),
      opacity: power * (black ? 0.42 : 0.63),
    },
    bevel: {
      stops: stops(material, [
        [0.78, "rim", 0],
        [0.92, "rim", 0.1],
        [0.97, "rim", 0.47],
        [1, "rim", 1],
      ]),
      opacity: material.edge,
    },
  };
}
