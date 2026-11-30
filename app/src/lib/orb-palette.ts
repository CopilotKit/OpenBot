/** The colors `AgentOrb` draws with: a ground and four mesh stops. */
export type OrbColors = {
  bg: string;
  c1: string;
  c2: string;
  c3: string;
  c4: string;
};

/*
 * The orb's ground is the page's own background, so the dot pattern laid over the mesh is the
 * surface's color in light and in dark.
 */
const BG = "var(--background)";

/**
 * Eight palettes, all inside the CopilotKit family: mint, violet, periwinkle, sky, orange, red,
 * lilac and teal. The order is part of the contract: a Bot's color is its index here, so
 * reordering or inserting would recolor every Bot.
 */
export const ORB_PALETTES: readonly OrbColors[] = [
  { bg: BG, c1: "#23d5a2", c2: "#1fbf92", c3: "#7480f1", c4: "#85ecce" },
  { bg: BG, c1: "#8dc1f1", c2: "#686fdf", c3: "#4b4fb8", c4: "#a9aef8" },
  { bg: BG, c1: "#8dc1f1", c2: "#7480f1", c3: "#686fdf", c4: "#a9aef8" },
  { bg: BG, c1: "#23d5a2", c2: "#8dc1f1", c3: "#5e8fd9", c4: "#a9c9f5" },
  { bg: BG, c1: "#7480f1", c2: "#ffac4d", c3: "#e8894a", c4: "#ffd36b" },
  { bg: BG, c1: "#ffac4d", c2: "#fa5f67", c3: "#686fdf", c4: "#ff9aa0" },
  { bg: BG, c1: "#bec2ff", c2: "#9aa3ff", c3: "#7480f1", c4: "#b3a6f5" },
  { bg: BG, c1: "#8dc1f1", c2: "#23d5a2", c3: "#189370", c4: "#85ecce" },
];

/**
 * The colors a person can give a conversation's icon in their sidebar (`ConversationIcon`), by
 * name. Each is one hue, so the twelve read as different colors even at 20px, where the Bot
 * palettes above, all inside one family, look alike.
 *
 * Separate from `ORB_PALETTES` on purpose: a Bot's color is its seed's hash modulo that list's
 * length, so adding these there would recolor every Bot. This list is a contract of its own from now
 * on: a stored icon keeps its index here, so reordering or inserting would recolor people's icons.
 * Add only at the end.
 *
 * A knowing exception to the scheme's "mostly neutral" rule, for this one control: the person asked
 * for clearly different colors to tell their conversations apart. Values are c1 highlight, c2 main,
 * c3 deep and c4 pale.
 */
export const CONVERSATION_ICON_PALETTES: readonly (OrbColors & {
  name: string;
})[] = [
  { name: "Red", bg: BG, c1: "#ff8a8a", c2: "#f04444", c3: "#b91c1c", c4: "#ffc2c2" },
  { name: "Orange", bg: BG, c1: "#ffb26b", c2: "#f97316", c3: "#c2410c", c4: "#ffd8b0" },
  { name: "Amber", bg: BG, c1: "#ffd166", c2: "#f5a524", c3: "#b7791f", c4: "#ffe8a8" },
  { name: "Lime", bg: BG, c1: "#c6f36b", c2: "#84cc16", c3: "#4d7c0f", c4: "#e2f9b0" },
  { name: "Green", bg: BG, c1: "#6ee7a0", c2: "#22c55e", c3: "#15803d", c4: "#b6f2cc" },
  { name: "Mint", bg: BG, c1: "#85ecce", c2: "#23d5a2", c3: "#189370", c4: "#c2f5e6" },
  { name: "Teal", bg: BG, c1: "#5eead4", c2: "#14b8a6", c3: "#0f766e", c4: "#b3f5ea" },
  { name: "Sky", bg: BG, c1: "#7dd3fc", c2: "#0ea5e9", c3: "#0369a1", c4: "#c2e9fd" },
  { name: "Blue", bg: BG, c1: "#93b4ff", c2: "#3b6cf6", c3: "#1e40af", c4: "#c9d8ff" },
  { name: "Violet", bg: BG, c1: "#c4a8ff", c2: "#8b5cf6", c3: "#5b21b6", c4: "#e2d4ff" },
  { name: "Pink", bg: BG, c1: "#f9a8d4", c2: "#ec4899", c3: "#be185d", c4: "#fcd3ea" },
  { name: "Graphite", bg: BG, c1: "#cbd5e1", c2: "#64748b", c3: "#334155", c4: "#e2e8f0" },
];

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function seedHash(seed: string): number {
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
const OTHER_PALETTES = ORB_PALETTES.filter(
  (_, index) => !STARTER_PALETTE_INDICES.includes(index),
);
const GENERATED_BOT_SEED =
  /^agent_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A Bot's palette, from its seed (`avatarSeed`, the Bot's id unless set). Never from its name, so
 * renaming a Bot keeps its color. A 32-bit FNV-1a hash spreads similar ids across the eight.
 */
export function orbPalette(seed: string): OrbColors {
  // No seed has no identity to keep, so it gets the first palette rather than whatever the hash of
  // nothing happens to land on.
  if (!seed) return ORB_PALETTES[0];
  const hash = seedHash(seed);
  const index = paletteIndex(hash);
  if (
    STARTER_PALETTE_INDICES.includes(index) &&
    GENERATED_BOT_SEED.test(seed)
  ) {
    // The first choice collided with a starter. Use the rest of the hash to pick another palette.
    const remainder = Math.floor(hash / ORB_PALETTES.length);
    return OTHER_PALETTES[remainder % OTHER_PALETTES.length];
  }
  return ORB_PALETTES[index];
}
