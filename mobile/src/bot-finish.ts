/**
 * Which finish a Bot is drawn in, in the new design, on the phone: the one it saved, or the one its seed gives. The
 * same rule as the web app's (app/src/lib/finish.ts), so a Bot keeps one colour on every device;
 * tests/bot-finish.test.ts holds the two to the same answers.
 *
 * A SEED KEEPS ITS FAMILY. A Bot nobody chose a finish for is drawn in the finish named like the orb palette its seed
 * picks (./orb-palette.ts), with the seed's own tilt, so no Bot changes colour family when the new design arrives.
 *
 * A SAVED NAME WE DON'T KNOW IS KEPT. A Bot saved by a newer app may name a finish this app doesn't have. It is drawn
 * as its seed's finish here and never written back.
 *
 * A finish's colours are a Bot's identity, like its orb, so a screen paints them with a style from here
 * (`finishPaint`), the one place a phone screen may: a class can't name a colour that depends on the Bot.
 */
import { type Finish, type FinishPaint, finishNamed } from "./finishes";
import { orbPalette, seedHash } from "./orb-palette";

/** The starters keep their folds as the designers drew them, untilted. */
const STARTERS = ["general-assistant", "personal-assistant"];

/** The most a Bot's own folds turn, either way, in degrees. */
const ORB_TILT = 7;

/** A small generator seeded by the seed's hash, so every choice below is fixed by the seed (the web app's). */
function generator(seed: string): () => number {
  let state = seedHash(seed) || 1;
  return () => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
}

/** How far a seed's folds turn, in degrees, as the web app's orb turns them. */
export function seedTilt(seed: string): number {
  if (STARTERS.includes(seed)) return 0;
  const next = generator(seed);
  next();
  next();
  return Math.round((next() * 2 - 1) * ORB_TILT);
}

export type BotFinish = {
  /** The finish drawn. */
  finish: Finish;
  /** Degrees the orb's light is turned: the finish's own when chosen, else the seed's. */
  tilt: number;
  /** Whether the Bot's saved finish is the one drawn (false: drawn from its seed). */
  chosen: boolean;
};

/** The finish a Bot is drawn in, from its seed (`avatarSeed`, else its id) and its saved finish, if any. */
export function botFinish(
  seed: string,
  saved?: string | null | undefined,
): BotFinish {
  const chosen = finishNamed(saved);
  if (chosen) return { finish: chosen, tilt: chosen.tilt, chosen: true };
  const name = orbPalette(seed).name;
  const finish = finishNamed(name);
  // Every palette a seed can pick has a finish of its name (tests/bot-finish.test.ts).
  if (!finish) throw new Error(`no finish named ${name}`);
  return { finish, tilt: seedTilt(seed), chosen: false };
}

/** What a Bot needs to be drawn in its finish: its seed and its saved finish, as listBots and getBot give them. */
export type FinishedBot = {
  id: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/** A Bot's finish, from the Bot as the server sends it. */
export function finishOf(bot: FinishedBot): BotFinish {
  return botFinish(bot.avatarSeed || bot.id, bot.finish);
}

/** A finish's paints for the phone's light or dark scheme. */
export function finishPaint(
  finish: Finish,
  scheme: "light" | "dark" | null | undefined,
): FinishPaint {
  return scheme === "dark" ? finish.dark : finish.light;
}
