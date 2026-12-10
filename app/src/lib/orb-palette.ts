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
 * One palette: the colors of one of the designers' eight Bot orbs.
 *
 * `silk` is how the orb is painted, as the designers paint theirs (components/agents/bot-orb.tsx).
 *
 * `mesh` is the orb read off on a 3×3 grid (blurred): the top row left to right, then the middle
 * row, then the bottom, the middle one its ground. `deep` is the ground made darker and a little
 * richer, never grey. Home's field and the phone's orb draw from these two.
 */
export type OrbPalette = {
  name: OrbName;
  silk: OrbSilk;
  mesh: readonly Rgb[];
  deep: Rgb;
};

/**
 * An orb's colors in the designers' own layers (Figma, OpenBot Redesign: "Orb / Core" and
 * "Orb / Glow"): its ground sweeps from `from` at the top left to `to` at the foot, with a bright
 * spot of `hot` at the top left fading to white; their picture of silk folds lies over the three in
 * soft light; `rim` is the pale edge and `glow` the light at the foot.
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
 * OpenBot's own orb: the designers' periwinkle, the nearest of their colors to OpenBot's old mark.
 * It is not a Bot's: Home's field and the onboarding reels draw it, and no Bot does, so a Bot is
 * never mistaken for OpenBot. OpenBot's mark itself is `OPENBOT_MARK`.
 */
export const OPENBOT_ORB: OrbPalette = {
  name: "periwinkle",
  silk: {
    from: [136, 87, 242],
    to: [120, 192, 255],
    hot: [168, 224, 255],
    rim: [255, 250, 255],
    glow: [12, 250, 255],
  },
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
};

/**
 * OpenBot's mark, as a still drawing: the designers' new orb (Figma, OpenBot (MASTER): "Orb",
 * color=turquoise, 8185:30779), pink at the top left, lavender and periwinkle through the middle,
 * cyan at the foot. Their rim and foot light are read from the design as they are; the ground, its
 * bright spot and its sweep were fitted to their render, to 2.9 apart in OKLab (×100) at 128px.
 * OpenBot's moving orb draws the same colors (`AGENT_ORB_COLORS` in shared/agent-orb.ts).
 */
export const OPENBOT_MARK: OrbSilk = {
  from: [54, 174, 255],
  to: [174, 155, 253],
  hot: [255, 113, 231],
  rim: [251, 238, 253],
  glow: [3, 255, 255],
};

/**
 * The eight Bot palettes, each its own hue, so a roster of Bots reads as Bots of different colors.
 * The designers drew mint, sky, orange, red, lilac and teal. Yellow and pink took the places of
 * their violet and periwinkle: with lilac, three of the eight were purple, and about three Bots in
 * eight came out a purple hard to tell from the next. Lilac, the General Assistant's, is the one
 * purple left. `orb-palette.test.ts` keeps the eight apart.
 *
 * Each `silk` is the designers' own where their file has it: mint, sky and orange are their Bot
 * Avatar's green, blue and orange, value for value. Red, lilac, teal and OpenBot's periwinkle are
 * not in that file, so theirs were matched to the designers' renders of the eight (#2492), within
 * a color distance of 1.7 to 3.3 in OKLab (×100), where the designers' own three come within 2.7
 * to 4.3 of those renders. The designers never drew yellow and pink; theirs were matched to the
 * orbs #2957 gave them.
 *
 * The order is the contract: a seed's first pick is its index here (`orbIndex`), so reordering or
 * inserting would recolor every Bot. Change a palette in its place instead.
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
  periwinkle: 0,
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
