/**
 * A Bot's finish on the phone, for the screens that colour something by it beyond its orb (Send, a sent bubble, an
 * unread dot). The rule itself is the orb's, `botFinish` in ./orb-palette.ts, which matches the web app's: the finish
 * the Bot saved, else the one named like its seed's orb palette; a saved name the phone doesn't know is drawn as the
 * seed's and never written back.
 *
 * A finish's colours are a Bot's identity, like its orb, so a screen paints them with a style from here
 * (`finishPaint`), the one place a phone screen may: a class can't name a colour that depends on the Bot.
 *
 * A BOT THIS PHONE HOLDS NO RECORD OF (not loaded yet, or not the person's to see) has no finish (`finishOf` is null)
 * and is painted neutral: the same plain tokens the web app's neutral orb is drawn in, never a colour worked out from
 * its id, and never a finish (a metal reads as one somebody chose).
 */
import type { Finish, FinishPaint } from "./finishes";
import { type BotFinish, botFinish } from "./orb-palette";
import { REDESIGN_PALETTE } from "./redesign-palette";
import { scheme as SCHEME } from "./scheme";

export { type BotFinish, botFinish };

/** What a Bot needs to be drawn in its finish: its seed and its saved finish, as listBots and getBot give them. */
export type FinishedBot = {
  id: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/** A Bot's finish, from the Bot as the server sends it; null for a Bot with neither a seed nor a saved finish. */
export function finishOf(bot: FinishedBot): BotFinish | null {
  if (bot.avatarSeed) return botFinish(bot.avatarSeed, bot.finish);
  if (bot.finish) return botFinish("", bot.finish);
  return null;
}

/** A finish's paints for the phone's light or dark scheme; the neutral paint for no finish. */
export function finishPaint(
  finish: Finish | null | undefined,
  scheme: "light" | "dark" | null | undefined,
): FinishPaint {
  const dark = scheme === "dark";
  if (!finish) return dark ? NEUTRAL.dark : NEUTRAL.light;
  return dark ? finish.dark : finish.light;
}

/** A `#rrggbb` or `#rrggbbaa` as its channels, 0 to 1. */
function channels(hex: string): [number, number, number, number] {
  const at = (index: number) =>
    Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
  return [at(0), at(1), at(2), hex.length === 9 ? at(3) : 1];
}

/** WCAG 2.2 contrast of `ink` on `fill`, `ink` laid over `fill` where it is see-through. */
function contrast(ink: string, fill: string): number {
  const [fr, fg, fb] = channels(fill);
  const [ir, ig, ib, ia] = channels(ink);
  const lum = (r: number, g: number, b: number) =>
    [r, g, b]
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0);
  const over = (i: number, f: number) => i * ia + f * (1 - ia);
  const a = lum(over(ir, fr), over(ig, fg), over(ib, fb));
  const b = lum(fr, fg, fb);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * The neutral paint for each scheme, from the scheme's tokens with the new design's over them (as the web app's
 * stylesheet layers them): the web app's neutral orb is `muted` with a `border` ring and `muted-foreground` for its
 * colour, so those are this paint's fill, edge and mark, and an action is the app's own `primary`.
 */
function neutralPaint(which: "light" | "dark"): FinishPaint {
  const token = { ...SCHEME[which], ...REDESIGN_PALETTE[which] };
  const composer = {
    idleFill: token.muted,
    idleInk: token["muted-foreground"],
    readyFill: token.primary,
    readyInk: token["primary-foreground"],
    choiceFill: token.muted,
    choiceInk: token.foreground,
    choiceEdge: token.border,
  };
  return {
    sphere: {
      from: token.muted,
      to: token.muted,
      hot: token.muted,
      glow: token.muted,
      rim: token.border,
      light: 0,
    },
    accent: token["muted-foreground"],
    badge: token["muted-foreground"],
    arrow: token["primary-foreground"],
    selected: token.accent,
    message: token.muted,
    textFill: token.primary,
    stroke: token.border,
    edge: token.border,
    composer: {
      ...composer,
      minContrast: {
        idle: contrast(composer.idleInk, composer.idleFill),
        ready: contrast(composer.readyInk, composer.readyFill),
        choice: contrast(composer.choiceInk, composer.choiceFill),
        edge: contrast(composer.choiceEdge, composer.choiceFill),
      },
    },
  };
}

const NEUTRAL = { light: neutralPaint("light"), dark: neutralPaint("dark") };

/** The neutral paint for a scheme: what `finishPaint` gives a Bot with no finish. */
export function neutralFinishPaint(scheme: "light" | "dark"): FinishPaint {
  return NEUTRAL[scheme];
}
