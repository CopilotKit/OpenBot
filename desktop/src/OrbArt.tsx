import { useId } from "react";
import {
  fadeToWhiteStops,
  ORB_FOOT_BOX,
  ORB_GRADIENTS,
  ORB_RIM_STOPS,
  type OrbLook,
  type OrbSilkSize,
  orbRgb,
  silkSizeFor,
} from "../../shared/orb";
import silk128 from "../../shared/orb-silk/128.webp";
import silk192 from "../../shared/orb-silk/192.webp";
import silk24 from "../../shared/orb-silk/24.webp";
import silk256 from "../../shared/orb-silk/256.webp";
import silk32 from "../../shared/orb-silk/32.webp";
import silk48 from "../../shared/orb-silk/48.webp";
import silk64 from "../../shared/orb-silk/64.webp";
import silk96 from "../../shared/orb-silk/96.webp";

/** The designers' silk folds at each size `shared/orb.ts` keeps them at (`silkSizeFor`). */
const SILK: Record<OrbSilkSize, string> = {
  24: silk24,
  32: silk32,
  48: silk48,
  64: silk64,
  96: silk96,
  128: silk128,
  192: silk192,
  256: silk256,
};

/**
 * The designers' orb, filling its box: this window's renderer of `shared/orb.ts`, the same layers
 * the web app's `BotOrbArt` draws (app/src/components/agents/bot-orb.tsx), which a test holds it to
 * (app/tests/openbot-orb-desktop-parity.test.tsx). A sweep of two colors with a bright spot at the
 * top left and a white light from the right; over the three, the designers' picture of silk folds in
 * soft light; a pale rim and a light at the foot. No blur and no animation: what moves, moves the
 * whole orb (`orbNotice.ts`).
 */
export function OrbArt({ look, size }: { look: OrbLook; size: number }) {
  // Ids are the document's, so each orb names its own gradients and clip.
  const id = `orb${useId().replace(/[^\w-]/g, "")}`;
  const ref = (part: string) => `url(#${id}${part})`;
  const { from, to, hot, rim, glow } = look.silk;
  return (
    <svg
      aria-hidden="true"
      className="orb-art"
      height="100%"
      // Clipped to its box with a pixel's margin, as the app's: at a fractional place a browser
      // snaps the clip to whole device pixels and would shave the circle's bottom row flat.
      style={{ overflow: "clip", overflowClipMargin: "1px" }}
      viewBox="0 0 100 100"
      width="100%"
    >
      <defs>
        <clipPath id={`${id}c`}>
          <circle cx="50" cy="50" r="50" />
        </clipPath>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.sweep}
          id={`${id}s`}
          r="0.5"
        >
          <stop offset="0" stopColor={orbRgb(from)} />
          <stop offset="1" stopColor={orbRgb(to)} />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.hot}
          id={`${id}h`}
          r="0.5"
        >
          {fadeToWhiteStops(hot).map((stop) => (
            <stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={stop.color}
              stopOpacity={stop.opacity}
            />
          ))}
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.light}
          id={`${id}l`}
          r="0.5"
        >
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.rim}
          id={`${id}r`}
          r="0.5"
        >
          {ORB_RIM_STOPS.map((stop) => (
            <stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={orbRgb(rim)}
              stopOpacity={stop.opacity === 1 ? undefined : stop.opacity}
            />
          ))}
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.foot}
          id={`${id}f`}
          r="0.5"
        >
          <stop offset="0" stopColor={orbRgb(glow)} />
          <stop offset="1" stopColor={orbRgb(glow)} stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={ref("c")}>
        {/* The core. Isolated, so the silk blends with the core's colors alone, never the page. */}
        <g style={{ isolation: "isolate" }}>
          <rect
            className="orb-ground"
            fill={ref("s")}
            height="100"
            width="100"
          />
          <rect fill={ref("h")} height="100" width="100" />
          <rect fill={ref("l")} height="100" width="100" />
          <image
            className="orb-silk"
            height="100"
            href={SILK[silkSizeFor(size)]}
            preserveAspectRatio="xMidYMid slice"
            style={{ mixBlendMode: "soft-light" }}
            transform={`rotate(${look.tilt} 50 50)`}
            width="100"
          />
        </g>
        {/* The glow: the rim, and the light at the foot. */}
        <rect fill={ref("r")} height="100" width="100" />
        <rect
          fill={ref("f")}
          height={ORB_FOOT_BOX.height}
          transform={ORB_FOOT_BOX.transform}
          width={ORB_FOOT_BOX.width}
        />
      </g>
    </svg>
  );
}
