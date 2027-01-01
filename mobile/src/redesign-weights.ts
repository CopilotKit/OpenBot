// Written by `bun run tokens:generate` from tokens/src/redesign.ts. Don't edit it: change the weights there.

/**
 * Every font weight the new design uses (tokens/src/redesign.ts), each drawn exactly from Inter's
 * variable face under the `redesign` switch: `<Text weight={560}>` (./components/weight.ts).
 */
export const REDESIGN_WEIGHTS = [
  400, 410, 415, 416, 420, 425, 430, 435, 440, 445, 450, 455, 460, 465, 470,
  475, 480, 485, 490, 495, 500, 505, 510, 515, 520, 525, 530, 535, 540, 545,
  550, 555, 560, 565, 570, 575, 580, 585, 590, 595, 600, 605, 610, 615, 620,
  625, 630, 640, 660, 690, 700,
] as const;

/** A weight of the new design's. */
export type RedesignWeight = (typeof REDESIGN_WEIGHTS)[number];
