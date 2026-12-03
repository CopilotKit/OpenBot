/*
 * The eight Bot palettes, the one place their colors live, and which of them a Bot's seed picks.
 * A Bot's orb (`orbLook` in orb-look.ts, drawn by components/agents/bot-orb.tsx) and Home's field
 * (home-field.ts) both draw from here, so a palette is the same wherever it is drawn.
 *
 * A Bot's colors are how a person tells one Bot from another, so they are the same in light and in
 * dark, and under every skin: they are the Bot's, not the theme's. That is why they are values here
 * and not tokens of the scheme.
 */

export type Rgb = readonly [r: number, g: number, b: number];

/**
 * One palette: the colors of one of the designers' eight Bot orbs, read off it on a 3×3 grid
 * (blurred): the top row left to right, then the middle row, then the bottom. The orb is painted
 * from them as a soft mesh, the middle one its ground. `deep` is the ground made darker and a
 * little richer, never grey: the shade under each of the orb's folds.
 */
export type OrbPalette = {
  name: OrbName;
  mesh: readonly Rgb[];
  deep: Rgb;
};

export type OrbName =
  | "mint"
  | "violet"
  | "periwinkle"
  | "sky"
  | "orange"
  | "red"
  | "lilac"
  | "teal";

/**
 * The designers' eight. The order is the contract: a Bot's color is its index here, so reordering
 * or inserting would recolor every Bot.
 */
export const ORB_PALETTES: readonly OrbPalette[] = [
  {
    name: "mint",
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
    name: "violet",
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
  {
    name: "periwinkle",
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
  {
    name: "sky",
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

const STARTER_PALETTE_INDICES = ["general-assistant", "personal-assistant"]
  .map(seedHash)
  .map(paletteIndex);
const OTHER_PALETTE_INDICES = ORB_PALETTES.map((_, index) => index).filter(
  (index) => !STARTER_PALETTE_INDICES.includes(index),
);
const GENERATED_BOT_SEED =
  /^agent_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which of the eight a seed picks, as an index into `ORB_PALETTES`. */
function orbIndex(seed: string): number {
  // No seed has no identity to keep, so it gets the first palette rather than whatever the hash of
  // nothing happens to land on.
  if (!seed) return 0;
  const hash = seedHash(seed);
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

/**
 * A Bot's palette, from its seed (`avatarSeed`, the Bot's id unless set). Never from its name, so
 * renaming a Bot keeps its color. A 32-bit FNV-1a hash spreads similar ids across the eight, and a
 * Bot made in the app never lands on a starter's.
 */
export function orbPalette(seed: string): OrbPalette {
  return ORB_PALETTES[orbIndex(seed)];
}
