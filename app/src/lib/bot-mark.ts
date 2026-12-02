import { seedHash } from "@/lib/orb-palette";

/**
 * The shapes a Bot's mark is drawn in. The order is part of the contract: a Bot's shape is its index
 * here, so reordering or inserting would change every Bot's mark. Add a shape at the end only.
 */
export const MARK_SHAPES = [
  "circle",
  "square",
  "triangle",
  "diamond",
  "hexagon",
  "star",
  "plus",
  "leaf",
] as const;

export type MarkShape = (typeof MARK_SHAPES)[number];

/** The scheme's chart series a mark is colored with: `--chart-1` to `--chart-5`. */
export const MARK_COLORS = [1, 2, 3, 4, 5] as const;

export type MarkColor = (typeof MARK_COLORS)[number];

export type BotMark = { shape: MarkShape; color: MarkColor };

/**
 * The starter Bots, which most people have side by side: chosen, so the two never share a shape.
 * Their hashes both drew a plus.
 */
const STARTER_MARKS: Partial<Record<string, BotMark>> = {
  "general-assistant": { shape: "circle", color: 1 },
  "personal-assistant": { shape: "star", color: 3 },
};

/**
 * The hash with its bits spread (MurmurHash3's finalizer). FNV-1a alone leaves its low bits alike for
 * ids that differ only near the end, and two of ten sample Bots drew the same mark.
 */
function mixed(hash: number): number {
  let h = hash;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * A Bot's mark, from its seed (`avatarSeed`, the Bot's id unless set). Never from its name, so
 * renaming a Bot keeps its mark. The low bits of the seed's hash pick the shape and the rest the
 * color, so 8 shapes and 5 colors make 40 marks, and two Bots in one sidebar rarely match.
 */
export function botMark(seed: string): BotMark {
  // No seed has no identity to keep, so it gets the first mark.
  if (!seed) return { shape: MARK_SHAPES[0], color: MARK_COLORS[0] };
  const starter = STARTER_MARKS[seed];
  if (starter) return starter;
  const hash = mixed(seedHash(seed));
  return {
    shape: MARK_SHAPES[hash % MARK_SHAPES.length] as MarkShape,
    color: MARK_COLORS[
      Math.floor(hash / MARK_SHAPES.length) % MARK_COLORS.length
    ] as MarkColor,
  };
}
