import { OPENBOT_ORB_LOOK } from "@openbot/shared/orb";
import type { CSSProperties } from "react";
import { BotOrbArt } from "@/components/agents/bot-orb";
import { cn } from "@/lib/utils";

/**
 * What OpenBot's orb shows of what is happening, with the names the conversation's state has
 * (`AIState`), so a place that knew one keeps it. Each is drawn on the whole orb (styles.css,
 * `.openbot-orb[data-state]`), never inside its drawing.
 *
 * - `idle`: still.
 * - `listening`: a little larger and brighter while held, as the person names or speaks.
 * - `thinking`, `streaming`: it breathes, as a working Bot's orb does.
 * - `done`: one short swell and settle.
 * - `error`: a short shake.
 */
export type OpenBotOrbState =
  | "idle"
  | "listening"
  | "thinking"
  | "streaming"
  | "done"
  | "error";

/** The silk picked for a size that isn't in px ("100%"): a middling orb's. */
const UNSIZED_PX = 64;

/** A size in px, from a number or a "28px" string; null for any other length. */
function pixels(size: number | string): number | null {
  if (typeof size === "number") return size;
  const match = /^(\d+(?:\.\d+)?)px$/.exec(size.trim());
  return match ? Number(match[1]) : null;
}

/**
 * OpenBot's own mark: the designers' orb (`BotOrbArt`) in OpenBot's colors, untilted, as the app
 * icon draws it, and as the Desktop setup window draws it from the same data (`shared/orb.ts`).
 * Decoration: the place it stands in names it, so it is hidden from assistive technology.
 *
 * Its state moves the whole orb only, which the browser does without drawing it again, and nothing
 * moves under reduced motion or while it is held `still` (an orb nobody can see right now).
 */
export function OpenBotOrb({
  size,
  state = "idle",
  still = false,
  className,
}: {
  /** In px as a number or a CSS length ("28px", "100%"). */
  size: number | string;
  state?: OpenBotOrbState;
  still?: boolean;
  className?: string;
}) {
  const px = pixels(size);
  const length = typeof size === "number" ? `${size}px` : size;
  return (
    <span
      aria-hidden="true"
      className={cn(
        // A block, as the orb it replaced was: inline, it sat on a line of text and rode up.
        "openbot-orb block shrink-0 rounded-full",
        className,
      )}
      data-orb="openbot"
      data-state={state}
      data-still={still ? "" : undefined}
      style={{ width: length, height: length } as CSSProperties}
    >
      {/* Sized by a class: menus shrink an svg with no size class to 16px. */}
      <BotOrbArt
        className="size-full"
        look={OPENBOT_ORB_LOOK}
        size={px ?? UNSIZED_PX}
      />
    </span>
  );
}
