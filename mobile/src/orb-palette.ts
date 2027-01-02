/*
 * A Bot's orb colors: the web app's app/src/lib/orb-palette.ts, so a Bot is the same color on the
 * phone and on the desktop. These are the one set of color values outside the scheme: they are a
 * Bot's identity, not the screen's. mobile/tests/orb-palette.test.ts holds them to the web app's.
 */
import { type Finish, finishNamed } from "./finishes";

export type Rgb = readonly [r: number, g: number, b: number];

/**
 * One palette: the colors of one of the designers' eight Bot orbs, as the web app's.
 *
 * `silk` is how the web app paints the orb, in the designers' own layers. This app's orb draws
 * from `mesh`, the orb read off on a 3×3 grid (blurred): the top row left to right, then the middle
 * row, then the bottom, the middle one its ground. `deep` is the ground made darker and a little
 * richer, never grey.
 */
export type OrbPalette = {
  name: OrbName;
  silk: OrbSilk;
  mesh: readonly Rgb[];
  deep: Rgb;
};

/** An orb's colors in the designers' layers: the web app's `OrbSilk` (app/src/lib/orb-palette.ts). */
export type OrbSilk = {
  from: Rgb;
  to: Rgb;
  hot: Rgb;
  rim: Rgb;
  glow: Rgb;
};

export type OrbName =
  | "mint"
  | "yellow"
  | "pink"
  | "sky"
  | "orange"
  | "red"
  | "lilac"
  | "teal";

/**
 * The eight Bot palettes, each its own hue: the web app's, where the designers' violet and
 * periwinkle gave way to yellow and pink so a roster of Bots stops reading as purple. The order is
 * the contract: a seed's first pick is its index here, so reordering or inserting would recolor
 * every Bot.
 */
export const ORB_PALETTES: readonly OrbPalette[] = [
  {
    name: "mint",
    silk: {
      from: [4, 255, 96],
      to: [49, 185, 0],
      hot: [0, 232, 116],
      rim: [238, 253, 243],
      glow: [255, 250, 102],
    },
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
  {
    name: "yellow",
    silk: {
      from: [255, 246, 108],
      to: [240, 186, 11],
      hot: [255, 225, 0],
      rim: [242, 255, 243],
      glow: [255, 223, 63],
    },
    mesh: [
      [255, 214, 64],
      [255, 228, 120],
      [255, 243, 196],
      [253, 196, 52],
      [255, 215, 90],
      [255, 232, 110],
      [250, 170, 40],
      [252, 190, 50],
      [255, 205, 70],
    ],
    deep: [214, 150, 20],
  },
  {
    name: "pink",
    silk: {
      from: [244, 193, 162],
      to: [224, 100, 127],
      hot: [252, 149, 162],
      rim: [236, 255, 241],
      glow: [255, 156, 205],
    },
    mesh: [
      [250, 120, 190],
      [252, 165, 212],
      [255, 214, 236],
      [245, 100, 175],
      [248, 130, 192],
      [241, 83, 170],
      [230, 70, 150],
      [238, 95, 168],
      [250, 140, 200],
    ],
    deep: [196, 40, 120],
  },
  {
    name: "sky",
    silk: {
      from: [49, 181, 255],
      to: [135, 227, 255],
      hot: [0, 255, 255],
      rim: [251, 238, 253],
      glow: [0, 68, 255],
    },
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
  {
    name: "orange",
    silk: {
      from: [255, 248, 49],
      to: [255, 135, 200],
      hot: [255, 106, 0],
      rim: [251, 238, 253],
      glow: [255, 230, 0],
    },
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
  {
    name: "red",
    silk: {
      from: [255, 84, 2],
      to: [255, 101, 30],
      hot: [252, 206, 119],
      rim: [253, 243, 239],
      glow: [255, 125, 18],
    },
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
  {
    name: "lilac",
    silk: {
      from: [255, 129, 244],
      to: [158, 144, 250],
      hot: [255, 227, 255],
      rim: [239, 255, 244],
      glow: [174, 97, 255],
    },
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
  {
    name: "teal",
    silk: {
      from: [158, 255, 254],
      to: [16, 177, 187],
      hot: [12, 255, 171],
      rim: [186, 242, 242],
      glow: [47, 217, 160],
    },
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
];

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** A seed's 32-bit FNV-1a hash. */
export function seedHash(seed: string): number {
  let hash = FNV_OFFSET;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

function paletteIndex(hash: number): number {
  return hash % ORB_PALETTES.length;
}

const indexOf = (name: OrbName) =>
  ORB_PALETTES.findIndex((palette) => palette.name === name);

const STARTER_PALETTE_INDICES = ["general-assistant", "personal-assistant"]
  .map(seedHash)
  .map(paletteIndex);
const OTHER_PALETTE_INDICES = ORB_PALETTES.map((_, index) => index).filter(
  (index) => !STARTER_PALETTE_INDICES.includes(index),
);
const GENERATED_BOT_SEED =
  /^agent_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How often a seed keeps the palette it first lands on, in quarters: the loud ones (yellow, pink,
 * red) one time in four, orange two, the calm ones always. A Bot nobody chose a color for is a
 * calm color most of the time, and every color still comes up.
 */
const KEEP_QUARTERS: Record<OrbName, number> = {
  mint: 4,
  sky: 4,
  teal: 4,
  lilac: 4,
  orange: 2,
  yellow: 1,
  pink: 1,
  red: 1,
};
/**
 * Where a seed goes when it doesn't keep its loud first pick: the blue and the blue-green, the
 * calm palettes no starter wears, so a Bot made in the app still never looks like the General
 * Assistant (lilac) or the Personal Assistant (mint).
 */
const CALM_INDICES = (["sky", "teal"] as const).map(indexOf);

/** The palette a seed first lands on: its hash, steered off the starters' for a generated Bot. */
function firstIndex(seed: string, hash: number): number {
  const index = paletteIndex(hash);
  if (
    STARTER_PALETTE_INDICES.includes(index) &&
    GENERATED_BOT_SEED.test(seed)
  ) {
    // The first choice collided with a starter. Use the rest of the hash to pick another palette.
    const remainder = Math.floor(hash / ORB_PALETTES.length);
    return OTHER_PALETTE_INDICES[remainder % OTHER_PALETTE_INDICES.length];
  }
  return index;
}

/** Which of the eight a seed picks, as an index into `ORB_PALETTES`. */
function orbIndex(seed: string): number {
  // No seed has no identity to keep, so it gets the first palette rather than whatever the hash of
  // nothing happens to land on.
  if (!seed) return 0;
  const index = firstIndex(seed, seedHash(seed));
  const keep = KEEP_QUARTERS[ORB_PALETTES[index].name];
  if (keep === 4) return index;
  // A second hash, of the seed salted, read from its top bits: FNV-1a's low bits follow the seed's
  // low bits alone, so they would repeat the first pick's, where the top bits are mixed by every
  // character.
  const roll = seedHash(`calm:${seed}`);
  if (roll >>> 30 < keep) return index;
  return CALM_INDICES[(roll >>> 29) & 1];
}

/**
 * A Bot's palette, from its seed (`avatarSeed`, the Bot's id unless set). Never from its name, so
 * renaming a Bot keeps its color. A 32-bit FNV-1a hash spreads similar ids across the eight, a Bot
 * made in the app never lands on a starter's, and most Bots land on a calm color: four in five Bots
 * made in the app are sky or teal, one in twelve orange, and one in twenty-four each yellow, pink
 * or red.
 */
export function orbPalette(seed: string): OrbPalette {
  return ORB_PALETTES[orbIndex(seed)];
}

/** The light on every orb: its shine and its frosted rim, as the web app's orb draws them. */
export const ORB_SHEEN = "#ffffff";

/*
 * THE NEW DESIGN: A BOT IN ITS FINISH, as the web app draws it (app/src/lib/finish.ts and
 * app/src/components/agents/bot-orb.tsx), so a Bot keeps one colour on every device.
 */

/** The starters keep their folds as the designers drew them, untilted. */
const UNTILTED = ["general-assistant", "personal-assistant"];

/** The most a Bot's own folds turn, either way, in degrees. */
const ORB_TILT = 7;

/**
 * How far a seed turns its orb's silk folds, in degrees: the web app's `orbLook(seed).tilt`
 * (app/src/lib/orb-look.ts), the third draw of a small generator seeded by the seed's hash, so two
 * Bots of one colour still differ, and each the same on every device.
 */
export function seedTilt(seed: string): number {
  if (UNTILTED.includes(seed)) return 0;
  let state = seedHash(seed) || 1;
  const next = () => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  next();
  next();
  return Math.round((next() * 2 - 1) * ORB_TILT);
}

/** The finish a Bot is drawn in, how far its folds turn, and whether it is the one the Bot saved. */
export type BotFinish = { finish: Finish; tilt: number; chosen: boolean };

/**
 * The finish a Bot is drawn in: the one it saved, else the one named like the palette its seed
 * picks, so no Bot changes colour family. A saved name this app doesn't know is drawn as the seed's
 * and never written back. The web app's `botFinish`, tilt and all: a chosen finish turns its folds
 * by its own tilt, a seed's by the seed's.
 *
 * The saved finish is always passed, as on the web: `null` only where there is no Bot record.
 */
export function botFinish(
  seed: string,
  saved: string | null | undefined,
): BotFinish {
  const chosen = finishNamed(saved);
  if (chosen) return { finish: chosen, tilt: chosen.tilt, chosen: true };
  const name = orbPalette(seed).name;
  const finish = finishNamed(name);
  // Every palette a seed can pick has a finish of its name (mobile/tests/orb-palette.test.ts).
  if (!finish) throw new Error(`no finish named ${name}`);
  return { finish, tilt: seedTilt(seed), chosen: false };
}

/**
 * The web orb's layers' places, as SVG `gradientTransform`s in its 100-unit box: shared/orb.ts's
 * `ORB_GRADIENTS`, which mobile/tests/orb-palette.test.ts holds these to.
 */
export const ORB_GRADIENTS = {
  sweep: "matrix(-0.19366 1.19014 -1.19014 -0.19366 1.28873 -0.09331)",
  hot: "matrix(0.55634 0.98592 -0.98592 0.55634 0.52465 -0.54577)",
  light: "matrix(-0.3662 0.55282 -0.66539 -0.44077 1.51579 0.27496)",
  rim: "matrix(-0.32394 1.09507 -1.05292 -0.31147 1.22012 0.03778)",
  foot: "matrix(0 1 -1.00687 0 1.00343 0)",
} as const;

/** The box the foot's light fills: shared/orb.ts's `ORB_FOOT_BOX`. */
export const ORB_FOOT_BOX = {
  width: 119.50506482805525,
  height: 109.37715257917132,
  transform: "matrix(0.55162 -0.8341 0.8341 0.55162 25.704 95.102)",
} as const;

/** The rim's stops: shared/orb.ts's `ORB_RIM_STOPS`. */
export const ORB_RIM_STOPS = [
  { offset: 0.6198, opacity: 0 },
  { offset: 0.7969, opacity: 0 },
  { offset: 1, opacity: 1 },
] as const;

/** A hex color, `#RRGGBB`, as `Rgb`. */
export function hexRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * Stops that fade a color out to transparent white, as Figma fades one: shared/orb.ts's
 * `fadeToWhiteStops`.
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
      color: `rgb(${whiter(r)},${whiter(g)},${whiter(b)})`,
      opacity: 1 - at,
    };
  });
}
