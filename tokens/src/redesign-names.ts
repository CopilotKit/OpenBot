// Written by `bun run tokens:generate` from tokens/src/redesign.ts. Don't edit it: change the tokens there.

/**
 * The new design's names, without their values (tokens/src/redesign.ts): for code that tells the
 * theme's classes apart and draws nothing, such as `cn()`, which every page a Bot builds carries
 * through the artifacts kit.
 */

/** The keys of `TYPE`: the type styles, each also a text size. */
export const TYPE_NAMES = [
  "body",
  "body--line-height",
  "body--letter-spacing",
  "conversation",
  "conversation--line-height",
  "conversation--letter-spacing",
  "bubble",
  "bubble--line-height",
  "input",
  "input--line-height",
  "heading",
  "heading--line-height",
  "heading--letter-spacing",
  "heading-phone",
  "heading-phone--line-height",
  "heading-phone--letter-spacing",
  "bot-name-phone",
  "bot-name-phone--letter-spacing",
  "driver",
  "driver--line-height",
  "driver--letter-spacing",
  "driver-narrow",
  "driver-narrow--line-height",
  "driver-narrow--letter-spacing",
  "driver-name",
  "driver-name--line-height",
  "driver-name--letter-spacing",
  "action",
  "action--line-height",
  "action--letter-spacing",
  "divider",
  "divider--line-height",
  "divider--letter-spacing",
  "scope",
  "scope--line-height",
] as const;

/** `SIZES`, as the class writes them: the text sizes written by number (`text-13`). */
export const SIZE_NAMES = [
  "6.25",
  "8",
  "9",
  "9.5",
  "10",
  "10.5",
  "11",
  "11.5",
  "12",
  "12.3",
  "12.5",
  "12.7",
  "12.8",
  "13",
  "13.5",
  "14",
  "14.5",
  "15",
  "15.5",
  "16",
  "17",
  "18",
  "19",
  "20",
  "21",
  "22",
  "23",
  "24",
  "26",
  "28",
  "30",
  "32",
  "35",
  "40",
] as const;

/** The keys of `RADII`: the corners. */
export const RADIUS_NAMES = [
  "base",
  "composer",
  "composer-phone",
  "composer-home",
  "composer-home-phone",
  "bubble",
  "bubble-phone",
  "dock",
  "dock-narrow",
  "pill",
  "switch",
] as const;

/** The keys of `SHADOWS`: the shadows. */
export const SHADOW_NAMES = [
  "glaze",
  "draft",
  "dialog",
  "desk",
  "dock",
  "reply-tools",
  "reply-tray",
  "thumb",
  "set-tabs",
  "call-detail",
  "pop-desk",
  "skip",
] as const;
