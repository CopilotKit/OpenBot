import { FINISHES } from "./finishes";

/**
 * The development gallery's sample Bots for the new design's orbs: one per finish, each saved in
 * it, in the finish table's order (the colour wheel, then the materials), so the gallery shows all
 * 16 side by side as the design's finish sheet does. A sample has no Bot record, so its seed is
 * made up; the saved finish is what draws it.
 */
export const FINISH_SAMPLES: readonly {
  seed: string;
  finish: string;
  name: string;
}[] = FINISHES.map((finish) => ({
  seed: `sample-${finish.name}`,
  finish: finish.name,
  name: finish.label,
}));
