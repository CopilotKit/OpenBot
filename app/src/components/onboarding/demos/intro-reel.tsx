import { type MotionValue, motion, useTransform } from "motion/react";
import {
  IconArrowUp,
  IconChevronDown,
  IconClock,
  IconCpu,
  IconMicrophone,
  IconPlayerStopFilled,
  IconPlus,
} from "@/components/icons";
import type { OrbName } from "@/lib/orb-palette";
import { cn } from "@/lib/utils";
import {
  easeIn,
  easeInOut,
  easeOut,
  Reel,
  type ReelScene,
  useReelClock,
  useTrack,
} from "./reel";
import {
  Chip,
  Folder,
  PLACEHOLDER,
  Pointer,
  REEL_CARD,
  ReelOrb,
  TurningOrb,
  WindowLights,
} from "./reel-parts";

/*
 * The welcome step's picture: what OpenBot does, in three scenes on a 21-second loop, as the
 * designers' video plays them (reel.tsx says how a reel is drawn). Ask in plain words (0s), a
 * browser and files of the Bot's own (7.5s), the Bots at work (12.8s), and the first scene coming
 * back in to wait before the request is typed again (18.8s).
 */

const LOOP = 21;
/** Where the scenes start on the clock. */
const AT = { ask: 0, computer: 7.5, team: 12.8, back: 18.8 } as const;
/** With reduced motion: the request typed, before it is sent. */
const STILL_AT = 3.2;

/** The request the message box types, a thing somebody would really hand off. */
const REQUEST =
  "Find somewhere near the office for a team dinner on Friday, for eight.";

const ASK = {
  id: "welcome",
  caption:
    "Ask in plain words. A Bot does the work and tells you when it's done.",
  label:
    "A message box where somebody asks a Bot to find somewhere near the office for a team dinner on Friday, for eight.",
};

const SCENES: ReelScene[] = [
  { ...ASK, from: AT.ask },
  {
    id: "computer",
    /*
     * Said so it holds however OpenBot runs its computers: one shared by every Bot on Desktop, one
     * per person, or one per Bot. Each of those is apart from the person's own machine, and none is
     * promised to a single Bot.
     */
    caption: "Bots use a browser and files of their own, apart from yours.",
    label:
      "A Bot's own browser reading a page, and its own files, where it saves what it found.",
    from: AT.computer,
  },
  {
    id: "team",
    caption: "Pick a Bot for the job, or make your own.",
    label: "A list of Bots, each working on its own job, and New Bot.",
    from: AT.team,
  },
  { ...ASK, from: AT.back },
];

/** A track of a scene that starts at `at`: its seconds are the scene's own. */
const from = (at: number, points: Array<[number, number]>) =>
  points.map(([second, value]) => [at + second, value] as [number, number]);

/* ------------------------------------------------------------------------------------------------
 * Scene 1, "Ask in plain words": the request typed into the message box, sent, and taken on.
 * ---------------------------------------------------------------------------------------------- */

/*
 * How far the request's orb has turned past its start, as the video turns it: about 28° a second
 * while the request is typed; slower as Send is pressed, then it stands and winds back a little as
 * it swells; about 51° a second while it works; all but still before the scene goes, winding back
 * as it leaves. Out of sight from 7.5s, it turns on to come back at about 25° a second and be round,
 * a whole turn on, at the loop's end. Each point is `[second, degrees, how it gets there]`.
 */
const ORB_TURN: Array<[number, number, ((progress: number) => number)?]> = [
  [0, 0],
  [0.4, 8.7],
  [3, 82.5],
  [3.3, 90.1],
  [3.7, 98.2],
  [3.8, 98.7, easeOut],
  [4.12, 81.1, easeInOut],
  [4.2, 82.8, easeIn],
  [4.4, 90.7],
  [4.7, 105.4],
  [5.8, 163],
  [6.1, 177],
  [6.5, 191.5],
  [6.7, 195.4],
  [7, 196.8],
  [7.2, 185, easeInOut],
  [7.5, 185],
  [AT.back, 304.9],
  [20.7, 353.5],
  [LOOP, 360],
];

function orbTurn(second: number): number {
  const next = ORB_TURN.findIndex(([at]) => at > second);
  if (next === -1) return ORB_TURN[ORB_TURN.length - 1][1];
  if (next === 0) return ORB_TURN[0][1];
  const [start, from] = ORB_TURN[next - 1];
  const [end, to, ease = (progress: number) => progress] = ORB_TURN[next];
  return from + (to - from) * ease((second - start) / (end - start));
}

function AskScene({ clock }: { clock: MotionValue<number> }) {
  // Out as the computer scene comes and back in at the end of the loop.
  const shown = useTrack(clock, [
    [0, 1],
    [7.15, 1],
    [7.5, 0],
    [AT.back + 0.15, 0],
    [AT.back + 0.5, 1],
  ]);
  const orbScale = useTrack(clock, [
    [0, 1],
    [7.15, 1],
    [7.5, 0.9],
    [AT.back + 0.15, 0.9],
    [AT.back + 0.5, 1],
  ]);
  // Once sent, it swells and settles three times, a second apart, while it takes the job on.
  const swell = useTrack(
    clock,
    [
      [3.77, 1],
      [4.03, 1.06],
      [4.35, 1.06],
      [4.65, 1],
      [4.77, 1],
      [5.03, 1.06],
      [5.35, 1.06],
      [5.62, 1],
      [5.78, 1],
      [6.06, 1.06],
      [6.32, 1.06],
      [6.6, 1],
    ],
    easeInOut,
  );
  // Typed from 0.6s to 2.45s, a character at a time, as a person types.
  const typedCount = useTrack(clock, [
    [0.6, 0],
    [2.45, REQUEST.length],
    [7.5, REQUEST.length],
    [7.55, 0],
  ]);
  const typed = useTransform(typedCount, (count) =>
    REQUEST.slice(0, Math.round(count)),
  );
  const placeholder = useTransform(typedCount, (count) =>
    count < 0.5 ? 1 : 0,
  );
  // The caret blinks while the box waits, holds while the words arrive, and goes once it is sent.
  const caret = useTransform(clock, (second) => {
    if (second >= 3.6 && second < AT.back + 0.5) return 0;
    if (second >= 0.6 && second < 2.45) return 1;
    return Math.floor(second * 2) % 2 === 0 ? 1 : 0;
  });
  // Sent at 3.6s: the arrow becomes stop.
  const sent = useTrack(clock, [
    [3.55, 0],
    [3.7, 1],
    [7.5, 1],
    [7.55, 0],
  ]);
  const arrow = useTransform(sent, (value) => 1 - value);
  // Found three places at 3.8s, then Work on it at 5.4s.
  const found = useTrack(clock, [
    [3.75, 0],
    [3.9, 1],
    [5.35, 1],
    [5.55, 0],
  ]);
  const foundRise = useTrack(clock, [
    [3.75, 6],
    [3.9, 0],
  ]);
  const working = useTrack(clock, [
    [5.4, 0],
    [5.6, 1],
    [7.15, 1],
    [7.3, 0],
  ]);
  // The pointer comes up from below left, gathering speed, presses Send, and goes down to the right.
  const pointerX = useTrack(clock, [
    [2.55, 618.7],
    [2.8, 630.7],
    [3.0, 652.7],
    [3.25, 694],
    [4.1, 694],
    [4.25, 706.7],
    [4.45, 740.7],
  ]);
  const pointerY = useTrack(clock, [
    [2.55, 676],
    [2.8, 636],
    [3.0, 576],
    [3.25, 467.5],
    [4.1, 467.5],
    [4.25, 496],
    [4.45, 566],
  ]);
  const pointerShown = useTrack(clock, [
    [2.5, 0],
    [2.65, 1],
    [4.35, 1],
    [4.5, 0],
  ]);
  const press = useTrack(clock, [
    [3.45, 1],
    [3.53, 0.92],
    [3.62, 1],
  ]);

  return (
    <motion.div className="absolute inset-0" style={{ opacity: shown }}>
      {/* Over the middle of the message box, its red at nine o'clock as the loop starts. */}
      <motion.div
        className="absolute"
        style={{ left: 377.25, scale: orbScale, top: 254.25 }}
      >
        {/* Its shadow on the frame round it, which doesn't turn with it. */}
        <motion.div className="rounded-full shadow-lg" style={{ scale: swell }}>
          <TurningOrb
            clock={clock}
            degrees={orbTurn}
            name="orange"
            size={102}
            start={-41}
          />
        </motion.div>
      </motion.div>
      <div
        className={cn("absolute flex flex-col justify-between p-4", REEL_CARD)}
        style={{ height: 120, left: 128, top: 382, width: 600 }}
      >
        <p className="text-sm relative min-h-5 text-foreground">
          <motion.span className="whitespace-pre">{typed}</motion.span>
          <motion.span
            aria-hidden="true"
            className="ml-px inline-block h-4 w-px translate-y-0.5 bg-foreground"
            style={{ opacity: caret }}
          />
          <motion.span
            className="absolute top-0 left-0 text-muted-foreground"
            style={{ opacity: placeholder }}
          >
            Ask anything
          </motion.span>
        </p>
        <div className="flex items-center justify-between text-foreground">
          <div className="flex items-center gap-1">
            <span className="grid size-8 place-items-center">
              <IconPlus className="size-4.5" />
            </span>
            <span className="grid size-8 place-items-center">
              <IconClock className="size-4.5" />
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex h-9 items-center gap-1 p-2">
              <IconCpu className="size-4.5" />
              <IconChevronDown className="size-4.5" />
            </span>
            <span className="grid size-8 place-items-center">
              <IconMicrophone className="size-4.5" />
            </span>
            <motion.span
              className="relative grid size-8 place-items-center rounded-full bg-primary text-primary-foreground"
              style={{ scale: press }}
            >
              <motion.span
                className="absolute inset-0 grid place-items-center"
                style={{ opacity: arrow }}
              >
                <IconArrowUp className="size-4.5" />
              </motion.span>
              <motion.span
                className="absolute inset-0 grid place-items-center"
                style={{ opacity: sent }}
              >
                <IconPlayerStopFilled className="size-3" />
              </motion.span>
            </motion.span>
          </div>
        </div>
      </div>
      <div
        className="absolute grid -translate-x-1/2 place-items-center"
        style={{ left: 428, top: 522 }}
      >
        <motion.span
          className="col-start-1 row-start-1"
          style={{ opacity: found, y: foundRise }}
        >
          <Chip tone="success">Found three places</Chip>
        </motion.span>
        <motion.span
          className="col-start-1 row-start-1"
          style={{ opacity: working }}
        >
          <Chip tone="progress">Work on it</Chip>
        </motion.span>
      </div>
      <Pointer opacity={pointerShown} scale={press} x={pointerX} y={pointerY} />
    </motion.div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Scene 2, "A browser and files of their own": the Bot reads a page, card by card, and saves it.
 * ---------------------------------------------------------------------------------------------- */

/** A window of the Bot's own computer, 331×223 in the design. */
const WINDOW = cn("absolute overflow-hidden", REEL_CARD);

/** One card on the page the Bot reads: a picture and two lines. */
function PageCard({ left }: { left: number }) {
  return (
    <span
      className="absolute rounded-md bg-background"
      style={{ height: 81.3, left, top: 127.75, width: 92.9 }}
    >
      <span
        className={cn("absolute rounded-md", PLACEHOLDER)}
        style={{ height: 44.5, left: 5.8, top: 5.8, width: 81.3 }}
      />
      <span
        className={cn("absolute rounded-full", PLACEHOLDER)}
        style={{ height: 4.84, left: 7.74, top: 58.07, width: 58.07 }}
      />
      <span
        className={cn("absolute rounded-full", PLACEHOLDER)}
        style={{ height: 4.26, left: 7.74, top: 67.74, width: 38.71 }}
      />
    </span>
  );
}

/** A file in the Bot's files, in its cell of the grid: a folder and its name as a bar. */
function File({ ink, left, top }: { ink: string; left: number; top: number }) {
  return (
    <span className="absolute" style={{ height: 74.2, left, top, width: 68.5 }}>
      <span className="absolute" style={{ left: 10.61, top: 6.05 }}>
        <Folder className={ink} />
      </span>
      <span
        className={cn("absolute rounded-full", PLACEHOLDER)}
        style={{ height: 5.42, left: 11.42, top: 52.78, width: 45.66 }}
      />
    </span>
  );
}

/** Each folder's ink, as the design colors them: black, green and grey. */
const FILE_INKS = [
  "text-foreground",
  "text-success",
  "text-muted-foreground/70",
  "text-muted-foreground/70",
  "text-muted-foreground/70",
  "text-muted-foreground/70",
] as const;

function ComputerScene({ clock }: { clock: MotionValue<number> }) {
  const at = AT.computer;
  // The page comes up first, then the files, each rising as it fades in; the files go first.
  const page = useTrack(
    clock,
    from(at, [
      [0, 0],
      [0.3, 1],
      [5.07, 1],
      [5.3, 0],
    ]),
  );
  const pageRise = useTrack(
    clock,
    from(at, [
      [0, 12],
      [0.3, 0],
    ]),
  );
  const files = useTrack(
    clock,
    from(at, [
      [0.07, 0],
      [0.42, 1],
      [5.03, 1],
      [5.27, 0],
    ]),
  );
  const filesRise = useTrack(
    clock,
    from(at, [
      [0.07, 12],
      [0.42, 0],
    ]),
  );
  // Reading the page from 0.95s, card by card; saving it to a file from 3.15s.
  const reading = useTrack(
    clock,
    from(at, [
      [0.95, 0],
      [1.2, 1],
      [3.1, 1],
      [3.3, 0],
    ]),
  );
  const saving = useTrack(
    clock,
    from(at, [
      [3.15, 0],
      [3.35, 1],
      [4.9, 1],
      [5.1, 0],
    ]),
  );
  const mark = useTrack(
    clock,
    from(at, [
      [1.15, 0],
      [1.35, 1],
      [2.85, 1],
      [3.05, 0],
    ]),
  );
  // The cards sit 105.5px apart; the mark moves from one to the next.
  const markX = useTrack(
    clock,
    from(at, [
      [1.85, 0],
      [2.15, 105.5],
      [2.6, 105.5],
      [2.9, 211],
    ]),
  );

  return (
    <div className="absolute inset-0">
      <motion.div
        className={WINDOW}
        style={{
          height: 222.6,
          left: 128,
          opacity: page,
          top: 211.5,
          width: 331,
          y: pageRise,
        }}
      >
        <span
          className="absolute inset-x-0 h-px bg-border"
          style={{ top: 34.8 }}
        />
        <WindowLights className="top-3.5 left-3.5" />
        <span
          className="absolute rounded-full bg-background"
          style={{ height: 18, left: 100.65, top: 8.71, width: 141.85 }}
        />
        <span
          className="absolute flex items-center gap-1.5"
          style={{ left: 124.33, top: 14.71 }}
        >
          <span className={cn("size-1.5 rounded-full", PLACEHOLDER)} />
          <span
            className={cn("h-1.5 rounded-full", PLACEHOLDER)}
            style={{ width: 82.5 }}
          />
        </span>
        <span
          className="absolute rounded-full bg-chart-1/60"
          style={{ height: 9.52, left: 13.55, top: 47.38, width: 35.45 }}
        />
        {[179.69, 223.61].map((left) => (
          <span
            className={cn("absolute rounded-full", PLACEHOLDER)}
            key={left}
            style={{ height: 6.78, left, top: 48.76, width: 36.78 }}
          />
        ))}
        <span
          className={cn("absolute rounded-full", PLACEHOLDER)}
          style={{ height: 13.3, left: 277.5, top: 45.49, width: 39.94 }}
        />
        <p
          className="text-sm absolute -translate-y-1/2 font-semibold whitespace-nowrap text-foreground"
          style={{ left: 13.55, top: 87.7 }}
        >
          Scale Your Marketing
        </p>
        <span
          className={cn("absolute rounded-full", PLACEHOLDER)}
          style={{ height: 7.36, left: 13.55, top: 102.59, width: 122.78 }}
        />
        {[13.55, 119.04, 224.53].map((left) => (
          <PageCard key={left} left={left} />
        ))}
        <motion.span
          className="absolute rounded-md border border-chart-1/40 bg-chart-1/10"
          style={{
            height: 81.3,
            left: 13.55,
            opacity: mark,
            top: 127.75,
            width: 92.9,
            x: markX,
          }}
        />
      </motion.div>
      <motion.div
        className={WINDOW}
        style={{
          height: 222.6,
          left: 397,
          opacity: files,
          top: 254.5,
          width: 331,
          y: filesRise,
        }}
      >
        <span
          className={cn("absolute inset-x-0 h-px", PLACEHOLDER)}
          style={{ top: 34.77 }}
        />
        <WindowLights className="top-3.5 left-3.5" />
        <span
          className={cn("absolute -translate-x-1/2 rounded-full", PLACEHOLDER)}
          style={{ height: 7.13, left: "50%", top: 14.58, width: 97 }}
        />
        <span
          className="absolute flex flex-col gap-3"
          style={{ left: 16.84, top: 51.94 }}
        >
          {[45.66, 37.1, 45.66, 37.1].map((width, row) => (
            <span
              className="flex items-center gap-1.25"
              // biome-ignore lint/suspicious/noArrayIndexKey: a drawing's rows, fixed in order.
              key={row}
            >
              <span className={cn("size-2 rounded-full", PLACEHOLDER)} />
              <span
                className={cn("h-2 rounded-full", PLACEHOLDER)}
                style={{ width }}
              />
            </span>
          ))}
        </span>
        <span
          className={cn("absolute w-px", PLACEHOLDER)}
          style={{ height: 186.67, left: 97.15, top: 35.93 }}
        />
        {FILE_INKS.map((ink, index) => (
          <File
            ink={ink}
            // biome-ignore lint/suspicious/noArrayIndexKey: a drawing's files, fixed in order.
            key={index}
            left={111.27 + (index % 3) * 68.5}
            top={56 + Math.floor(index / 3) * 74.2}
          />
        ))}
      </motion.div>
      <div
        className="absolute grid -translate-x-1/2 place-items-center"
        style={{ left: 428, top: 522 }}
      >
        <motion.span
          className="col-start-1 row-start-1"
          style={{ opacity: reading }}
        >
          <Chip orb="orange" tone="progress">
            Reading the page
          </Chip>
        </motion.span>
        <motion.span
          className="col-start-1 row-start-1"
          style={{ opacity: saving }}
        >
          <Chip orb="orange" tone="success">
            Saving it to a file
          </Chip>
        </motion.span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Scene 3, "Pick a Bot for the job": the Bots, each set working in turn.
 * ---------------------------------------------------------------------------------------------- */

const BOTS: Array<{
  name: string;
  job: string;
  orb: OrbName;
  top: number;
  /** When it arrives, starts working and goes, in seconds into the scene. */
  arrive: number;
  on: number;
  out: number;
}> = [
  {
    name: "Finance Operations",
    job: "Check expense claim",
    orb: "sky",
    top: 269,
    arrive: 0.155,
    on: 1.6,
    out: 5.83,
  },
  {
    name: "Feedback Digest",
    job: "Group what customers said into themes",
    orb: "orange",
    top: 420,
    arrive: 0.355,
    on: 2.8,
    out: 5.9,
  },
  {
    name: "Meeting Follow-ups",
    job: "Read one set of meeting notes",
    orb: "mint",
    top: 507,
    arrive: 0.495,
    on: 3.9,
    out: 5.95,
  },
];

/** How far a Bot's card and the pointer give under a click, as the video presses them. */
const CARD_PRESS = 0.985;
const POINTER_PRESS = 0.84;

/** A click that lands as `second` comes: in over two frames, held one, out over two. */
const pressAt = (second: number, depth: number): Array<[number, number]> => [
  [second - 0.1, 1],
  [second - 0.033, depth],
  [second, depth],
  [second + 0.067, 1],
];

function BotRow({
  bot,
  clock,
}: {
  bot: (typeof BOTS)[number];
  clock: MotionValue<number>;
}) {
  const at = AT.team;
  const shown = useTrack(
    clock,
    from(at, [
      [bot.arrive, 0],
      [bot.arrive + 0.35, 1],
      [bot.out, 1],
      [bot.out + 0.22, 0],
    ]),
  );
  const rise = useTrack(
    clock,
    from(at, [
      [bot.arrive, 10],
      [bot.arrive + 0.35, 0],
    ]),
  );
  const working = useTrack(
    clock,
    from(at, [
      [bot.on, 0],
      [bot.on + 0.2, 1],
    ]),
  );
  const grow = useTrack(
    clock,
    from(at, [
      [bot.on, 0.9],
      [bot.on + 0.2, 1],
    ]),
  );
  // The pointer's click presses the card in, just before it starts.
  const pressed = useTrack(clock, from(at, pressAt(bot.on, CARD_PRESS)));
  return (
    <motion.div
      className={cn("absolute flex items-center gap-3 p-5", REEL_CARD)}
      style={{
        height: 85,
        left: 128,
        opacity: shown,
        scale: pressed,
        top: bot.top,
        width: 600,
        y: rise,
      }}
    >
      <ReelOrb name={bot.orb} size={44} />
      <span className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="text-base font-semibold text-foreground">
          {bot.name}
        </span>
        <span className="text-sm truncate text-muted-foreground">
          {bot.job}
        </span>
      </span>
      <motion.span style={{ opacity: working, scale: grow }}>
        <Chip tone="success">Working</Chip>
      </motion.span>
    </motion.div>
  );
}

function TeamScene({ clock }: { clock: MotionValue<number> }) {
  const at = AT.team;
  // Each part goes in turn, top to bottom, as the first scene comes back.
  const button = useTrack(
    clock,
    from(at, [
      [0.05, 0],
      [0.35, 1],
      [5.7, 1],
      [5.93, 0],
    ]),
  );
  const ownLabel = useTrack(
    clock,
    from(at, [
      [0.15, 0],
      [0.5, 1],
      [5.83, 1],
      [6.05, 0],
    ]),
  );
  const botsLabel = useTrack(
    clock,
    from(at, [
      [0.35, 0],
      [0.7, 1],
      [5.9, 1],
      [6.12, 0],
    ]),
  );
  // The pointer goes down the list, resting on each Bot as it starts.
  const pointerShown = useTrack(
    clock,
    from(at, [
      [0.95, 0],
      [1.1, 1],
      [4.5, 1],
      [4.9, 0],
    ]),
  );
  const pointerX = useTrack(
    clock,
    from(at, [
      [1.1, 590],
      [1.6, 576],
      [4.2, 576],
      [4.9, 590],
    ]),
  );
  const pointerY = useTrack(
    clock,
    from(at, [
      [1.1, 310.5],
      [1.6, 316.5],
      [2.05, 316.5],
      [2.55, 466.5],
      [3.15, 466.5],
      [3.55, 552.5],
      [4.9, 560.5],
    ]),
  );

  // It clicks each Bot as it starts.
  const pointerPress = useTrack(
    clock,
    from(
      at,
      BOTS.flatMap((bot) => pressAt(bot.on, POINTER_PRESS)),
    ),
  );

  return (
    <div className="absolute inset-0">
      <motion.span
        className="text-sm absolute flex h-10 items-center gap-2 rounded-full bg-primary px-5 font-semibold text-primary-foreground"
        style={{ opacity: button, right: 128, top: 163 }}
      >
        <IconPlus className="size-5" />
        New Bot
      </motion.span>
      <motion.p
        className="text-base absolute font-semibold text-foreground"
        style={{ left: 128, opacity: ownLabel, top: 239 }}
      >
        Your own Bot
      </motion.p>
      <motion.p
        className="text-base absolute font-semibold text-foreground"
        style={{ left: 128, opacity: botsLabel, top: 390 }}
      >
        Bots
      </motion.p>
      {BOTS.map((bot) => (
        <BotRow bot={bot} clock={clock} key={bot.name} />
      ))}
      <Pointer
        opacity={pointerShown}
        scale={pointerPress}
        x={pointerX}
        y={pointerY}
      />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The reel.
 * ---------------------------------------------------------------------------------------------- */

/**
 * The welcome step's picture: what OpenBot does, drawn in code to the designers' video.
 *
 * `computer` false leaves the Bot computer scene out, for an OpenBot that has none yet, so the
 * picture never promises one: the clock jumps over it and it has no dot.
 */
export function IntroReel({ computer = true }: { computer?: boolean }) {
  // Keyed, so leaving the scene out starts a reel of its own rather than reshaping this one's clock.
  return <WelcomeReel computer={computer} key={String(computer)} />;
}

function WelcomeReel({ computer }: { computer: boolean }) {
  const clock = useReelClock({
    loop: LOOP,
    skip: computer ? undefined : [AT.computer, AT.team],
    still: STILL_AT,
  });
  return (
    <Reel
      clock={clock}
      intro
      kind="intro"
      scenes={SCENES}
      skip={computer ? [] : ["computer"]}
    >
      <AskScene clock={clock} />
      {computer ? <ComputerScene clock={clock} /> : null}
      <TeamScene clock={clock} />
    </Reel>
  );
}
