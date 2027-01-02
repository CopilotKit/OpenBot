/**
 * A Bot is the same color on the phone as on the desktop: the phone's orb palettes are the web
 * app's, and the same seed picks the same palette. In the new design a Bot is drawn in the same
 * finish as on the web, with the same paint and the web orb's own layers.
 */
import { expect, test } from "bun:test";
import { botFinish as webBotFinish } from "../../app/src/lib/finish";
import {
  orbPalette as webOrbPalette,
  ORB_PALETTES as webPalettes,
} from "../../app/src/lib/orb-palette";
import {
  fadeToWhiteStops as webFadeToWhite,
  ORB_FOOT_BOX as webFootBox,
  ORB_GRADIENTS as webGradients,
  ORB_RIM_STOPS as webRimStops,
} from "../../shared/orb";
import { finishLighting as webLighting } from "../../tokens/src/finish-lighting";
import { FINISHES as webFinishes } from "../../tokens/src/finishes";
import { finishLighting } from "../src/finish-lighting";
import { FINISHES } from "../src/finishes";
import {
  botFinish,
  fadeToWhiteStops,
  ORB_FOOT_BOX,
  ORB_GRADIENTS,
  ORB_PALETTES,
  ORB_RIM_STOPS,
  orbPalette,
} from "../src/orb-palette";

const SEEDS = [
  "",
  "general-assistant",
  "personal-assistant",
  "agent_0b7f2a3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c",
  "agent_ffffffff-ffff-4fff-bfff-ffffffffffff",
  "research",
  "engineer",
];

test("the phone's palettes are the web app's, in the same order", () => {
  expect(ORB_PALETTES).toEqual(webPalettes);
});

test("every seed picks the palette it picks on the web", () => {
  for (const seed of SEEDS) {
    expect(orbPalette(seed)).toEqual(webOrbPalette(seed));
  }
});

test("every Bot wears the finish it wears on the web: saved, else its seed's", () => {
  for (const seed of SEEDS)
    for (const saved of [undefined, null, "ruby", "gold", "black", "aurora"]) {
      const phone = botFinish(seed, saved);
      const web = webBotFinish(seed, saved);
      expect({
        seed,
        saved,
        name: phone.finish.name,
        chosen: phone.chosen,
      }).toEqual({
        seed,
        saved,
        name: web.finish.name,
        chosen: web.chosen,
      });
    }
  // Every palette a seed can pick has a finish of its name.
  for (const palette of ORB_PALETTES)
    expect(FINISHES.some((finish) => finish.name === palette.name)).toBe(true);
});

test("the phone paints a finish as the web does, light and dark, metals lit the same", () => {
  expect(FINISHES).toEqual(webFinishes);
  for (const finish of FINISHES)
    for (const paint of [finish.light, finish.dark])
      expect(finishLighting(finish, paint)).toEqual(webLighting(finish, paint));
});

test("the phone's orb is laid out in the web orb's layers", () => {
  expect(ORB_GRADIENTS).toEqual(webGradients);
  expect(ORB_FOOT_BOX).toEqual(webFootBox);
  expect(ORB_RIM_STOPS).toEqual(webRimStops);
  for (const hot of [
    [254, 75, 72],
    [0, 255, 255],
    [17, 18, 23],
  ] as const)
    expect(fadeToWhiteStops(hot)).toEqual(webFadeToWhite(hot));
});
