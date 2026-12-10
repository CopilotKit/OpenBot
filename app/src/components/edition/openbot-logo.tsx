import { forwardRef } from "react";
import { BotOrbArt } from "@/components/agents/bot-orb";
import type { Icon, IconProps } from "@/components/icons";
import { OPENBOT_MARK } from "@/lib/orb-palette";

/** The mark's look: its folds as the designers drew them, untilted. */
const MARK = { silk: OPENBOT_MARK, tilt: 0 };

/**
 * OpenBot's own mark, the designers' orb (`OPENBOT_MARK`), drawn still where a navigation icon
 * goes. An SVG around the orb's drawing, so every frame sizes it with the same rules it sizes its
 * other icons by; `stroke` is accepted and ignored, because there is no line to draw. Where OpenBot
 * moves (the sidebar's strip, a page waiting on OpenBot) it is `AgentOrb`, in the same colors.
 */
export const OpenBotLogo = forwardRef<SVGSVGElement, IconProps>(
  ({ size = 24, stroke: _stroke, ...props }, ref) => (
    <svg
      aria-hidden="true"
      data-mark="openbot"
      height={size}
      ref={ref}
      viewBox="0 0 24 24"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <BotOrbArt look={MARK} size={typeof size === "number" ? size : 24} />
    </svg>
  ),
) as unknown as Icon;
OpenBotLogo.displayName = "OpenBotLogo";
