import { useId } from "react";
import { BotOrbArt } from "@/components/agents/bot-orb";
import type { OrbLook } from "@/lib/orb-look";
import { OPENBOT_ORB, ORB_PALETTES } from "@/lib/orb-palette";

/** A palette's orb as the designers drew it, its folds untilted. */
const PALETTE_LOOKS: readonly OrbLook[] = ORB_PALETTES.map((palette) => ({
  ...palette,
  tilt: 0,
}));

/** The big orb: OpenBot's own, as the designers drew it. */
const ORB_LOOK: OrbLook = { ...OPENBOT_ORB, tilt: 0 };

/** The field's tile, in px: the distance the field moves in one loop (styles.css). */
const TILE = 288;
/** Each orb in the field, in px. */
const FIELD_ORB = 28;

/**
 * A Bot's orb over an endless field of smaller orbs in every Bot colour drifting upwards: one
 * OpenBot, and the many a team runs. Both are drawn as `BotOrb` draws a Bot, in SVG, so they cost
 * nothing to load; the field's drift is in styles.css and holds still under reduced motion.
 *
 * `orb={false}` draws the field alone, as the backdrop to something placed in front of it.
 */
export function BusinessOrb({ orb = true }: { orb?: boolean }) {
  const pattern = `field${useId().replace(/[^\w-]/g, "")}`;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
      data-testid="business-illustration"
    >
      <div className="business-orb-field absolute inset-0">
        <svg aria-hidden="true" className="block w-full">
          <defs>
            <pattern
              height={TILE}
              id={pattern}
              patternUnits="userSpaceOnUse"
              width={TILE}
            >
              {FIELD_ORBS.map(([x, y, palette]) => (
                <BotOrbArt
                  height={FIELD_ORB}
                  key={`${x}:${y}`}
                  look={PALETTE_LOOKS[palette]}
                  size={FIELD_ORB}
                  width={FIELD_ORB}
                  x={x - FIELD_ORB / 2}
                  y={y - FIELD_ORB / 2}
                />
              ))}
            </pattern>
          </defs>
          <rect fill={`url(#${pattern})`} height="100%" width="100%" />
        </svg>
      </div>
      {orb ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="bot-orb inline-flex size-44 rounded-full">
            <BotOrbArt look={ORB_LOOK} size={176} />
          </span>
        </div>
      ) : null}
    </div>
  );
}

/*
 * One tile of the field: four staggered rows of four orbs, every Bot palette twice and shuffled so
 * no column repeats a colour. The shifted rows' first orb sits on the tile's edge, so it is drawn at
 * both edges and the repeat completes it. The tile's height is the distance the field moves in one
 * loop (`--business-orb-tile` in styles.css), which is what makes it seamless.
 */
const FIELD_ORBS: readonly [x: number, y: number, palette: number][] = [
  [36, 36, 0],
  [108, 36, 4],
  [180, 36, 1],
  [252, 36, 5],
  [0, 108, 2],
  [72, 108, 6],
  [144, 108, 3],
  [216, 108, 7],
  [288, 108, 2],
  [36, 180, 5],
  [108, 180, 3],
  [180, 180, 7],
  [252, 180, 0],
  [0, 252, 4],
  [72, 252, 1],
  [144, 252, 6],
  [216, 252, 2],
  [288, 252, 4],
];
