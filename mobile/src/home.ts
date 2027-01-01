/**
 * Home's rules, in the new design (app/home.tsx): which Bot a message goes to, where it goes, how Send and the field
 * of dots are painted. Free of the app's packages, so tests/home.test.ts holds them on their own.
 *
 * - THE RECIPIENT. The Bot the person last sent to from Home, while they can still use it; else the first of their
 *   Bots in the order the Bots tab lists them (the person's own). A Bot that is gone needs another choice before Send, so a message never
 *   goes to a Bot the person didn't pick. With no Bots at all there is no recipient, and Home offers the way to make one.
 * - WHERE IT GOES. With main chats served (`mainConversations`), the picked Bot's main chat with the person, opened
 *   or started there; otherwise the conversation New chat opens with that Bot, as today.
 * - SEND. The Bot's own message-box paints (its finish's `composer`): idle while the box is empty, ready once there is
 *   something to send.
 * - THE FIELD. Two slow rings of sparse dots behind the message box, in the Bot's colour toward the design's soft
 *   grey: the design's own construction, in a 1000-unit square.
 */
import type { BotOrder } from "./api/generated/model";
import { inPersonalOrder, type OrderedBot } from "./bot-order";
import type { FinishPaint } from "./finishes";

/** What Home needs of a Bot to offer it: its id, and whether the person hid it from their lists. */
export type HomeBot = { id: string; hidden?: boolean | null };

/**
 * The Bots Home offers, in "to" and in @, in the order the Bots tab lists them: the person's own order where this
 * OpenBot keeps one (`personalOrder`), else pinned, then the latest. Home used the older order alone, so its first Bot
 * (the one a message goes to by default) could differ from the top of the person's own list.
 */
export function homeOffered<T extends OrderedBot>(
  bots: readonly T[],
  order: BotOrder | null | undefined,
  personalOrder: boolean,
): T[] {
  return inPersonalOrder(bots, personalOrder ? order : null);
}

/**
 * The Bot a message from Home goes to: the remembered one while it is still offered, else the first offered, else
 * none. `bots` are in the order Home offers them ({@link homeOffered}).
 */
export function homeRecipient<T extends HomeBot>(
  bots: readonly T[],
  remembered: string | null | undefined,
): T | null {
  const offered = bots.filter((bot) => !bot.hidden);
  return offered.find((bot) => bot.id === remembered) ?? offered[0] ?? null;
}

/** Where a message from Home is delivered: the Bot's main chat, where the server serves them, else New chat's. */
export function homeDestination(offer: {
  mainConversations: boolean;
}): "main" | "conversation" {
  return offer.mainConversations ? "main" : "conversation";
}

/** Send's fill and ink, from the Bot's paints: idle while there is nothing to send, ready once there is. */
export function sendPaint(
  paint: FinishPaint,
  ready: boolean,
): { fill: string; ink: string } {
  const { composer } = paint;
  return ready
    ? { fill: composer.readyFill, ink: composer.readyInk }
    : { fill: composer.idleFill, ink: composer.idleInk };
}

/** The design's soft grey, which the field's dots lean toward, in each scheme. */
const SOFT = { light: "#696b73", dark: "#a4a4a5" } as const;

/** Two `#rrggbb` colours mixed in sRGB, `weight` of the first: CSS's `color-mix(in srgb, a weight, b)`. */
export function mixSrgb(a: string, b: string, weight: number): string {
  const channels = (hex: string) =>
    [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  const [one, two] = [channels(a), channels(b)];
  return `#${one
    .map((value, index) =>
      Math.round(value * weight + (two[index] ?? 0) * (1 - weight))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;
}

/** The field's dots' colour: the Bot's badge, 67% of it, toward the soft grey. */
export function fieldTint(
  paint: FinishPaint,
  scheme: "light" | "dark",
): string {
  return mixSrgb(paint.badge, SOFT[scheme], 0.67);
}

/** The field's opacity as a whole: the design dims it a little in dark. */
export function fieldOpacity(scheme: "light" | "dark"): number {
  return scheme === "dark" ? 0.8 : 1;
}

export type FieldDot = { x: number; y: number; r: number; opacity: number };

/**
 * The field's two rings, in a 1000-unit square around (500, 500): the inner of 24 opposite pairs, the outer of 18,
 * fainter. Opposite dots share size and tint, so the field balances as the rings turn. The design's own numbers.
 */
export function fieldRings(): FieldDot[][] {
  const hash = (n: number) => {
    const x = Math.sin(n * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };
  return [0, 1].map((k) => {
    const pairs = k ? 18 : 24;
    const weight = k ? 0.62 : 1;
    const dots: FieldDot[] = [];
    for (let i = 0; i < pairs; i++) {
      const j = i + 97 * k;
      const angle =
        ((i + k * 0.37 + 0.23 * (hash(j + 2) - 0.5)) * Math.PI) / pairs;
      const radius = 386 + 60 * k + 5 * (hash(j) - 0.5);
      const r = 1.2 + 1.42 * weight * hash(j * 1.7);
      const opacity = weight * (0.11 + 0.19 * hash(j * 3.3));
      for (const sign of [1, -1]) {
        dots.push({
          x: Number((500 + sign * Math.cos(angle) * radius).toFixed(2)),
          y: Number((500 + sign * Math.sin(angle) * radius).toFixed(2)),
          r: Number(r.toFixed(2)),
          opacity: Number(opacity.toFixed(2)),
        });
      }
    }
    return dots;
  });
}

/**
 * The field's size on the phone, in points: 84% of the message box's width, kept between 354 and 620, and never wider
 * than the screen nor taller than 88% of it (the design's `min(100%, clamp(354px, width * .84, 620px), max(320px,
 * 88dvh))`).
 */
export function fieldSize(
  screenWidth: number,
  screenHeight: number,
  boxWidth: number,
): number {
  const preferred = Math.min(620, Math.max(354, boxWidth * 0.84));
  return Math.min(screenWidth, preferred, Math.max(320, screenHeight * 0.88));
}
