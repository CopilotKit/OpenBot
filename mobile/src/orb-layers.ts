/**
 * A Bot's orb in its finish, as data: the web app's orb (app/src/components/agents/bot-orb.tsx),
 * layer for layer, which the phone's `BotOrb` (./components/bot-orb.tsx) draws. Kept free of React
 * Native, so mobile/tests/orb-layers.test.ts holds every finish's layers, light and dark, to the web
 * orb's own markup.
 *
 * The web orb is one SVG: in a group isolated from the page, the core's gradients and, over them,
 * the designers' picture of silk folds in soft light, so the folds take the Bot's colours; then the
 * glow, unblended, over the core. React Native's SVG can't blend a picture into what is under it, so
 * the phone draws the same three steps as three layers: the core's gradients, the silk as a picture
 * that blends in soft light (React Native's `mixBlendMode`), and the glow's gradients over both.
 */
import { finishLighting, type LightingLayer } from "./finish-lighting";
import type { Finish } from "./finishes";
import {
  fadeToWhiteStops,
  hexRgb,
  ORB_FOOT_BOX,
  ORB_GRADIENTS,
  ORB_RIM_STOPS,
  ORB_SHEEN,
} from "./orb-palette";

/** The sizes, in points, the silk picture is kept at: shared/orb.ts's `ORB_SILK_SIZES`. */
export const ORB_SILK_SIZES = [24, 32, 48, 64, 96, 128, 192, 256] as const;

export type OrbSilkSize = (typeof ORB_SILK_SIZES)[number];

/** The silk nearest an orb of `size` points, by ratio: shared/orb.ts's `silkSizeFor`. */
export function silkSizeFor(size: number): OrbSilkSize {
  let best: OrbSilkSize = ORB_SILK_SIZES[0];
  for (const entry of ORB_SILK_SIZES)
    if (Math.abs(Math.log(entry / size)) < Math.abs(Math.log(best / size)))
      best = entry;
  return best;
}

/** Which silk picture: the designers' own, or a material's grey one at its contrast. */
export type OrbSilkSet = "colour" | "metal-96" | "metal-118";

/** One stop of a layer's radial gradient. */
export type OrbStop = { offset: number; color: string; opacity: number };

/** One gradient layer: a radial gradient filling the orb's 100-unit box, or `box`. */
export type OrbFill = {
  /** Its name in the drawing, unique within one orb. */
  part: string;
  /** The gradient's `gradientTransform` around a circle of radius .5 at the middle; none: centred. */
  transform?: string;
  stops: OrbStop[];
  /** The layer's own opacity; none: whole. */
  opacity?: number;
  /** The rectangle it fills, if not the whole box: the foot's light. */
  box?: { width: number; height: number; transform: string };
};

/** How one orb is drawn: the core, its silk in soft light, and the glow over both. */
export type OrbLayers = {
  core: OrbFill[];
  silk: { set: OrbSilkSet; size: OrbSilkSize; tilt: number };
  glow: OrbFill[];
};

const lit = (part: string, layer: LightingLayer): OrbFill => ({
  part,
  ...(layer.transform ? { transform: layer.transform } : {}),
  stops: layer.stops.map(({ offset, color, opacity }) => ({
    offset,
    color,
    opacity,
  })),
  opacity: layer.opacity,
});

/** A finish's orb, in the light or dark paint, its folds turned by `tilt`, at `size` points. */
export function orbLayers(
  finish: Finish,
  dark: boolean,
  tilt: number,
  size: number,
): OrbLayers {
  const paint = dark ? finish.dark : finish.light;
  const { from, to, hot, rim, glow, light } = paint.sphere;
  const lighting = finishLighting(finish, paint);
  const core: OrbFill[] = [
    {
      part: "s",
      transform: ORB_GRADIENTS.sweep,
      stops: [
        { offset: 0, color: from, opacity: 1 },
        { offset: 1, color: to, opacity: 1 },
      ],
    },
    {
      part: "h",
      transform: ORB_GRADIENTS.hot,
      stops: fadeToWhiteStops(hexRgb(hot)),
    },
    {
      part: "l",
      transform: ORB_GRADIENTS.light,
      stops: [
        { offset: 0, color: ORB_SHEEN, opacity: light },
        { offset: 1, color: ORB_SHEEN, opacity: 0 },
      ],
    },
  ];
  // A material's broad reflection lies under its silk.
  if (lighting) core.push(lit("sweep", lighting.sweep));
  const glowLayers: OrbFill[] = [
    {
      part: "r",
      transform: ORB_GRADIENTS.rim,
      stops: ORB_RIM_STOPS.map(({ offset, opacity }) => ({
        offset,
        color: rim,
        opacity,
      })),
    },
    {
      part: "f",
      transform: ORB_GRADIENTS.foot,
      stops: [
        { offset: 0, color: glow, opacity: 1 },
        { offset: 1, color: glow, opacity: 0 },
      ],
      box: ORB_FOOT_BOX,
    },
  ];
  // Its glint and lit edge lie over the glow.
  if (lighting)
    glowLayers.push(lit("glint", lighting.glint), lit("bevel", lighting.bevel));
  return {
    core,
    silk: {
      set: lighting ? metalSilk(lighting.silkContrast) : "colour",
      size: silkSizeFor(size),
      tilt,
    },
    glow: glowLayers,
  };
}

/**
 * A layer's gradient placed in the drawing's own units, as the phone draws it: the circle of radius
 * .5 at the middle of a unit square, taken by the web's transform (none: the identity), then
 * stretched over the layer's rectangle, which always sits at its own origin.
 *
 * The web places each gradient in its rectangle's box (objectBoundingBox, SVG's default).
 * react-native-svg on iOS draws such a gradient, once it has a transform, as one flat colour, its
 * last stop's: every orb was a pale disc of its rim colour, seen in the simulator. In the drawing's
 * own units (userSpaceOnUse) it draws as the web does.
 */
export function placedInDrawing(fill: OrbFill): string {
  const width = fill.box?.width ?? 100;
  const height = fill.box?.height ?? 100;
  const [a, b, c, d, e, f] = fill.transform
    ? (/^matrix\(([^)]*)\)$/
        .exec(fill.transform.trim())?.[1]
        .trim()
        .split(/[\s,]+/)
        .map(Number) ?? [])
    : [1, 0, 0, 1, 0, 0];
  if ([a, b, c, d, e, f].some((value) => !Number.isFinite(value)))
    throw new Error(`not a matrix: ${fill.transform}`);
  const placed = [
    a * width,
    b * height,
    c * width,
    d * height,
    e * width,
    f * height,
  ];
  return `matrix(${placed.join(" ")})`;
}

/** A material's grey silk, by its contrast: the pictures app/scripts/metal-silk.ts draws. */
function metalSilk(contrast: number): OrbSilkSet {
  const set = `metal-${Math.round(contrast * 100)}`;
  if (set !== "metal-96" && set !== "metal-118")
    throw new Error(`no grey silk drawn at contrast ${contrast}`);
  return set;
}
