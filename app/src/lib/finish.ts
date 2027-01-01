import { type Finish, finishNamed } from "@openbot/tokens/finishes";
import { orbLook } from "./orb-look";

/*
 * Which finish a Bot is drawn in, in the new design: the one it saved, or the one its seed gives.
 *
 * A SEED KEEPS ITS FAMILY. A Bot nobody chose a finish for is drawn in the finish named like the orb
 * palette its seed picks (orb-palette.ts: mint, yellow, pink, sky, orange, red, lilac, teal), with
 * the seed's own tilt, so no Bot changes colour family when the new design arrives. Ruby, Citron,
 * Cobalt, Marble and the metals are reached only by choosing them.
 *
 * A SAVED NAME WE DON'T KNOW IS KEPT. A Bot saved by a newer app may name a finish this app doesn't
 * have. It is drawn as its seed's finish here and never written back, so the newer app still finds it.
 *
 * THE SAVED FINISH IS ALWAYS PASSED, never left out: a place that had only the seed drew a Bot
 * somebody made gold in its seed's colour. `null` says the place truly has no Bot record (a Bot not
 * yet saved). tests/finish-from-saved.test.ts fails on a seed-only call, here or in the drawing.
 */

export type BotFinish = {
  /** The finish drawn. */
  finish: Finish;
  /** Degrees the orb's light is turned: the finish's own when chosen, else the seed's. */
  tilt: number;
  /** Whether the Bot's saved finish is the one drawn (false: drawn from its seed). */
  chosen: boolean;
};

/** The finish a Bot is drawn in, from its saved finish (if any) and its seed (`avatarSeed`). */
export function botFinish(
  seed: string,
  saved: string | null | undefined,
): BotFinish {
  const chosen = finishNamed(saved);
  if (chosen) return { finish: chosen, tilt: chosen.tilt, chosen: true };
  const look = orbLook(seed);
  const finish = finishNamed(look.name);
  // Every palette a seed can pick has a finish of its name (tests/finish-seed-mapping.test.ts).
  if (!finish) throw new Error(`no finish named ${look.name}`);
  return { finish, tilt: look.tilt, chosen: false };
}

/**
 * What puts an element in a Bot's finish: spread it on the conversation for its Bot, and on each
 * row and request for the Bot that owns it, so another Bot's row or approval shows that Bot's colour.
 */
export function finishAttributes(
  seed: string,
  saved: string | null | undefined,
): { "data-finish": string } {
  return { "data-finish": botFinish(seed, saved).finish.name };
}
