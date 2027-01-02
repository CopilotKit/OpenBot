/**
 * The new design's neutrals on the phone: every colour a screen sets by style comes from the generated palette, in
 * light and in dark, and none of it shows where the person doesn't have the new design.
 */
import { expect, test } from "bun:test";
import {
  PHONE_REDESIGN_COLORS,
  redesignColors,
  redesignGround,
} from "../src/redesign-colors";
import { REDESIGN_PALETTE } from "../src/redesign-palette";

/** A hex React Native draws: #rrggbb, or #rrggbbaa for one seen through. */
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

test("every colour the phone uses is in the palette, light and dark, as a hex", () => {
  for (const scheme of ["light", "dark"] as const) {
    const palette: Record<string, string> = REDESIGN_PALETTE[scheme];
    for (const name of PHONE_REDESIGN_COLORS) {
      expect(palette[name], `${scheme} ${name}`).toMatch(HEX);
    }
  }
});

test("with the new design off, no screen gets a colour: each keeps the scheme's own", () => {
  for (const scheme of ["light", "dark", null, undefined, "unspecified"])
    expect(redesignColors(false, scheme)).toBeNull();
});

test("with the new design on, the scheme in use picks its side of the palette", () => {
  const light = redesignColors(true, "light");
  const dark = redesignColors(true, "dark");
  for (const name of PHONE_REDESIGN_COLORS) {
    expect(light?.[name]).toBe(REDESIGN_PALETTE.light[name]);
    expect(dark?.[name]).toBe(REDESIGN_PALETTE.dark[name]);
  }
  // The message box's face is opaque in both: nothing shows through it.
  expect(light?.["composer-face"]).toBe("#ffffff");
  expect(dark?.["composer-face"]).toBe("#262626");
  // A sheet's Delete and Leave are the design's orange alert in both, never the scheme's red.
  expect(light?.alert).toBe(REDESIGN_PALETTE.light.alert);
  expect(dark?.alert).toBe(REDESIGN_PALETTE.dark.alert);
  expect(light?.alert).not.toBe(REDESIGN_PALETTE.light["page-danger"]);
  // A scheme the phone doesn't say reads as light, as a Bot's finish does.
  expect(redesignColors(true, null)).toBe(light);
  expect(redesignColors(true, undefined)).toBe(light);
  // The same object each render, so nothing redraws for it.
  expect(redesignColors(true, "dark")).toBe(dark);
});

test("the page's ground is the design's white and #171719 with the new design on, and the scheme's grey with it off", () => {
  // The design's phone pages (its --paper): white, and #171719 in dark, from the generated palette.
  expect(redesignGround(true, "light")).toEqual({
    "--background": "#ffffff",
    "--color-background": "#ffffff",
  });
  expect(redesignGround(true, "dark")).toEqual({
    "--background": "#171719",
    "--color-background": "#171719",
  });
  expect(redesignGround(true, null)).toBe(redesignGround(true, "light"));
  // Off: nothing over the scheme, so today's app keeps its own ground.
  expect(redesignGround(false, "light")).toEqual({});
  expect(redesignGround(false, "dark")).toEqual({});
  // The same object each render, so the app under it doesn't redraw for it.
  expect(redesignGround(true, "dark")).toBe(redesignGround(true, "dark"));
  expect(redesignGround(false, "dark")).toBe(redesignGround(false, "light"));
});
