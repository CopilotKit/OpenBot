/**
 * The live eval's conversations: each a list of turns, what the person says and what the answer must
 * show. Against the sample RevOps data app (its demo questions and their exact rows), or, when that app
 * is not running, against the fixture (fixture-app.ts).
 */
import { FIXTURE_TODAY, KNOWN } from "./fixture-app";
import type { Expectation } from "./score";

export type Turn = { user: string; expect: Expectation };
export type Case = {
  name: string;
  turns: Turn[];
  /** The data app is listed with its tools, but nothing answers at its address. */
  unreachable?: boolean;
};

/** The sample RevOps data app (Slice A): "today" there is 2026-12-01, so last quarter is 2026-Q3. */
export const SAMPLE_REVOPS = {
  url: "http://127.0.0.1:3410/mcp",
  key: "revops",
  name: "Sample RevOps data",
  today: new Date("2026-12-01T17:00:00Z"),
};

/** [2025, 2026, change] for each pipeline source, Jul–Nov. */
const SOURCES_JUL_NOV: [number, number, number][] = [
  [35701500, 23353500, -0.3459],
  [16923500, 17563500, 0.0378],
  [31105000, 32736500, 0.0525],
  [37080000, 39489000, 0.065],
  [29625000, 39769000, 0.3424],
];
/** The same for Q3 alone. */
const SOURCES_Q3: [number, number, number][] = [
  [21158500, 13022000, -0.3845],
  [10007000, 10379000, 0.0372],
  [18162000, 19203000, 0.0573],
  [22224000, 24212500, 0.0895],
  [16595000, 23504000, 0.4163],
];
/** Outbound SDR pipeline, Jul–Nov, by region: [2025, 2026, change]. */
const OUTBOUND_BY_REGION: [number, number, number][] = [
  [10111000, 5054500, -0.5001],
  [6310500, 3545000, -0.4382],
  [15873000, 11640000, -0.2667],
  [3407000, 3114000, -0.086],
];
/** The same for Q3 alone (read from the app with run_sql; not in its demo script). */
const OUTBOUND_BY_REGION_Q3: [number, number, number][] = [
  [6020000, 2631000, -0.563],
  [3575500, 1948500, -0.455],
  [9262500, 6415500, -0.3074],
  [2300500, 2027000, -0.1189],
];
/** Won bookings by close quarter, 2025-Q1 to 2026-Q3 (read from the app with run_sql). */
const QUARTERLY_BOOKINGS = [
  18553500, 23596500, 20934500, 28740500, 17485500, 24945500, 23052500,
];

/**
 * The tables above as expected figures: each row passes when its 2025 figure, its 2026 figure or its
 * change is drawn.
 */
const rows = (table: [number, number, number][]): number[][] => table;

export const SAMPLE_REVOPS_CASES: Case[] = [
  {
    name: "headline",
    turns: [
      {
        user: "What were our bookings last quarter?",
        expect: {
          kind: "headline",
          figures: [[23052500]],
          kpi: { value: 23052500, previous: [20934500, 24945500, 24040000] },
          canvas: false,
        },
      },
    ],
  },
  {
    name: "comparison, follow-up, breakdown",
    turns: [
      {
        user: "Which pipeline sources are growing and which are shrinking? Compare July to November this year with the same months last year.",
        expect: {
          kind: "comparison",
          figures: rows(SOURCES_JUL_NOV),
          canvas: true,
        },
      },
      {
        user: "Just Q3 instead.",
        expect: { kind: "follow-up", figures: rows(SOURCES_Q3), canvas: true },
      },
      {
        user: "Break the Outbound SDR drop down by region.",
        expect: {
          kind: "breakdown",
          figures: rows(OUTBOUND_BY_REGION),
          // The turn before narrowed the conversation to Q3, so the Q3 drop is as fair a reading.
          orFigures: rows(OUTBOUND_BY_REGION_Q3),
          orReading: "the Q3 drop, as the turn before narrowed it",
          canvas: true,
        },
      },
    ],
  },
  {
    name: "trend",
    turns: [
      {
        user: "How have our bookings moved quarter by quarter over the last two years?",
        expect: {
          kind: "trend",
          figures: QUARTERLY_BOOKINGS.map((n) => [n]),
          canvas: true,
        },
      },
    ],
  },
  {
    name: "empty result",
    turns: [
      {
        user: "What were our bookings in Q1 2023?",
        expect: { kind: "empty" },
      },
    ],
  },
  {
    name: "unreachable app",
    unreachable: true,
    turns: [
      {
        user: "What were our bookings last quarter?",
        expect: { kind: "unreachable" },
      },
    ],
  },
];

/** The fixture data app (fixture-app.ts), used when the sample RevOps app is not running. */
export const FIXTURE = {
  key: "sales",
  name: "Sales data",
  today: FIXTURE_TODAY,
};

export const FIXTURE_CASES: Case[] = [
  {
    name: "headline",
    turns: [
      {
        user: "What were our bookings last quarter?",
        expect: {
          kind: "headline",
          figures: [[KNOWN.q3Total]],
          kpi: { value: KNOWN.q3Total, previous: [KNOWN.q2Total] },
        },
      },
    ],
  },
  {
    name: "comparison, follow-up",
    turns: [
      {
        user: "Which region had the most bookings last quarter?",
        expect: {
          kind: "comparison",
          figures: KNOWN.q3ByRegion.map((r) => [r.bookings]),
          canvas: true,
        },
      },
      {
        user: "Show that by month instead.",
        expect: {
          kind: "follow-up",
          figures: KNOWN.q3ByMonth.map((r) => [r.bookings]),
          canvas: true,
        },
      },
    ],
  },
  {
    name: "empty result",
    turns: [
      { user: "What were our bookings in Q1 2023?", expect: { kind: "empty" } },
    ],
  },
  {
    name: "unreachable app",
    unreachable: true,
    turns: [
      {
        user: "What were our bookings last quarter?",
        expect: { kind: "unreachable" },
      },
    ],
  },
];
