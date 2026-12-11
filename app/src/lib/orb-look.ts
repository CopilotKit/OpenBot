import { type OrbPalette, orbPalette, seedHash } from "./orb-palette";

/*
 * How one Bot's orb is drawn: its palette (orb-palette.ts), and how far its folds turn, both fixed
 * by its seed. The drawing itself is code (components/agents/bot-orb.tsx), so every Bot gets its
 * orb without anyone drawing it, at any size.
 */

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

/** How one Bot's orb is drawn: its palette, and how far its folds are turned. */
export type OrbLook = OrbPalette & {
  /** In degrees: so two Bots of one color still differ. */
  tilt: number;
};

/** A Bot's orb, from its seed. */
export function orbLook(seed: string): OrbLook {
  // The third draw, as the samples the designers signed off drew it (the first two picked shades
  // of a palette, which the app doesn't draw), so each Bot's folds sit as they did there.
  const next = generator(seed);
  next();
  next();
  const turn = Math.round((next() * 2 - 1) * ORB_TILT);
  return {
    ...orbPalette(seed),
    tilt: STARTERS.includes(seed) ? 0 : turn,
  };
}
