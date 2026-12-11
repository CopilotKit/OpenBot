/**
 * The phone's splash and the app's launch cover (src/launch.tsx) draw the same frame, so the one hands over to the
 * other without a jump: the same orb at the same width, on the screen's own background in light and in dark.
 *
 * Except while the app is 1.0.1: its splash keeps the colors its store build was made with, a shade off the scheme's,
 * so updates still reach the apps installed from the stores (app.config.ts says why).
 */
import { expect, test } from "bun:test";
import config, { SPLASH } from "../app.config";
import { LAUNCH_ORB_SIZE } from "../src/launch-orb";
import { scheme } from "../src/scheme";

/** The version whose store build has the splash colors below, and those colors. */
const STORE_BUILD = { version: "1.0.1", light: "#f8fafb", dark: "#0d1319" };
const background =
  config.version === STORE_BUILD.version
    ? STORE_BUILD
    : { light: scheme.light.background, dark: scheme.dark.background };

test("the splash is drawn on the scheme's background, light and dark, or 1.0.1's store build's while the app is 1.0.1", () => {
  expect(SPLASH.light).toBe(background.light);
  expect(SPLASH.dark).toBe(background.dark);
});

test("the splash's orb is as wide as the launch cover's", () => {
  expect(SPLASH.orbWidth).toBe(LAUNCH_ORB_SIZE);
});

test("the splash plugin is given those values", () => {
  const splash = config.plugins?.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === "expo-splash-screen",
  ) as [string, Record<string, unknown>] | undefined;
  expect(splash?.[1]).toMatchObject({
    image: "./assets/orb.png",
    imageWidth: LAUNCH_ORB_SIZE,
    backgroundColor: background.light,
    dark: {
      image: "./assets/orb.png",
      backgroundColor: background.dark,
    },
  });
});
