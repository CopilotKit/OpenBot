import { type MotionValue, motion, useTransform } from "motion/react";
import type { ReactNode } from "react";
import {
  IconAiGenerative,
  IconDocumentValidation,
  IconListSquare,
  IconUser,
} from "@/components/icons";
import { appConfig } from "@/lib/generated/application-config";
import type { OrbLook } from "@/lib/orb-look";
import { cn } from "@/lib/utils";
import {
  AwsMark,
  AzureMark,
  GoogleCloudMark,
  KubernetesMark,
} from "./brand-marks";
import {
  easeIn,
  easeInOut,
  easeOut,
  Reel,
  type ReelScene,
  type Track,
  useReelClock,
  useTrack,
} from "./reel";
import { CHIP_TONE, PLACEHOLDER, REEL_CARD, TurningOrb } from "./reel-parts";

/*
 * OpenBot for Business's picture, in two scenes on a 13.4-second loop, as the designers' video plays
 * them (reel.tsx says how a reel is drawn): where it runs, self-hosted or in the cloud (0s), then
 * the teams it serves through one OpenBot, with its governance (6s), and the first scene's orb
 * coming back (12.75s).
 */

const PRODUCT = appConfig.brand.productName;

const LOOP = 13.4;
/** With reduced motion: both ways to run it, on screen. */
const STILL_AT = 4.5;

const DEPLOY = {
  id: "deploy",
  caption: `Deploy self-hosted or in the cloud. That's ${PRODUCT} for Business.`,
  label: `${PRODUCT} on Kubernetes in your own infrastructure, on AWS, GCP or Azure, or in ${PRODUCT} Cloud`,
};

const SCENES: ReelScene[] = [
  { ...DEPLOY, from: 0 },
  {
    id: "teams",
    caption: "Built for teams. With full governance, admin and audit.",
    label:
      "Four teams around one OpenBot, with policies, an audit trail and access",
    from: 6,
  },
  { ...DEPLOY, from: 12.75 },
];

/** Shown from `inAt` to `outAt`, each change taking `fade` seconds. */
const visible = (
  inAt: number,
  outAt: number,
  fade = 0.13,
  outFade = fade,
): Track => [
  [inAt, 0],
  [inAt + fade, 1],
  [outAt, 1],
  [outAt + outFade, 0],
];

/** Moving `by` px into place as it fades in. */
const settle = (inAt: number, by: number, fade = 0.13): Track => [
  [inAt, by],
  [inAt + fade, 0],
];

/** Something that fades in, settling `by` px, and fades out. */
function Appear({
  clock,
  inAt,
  outAt,
  by = 6,
  fade,
  outFade,
  className,
  style,
  children,
}: {
  clock: MotionValue<number>;
  inAt: number;
  outAt: number;
  by?: number;
  fade?: number;
  outFade?: number;
  className?: string;
  style?: Record<string, number | string>;
  children: ReactNode;
}) {
  const opacity = useTrack(
    clock,
    visible(inAt, outAt, fade, outFade ?? fade),
    easeOut,
  );
  const y = useTrack(clock, settle(inAt, by, fade), easeOut);
  return (
    <motion.div
      className={cn("absolute", className)}
      style={{ ...style, opacity, y }}
    >
      {children}
    </motion.div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The orb, which leads both scenes: at the top while it is deployed, in the middle of the teams.
 * ---------------------------------------------------------------------------------------------- */

/*
 * The orb while it is deployed, in the video's colors: its sky blue under a lavender, painted as
 * the designers' blue Bot Avatar is (their Figma's Expense Review orb, value for value), and read
 * off the video's orb on a 3×3 grid as orb-palette.ts reads the designers' eight. Like theirs, its
 * colors are the orb's, not the theme's.
 */
const DEPLOYED: OrbLook = {
  name: "sky",
  silk: {
    from: [49, 181, 255],
    to: [135, 161, 255],
    hot: [80, 216, 209],
    rim: [251, 238, 253],
    glow: [0, 255, 242],
  },
  mesh: [
    [118, 242, 255],
    [129, 212, 249],
    [174, 201, 245],
    [154, 209, 255],
    [129, 200, 255],
    [85, 203, 255],
    [147, 192, 253],
    [114, 186, 255],
    [43, 194, 255],
  ],
  deep: [30, 110, 215],
  tilt: 0,
};

/*
 * The cloud's orb, in the colors the video gives it: a sky-blue streak and a white haze over violet
 * and magenta, read off its 3×3 grid at 4s, when it is turned as `start` puts it. About 47° a
 * second, big enough to show its folds.
 */
const HOSTED: OrbLook = {
  name: "lilac",
  // The designers' violet Bot Avatar (their Figma's Interview Notes orb), value for value.
  silk: {
    from: [49, 181, 255],
    to: [255, 135, 200],
    hot: [82, 0, 255],
    rim: [251, 238, 253],
    glow: [149, 0, 255],
  },
  mesh: [
    [160, 120, 250],
    [175, 95, 250],
    [215, 80, 245],
    [105, 175, 250],
    [130, 150, 250],
    [185, 60, 250],
    [235, 220, 255],
    [95, 30, 240],
    [165, 45, 250],
  ],
  deep: [70, 20, 210],
  tilt: 0,
};

/*
 * How far the deployment's orb has turned, as the video turns it: about 22° a second while it
 * shows. Under the teams' orb it turns on, so it meets itself, a whole turn on, as the loop starts
 * again.
 */
const SKY_SPEED = 21.8;
function skyTurn(second: number): number {
  if (second <= 6.25) return SKY_SPEED * second;
  if (second >= 12.85) return 360 - SKY_SPEED * (LOOP - second);
  const from = SKY_SPEED * 6.25;
  const to = 360 - SKY_SPEED * (LOOP - 12.85);
  return from + ((to - from) * (second - 6.25)) / (12.85 - 6.25);
}

function Orb({ clock }: { clock: MotionValue<number> }) {
  // Down into the middle at 6s, turning from the deployment's blue to the teams' warm colors, and
  // back up at the end of the loop.
  const x = useTrack(
    clock,
    [
      [5.95, 0],
      [6.25, 0.5],
      [12.85, 0.5],
      [13.1, 0],
    ],
    easeInOut,
  );
  const y = useTrack(
    clock,
    [
      [5.95, 0],
      [6.25, 99.5],
      [12.85, 99.5],
      [13.1, 0],
    ],
    easeInOut,
  );
  // It swells as each run reaches it from a team.
  const swell = useTrack(
    clock,
    [
      [8.3, 1],
      [8.4, 1.06],
      [8.53, 1.06],
      [8.6, 1],
      [8.67, 1],
      [8.73, 1.06],
      [8.9, 1.06],
      [8.967, 1],
      [9.033, 1.06],
      [9.2, 1.06],
      [9.267, 1],
      [9.4, 1],
      [9.5, 1.06],
      [9.633, 1.06],
      [9.7, 1],
    ],
    easeInOut,
  );
  const warm = useTrack(clock, [
    [6.0, 0],
    [6.25, 1],
    [12.85, 1],
    [13.1, 0],
  ]);
  return (
    <motion.div
      className="absolute rounded-full shadow-lg"
      style={{
        height: 100,
        left: 377.75,
        scale: swell,
        top: 177.75,
        width: 100,
        x,
        y,
      }}
    >
      <TurningOrb
        className="absolute"
        clock={clock}
        degrees={skyTurn}
        look={DEPLOYED}
        name="sky"
        size={100}
        start={0}
      />
      <motion.div className="absolute inset-0" style={{ opacity: warm }}>
        {/* About 19° a second, its red at one o'clock as it settles in the middle. */}
        <TurningOrb
          clock={clock}
          degrees={19}
          name="orange"
          size={100}
          start={82 - 19 * 6.3}
        />
      </motion.div>
    </motion.div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Scene 1, "Deploy self-hosted or in the cloud".
 * ---------------------------------------------------------------------------------------------- */

/** The lines from the orb, as the video draws them: the ink, faint, 1.8px. */
const LINE = "fill-none stroke-muted-foreground/20";
const LINE_WIDTH = 1.81;

/** A line drawn from its start to its end between two seconds. */
function DrawnLine({
  clock,
  d,
  draw,
  out,
}: {
  clock: MotionValue<number>;
  d: string;
  draw: readonly [from: number, to: number];
  out: readonly [from: number, to: number];
}) {
  // Gathering speed as it goes, as the video draws it.
  const pathLength = useTrack(
    clock,
    [
      [draw[0], 0],
      [draw[1], 1],
    ],
    easeIn,
  );
  const opacity = useTrack(clock, [
    [draw[0], 0],
    [draw[0] + 0.01, 1],
    [out[0], 1],
    [out[1], 0],
  ]);
  return (
    <motion.path
      className={LINE}
      d={d}
      strokeWidth={LINE_WIDTH}
      style={{ opacity, pathLength }}
    />
  );
}

/** A way to run it: a mark on a tile, its name and a line under it. */
function Place({
  mark,
  name,
  detail,
  pulse,
}: {
  mark: ReactNode;
  name: string;
  detail: string;
  /** Its scale as the clock goes: the video swells each card once before the scene goes. */
  pulse: MotionValue<number>;
}) {
  return (
    <motion.div
      className={cn(
        "flex h-25 w-73.5 items-center gap-2 pr-6 pl-3.5",
        REEL_CARD,
      )}
      style={{ scale: pulse }}
    >
      <span className="grid size-18 shrink-0 place-items-center rounded-xl border border-border">
        {mark}
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-2xl leading-tight font-semibold whitespace-nowrap text-foreground">
          {name}
        </span>
        <span className="text-sm text-muted-foreground">{detail}</span>
      </span>
    </motion.div>
  );
}

/**
 * A cloud it runs on: its mark and its name, on a pill centred on its line, the same space on either
 * side. The name sits a pixel lower than its line box puts it, so its capitals are as centred as
 * the video's.
 */
function Cloud({ mark, name }: { mark: ReactNode; name: string }) {
  return (
    <span
      className={cn(
        "flex -translate-x-1/2 items-center gap-2.25 px-3 py-2",
        "rounded-full bg-card shadow-lg",
      )}
    >
      <span className="grid h-7.5 place-items-center">{mark}</span>
      <span className="text-base translate-y-px font-semibold text-foreground">
        {name}
      </span>
    </span>
  );
}

/** A label on the way down from the orb. */
function Way({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        "text-xs flex h-8 w-24.5 items-center justify-center rounded-full text-foreground",
        tone,
      )}
    >
      {children}
    </span>
  );
}

function DeployScene({ clock }: { clock: MotionValue<number> }) {
  // Everything goes at 5.4s–5.8s, the clouds first, the lines last.
  const branches = useTrack(clock, visible(1.1, 5.6, 0.13, 0.25));
  // At 4.3s each place swells and settles in turn, Kubernetes first.
  const kubernetesPulse = useTrack(
    clock,
    [
      [4.3, 1],
      [4.4, 1.028],
      [4.55, 1.028],
      [4.67, 1],
    ],
    easeInOut,
  );
  const cloudPulse = useTrack(
    clock,
    [
      [4.43, 1],
      [4.6, 1.03],
      [4.67, 1.03],
      [4.83, 1],
    ],
    easeInOut,
  );
  return (
    <>
      <svg
        aria-hidden="true"
        className="absolute inset-0 overflow-visible"
        height="876"
        width="856"
      >
        {/* To Kubernetes, down from the orb from 0.4s, reaching it at 1.1s. */}
        <DrawnLine
          clock={clock}
          d="M420.34 276.5V319.54C420.34 337.21 406.02 351.54 388.34 351.54H306.33C288.66 351.54 274.33 365.87 274.33 383.54V473"
          draw={[0.4, 1.1]}
          out={[5.6, 5.85]}
        />
        {/* From Kubernetes to its clouds, under the card, shown with it. */}
        <motion.path
          className={LINE}
          d="M274.33 473H178.76V532.5M274.33 473V532.5M274.33 473H372.26V532.5"
          strokeWidth={LINE_WIDTH}
          style={{ opacity: branches }}
        />
        {/* To the cloud, from 2.25s, reaching it at 2.95s. */}
        <DrawnLine
          clock={clock}
          d="M432.35 276.5V319.54C432.35 337.21 446.67 351.54 464.35 351.54H553.36C571.03 351.54 585.36 365.87 585.36 383.54V477.5"
          draw={[2.25, 2.95]}
          out={[5.6, 5.85]}
        />
      </svg>
      <Appear
        clock={clock}
        fade={0.1}
        inAt={0.43}
        outAt={5.57}
        style={{ left: 295.8, top: 305 }}
      >
        <Way tone={CHIP_TONE.progress}>Self-hosted</Way>
      </Appear>
      <Appear
        clock={clock}
        fade={0.1}
        inAt={2.3}
        outAt={5.57}
        style={{ left: 458.3, top: 305 }}
      >
        <Way tone={CHIP_TONE.success}>Cloud</Way>
      </Appear>
      <Appear
        by={7}
        clock={clock}
        inAt={1.1}
        outAt={5.53}
        outFade={0.2}
        style={{ left: 127.6, top: 391 }}
      >
        <Place
          detail="In your own infrastructure"
          mark={<KubernetesMark className="h-12 w-12.5" />}
          name="Kubernetes"
          pulse={kubernetesPulse}
        />
      </Appear>
      <Appear
        by={7}
        clock={clock}
        inAt={2.97}
        outAt={5.6}
        outFade={0.2}
        style={{ left: 433.6, top: 391 }}
      >
        <Place
          detail="We host it for you"
          mark={
            <TurningOrb
              clock={clock}
              degrees={47}
              look={HOSTED}
              name="lilac"
              size={46}
              start={-47 * 4}
            />
          }
          name={`${PRODUCT} Cloud`}
          pulse={cloudPulse}
        />
      </Appear>
      <Appear
        by={-5}
        clock={clock}
        fade={0.2}
        inAt={1.7}
        outAt={5.43}
        style={{ left: 178.76, top: 531.5 }}
      >
        <Cloud
          mark={<AwsMark className="h-4 w-6.5 text-foreground" />}
          name="AWS"
        />
      </Appear>
      <Appear
        by={-5}
        clock={clock}
        fade={0.2}
        inAt={1.4}
        outAt={5.47}
        style={{ left: 274.33, top: 531.5 }}
      >
        <Cloud mark={<GoogleCloudMark className="h-4.5 w-5.5" />} name="GCP" />
      </Appear>
      <Appear
        by={-5}
        clock={clock}
        fade={0.2}
        inAt={1.7}
        outAt={5.53}
        style={{ left: 372.26, top: 531.5 }}
      >
        <Cloud mark={<AzureMark className="size-5" />} name="Azure" />
      </Appear>
    </>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Scene 2, "Built for teams": four teams around the orb, their work running into it, and the
 * governance over all of it.
 * ---------------------------------------------------------------------------------------------- */

/*
 * The people of a team, as the design colors them. Its pastels are not colors of the scheme; the
 * nearest are the chart colors, faint.
 */
const PERSON = {
  blue: "bg-chart-1/45",
  orange: "bg-chart-2/45",
  green: "bg-chart-3/45",
  violet: "bg-chart-5/45",
} as const;

type Person = keyof typeof PERSON;

const TEAMS: Array<{
  name: string;
  people: string;
  faces: [Person, Person, Person];
  left: number;
  top: number;
  inAt: number;
  outAt: number;
}> = [
  {
    name: "Team 1",
    people: "24 people",
    faces: ["blue", "green", "orange"],
    left: 128,
    top: 166,
    inAt: 6.6,
    outAt: 12.4,
  },
  {
    name: "Team 2",
    people: "12 people",
    faces: ["green", "violet", "blue"],
    left: 526,
    top: 166,
    inAt: 6.73,
    outAt: 12.47,
  },
  {
    name: "Team 4",
    people: "8 people",
    faces: ["green", "orange", "blue"],
    left: 526,
    top: 350,
    inAt: 6.8,
    outAt: 12.5,
  },
  {
    name: "Team 3",
    people: "4 people",
    faces: ["orange", "blue", "violet"],
    left: 128,
    top: 350,
    inAt: 6.93,
    outAt: 12.57,
  },
];

function Team({ team }: { team: (typeof TEAMS)[number] }) {
  return (
    <div
      className={cn(
        "flex h-35 w-50.5 flex-col items-center justify-center gap-2 pr-4.5 pl-3",
        REEL_CARD,
      )}
    >
      {/* Each face over the one before, ringed in the card, as the video stacks them. */}
      <span className="flex">
        {team.faces.map((face, index) => (
          <span
            className={cn(
              "rounded-full border-2 border-card bg-card",
              index < 2 && "-me-2.75",
            )}
            // biome-ignore lint/suspicious/noArrayIndexKey: a drawing's faces, fixed in order.
            key={index}
          >
            <span
              className={cn(
                "grid place-items-center rounded-full p-1.5 text-card",
                PERSON[face],
              )}
            >
              <IconUser className="size-6" />
            </span>
          </span>
        ))}
      </span>
      <span className="flex flex-col items-center gap-1">
        <span className="text-lg leading-tight font-semibold text-foreground">
          {team.name}
        </span>
        <span className="text-sm text-muted-foreground">{team.people}</span>
      </span>
    </div>
  );
}

/*
 * The lines between the teams and the orb, as the design places them: each leaves the orb's edge,
 * turns, and runs to its team's side. `line` is drawn out from the orb; `run` is the way a team's
 * work goes in, to the orb's centre, under it.
 */
const LINKS = [
  {
    line: "M422 277V269.83C422 252.16 407.67 237.83 390 237.83H329",
    run: "M329 237.83H390C407.67 237.83 422 252.16 422 269.83V320.7",
  },
  {
    line: "M434.24 279.2V269.83C434.24 252.16 448.57 237.83 466.24 237.83H526",
    run: "M526 237.83H466.24C448.57 237.83 434.24 252.16 434.24 269.83V320.7",
  },
  {
    line: "M434.24 362.2V388.89C434.24 406.56 448.57 420.89 466.24 420.89H526",
    run: "M526 420.89H466.24C448.57 420.89 434.24 406.56 434.24 388.89V320.7",
  },
  {
    line: "M422 364.4V388.89C422 406.56 407.67 420.89 390 420.89H329",
    run: "M329 420.89H390C407.67 420.89 422 406.56 422 388.89V320.7",
  },
] as const;

/** A team's work, as a dot that leaves its side and runs into the orb, in 0.6s. */
function Run({
  clock,
  path,
  at,
}: {
  clock: MotionValue<number>;
  path: string;
  at: number;
}) {
  const scale = useTrack(clock, [
    [at, 0],
    [at + 0.1, 1],
  ]);
  const opacity = useTrack(clock, [
    [at - 0.01, 0],
    [at, 1],
    [at + 0.75, 1],
    [at + 0.76, 0],
  ]);
  // Off at once and gathering speed, as the video's dots go: fitted to where they are frame by frame.
  const along = useTrack(
    clock,
    [
      [at + 0.03, 3],
      [at + 0.66, 100],
    ],
    (progress) => 0.335 * progress + 0.665 * progress ** 2,
  );
  const offsetDistance = useTransform(along, (percent) => `${percent}%`);
  return (
    <motion.span
      className="absolute top-0 left-0 size-3.25 rounded-full bg-ring"
      style={{
        offsetDistance,
        offsetPath: `path("${path}")`,
        offsetRotate: "0deg",
        opacity,
        scale,
      }}
    />
  );
}

/** When each team's work runs in: Team 1, Team 4, Team 2, then Team 3. */
const RUNS: Array<{ link: number; at: number }> = [
  { link: 0, at: 7.57 },
  { link: 2, at: 7.87 },
  { link: 1, at: 8.17 },
  { link: 3, at: 8.67 },
];

/** The ways a team is governed: each a glyph on a tile, and its name. */
const RULES = [
  {
    name: "Policies",
    glyph: IconDocumentValidation,
    width: 130,
    inAt: 10.2,
    outAt: 12.37,
  },
  {
    name: "Audit trail",
    glyph: IconListSquare,
    width: 145,
    inAt: 10.5,
    outAt: 12.4,
  },
  {
    name: "Access",
    glyph: IconAiGenerative,
    width: 130,
    inAt: 10.77,
    outAt: 12.43,
  },
];

function TeamsScene({ clock }: { clock: MotionValue<number> }) {
  // The lines grow out of the orb at 6.5s, as it settles in the middle, and go with the teams.
  const linePath = useTrack(
    clock,
    [
      [6.5, 0],
      [6.85, 1],
    ],
    easeOut,
  );
  const lineShown = useTrack(clock, [
    [6.49, 0],
    [6.5, 1],
    [12.5, 1],
    [12.7, 0],
  ]);
  return (
    <>
      <svg
        aria-hidden="true"
        className="absolute inset-0 overflow-visible"
        height="876"
        width="856"
      >
        {LINKS.map((link) => (
          <motion.path
            className={LINE}
            d={link.line}
            key={link.line}
            strokeWidth={LINE_WIDTH}
            style={{ opacity: lineShown, pathLength: linePath }}
          />
        ))}
      </svg>
      {RUNS.map((run) => (
        <Run
          at={run.at}
          clock={clock}
          key={run.at}
          path={LINKS[run.link].run}
        />
      ))}
      {TEAMS.map((team) => (
        <Appear
          clock={clock}
          inAt={team.inAt}
          key={team.name}
          outAt={team.outAt}
          outFade={0.17}
          style={{ left: team.left, top: team.top }}
        >
          <Team team={team} />
        </Appear>
      ))}
      <Appear
        by={5}
        className="-translate-x-1/2"
        clock={clock}
        fade={0.3}
        inAt={9.93}
        outAt={12.33}
        outFade={0.17}
        style={{ left: 428, top: 517.7 }}
      >
        <p className="text-xs whitespace-nowrap text-foreground">
          Full governance
        </p>
      </Appear>
      {RULES.map((rule, index) => (
        <Appear
          by={5}
          clock={clock}
          fade={0.2}
          inAt={rule.inAt}
          key={rule.name}
          outAt={rule.outAt}
          outFade={0.16}
          style={{
            left:
              217.5 +
              RULES.slice(0, index).reduce((sum, r) => sum + r.width + 8, 0),
            top: 545.9,
          }}
        >
          <span
            className="flex items-center gap-2 rounded-full bg-card py-1.5 pr-5 pl-1.5 shadow-lg"
            style={{ width: rule.width }}
          >
            <span
              className={cn(
                "grid size-10 shrink-0 place-items-center rounded-full",
                PLACEHOLDER,
              )}
            >
              <rule.glyph className="size-6 text-foreground/80" />
            </span>
            <span className="text-sm whitespace-nowrap text-foreground">
              {rule.name}
            </span>
          </span>
        </Appear>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The reel.
 * ---------------------------------------------------------------------------------------------- */

/** OpenBot for Business's picture: where it runs and who it serves, drawn in code to the designers' video. */
export function BusinessReel() {
  const clock = useReelClock({ loop: LOOP, still: STILL_AT });
  return (
    <Reel clock={clock} kind="self-host" scenes={SCENES}>
      <DeployScene clock={clock} />
      <TeamsScene clock={clock} />
      <Orb clock={clock} />
    </Reel>
  );
}
