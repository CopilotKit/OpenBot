/**
 * THE FIRST TASK'S MOVE, AS A PLACE AND ONE SCALE. The Bot and the greeting are drawn in their
 * places in the conversation from the first frame, and start from the middle of the screen as a
 * transform from there: a move, and one scale the same on both axes, with the top left corner as
 * the origin. Never a stretch on one axis, which is what bent the orb and the letters before.
 */

export type Box = { left: number; top: number; width: number; height: number };

/** What a piece takes from its final place, with its top left corner as the origin. */
export type Place = { x: number; y: number; scale: number };

/** How much larger the greeting is in the middle than where a message sits, at most. */
export const GREETING_SCALE = 1.25;
/** How much larger the Bot is in the middle than in the conversation's header, at most. */
export const WHO_SCALE = 2.5;
/** The room between the Bot and the greeting in the middle. */
export const MIDDLE_GAP = 24;
/** The room the greeting keeps on each side in the middle, on a narrow screen. */
export const SIDE = 16;

/**
 * Where the Bot (`who`, null when there is none) and the greeting start: together in the middle of
 * `stage`, top to bottom, with {@link MIDDLE_GAP} between them, each centered side to side. Each
 * is scaled up to its most (`whoScale` for the Bot, 1 unless asked; {@link GREETING_SCALE} for the
 * greeting), cut so it keeps {@link SIDE} on each side, and never made smaller than it is.
 */
export function middlePlaces(input: {
  stage: Box;
  who: Box | null;
  greeting: Box;
  whoScale?: number;
}): { who: Place | null; greeting: Place } {
  const { stage, who, greeting, whoScale = 1 } = input;
  const fit = (box: Box, most: number) =>
    Math.max(1, Math.min(most, (stage.width - 2 * SIDE) / box.width));
  const scale = fit(greeting, GREETING_SCALE);
  const whoBy = who ? fit(who, whoScale) : 1;
  const greetingHeight = greeting.height * scale;
  const whoHeight = who ? who.height * whoBy : 0;
  const pairHeight = who
    ? whoHeight + MIDDLE_GAP + greetingHeight
    : greetingHeight;
  const top = stage.top + (stage.height - pairHeight) / 2;
  const centered = (width: number) => stage.left + (stage.width - width) / 2;

  const greetingTop = who ? top + whoHeight + MIDDLE_GAP : top;
  return {
    who: who
      ? {
          x: centered(who.width * whoBy) - who.left,
          y: top - who.top,
          scale: whoBy,
        }
      : null,
    greeting: {
      x: centered(greeting.width * scale) - greeting.left,
      y: greetingTop - greeting.top,
      scale,
    },
  };
}
