/**
 * The designers' orb, as data: what the web app's `BotOrbArt` (app/src/components/agents/bot-orb.tsx)
 * and the Desktop setup window's mark (desktop/src/Sections.tsx) both draw, layer for layer, from
 * Figma (OpenBot Redesign: "Orb / Core" and "Orb / Glow"). One copy of the numbers, so the two never
 * drift apart. Each app keeps its own small SVG renderer, because this package has no React; a test
 * renders both and compares their markup (desktop/src/orbParity.test.tsx).
 *
 * The silk pictures sit beside this file in `orb-silk/`, as plain files each app reads through its
 * own bundler (`import.meta.glob`), as `marks/` are.
 */

export type Rgb = readonly [r: number, g: number, b: number];

/**
 * An orb's colors in the designers' own layers: its ground sweeps from `from` at the top left to
 * `to` at the foot, with a bright spot of `hot` at the top left fading to white; their picture of
 * silk folds lies over the three in soft light; `rim` is the pale edge and `glow` the light at the
 * foot.
 */
export type OrbSilk = {
  from: Rgb;
  to: Rgb;
  hot: Rgb;
  rim: Rgb;
  glow: Rgb;
};

/** The eight Bot palettes' names, and `periwinkle`, OpenBot's own orb (`OPENBOT_ORB`). */
export type OrbName =
  | "mint"
  | "yellow"
  | "pink"
  | "sky"
  | "orange"
  | "red"
  | "lilac"
  | "teal"
  | "periwinkle";

/**
 * One palette: the colors of one of the designers' orbs.
 *
 * `silk` is how the orb is painted. `mesh` is the orb read off on a 3×3 grid (blurred): the top row
 * left to right, then the middle row, then the bottom, the middle one its ground. `deep` is the
 * ground made darker and a little richer, never grey. Home's field and the phone's orb draw from
 * these two.
 */
export type OrbPalette = {
  name: OrbName;
  silk: OrbSilk;
  mesh: readonly Rgb[];
  deep: Rgb;
};

/** How one orb is drawn: its palette, and how far its folds are turned, in degrees. */
export type OrbLook = OrbPalette & {
  tilt: number;
};

/**
 * OpenBot's own orb, as the app icon draws it (desktop/src-tauri/icons/orb.png, Figma "OpenBot
 * (MASTER)", App Icon): pink at the top left, through violet, to cyan at the lower right. Painted in
 * the designers' layers, its colors were searched so the orb drawn here reads as the icon's on a 3×3
 * grid, within 2.8 of it in every cell and 1.4 on average (OKLab ×100), as near as the designers'
 * own Bot orbs come to their renders. `mesh` is this orb read off on that grid. It keeps the name of
 * the designers' periwinkle it started from. It is not a Bot's: no Bot draws it, so a Bot is never
 * mistaken for OpenBot.
 */
export const OPENBOT_ORB: OrbPalette = {
  name: "periwinkle",
  silk: {
    from: [76, 162, 255],
    to: [168, 165, 255],
    hot: [255, 128, 231],
    rim: [255, 250, 255],
    glow: [12, 250, 255],
  },
  mesh: [
    [236, 136, 244],
    [212, 153, 249],
    [192, 196, 254],
    [199, 159, 251],
    [165, 148, 252],
    [112, 199, 255],
    [188, 172, 255],
    [147, 158, 255],
    [83, 199, 255],
  ],
  deep: [110, 81, 216],
};

/** OpenBot's orb, untilted, as every place that draws OpenBot's own mark draws it. */
export const OPENBOT_ORB_LOOK: OrbLook = { ...OPENBOT_ORB, tilt: 0 };

/*
 * Each layer is a radial gradient whose place Figma gives as a transform from the layer's box to the
 * gradient's own square, where the gradient fills the circle at its middle; SVG wants the other way
 * round, so each is inverted below. The numbers are Figma's own, so the orb sits exactly as drawn.
 */
type FigmaTransform = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
];

/** A Figma gradient transform as an SVG `gradientTransform` in the layer's box. */
function gradientTransform([[a, b, c], [d, e, f]]: FigmaTransform): string {
  const det = a * e - b * d;
  const matrix = [
    e / det,
    -d / det,
    -b / det,
    a / det,
    (b * f - c * e) / det,
    (c * d - a * f) / det,
  ];
  return `matrix(${matrix.map((value) => Number(value.toFixed(5))).join(" ")})`;
}

/** The orb's gradients' places, as SVG `gradientTransform`s in its 100-unit box. */
export const ORB_GRADIENTS = {
  /** The core's sweep, from `from` at the top left to `to` at the foot. */
  sweep: gradientTransform([
    [-0.13319803774356842, 0.8185624480247498, 0.24803656339645386],
    [-0.8185624480247498, -0.13319803774356842, 1.0424792766571045],
  ]),
  /** The core's bright spot, at the top left. */
  hot: gradientTransform([
    [0.43411630392074585, 0.769320011138916, 0.19211722910404205],
    [-0.769320011138916, 0.43411630392074585, 0.6405518054962158],
  ]),
  /** The core's white light, from the right. */
  light: gradientTransform([
    [-0.8328213095664978, 1.2572393417358398, 0.9166927933692932],
    [-1.044533610343933, -0.6919206380844116, 1.7735496759414673],
  ]),
  /** The glow's pale rim, widest at the bottom left. */
  rim: gradientTransform([
    [-0.24840044975280762, 0.8397014737129211, 0.2713552415370941],
    [-0.8733195066452026, -0.2583453357219696, 1.0753146409988403],
  ]),
  /** The glow's light at the foot, in its own box (`ORB_FOOT_BOX`). */
  foot: gradientTransform([
    [0, 1, 0],
    [-0.9931785464286804, 0, 0.9965893030166626],
  ]),
} as const;

/**
 * The box the foot's light fills: Figma's rectangle on the 28px orb, turned 56.5°, in the drawing's
 * 100 units.
 */
export const ORB_FOOT_BOX = (() => {
  const unit = 100 / 28;
  const [x, y] = [7.1970906257629395 * unit, 26.62848472595215 * unit];
  return {
    width: 33.46141815185547 * unit,
    height: 30.62560272216797 * unit,
    transform: `matrix(0.55162 -0.8341 0.8341 0.55162 ${x.toFixed(3)} ${y.toFixed(3)})`,
  };
})();

/** The rim's stops: transparent to the pale edge, as Figma draws it. */
export const ORB_RIM_STOPS = [
  { offset: 0.6198, opacity: 0 },
  { offset: 0.7969, opacity: 0 },
  { offset: 1, opacity: 1 },
] as const;

/**
 * The sizes, in px, the designers' picture of silk folds (4000px in their Figma, their exposure of
 * +0.27 worked in) is kept at, as `orb-silk/<size>.webp`. Figma paints an image fill at about the
 * size of its layer, however far in it is zoomed or exported, which is why the designers' small orbs
 * show soft folds: drawn from the 4000px picture, a 24px orb shows sharp, streaky ones, a third more
 * contrast than theirs. So each orb takes the picture nearest its own size, as Figma would, within a
 * color distance of 1.8 to 2.7 (OKLab ×100) of the designers' renders at 28px and 69px.
 */
export const ORB_SILK_SIZES = [24, 32, 48, 64, 96, 128, 192, 256] as const;

export type OrbSilkSize = (typeof ORB_SILK_SIZES)[number];

/** The silk nearest an orb of `size` px, by ratio. */
export function silkSizeFor(size: number): OrbSilkSize {
  let best: OrbSilkSize = ORB_SILK_SIZES[0];
  for (const entry of ORB_SILK_SIZES)
    if (Math.abs(Math.log(entry / size)) < Math.abs(Math.log(best / size)))
      best = entry;
  return best;
}

/** A color as CSS `rgb()`. */
export const orbRgb = ([r, g, b]: Rgb) => `rgb(${r},${g},${b})`;

/**
 * Stops that fade a color out to transparent white, as Figma fades one: it mixes the color with
 * white as it goes, where a browser would fade it to its own color, transparent.
 */
export function fadeToWhiteStops([r, g, b]: Rgb): {
  offset: number;
  color: string;
  opacity: number;
}[] {
  return [0, 0.25, 0.5, 0.75, 1].map((at) => {
    const whiter = (value: number) => Math.round(value + (255 - value) * at);
    return {
      offset: at,
      color: orbRgb([whiter(r), whiter(g), whiter(b)]),
      opacity: 1 - at,
    };
  });
}

/**
 * The one color an orb reads as from a step back: halfway between its ground's two colors, the
 * sweep from the top left to the foot that the rest of the drawing lights.
 */
export function orbColor({
  silk: { from, to },
}: {
  silk: Pick<OrbSilk, "from" | "to">;
}): string {
  const half = (at: 0 | 1 | 2) => Math.round((from[at] + to[at]) / 2);
  return orbRgb([half(0), half(1), half(2)]);
}
