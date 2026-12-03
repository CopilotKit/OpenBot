/**
 * Writes the SAMPLE RevOps dataset for the Business Intelligence Bot demo: a fictional software
 * company, "Acme Identity", that sells identity-security products. Every company, account and
 * person in it is made up by this file.
 *
 * Run with `bun examples/business-intelligence/sample-data/generate.ts`. The output is the same,
 * byte for byte, on every run: one seeded generator draws every number, and nothing reads the clock.
 *
 * The data carries a story for the Bot to find when asked "What were bookings by region last
 * quarter, and what changed?" (today is 2026-12-02, so last quarter is Q3 2026):
 *  - total bookings up about 10% on Q2 2026;
 *  - EMEA up strongly, because of two large Privileged Access enterprise deals;
 *  - North America down a few percent, because two large enterprise deals slipped from September
 *    into December 2026 and are still open (`original_close_date` shows the slip);
 *  - APAC about flat, LATAM small but growing.
 * `generate()` checks the story holds and throws if it does not, so a change here can't quietly
 * break the demo.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SEED = "acme-identity-revops-v1";

export const REGIONS = ["North America", "EMEA", "APAC", "LATAM"] as const;
export const SEGMENTS = ["Enterprise", "Mid-Market", "SMB"] as const;
export const PRODUCTS = [
  "Privileged Access",
  "Endpoint Privilege",
  "Secure Remote Access",
  "Identity Threat Detection",
] as const;
export const DEAL_TYPES = ["New", "Expansion", "Renewal"] as const;

type Region = (typeof REGIONS)[number];
type Segment = (typeof SEGMENTS)[number];
type Status = "Open" | "Won" | "Lost";

/** The last day with closed deals in the data; "today" in the demo is the day after next. */
const DATA_END = "2026-11-30";
const DATA_START = "2025-01-01";

// --- Seeded randomness --------------------------------------------------------------------------

/** cyrb128: a 128-bit hash of the seed string, to start sfc32 from. */
function cyrb128(text: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** sfc32, a small fast generator with a 128-bit state. */
class Random {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: string) {
    [this.a, this.b, this.c, this.d] = cyrb128(seed);
    for (let i = 0; i < 20; i++) this.next();
  }

  /** A float in [0, 1). */
  next(): number {
    this.a |= 0;
    this.b |= 0;
    this.c |= 0;
    this.d |= 0;
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  /** An integer in [min, max], both included. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }

  weighted<T>(items: readonly T[], weights: readonly number[]): T {
    const total = weights.reduce((sum, w) => sum + w, 0);
    let roll = this.next() * total;
    for (let i = 0; i < items.length; i++) {
      roll -= weights[i];
      if (roll < 0) return items[i];
    }
    return items[items.length - 1];
  }

  /** A standard normal draw (Box-Muller). */
  normal(): number {
    const u = 1 - this.next();
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}

// --- Dates, as whole UTC days -------------------------------------------------------------------

const DAY_MS = 86_400_000;
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const iso = (d: number) => new Date(d * DAY_MS).toISOString().slice(0, 10);
const monthStart = (y: number, m: number) => Date.UTC(y, m - 1, 1) / DAY_MS;
const monthEnd = (y: number, m: number) => Date.UTC(y, m, 0) / DAY_MS;

export function quarterOf(isoDate: string): string {
  const month = Number(isoDate.slice(5, 7));
  return `${isoDate.slice(0, 4)}-Q${Math.ceil(month / 3)}`;
}

type Quarter = { key: string; year: number; months: number[] };

const QUARTERS: Quarter[] = [
  { key: "2025-Q1", year: 2025, months: [1, 2, 3] },
  { key: "2025-Q2", year: 2025, months: [4, 5, 6] },
  { key: "2025-Q3", year: 2025, months: [7, 8, 9] },
  { key: "2025-Q4", year: 2025, months: [10, 11, 12] },
  { key: "2026-Q1", year: 2026, months: [1, 2, 3] },
  { key: "2026-Q2", year: 2026, months: [4, 5, 6] },
  { key: "2026-Q3", year: 2026, months: [7, 8, 9] },
  // Closed deals run to the end of November: December has not happened yet.
  { key: "2026-Q4", year: 2026, months: [10, 11] },
];

// --- The plan the data is drawn to --------------------------------------------------------------

/**
 * Bookings (Won ACV, USD) per quarter and region, before the story deals. Each region-quarter's
 * won deals are drawn at random and scaled to land on these, so the trend is as planned and the
 * deals look like deals. 2026-Q4 holds October and November only.
 */
const PLANNED_BOOKINGS: Record<string, Record<Region, number>> = {
  "2025-Q1": {
    "North America": 3_300_000,
    EMEA: 1_980_000,
    APAC: 1_100_000,
    LATAM: 450_000,
  },
  "2025-Q2": {
    "North America": 3_620_000,
    EMEA: 2_120_000,
    APAC: 1_220_000,
    LATAM: 500_000,
  },
  "2025-Q3": {
    "North America": 3_900_000,
    EMEA: 2_300_000,
    APAC: 1_360_000,
    LATAM: 560_000,
  },
  "2025-Q4": {
    "North America": 4_950_000,
    EMEA: 2_950_000,
    APAC: 1_720_000,
    LATAM: 700_000,
  },
  "2026-Q1": {
    "North America": 3_920_000,
    EMEA: 2_380_000,
    APAC: 1_450_000,
    LATAM: 660_000,
  },
  "2026-Q2": {
    "North America": 4_250_000,
    EMEA: 2_620_000,
    APAC: 1_680_000,
    LATAM: 750_000,
  },
  // EMEA's underlying business is about flat; the two large deals below are what lifts it.
  "2026-Q3": {
    "North America": 4_040_000,
    EMEA: 2_660_000,
    APAC: 1_660_000,
    LATAM: 840_000,
  },
  "2026-Q4": {
    "North America": 2_700_000,
    EMEA: 1_700_000,
    APAC: 1_050_000,
    LATAM: 550_000,
  },
};

/** Fixed quarterly targets where the story needs them; the rest are drawn near the plan. */
const FIXED_TARGETS: Record<string, Record<Region, number>> = {
  "2026-Q3": {
    "North America": 4_400_000,
    EMEA: 2_850_000,
    APAC: 1_700_000,
    LATAM: 800_000,
  },
  "2026-Q4": {
    "North America": 5_600_000,
    EMEA: 3_600_000,
    APAC: 2_100_000,
    LATAM: 950_000,
  },
};

const SEGMENT_AMOUNT: Record<
  Segment,
  { median: number; sigma: number; min: number; max: number }
> = {
  Enterprise: { median: 210_000, sigma: 0.5, min: 70_000, max: 360_000 },
  "Mid-Market": { median: 58_000, sigma: 0.45, min: 15_000, max: 140_000 },
  SMB: { median: 16_000, sigma: 0.45, min: 4_000, max: 40_000 },
};

const SEGMENT_CYCLE: Record<Segment, [number, number]> = {
  Enterprise: [90, 180],
  "Mid-Market": [45, 120],
  SMB: [30, 75],
};

const REGION_COUNTRIES: Record<Region, string[]> = {
  "North America": [
    "United States",
    "United States",
    "United States",
    "Canada",
  ],
  EMEA: [
    "United Kingdom",
    "Germany",
    "France",
    "Netherlands",
    "Sweden",
    "Spain",
    "Italy",
    "United Arab Emirates",
    "South Africa",
  ],
  APAC: [
    "Australia",
    "Japan",
    "Singapore",
    "India",
    "South Korea",
    "New Zealand",
  ],
  LATAM: ["Brazil", "Mexico", "Chile", "Colombia", "Argentina"],
};

const INDUSTRY_SUFFIXES: Record<string, string[]> = {
  "Financial Services": [
    "Bank",
    "Capital",
    "Financial",
    "Credit Union",
    "Trust",
  ],
  Healthcare: ["Health", "Medical Group", "Clinics", "Care"],
  Insurance: ["Insurance", "Mutual", "Assurance"],
  Manufacturing: ["Industries", "Manufacturing", "Works", "Components"],
  Retail: ["Retail", "Stores", "Market", "Outfitters"],
  "Energy & Utilities": ["Energy", "Power", "Utilities"],
  Technology: ["Systems", "Software", "Networks", "Labs"],
  "Public Sector": ["Regional Authority", "Public Services"],
  Telecommunications: ["Telecom", "Communications", "Mobile"],
  Transportation: ["Logistics", "Freight", "Rail", "Airways"],
};
const INDUSTRIES = Object.keys(INDUSTRY_SUFFIXES);

const REP_FIRST = [
  "Avery",
  "Jordan",
  "Morgan",
  "Riley",
  "Casey",
  "Quinn",
  "Rowan",
  "Elena",
  "Marco",
  "Priya",
  "Tomas",
  "Ingrid",
  "Kenji",
  "Lucia",
  "Omar",
  "Hana",
  "Felix",
  "Nadia",
  "Diego",
  "Mei",
  "Arjun",
  "Sofia",
  "Lars",
  "Amara",
  "Mateo",
];
const REP_LAST = [
  "Hollis",
  "Brandt",
  "Okafor",
  "Lindqvist",
  "Moreau",
  "Tanaka",
  "Castell",
  "Ferraro",
  "Iyer",
  "Navarro",
  "Whitcombe",
  "Albrecht",
  "Sorensen",
  "Delacroix",
  "Watanabe",
  "Quintero",
  "Ashby",
  "Varga",
  "Kowal",
  "Oduya",
  "Fairley",
  "Renner",
  "Salgado",
  "Pellham",
  "Strand",
];
const REPS_PER_REGION: Record<Region, number> = {
  "North America": 8,
  EMEA: 6,
  APAC: 4,
  LATAM: 3,
};

const ACCOUNTS_PER_REGION: Record<Region, number> = {
  "North America": 300,
  EMEA: 210,
  APAC: 120,
  LATAM: 70,
};

// --- Rows ---------------------------------------------------------------------------------------

export type Account = {
  account_id: string;
  account_name: string;
  region: Region;
  country: string;
  segment: Segment;
  industry: string;
  employee_count: number;
};

export type Opportunity = {
  opportunity_id: string;
  account_id: string;
  account_name: string;
  region: Region;
  segment: Segment;
  product: string;
  deal_type: string;
  owner: string;
  created_date: string;
  close_date: string;
  original_close_date: string;
  stage: string;
  status: Status;
  amount_usd: number;
};

export type Target = {
  region: Region;
  quarter: string;
  bookings_target_usd: number;
};

/** The deals the story turns on, by account name. */
export const STORY = {
  emeaLargeWins: ["Halvoren Bank", "Vaskeline Energie"],
  naSlipped: ["Tarrowmere Health", "Brevandor Insurance Group"],
} as const;

function coinedWord(random: Random): string {
  const onsets = [
    "b",
    "br",
    "c",
    "d",
    "dr",
    "f",
    "g",
    "h",
    "k",
    "l",
    "m",
    "n",
    "p",
    "r",
    "s",
    "st",
    "t",
    "tr",
    "v",
    "w",
    "z",
    "th",
  ];
  const vowels = ["a", "e", "i", "o", "u", "ai", "ea", "io"];
  const codas = ["n", "r", "l", "s", "x", "nd", "rk", "lt", "m", "v", "rn"];
  const word =
    random.pick(onsets) +
    random.pick(vowels) +
    random.pick(onsets) +
    random.pick(vowels) +
    random.pick(codas);
  return word[0].toUpperCase() + word.slice(1);
}

export type Dataset = {
  accounts: Account[];
  opportunities: Opportunity[];
  targets: Target[];
};

export function generate(): Dataset {
  const random = new Random(SEED);

  // Sales reps, a fixed team per region.
  const reps: Record<Region, string[]> = {
    "North America": [],
    EMEA: [],
    APAC: [],
    LATAM: [],
  };
  const usedReps = new Set<string>();
  for (const region of REGIONS) {
    while (reps[region].length < REPS_PER_REGION[region]) {
      const name = `${random.pick(REP_FIRST)} ${random.pick(REP_LAST)}`;
      if (usedReps.has(name)) continue;
      usedReps.add(name);
      reps[region].push(name);
    }
  }

  // Accounts.
  const accounts: Account[] = [];
  const usedNames = new Set<string>([
    ...STORY.emeaLargeWins,
    ...STORY.naSlipped,
  ]);
  const employeesFor = (segment: Segment) =>
    segment === "Enterprise"
      ? random.int(5_000, 80_000)
      : segment === "Mid-Market"
        ? random.int(500, 4_999)
        : random.int(50, 499);
  const addAccount = (fields: Omit<Account, "account_id">) => {
    const account = {
      account_id: `ACC-${String(accounts.length + 1).padStart(4, "0")}`,
      ...fields,
    };
    accounts.push(account);
    return account;
  };
  for (const region of REGIONS) {
    for (let i = 0; i < ACCOUNTS_PER_REGION[region]; i++) {
      const industry = random.pick(INDUSTRIES);
      let name = "";
      do {
        name = `${coinedWord(random)} ${random.pick(INDUSTRY_SUFFIXES[industry])}`;
      } while (usedNames.has(name));
      usedNames.add(name);
      const segment = random.weighted(SEGMENTS, [0.2, 0.4, 0.4]);
      addAccount({
        account_name: name,
        region,
        country: random.pick(REGION_COUNTRIES[region]),
        segment,
        industry,
        employee_count: employeesFor(segment),
      });
    }
  }
  const storyAccount = (
    name: string,
    region: Region,
    country: string,
    industry: string,
    employees: number,
  ) =>
    addAccount({
      account_name: name,
      region,
      country,
      segment: "Enterprise",
      industry,
      employee_count: employees,
    });
  const halvoren = storyAccount(
    "Halvoren Bank",
    "EMEA",
    "United Kingdom",
    "Financial Services",
    41_000,
  );
  const vaskeline = storyAccount(
    "Vaskeline Energie",
    "EMEA",
    "Germany",
    "Energy & Utilities",
    27_500,
  );
  const tarrowmere = storyAccount(
    "Tarrowmere Health",
    "North America",
    "United States",
    "Healthcare",
    52_000,
  );
  const brevandor = storyAccount(
    "Brevandor Insurance Group",
    "North America",
    "United States",
    "Insurance",
    18_400,
  );

  const pool = (region: Region, segment: Segment) =>
    accounts.filter(
      (a) =>
        a.region === region &&
        a.segment === segment &&
        !usedStory(a.account_name),
    );
  const usedStory = (name: string) =>
    (STORY.emeaLargeWins as readonly string[]).includes(name) ||
    (STORY.naSlipped as readonly string[]).includes(name);
  const pools = new Map<string, Account[]>();
  for (const region of REGIONS)
    for (const segment of SEGMENTS)
      pools.set(`${region}|${segment}`, pool(region, segment));

  type Draft = Omit<Opportunity, "opportunity_id">;
  const drafts: Draft[] = [];

  const drawAmount = (segment: Segment) => {
    const p = SEGMENT_AMOUNT[segment];
    for (;;) {
      const raw = p.median * Math.exp(p.sigma * random.normal());
      if (raw >= p.min && raw <= p.max) return raw;
    }
  };
  const toHundreds = (amount: number) =>
    Math.max(1_000, Math.round(amount / 100) * 100);

  const drawCloseDay = (quarter: Quarter) => {
    const weights =
      quarter.months.length === 3 ? [0.27, 0.3, 0.43] : [0.45, 0.55];
    const index = random.weighted(
      quarter.months.map((_, i) => i),
      weights,
    );
    const month = quarter.months[index];
    const first = monthStart(quarter.year, month);
    const last = monthEnd(quarter.year, month);
    // Deals crowd into the last week of a quarter.
    if (index === 2 && random.next() < 0.4) return random.int(last - 6, last);
    return random.int(first, last);
  };

  const dealFields = (
    region: Region,
    segment: Segment,
    typeWeights: number[],
  ) => {
    const account = random.pick(pools.get(`${region}|${segment}`) as Account[]);
    return {
      account_id: account.account_id,
      account_name: account.account_name,
      region,
      segment,
      product: random.weighted(PRODUCTS, [0.4, 0.25, 0.2, 0.15]),
      deal_type: random.weighted(DEAL_TYPES, typeWeights),
      owner: random.pick(reps[region]),
    };
  };

  /** Created and close days for a closed deal, inside the data's dates and a 30-180 day cycle. */
  const closedDates = (quarter: Quarter, segment: Segment) => {
    const start = day(DATA_START);
    // The data starts on 1 January 2025, so the first deals close from mid-February.
    let close = drawCloseDay(quarter);
    while (close - start < 45) close = drawCloseDay(quarter);
    const [low, high] = SEGMENT_CYCLE[segment];
    let created = close - random.int(low, high);
    // A deal that would have started before the data does starts after, on a shorter cycle.
    if (created < start) created = start + random.int(0, close - start - 30);
    return { created, close };
  };

  // Closed deals, region-quarter by region-quarter.
  for (const quarter of QUARTERS) {
    for (const region of REGIONS) {
      // Wins are drawn until they reach the plan; the last one is sized to land on it.
      const planned = PLANNED_BOOKINGS[quarter.key][region];
      const won: { segment: Segment; raw: number }[] = [];
      let remaining = planned;
      while (remaining > 0) {
        const segment = random.weighted(SEGMENTS, [0.3, 0.4, 0.3]);
        const raw = drawAmount(segment);
        if (raw <= remaining) {
          won.push({ segment, raw });
          remaining -= raw;
        } else if (remaining >= SEGMENT_AMOUNT.SMB.min) {
          const fits =
            SEGMENTS.find(
              (s) =>
                remaining >= SEGMENT_AMOUNT[s].min &&
                remaining <= SEGMENT_AMOUNT[s].max,
            ) ?? "Enterprise";
          won.push({ segment: fits, raw: remaining });
          remaining = 0;
        } else {
          won[won.length - 1].raw += remaining;
          remaining = 0;
        }
      }
      for (const w of won) {
        const { created, close } = closedDates(quarter, w.segment);
        let original = close;
        if (random.next() < 0.15) {
          // A deal that slipped a little and still closed in the same quarter.
          const quarterStart = monthStart(quarter.year, quarter.months[0]);
          original = Math.max(
            quarterStart,
            created + 30,
            close - random.int(7, 35),
          );
        }
        drafts.push({
          ...dealFields(region, w.segment, [0.5, 0.32, 0.18]),
          created_date: iso(created),
          close_date: iso(close),
          original_close_date: iso(original),
          stage: "Closed Won",
          status: "Won",
          amount_usd: toHundreds(w.raw),
        });
      }

      const winRate = 0.24 + 0.1 * random.next();
      const lostCount = Math.round((won.length * (1 - winRate)) / winRate);
      for (let i = 0; i < lostCount; i++) {
        const segment = random.weighted(SEGMENTS, [0.22, 0.4, 0.38]);
        const { created, close } = closedDates(quarter, segment);
        drafts.push({
          ...dealFields(region, segment, [0.7, 0.25, 0.05]),
          created_date: iso(created),
          close_date: iso(close),
          original_close_date: iso(close),
          stage: "Closed Lost",
          status: "Lost",
          amount_usd: toHundreds(drawAmount(segment)),
        });
      }
    }
  }

  // The open pipeline: created since June, expected to close from December on.
  const openFrom = day("2026-12-03");
  for (let i = 0; i < 220; i++) {
    const region = random.weighted(REGIONS, [0.44, 0.29, 0.18, 0.09]);
    const segment = random.weighted(SEGMENTS, [0.25, 0.4, 0.35]);
    const created = random.int(day("2026-06-01"), day(DATA_END));
    const [low, high] = SEGMENT_CYCLE[segment];
    let close = created + random.int(low, high);
    if (close < openFrom) close = openFrom + random.int(0, 28);
    const daysLeft = close - day("2026-12-02");
    const stage =
      daysLeft > 90
        ? "Discovery"
        : daysLeft > 45
          ? "Qualification"
          : daysLeft > 20
            ? "Proposal"
            : "Negotiation";
    drafts.push({
      ...dealFields(region, segment, [0.55, 0.3, 0.15]),
      created_date: iso(created),
      close_date: iso(close),
      original_close_date: iso(close),
      stage,
      status: "Open",
      amount_usd: toHundreds(drawAmount(segment)),
    });
  }

  // The story deals.
  const storyDeal = (
    account: Account,
    owner: string,
    fields: Pick<
      Draft,
      | "created_date"
      | "close_date"
      | "original_close_date"
      | "stage"
      | "status"
      | "amount_usd"
    >,
  ): Draft => ({
    account_id: account.account_id,
    account_name: account.account_name,
    region: account.region,
    segment: account.segment,
    product: "Privileged Access",
    deal_type: "New",
    owner,
    ...fields,
  });
  drafts.push(
    storyDeal(halvoren, reps.EMEA[0], {
      created_date: "2026-03-09",
      close_date: "2026-08-27",
      original_close_date: "2026-08-27",
      stage: "Closed Won",
      status: "Won",
      amount_usd: 560_000,
    }),
    storyDeal(vaskeline, reps.EMEA[1], {
      created_date: "2026-04-02",
      close_date: "2026-09-29",
      original_close_date: "2026-09-29",
      stage: "Closed Won",
      status: "Won",
      amount_usd: 455_000,
    }),
    storyDeal(tarrowmere, reps["North America"][0], {
      created_date: "2026-04-14",
      close_date: "2026-12-18",
      original_close_date: "2026-09-25",
      stage: "Negotiation",
      status: "Open",
      amount_usd: 610_000,
    }),
    storyDeal(brevandor, reps["North America"][1], {
      created_date: "2026-05-06",
      close_date: "2026-12-11",
      original_close_date: "2026-09-30",
      stage: "Negotiation",
      status: "Open",
      amount_usd: 470_000,
    }),
  );

  // Ids in the order deals were created (a stable sort keeps ties in generation order).
  drafts.sort((a, b) => a.created_date.localeCompare(b.created_date));
  const opportunities: Opportunity[] = drafts.map((draft, i) => ({
    opportunity_id: `OPP-${String(i + 1).padStart(5, "0")}`,
    ...draft,
  }));

  const targets: Target[] = [];
  for (const quarter of QUARTERS) {
    for (const region of REGIONS) {
      const fixed = FIXED_TARGETS[quarter.key]?.[region];
      const target =
        fixed ??
        Math.round(
          (PLANNED_BOOKINGS[quarter.key][region] *
            (0.95 + 0.12 * random.next())) /
            50_000,
        ) * 50_000;
      targets.push({
        region,
        quarter: quarter.key,
        bookings_target_usd: target,
      });
    }
  }

  const dataset = { accounts, opportunities, targets };
  checkStory(dataset);
  return dataset;
}

// --- The story, checked ---------------------------------------------------------------------------

function bookings(
  opportunities: Opportunity[],
  quarter: string,
  region?: Region,
): number {
  return opportunities
    .filter(
      (o) =>
        o.status === "Won" &&
        quarterOf(o.close_date) === quarter &&
        (region === undefined || o.region === region),
    )
    .reduce((sum, o) => sum + o.amount_usd, 0);
}

function checkStory({ opportunities }: Dataset): void {
  const fail = (message: string) => {
    throw new Error(`The sample data no longer tells its story: ${message}`);
  };
  const change = (now: number, before: number) => (now - before) / before;
  const within = (label: string, value: number, low: number, high: number) => {
    if (value < low || value > high)
      fail(
        `${label} is ${(value * 100).toFixed(1)}%, outside ${low * 100}% to ${high * 100}%`,
      );
  };

  if (opportunities.length < 1_500 || opportunities.length > 3_000)
    fail(`${opportunities.length} opportunities`);
  for (const o of opportunities) {
    if (o.created_date < DATA_START || o.created_date > DATA_END)
      fail(`${o.opportunity_id} created ${o.created_date}`);
    if (o.status !== "Open" && o.close_date > DATA_END)
      fail(`${o.opportunity_id} closed ${o.close_date}`);
    if (o.status === "Open" && o.close_date <= "2026-12-02")
      fail(`${o.opportunity_id} is open with a past close date`);
  }

  within(
    "Total bookings, Q3 2026 on Q2 2026",
    change(
      bookings(opportunities, "2026-Q3"),
      bookings(opportunities, "2026-Q2"),
    ),
    0.08,
    0.12,
  );
  within(
    "Total bookings, Q3 2026 on Q3 2025",
    change(
      bookings(opportunities, "2026-Q3"),
      bookings(opportunities, "2025-Q3"),
    ),
    0.1,
    0.4,
  );
  const regional = (region: Region) =>
    change(
      bookings(opportunities, "2026-Q3", region),
      bookings(opportunities, "2026-Q2", region),
    );
  within("EMEA, Q3 on Q2", regional("EMEA"), 0.3, 0.6);
  within("North America, Q3 on Q2", regional("North America"), -0.08, -0.01);
  within("APAC, Q3 on Q2", regional("APAC"), -0.03, 0.03);
  within("LATAM, Q3 on Q2", regional("LATAM"), 0.05, 0.25);

  const closedQ3 = opportunities.filter(
    (o) => o.status !== "Open" && quarterOf(o.close_date) === "2026-Q3",
  );
  const winRate =
    closedQ3.filter((o) => o.status === "Won").length / closedQ3.length;
  within("Win rate, Q3 2026", winRate, 0.2, 0.35);

  const largestWonQ3 = closedQ3
    .filter((o) => o.status === "Won")
    .sort((a, b) => b.amount_usd - a.amount_usd)
    .slice(0, 2)
    .map((o) => o.account_name)
    .sort();
  if (largestWonQ3.join() !== [...STORY.emeaLargeWins].sort().join())
    fail(`the two largest Q3 2026 wins are ${largestWonQ3.join(", ")}`);

  const slippedFromQ3 = opportunities
    .filter(
      (o) =>
        o.status === "Open" && quarterOf(o.original_close_date) === "2026-Q3",
    )
    .map((o) => o.account_name)
    .sort();
  if (slippedFromQ3.join() !== [...STORY.naSlipped].sort().join())
    fail(
      `the open deals that slipped out of Q3 2026 are ${slippedFromQ3.join(", ")}`,
    );

  const largestOpen = opportunities
    .filter((o) => o.status === "Open")
    .sort((a, b) => b.amount_usd - a.amount_usd)
    .slice(0, 2)
    .map((o) => o.account_name)
    .sort();
  if (largestOpen.join() !== [...STORY.naSlipped].sort().join())
    fail(`the two largest open deals are ${largestOpen.join(", ")}`);
}

// --- CSV ----------------------------------------------------------------------------------------

function csvField(value: string | number): string {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv<T extends Record<string, string | number>>(
  columns: (keyof T)[],
  rows: T[],
): string {
  const lines = [columns.join(",")];
  for (const row of rows)
    lines.push(columns.map((c) => csvField(row[c])).join(","));
  return `${lines.join("\n")}\n`;
}

export const ACCOUNT_COLUMNS: (keyof Account)[] = [
  "account_id",
  "account_name",
  "region",
  "country",
  "segment",
  "industry",
  "employee_count",
];

export const OPPORTUNITY_COLUMNS: (keyof Opportunity)[] = [
  "opportunity_id",
  "account_id",
  "account_name",
  "region",
  "segment",
  "product",
  "deal_type",
  "owner",
  "created_date",
  "close_date",
  "original_close_date",
  "stage",
  "status",
  "amount_usd",
];

export const TARGET_COLUMNS: (keyof Target)[] = [
  "region",
  "quarter",
  "bookings_target_usd",
];

/** The three files, by name, as the generator writes them. */
export function csvFiles(): Record<string, string> {
  const { accounts, opportunities, targets } = generate();
  return {
    "accounts.csv": toCsv(ACCOUNT_COLUMNS, accounts),
    "opportunities.csv": toCsv(OPPORTUNITY_COLUMNS, opportunities),
    "quarterly_targets.csv": toCsv(TARGET_COLUMNS, targets),
  };
}

if (import.meta.main) {
  const directory = join(import.meta.dir, "data");
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(csvFiles())) {
    writeFileSync(join(directory, name), content);
    console.log(`wrote data/${name} (${content.split("\n").length - 2} rows)`);
  }
}
