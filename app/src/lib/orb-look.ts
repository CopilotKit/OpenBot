import { orbIndex, seedHash } from "./orb-palette";

/*
 * How a Bot's orb and its routine tile are drawn: the colors of the designers' eight Bot orbs and
 * eight tile fields, one of each per palette, picked by the Bot's seed as `orbPalette` picks. The
 * drawing itself is code (components/agents/bot-orb.tsx, components/routines/routine-tile.tsx), so
 * every Bot gets its orb and tile without anyone drawing it, at any size.
 *
 * A Bot's colors are how a person tells one Bot from another, so they are the same in light and in
 * dark, and under every skin: they are the Bot's, not the theme's. That is why they are values here
 * and not tokens of the scheme.
 */

/** The eight, in `ORB_PALETTES`' order. The order is the contract: a Bot's color is its index. */
export const ORB_NAMES = [
  "mint",
  "violet",
  "periwinkle",
  "sky",
  "orange",
  "red",
  "lilac",
  "teal",
] as const;

export type OrbName = (typeof ORB_NAMES)[number];

export type Rgb = readonly [r: number, g: number, b: number];

/**
 * The orb's own colors, read off the designers' eight orbs on a 3×3 grid (blurred): the top row
 * left to right, then the middle row, then the bottom. The orb is painted from them as a soft mesh,
 * the middle one its ground. `deep` is the ground made darker and a little richer, never grey: the
 * shade under each of the orb's folds.
 */
export const ORB_MESH: Readonly<
  Record<OrbName, { mesh: readonly Rgb[]; deep: Rgb }>
> = {
  mint: {
    mesh: [
      [31, 223, 180],
      [86, 232, 191],
      [161, 238, 211],
      [65, 212, 142],
      [71, 237, 185],
      [75, 236, 133],
      [64, 194, 58],
      [29, 196, 55],
      [83, 224, 75],
    ],
    deep: [11, 182, 137],
  },
  violet: {
    mesh: [
      [114, 9, 253],
      [163, 94, 254],
      [212, 191, 254],
      [172, 103, 245],
      [136, 138, 253],
      [149, 100, 253],
      [226, 138, 245],
      [186, 116, 246],
      [169, 62, 251],
    ],
    deep: [91, 81, 216],
  },
  periwinkle: {
    mesh: [
      [199, 201, 254],
      [203, 185, 254],
      [203, 180, 254],
      [160, 174, 253],
      [155, 139, 254],
      [149, 162, 254],
      [143, 173, 253],
      [115, 140, 253],
      [153, 180, 254],
    ],
    deep: [110, 81, 216],
  },
  sky: {
    mesh: [
      [41, 247, 254],
      [111, 231, 254],
      [190, 221, 254],
      [105, 223, 254],
      [105, 205, 254],
      [70, 191, 243],
      [140, 217, 253],
      [99, 202, 251],
      [56, 179, 242],
    ],
    deep: [9, 155, 207],
  },
  orange: {
    mesh: [
      [254, 95, 81],
      [254, 161, 153],
      [255, 220, 227],
      [254, 149, 179],
      [254, 198, 171],
      [254, 212, 127],
      [253, 150, 229],
      [254, 152, 198],
      [254, 192, 104],
    ],
    deep: [208, 144, 113],
  },
  red: {
    mesh: [
      [255, 179, 180],
      [255, 164, 164],
      [254, 158, 158],
      [254, 131, 131],
      [254, 112, 111],
      [254, 102, 57],
      [254, 104, 105],
      [253, 64, 61],
      [254, 106, 32],
    ],
    deep: [210, 32, 52],
  },
  lilac: {
    mesh: [
      [246, 206, 253],
      [248, 190, 254],
      [245, 180, 254],
      [216, 163, 249],
      [241, 150, 250],
      [206, 119, 252],
      [190, 143, 252],
      [189, 113, 250],
      [187, 105, 253],
    ],
    deep: [196, 88, 207],
  },
  teal: {
    mesh: [
      [38, 245, 202],
      [126, 241, 234],
      [203, 235, 250],
      [84, 214, 208],
      [150, 239, 242],
      [88, 222, 211],
      [56, 180, 216],
      [53, 184, 214],
      [34, 201, 192],
    ],
    deep: [74, 190, 194],
  },
};

/** The starters keep their folds as the designers drew them, untilted. */
const STARTERS = ["general-assistant", "personal-assistant"];

/** The most a Bot's own folds turn, either way, in degrees. */
export const ORB_TILT = 7;

/** A small generator seeded by the seed's hash, so every choice below is fixed by the seed. */
function generator(seed: string): () => number {
  let state = seedHash(seed) || 1;
  return () => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
}

/** How one Bot's orb is drawn. */
export type OrbLook = {
  name: OrbName;
  mesh: readonly Rgb[];
  deep: Rgb;
  /** How far its folds are turned, in degrees: so two Bots of one color still differ. */
  tilt: number;
};

/** A Bot's orb, from its seed. */
export function orbLook(seed: string): OrbLook {
  const name = ORB_NAMES[orbIndex(seed)];
  // The third draw, as the samples the designers signed off drew it (the first two picked shades
  // of a palette, which the app doesn't draw), so each Bot's folds sit as they did there.
  const next = generator(seed);
  next();
  next();
  const turn = Math.round((next() * 2 - 1) * ORB_TILT);
  return {
    name,
    ...ORB_MESH[name],
    tilt: STARTERS.includes(seed) ? 0 : turn,
  };
}

/** The name of the palette a seed picks. */
export function orbName(seed: string): OrbName {
  return ORB_NAMES[orbIndex(seed)];
}

/**
 * One layer of a tile's field: a radial gradient, its centre and radius in % of the tile, and its
 * stops as `[r, g, b, alpha, offset %]`.
 */
type FieldLayer = {
  at: readonly [x: number, y: number];
  radius: number;
  stops: readonly (readonly [number, number, number, number, number])[];
};

/**
 * The designers' eight tile fields (Figma's "Gradients/*" styles), bottom layer first: a routine's
 * tile in its Bot's colors.
 */
export const TILE_FIELDS: Readonly<Record<OrbName, readonly FieldLayer[]>> = {
  mint: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [29, 255, 4, 1, 0],
        [26, 246, 20, 1, 12.5],
        [22, 237, 36, 1, 25],
        [15, 220, 67, 1, 50],
        [7, 202, 98, 1, 75],
        [0, 185, 129, 1, 100],
      ],
    },
    {
      at: [100, 76.4],
      radius: 65.4,
      stops: [
        [255, 250, 102, 1, 0],
        [255, 250, 102, 0, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [0, 203, 160, 1, 0],
        [16, 207, 166, 0.938, 6.25],
        [32, 210, 172, 0.875, 12.5],
        [64, 216, 184, 0.75, 25],
        [128, 229, 208, 0.5, 50],
        [255, 255, 255, 0, 100],
      ],
    },
  ],
  violet: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [49, 181, 255, 1, 0],
        [75, 175, 248, 1, 12.5],
        [100, 169, 241, 1, 25],
        [152, 158, 227, 1, 50],
        [203, 146, 214, 1, 75],
        [255, 135, 200, 1, 100],
      ],
    },
    {
      at: [126.4, 92.2],
      radius: 62.7,
      stops: [
        [149, 0, 255, 1, 0],
        [149, 0, 255, 0, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [82, 0, 255, 1, 0],
        [92, 16, 255, 0.938, 6.25],
        [103, 32, 255, 0.875, 12.5],
        [125, 64, 255, 0.75, 25],
        [168, 128, 255, 0.5, 50],
        [255, 255, 255, 0, 100],
      ],
    },
  ],
  periwinkle: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [84, 89, 251, 1, 0],
        [107, 142, 250, 1, 50],
        [130, 194, 250, 1, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [209, 184, 255, 1, 0],
        [255, 255, 255, 0, 100],
      ],
    },
    {
      at: [110.2, 89.8],
      radius: 44.4,
      stops: [
        [185, 224, 254, 1, 0],
        [185, 224, 254, 0, 100],
      ],
    },
  ],
  sky: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [49, 181, 255, 1, 0],
        [92, 171, 255, 1, 50],
        [135, 161, 255, 1, 100],
      ],
    },
    {
      at: [111.4, 90.9],
      radius: 66.5,
      stops: [
        [0, 68, 255, 1, 0],
        [0, 115, 242, 0.75, 25],
        [0, 161, 229, 0.5, 50],
        [0, 255, 204, 0, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [80, 216, 209, 1, 0],
        [124, 226, 221, 0.75, 25],
        [168, 236, 232, 0.5, 50],
        [255, 255, 255, 0, 100],
      ],
    },
  ],
  orange: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [255, 248, 49, 1, 0],
        [255, 220, 87, 1, 25],
        [255, 192, 124, 1, 50],
        [255, 163, 162, 1, 75],
        [255, 135, 200, 1, 100],
      ],
    },
    {
      at: [109.1, 79.5],
      radius: 39.3,
      stops: [
        [255, 230, 0, 1, 0],
        [255, 230, 0, 0, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [255, 106, 0, 1, 0],
        [255, 116, 16, 0.938, 6.25],
        [255, 125, 32, 0.875, 12.5],
        [255, 143, 64, 0.75, 25],
        [255, 181, 128, 0.5, 50],
        [255, 255, 255, 0, 100],
      ],
    },
  ],
  red: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [255, 55, 55, 1, 0],
        [255, 85, 85, 1, 50],
        [255, 100, 100, 1, 75],
        [255, 115, 115, 1, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [255, 212, 112, 1, 0],
        [255, 234, 184, 0.5, 50],
        [255, 255, 255, 0, 100],
      ],
    },
    {
      at: [100, 71.6],
      radius: 56.8,
      stops: [
        [255, 234, 0, 1, 0],
        [255, 189, 0, 0.75, 19.77],
        [255, 144, 0, 0.5, 39.54],
        [255, 55, 0, 0, 79.07],
      ],
    },
  ],
  lilac: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [252, 118, 194, 1, 0],
        [207, 135, 225, 1, 50],
        [162, 152, 255, 1, 100],
      ],
    },
    {
      at: [126.4, 92.2],
      radius: 62.7,
      stops: [
        [149, 0, 255, 1, 0],
        [149, 0, 255, 0, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [255, 226, 246, 1, 0],
        [255, 255, 255, 0, 100],
      ],
    },
  ],
  teal: [
    {
      at: [59.7, 40.5],
      radius: 60.3,
      stops: [
        [171, 255, 231, 1, 0],
        [129, 235, 210, 1, 25],
        [86, 216, 189, 1, 50],
        [43, 196, 168, 1, 75],
        [21, 186, 158, 1, 87.5],
        [11, 181, 152, 1, 93.75],
        [0, 176, 147, 1, 100],
      ],
    },
    {
      at: [107, 78.2],
      radius: 68.6,
      stops: [
        [88, 91, 255, 1, 0],
        [66, 127, 231, 0.75, 25],
        [44, 164, 206, 0.5, 50],
        [0, 237, 158, 0, 100],
      ],
    },
    {
      at: [31, 22.5],
      radius: 56.6,
      stops: [
        [49, 181, 255, 1, 0],
        [75, 190, 255, 0.875, 12.5],
        [101, 200, 255, 0.75, 25],
        [152, 218, 255, 0.5, 50],
        [255, 255, 255, 0, 100],
      ],
    },
  ],
};

/**
 * The glyph on a tile: near black, as the designers drew it. The fields are bright in both themes,
 * so it is the same in light and in dark (routine-tile.test.tsx holds it to 3:1 on every field).
 */
export const TILE_INK = "rgb(14 16 19 / 0.86)";

/** A field as CSS backgrounds, top layer first. */
function fieldCss(field: readonly FieldLayer[]): string {
  const color = ([r, g, b, alpha]: readonly number[]) =>
    alpha === 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
  return [...field]
    .reverse()
    .map(
      ({ at, radius, stops }) =>
        `radial-gradient(${radius}% ${radius}% at ${at[0]}% ${at[1]}%, ${stops
          .map((stop) => `${color(stop)} ${stop[4]}%`)
          .join(", ")})`,
    )
    .join(", ");
}

const TILE_BACKGROUNDS = Object.fromEntries(
  ORB_NAMES.map((name) => [name, fieldCss(TILE_FIELDS[name])]),
) as Record<OrbName, string>;

/** A routine's tile in its Bot's colors, as a CSS `background-image`. */
export function tileBackground(seed: string): string {
  return TILE_BACKGROUNDS[orbName(seed)];
}
