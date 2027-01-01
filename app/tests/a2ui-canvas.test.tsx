import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { CANVAS_DESCRIPTION } from "@/components/channels/canvas";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's rich answer opens in the canvas beside the conversation, in a real browser.
 *
 * The Bot is a stock AG-UI agent that knows nothing about OpenBot (a2ui-canvas.fixture.tsx): it is
 * offered the canvas by the run's generative UI envelope alone, and answers with the AG-UI events the
 * CopilotKit runtime streams for a `render_ui` call, or with the activity alone, as an agent that
 * writes its own surfaces does. The page is the real conversation view, the real detail panel and
 * the canvas, in CopilotKit's stylesheet and the app's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/a2ui-canvas.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the canvas is saved light and dark, wide and phone-width.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const CATALOG = "openbot/ui@1";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "a2ui-canvas.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The catalog's Map loads it on demand; OpenBot omits Map and does not ship it.
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;
let copilotkitCss: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  copilotkitCss = readFileSync(
    packageStylesheet("@copilotkit/react-core/v2/styles.css"),
    "utf8",
  );
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page: CopilotKit's stylesheet, then the app's. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.evaluate(
    ([kit, app]) => {
      for (const id of ["kit-css", "app-css"])
        document.getElementById(id)?.remove();
      for (const [id, css] of [
        ["kit-css", kit],
        ["app-css", app],
      ] as const) {
        const tag = document.createElement("style");
        tag.id = id;
        tag.textContent = css;
        document.head.append(tag);
      }
    },
    [copilotkitCss, await stylesheet([...new Set(classes)])],
  );
  await page.evaluate(() => document.fonts.ready);
}

type Seed = unknown[];

/** The conversation, empty or reopened from `seed`, in a window of this size. */
async function open(
  engine: string,
  {
    theme = "light",
    size = { width: 1280, height: 860 },
    seed,
    query = "",
  }: {
    theme?: "light" | "dark";
    size?: { width: number; height: number };
    seed?: Seed;
    /** More of the fixture's page address: `lag=<ms>` or `carried` (see a2ui-canvas.fixture.tsx). */
    query?: string;
  } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  // A stated moment, so nothing on the page depends on when the test runs; its timers still run.
  await page.clock.setFixedTime(new Date("2026-12-10T12:00:00Z"));
  if (seed)
    await page.addInitScript((messages) => {
      (window as unknown as { __seed: unknown }).__seed = messages;
    }, seed);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // Nothing on the side reaches a server here.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}${query ? `&${query}` : ""}`);
  await page.locator('[data-slot="conversation-header"]').waitFor();
  await style(page);
  return page;
}

// ---- The AG-UI events a turn is made of --------------------------------------------------------

type Event = Record<string, unknown>;

/** The model's `render_ui` call, as the runtime streams it. */
function renderUiCall(
  callId: string,
  messageId: string,
  target: string,
  operations: unknown[],
): Event[] {
  return [
    {
      type: "TOOL_CALL_START",
      toolCallId: callId,
      toolCallName: "render_ui",
      parentMessageId: messageId,
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: callId,
      delta: JSON.stringify({ target, operations }),
    },
    { type: "TOOL_CALL_END", toolCallId: callId },
  ];
}

const surfaceMessage = (surfaceId: string) => `genui:${surfaceId}`;

/** A new surface, as the runtime's ACTIVITY_SNAPSHOT for its createSurface. */
function created(
  surfaceId: string,
  target: string,
  create: Record<string, unknown> = {},
): Event {
  return {
    type: "ACTIVITY_SNAPSHOT",
    messageId: surfaceMessage(surfaceId),
    activityType: "generative-ui-surface",
    replace: true,
    content: {
      surfaceId,
      target,
      catalogId: CATALOG,
      operations: [
        {
          version: "1.0",
          createSurface: { surfaceId, catalogId: CATALOG, ...create },
        },
      ],
      status: "streaming",
      rejected: [],
    },
  };
}

/** One more operation on a surface, as the runtime's ACTIVITY_DELTA. */
function appended(surfaceId: string, operation: unknown): Event {
  return {
    type: "ACTIVITY_DELTA",
    messageId: surfaceMessage(surfaceId),
    activityType: "generative-ui-surface",
    patch: [{ op: "add", path: "/operations/-", value: operation }],
  };
}

/** A later call starting on an existing surface: streaming again, its old rejections cleared. */
function reopened(surfaceId: string): Event {
  return {
    type: "ACTIVITY_DELTA",
    messageId: surfaceMessage(surfaceId),
    activityType: "generative-ui-surface",
    patch: [
      { op: "replace", path: "/status", value: "streaming" },
      { op: "replace", path: "/rejected", value: [] },
    ],
  };
}

function ready(surfaceId: string): Event {
  return {
    type: "ACTIVITY_DELTA",
    messageId: surfaceMessage(surfaceId),
    activityType: "generative-ui-surface",
    patch: [{ op: "replace", path: "/status", value: "ready" }],
  };
}

function components(surfaceId: string, parts: unknown[]) {
  return { version: "1.0", updateComponents: { surfaceId, components: parts } };
}

function rendered(callId: string, applied: number, rejected: unknown[] = []) {
  return {
    type: "TOOL_CALL_RESULT",
    messageId: `result-${callId}`,
    toolCallId: callId,
    content: JSON.stringify({
      status: "rendered",
      applied,
      calls: 0,
      rejected,
    }),
  };
}

function said(messageId: string, words: string): Event[] {
  return [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: words },
    { type: "TEXT_MESSAGE_END", messageId },
  ];
}

const GATE = { gate: true };

// ---- The answer: bookings by region, then by month --------------------------------------------

const SURFACE = "bookings-by-region";

const heading = (text: string) => ({
  id: "heading",
  component: "Title",
  text,
  size: "xl",
});
const ROOT = {
  id: "root",
  component: "Column",
  children: ["heading", "caption", "chart", "table"],
};
const CAPTION = {
  id: "caption",
  component: "Text",
  text: "Source: sample sales data · 1 Jul to 30 Sep 2026 · USD · All regions",
  color: "secondary",
  size: "sm",
};
const REGIONS = [
  { region: "EMEA", q3: 4_100_000, q2: 3_300_000 },
  { region: "North America", q3: 3_600_000, q2: 3_900_000 },
  { region: "APAC", q3: 2_500_000, q2: 2_100_000 },
];
const chart = (data: unknown[], xKey: string, series: string[]) => ({
  id: "chart",
  component: "Chart",
  chartType: "bar",
  data,
  xKey,
  series,
  format: "currency",
});
const table = (rows: string[][]) => ({
  id: "table",
  component: "Table",
  columns: [{ label: "Group" }, { label: "Bookings (USD)", align: "end" }],
  rows,
});
const MONTHS = [
  { month: "Jul", bookings: 3_200_000 },
  { month: "Aug", bookings: 3_400_000 },
  { month: "Sep", bookings: 3_600_000 },
];

/** The first answer: drawn in the canvas, held half drawn at the gate. */
function firstAnswer(): (Event | typeof GATE)[] {
  const ops = [
    components(SURFACE, [
      ROOT,
      heading("Bookings by region, Q3 2026"),
      CAPTION,
    ]),
    components(SURFACE, [
      chart(REGIONS, "region", ["q3", "q2"]),
      table([
        ["EMEA", "$4,100,000"],
        ["North America", "$3,600,000"],
        ["APAC", "$2,500,000"],
      ]),
    ]),
  ];
  return [
    ...renderUiCall("call-1", "answer-1", "canvas", [
      { version: "1.0", createSurface: { surfaceId: SURFACE } },
      ...ops,
    ]),
    created(SURFACE, "canvas"),
    appended(SURFACE, ops[0]),
    GATE,
    appended(SURFACE, ops[1]),
    ready(SURFACE),
    rendered("call-1", 3),
    ...said(
      "reply-1",
      "Bookings were $10.2M in Q3, up 9.8% on Q2. EMEA led the rise.",
    ),
  ];
}

/** The follow-up: the same surface, by month, updated in place. */
function byMonth(): Event[] {
  const ops = [
    components(SURFACE, [
      heading("Bookings by month, Q3 2026"),
      chart(MONTHS, "month", ["bookings"]),
      table([
        ["Jul", "$3,200,000"],
        ["Aug", "$3,400,000"],
        ["Sep", "$3,600,000"],
      ]),
    ]),
  ];
  return [
    ...renderUiCall("call-2", "answer-2", "canvas", ops),
    reopened(SURFACE),
    appended(SURFACE, ops[0]),
    ready(SURFACE),
    rendered("call-2", 1),
    ...said(
      "reply-2",
      "By month, bookings rose steadily to $3.6M in September.",
    ),
  ];
}

/**
 * A stock agent's whole answer: no render_ui call at all, only the activity with target "canvas",
 * its surface whole in its createSurface, the first event after the run starts.
 */
function stockAnswer(): Event[] {
  return [
    created(SURFACE, "canvas", {
      components: [
        ROOT,
        heading("Bookings by region, Q3 2026"),
        CAPTION,
        chart(REGIONS, "region", ["q3", "q2"]),
        table([["EMEA", "$4,100,000"]]),
      ],
    }),
    ready(SURFACE),
    ...said("reply-1", "EMEA led the rise."),
  ];
}

/** The same drawn answer in one piece: its root and heading, then the table under them. */
const DRAWN = [
  components(SURFACE, [ROOT, heading("Bookings by region, Q3 2026"), CAPTION]),
  components(SURFACE, [table([["EMEA", "$4,100,000"]])]),
];
const REPLY = said("reply-1", "EMEA led the rise.");

/** A surface whole and finished in its first event: a stored turn read back, or a stock agent's. */
function whole(): Event {
  const event = created(SURFACE, "canvas", {
    components: [
      ROOT,
      heading("Bookings by region, Q3 2026"),
      CAPTION,
      table([["EMEA", "$4,100,000"]]),
    ],
  });
  return {
    ...event,
    content: { ...(event.content as object), status: "ready" },
  };
}

/**
 * ONE DRAWN ANSWER, IN EVERY ORDER AND PACE ITS PARTS CAN REACH THE PAGE IN. A real stream hands the
 * page what one read of the network holds, so the surface's parts, its end and the run's end can all
 * arrive together; a turn read back from the server brings the surface whole and finished.
 */
const ARRIVALS: Record<string, () => (Event | { together: Event[] })[]> = {
  "part by part": () => [
    ...renderUiCall("call-1", "answer-1", "canvas", []),
    created(SURFACE, "canvas"),
    appended(SURFACE, DRAWN[0]),
    appended(SURFACE, DRAWN[1]),
    ready(SURFACE),
    rendered("call-1", 3),
    ...REPLY,
  ],
  "all in one read": () => [
    ...renderUiCall("call-1", "answer-1", "canvas", []),
    {
      together: [
        created(SURFACE, "canvas"),
        appended(SURFACE, DRAWN[0]),
        appended(SURFACE, DRAWN[1]),
        ready(SURFACE),
        rendered("call-1", 3),
        ...REPLY,
      ],
    },
  ],
  "whole and finished at once": () => [whole(), ...REPLY],
  "the reply first, the drawing late, with the run's end": () => [
    ...REPLY,
    { together: [whole()] },
  ],
  "finished before its root": () => [
    created(SURFACE, "canvas"),
    ready(SURFACE),
    { together: [appended(SURFACE, DRAWN[0]), appended(SURFACE, DRAWN[1])] },
    ...REPLY,
  ],
};
/** Each way is played this many times: the fault was a race, seen in some runs and not others. */
const ROUNDS = 3;

/**
 * A page of the conversation older than what the screen holds, put in front of it as the screen does
 * when the person scrolls back: a question and its answer drawn in the canvas a year earlier.
 */
async function olderPage(page: Page) {
  const surfaceId = "bookings-a-year-ago";
  const drawing = created(surfaceId, "canvas", {
    components: [
      ROOT,
      heading("Bookings by region, Q3 2025"),
      CAPTION,
      table([["EMEA", "$2,900,000"]]),
    ],
  });
  const older = [
    { id: "asked-older", role: "user", content: "And a year ago?" },
    {
      id: surfaceMessage(surfaceId),
      role: "activity",
      activityType: "generative-ui-surface",
      content: { ...(drawing.content as object), status: "ready" },
    },
    { id: "reply-older", role: "assistant", content: "EMEA led then too." },
  ];
  await page.evaluate(
    (messages) =>
      (window as unknown as { __older: (m: unknown[]) => void }).__older(
        messages,
      ),
    older,
  );
}

// ---- Reading the page -------------------------------------------------------------------------

async function play(page: Page, turn: unknown[], ask: string) {
  await page.evaluate((events) => {
    (window as unknown as { __turns: unknown[][] }).__turns.push(events);
  }, turn);
  // Not awaited: a gated turn is still running when this returns.
  void page.evaluate(
    (text) =>
      (window as unknown as { __ask: (t: string) => Promise<void> }).__ask(
        text,
      ),
    ask,
  );
}

const go = (page: Page) =>
  page.evaluate(() => (window as unknown as { __go: () => void }).__go());

const canvas = (page: Page) => page.locator('[data-slot="canvas"]');
const cards = (page: Page) => page.locator('[data-slot="canvas-card"]');
/** The canvas's button in the conversation header, as a person finds it: by its name. */
const canvasButton = (page: Page) =>
  page
    .locator('[data-slot="conversation-header"]')
    .getByRole("button", { name: /^(Open|Close) canvas$/ });

const WIDE = { width: 1440, height: 900 };

/** The line between the conversation and the canvas, as a window splitter is found. */
const resizeLine = (page: Page) =>
  page.getByRole("separator", { name: "Resize the panel" });

/** The conversation's width, the canvas's, and the drawn chart's in it, as laid out. */
function sides(page: Page) {
  return page.evaluate(() => {
    const width = (selector: string) =>
      Math.round(
        document.querySelector(selector)?.getBoundingClientRect().width ?? 0,
      );
    return {
      conversation: width('[data-slot="conversation-header"]'),
      canvas: width('[data-slot="detail-pane"]'),
      chart: width('[data-slot="canvas"] .recharts-surface'),
    };
  });
}

async function middleOf(line: Locator) {
  const box = await steadyBox(line);
  if (!box) throw new Error("no line to drag");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drags the line by `by` pixels (to the left is negative, and widens the canvas) and lets go. */
async function dragBy(page: Page, line: Locator, by: number) {
  const from = await middleOf(line);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by, from.y, { steps: 8 });
  await page.mouse.up();
  await settle(page);
}

async function idle(page: Page) {
  await page.waitForFunction(
    () => !(window as unknown as { __running: () => boolean }).__running(),
  );
}

async function settle(page: Page) {
  await style(page);
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .map((animation) =>
          animation.effect?.getComputedTiming().endTime === Infinity
            ? animation.cancel()
            : animation.finish(),
        ),
    ),
  );
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settle(page);
  await page.screenshot({ path: join(shots, `canvas-${name}.png`) });
}

/** The transcript's rows that draw nothing, and the gaps between the rows that draw something. */
function rows(page: Page) {
  return page.$$eval("[data-message-id]", (all) => {
    const drawn = all
      .filter((row) => !row.parentElement?.closest("[data-message-id]"))
      .map((row) => ({
        id: row.getAttribute("data-message-id"),
        box: row.getBoundingClientRect(),
      }));
    const shown = drawn.filter((row) => row.box.height >= 1);
    return {
      empty: drawn.filter((row) => row.box.height < 1).map((row) => row.id),
      gaps: shown
        .slice(1)
        .map((row, index) => Math.round(row.box.top - shown[index].box.bottom)),
    };
  });
}

describe.skipIf(!asked)("the canvas beside the conversation", () => {
  for (const engine of engines) {
    test(`opens, fills in as it streams, updates in place on a follow-up, and replays on reload, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        await play(
          page,
          firstAnswer(),
          "What were bookings by region last quarter?",
        );

        // Half drawn: the canvas opened by itself, beside the conversation, with what has arrived.
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        await expectSettled(() => canvas(page).getAttribute("data-state")).toBe(
          "streaming",
        );
        await expectSettled(() =>
          canvas(page).locator(".recharts-surface").count(),
        ).toBe(0);
        await expectSettled(() => cards(page).getAttribute("data-state")).toBe(
          "streaming",
        );
        await settle(page);
        // Beside, not over: the conversation is still in view.
        const pane = await steadyBox(page.locator('[data-slot="detail-pane"]'));
        expect(pane?.width).toBe(560);

        await go(page);
        await idle(page);
        await page.getByText("EMEA led the rise.").waitFor();
        await canvas(page).locator(".recharts-surface").first().waitFor();
        await expectSettled(() => canvas(page).getAttribute("data-state")).toBe(
          "ready",
        );
        await expectSettled(() =>
          canvas(page).getByText("North America").count(),
        ).toBeGreaterThan(0);
        // The transcript keeps one card for it, named by its heading, that opens it.
        await expectSettled(() => cards(page).count()).toBe(1);
        await expectSettled(() => cards(page).getAttribute("data-state")).toBe(
          "ready",
        );
        await expectSettled(() => cards(page).innerText()).toContain(
          "Bookings by region, Q3 2026",
        );
        await shoot(page, `${engine}-answer`);

        // Closed, then a follow-up: the same surface is updated, and the canvas comes back.
        await page.getByRole("button", { name: "Close details" }).click();
        await canvas(page).waitFor({ state: "detached" });
        await play(page, byMonth(), "Show me that by month instead");
        await idle(page);
        await page.getByText("rose steadily").waitFor();
        await canvas(page).getByText("Bookings by month, Q3 2026").waitFor();
        await expectSettled(() =>
          canvas(page).getByText("Bookings by region, Q3 2026").count(),
        ).toBe(0);
        await expectSettled(() =>
          canvas(page).getByText("Sep").count(),
        ).toBeGreaterThan(0);
        await expectSettled(() => cards(page).count()).toBe(1);
        await expectSettled(() => cards(page).innerText()).toContain(
          "Bookings by month, Q3 2026",
        );
        // The follow-up run told the agent the surface exists, on the canvas, with nothing rejected.
        const inputs = await page.evaluate(
          () => (window as unknown as { __inputs: unknown[] }).__inputs,
        );
        const told = JSON.stringify(inputs[1]);
        expect(told).toContain(`"${SURFACE}":{"target":"canvas"}`);
        // And, with the canvas closed, it was still offered the canvas, in OpenBot's words.
        expect(told).toContain('"id":"canvas"');
        expect(told).toContain(JSON.stringify(CANVAS_DESCRIPTION).slice(1, 80));

        // Reloaded: the conversation's stored messages draw the same card, and Open the same canvas.
        const stored = await page.evaluate(() =>
          (window as unknown as { __messages: () => unknown[] }).__messages(),
        );
        const again = await open(engine, { seed: stored });
        try {
          await cards(again).waitFor();
          await expectSettled(() => cards(again).count()).toBe(1);
          // Not opened by itself: nothing is being drawn.
          await expectSettled(() => canvas(again).count()).toBe(0);
          await cards(again).getByRole("button", { name: /^Open/ }).click();
          await canvas(again).getByText("Bookings by month, Q3 2026").waitFor();
          await canvas(again).locator(".recharts-surface").first().waitFor();
        } finally {
          await again.close();
        }
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a surface created with nothing in it opens nothing until its root arrives, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        // The runtime accepts a createSurface with no components: nothing to show yet.
        await play(
          page,
          [
            ...renderUiCall("call-1", "answer-1", "canvas", []),
            created(SURFACE, "canvas"),
            GATE,
            appended(
              SURFACE,
              components(SURFACE, [
                ROOT,
                heading("Bookings by region, Q3 2026"),
                CAPTION,
                table([["EMEA", "$4,100,000"]]),
              ]),
            ),
            ready(SURFACE),
            rendered("call-1", 2),
            ...said("reply-1", "EMEA led the rise."),
          ],
          "What were bookings by region last quarter?",
        );
        // Held at the gate with the empty surface in: no canvas, and no card in the conversation.
        await page.waitForFunction(() =>
          (window as unknown as { __messages: () => { id: string }[] })
            .__messages()
            .some((message) => message.id === "genui:bookings-by-region"),
        );
        await settle(page);
        await expectSettled(() => canvas(page).count()).toBe(0);
        await expectSettled(() => cards(page).count()).toBe(0);
        expect(await rows(page).then((found) => found.empty)).toEqual([]);

        // Its root arrives: the canvas opens and the card is there, as for any answer.
        await go(page);
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        await idle(page);
        await expectSettled(() => cards(page).count()).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a stock agent that writes its own surface gets the canvas too, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        await play(
          page,
          stockAnswer(),
          "What were bookings by region last quarter?",
        );
        await idle(page);
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        await canvas(page).locator(".recharts-surface").first().waitFor();
        await expectSettled(() => cards(page).count()).toBe(1);
        // The run offered it the canvas, in the open protocol, in OpenBot's words.
        const input = await page.evaluate(
          () => (window as unknown as { __inputs: unknown[] }).__inputs[0],
        );
        const targets = JSON.stringify(input);
        expect(targets).toContain('"id":"canvas"');
        expect(targets).toContain(
          JSON.stringify(CANVAS_DESCRIPTION).slice(1, 80),
        );
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * A stock agent draws 15ms into its run. A screen busy enough to render that late used to count
     * the run live only after the surface had come and been noted as seen, so the canvas never opened
     * (WebKit in CI, about one run in several). Here the screen renders "working" well after the whole
     * run is over, every time.
     */
    test(`a surface drawn before the screen counts the run live still opens the canvas, in ${engine}`, async () => {
      const page = await open(engine, { query: "lag=1500" });
      try {
        await play(
          page,
          stockAnswer(),
          "What were bookings by region last quarter?",
        );
        await idle(page);
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        await canvas(page).locator(".recharts-surface").first().waitFor();
        await expectSettled(() => cards(page).count()).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * Arriving while a run this screen didn't send is drawing (a turn sent on an earlier visit, a
     * routine's, another person's): the join replays it as history, then finds the Bot still drawing.
     * The canvas stays shut as it draws on, the whole screen on a phone being the same fault as build
     * 282's; the card and its Open are there.
     */
    test(`arriving while a run not sent from here is drawing leaves the canvas shut, its card's Open there, in ${engine}`, async () => {
      const page = await open(engine, { query: "carried" });
      try {
        await play(
          page,
          [
            created(SURFACE, "canvas", {
              components: [
                ROOT,
                heading("Bookings by region, Q3 2026"),
                CAPTION,
              ],
            }),
            GATE,
            appended(
              SURFACE,
              components(SURFACE, [table([["EMEA", "$4,100,000"]])]),
            ),
            ready(SURFACE),
            ...said("reply-1", "EMEA led the rise."),
          ],
          "What were bookings by region last quarter?",
        );
        await page.waitForFunction(() =>
          (window as unknown as { __messages: () => { id: string }[] })
            .__messages()
            .some((message) => message.id === "genui:bookings-by-region"),
        );
        await settle(page);
        // Still history to the screen: a replayed drawing opens nothing.
        await expectSettled(() => canvas(page).count()).toBe(0);

        // The join finds the Bot answering, and the surface goes on drawing: still shut.
        await page.evaluate(() =>
          (window as unknown as { __carry: () => void }).__carry(),
        );
        await go(page);
        await idle(page);
        await page.getByText("EMEA led the rise.").waitFor();
        await expectSettled(() => canvas(page).count()).toBe(0);
        await expectSettled(() => cards(page).count()).toBe(1);
        // Its card opens it.
        await cards(page)
          .getByRole("button", { name: /^Open / })
          .click();
        await canvas(page).getByText("$4,100,000").waitFor();
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * STAGING, BUILD 258: after a Bot drew, the canvas opened by itself in one run in three; its card's
     * Open still worked. A real stream hands the page several events in one read, and a stored turn
     * comes back whole and finished, so the moment "drawing, with something to show" that opening
     * waited for was often never seen. Opening follows what the turn drew, not the order or pace its
     * parts arrive in: each way below is played several times, and the canvas opens every time, once.
     */
    test(`the canvas opens for a new drawing whatever order and pace its parts arrive in, once, in ${engine}`, async () => {
      for (let round = 0; round < ROUNDS; round++) {
        for (const [way, turn] of Object.entries(ARRIVALS)) {
          const page = await open(engine);
          try {
            await play(
              page,
              turn(),
              "What were bookings by region last quarter?",
            );
            await idle(page);
            await page.getByText("EMEA led the rise.").waitFor();
            const shown = `${way}, round ${round + 1}`;
            await expectSettled(
              async () =>
                `${shown}: ${await canvas(page).getByText("$4,100,000").count()}`,
            ).toBe(`${shown}: 1`);
            // Once: closed, a turn that draws nothing leaves it closed.
            await page.getByRole("button", { name: "Close details" }).click();
            await canvas(page).waitFor({ state: "detached" });
            await play(page, said("reply-2", "Anything else?"), "Thanks");
            await idle(page);
            await page.getByText("Anything else?").waitFor();
            await expectSettled(
              async () => `${way}: ${await canvas(page).count()}`,
            ).toBe(`${way}: 0`);
          } finally {
            await page.close();
          }
        }
      }
    }, 240_000);

    /*
     * The canvas is the conversation's newest drawing. An older page, read as the person scrolls back
     * after the newest, reaches the page last: it must not take the canvas over, nor open it.
     */
    test(`an older page read after the newest leaves the canvas on the newest drawing, and never opens it, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        await play(page, [whole(), ...REPLY], "Bookings by region?");
        await idle(page);
        await canvas(page).getByText("$4,100,000").waitFor();
        await page.getByRole("button", { name: "Close details" }).click();
        await canvas(page).waitFor({ state: "detached" });
        const stored = await page.evaluate(() =>
          (window as unknown as { __messages: () => unknown[] }).__messages(),
        );

        // After a turn on this screen, then reloaded: the newest page first, the older one after it.
        for (const [when, screen] of [
          ["after a turn", page],
          ["reloaded", await open(engine, { seed: stored })],
        ] as const) {
          try {
            await cards(screen).first().waitFor();
            await olderPage(screen);
            await screen.getByText("EMEA led then too.").waitFor();
            await expectSettled(
              async () =>
                `${when}: ${await cards(screen).evaluateAll((all) => all.map((card) => card.getAttribute("data-state")).join())}`,
            ).toBe(`${when}: replaced,ready`);
            await expectSettled(
              async () => `${when}: ${await canvas(screen).count()}`,
            ).toBe(`${when}: 0`);
            await canvasButton(screen).click();
            await canvas(screen).getByText("$4,100,000").waitFor();
            await expectSettled(
              async () =>
                `${when}: ${await canvas(screen).getByText("$2,900,000").count()}`,
            ).toBe(`${when}: 0`);
          } finally {
            if (screen !== page) await screen.close();
          }
        }
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * STAGING, BUILD 282: opening a conversation whose history holds a drawing, on a first load in a
     * new browser or on coming back to it, opened its hours-old canvas (over the whole screen on a
     * phone). The screen counted a run going (a question the Bot asked still waiting), so the old
     * drawing read on opening passed for this turn's. The canvas opens only for what answers a
     * message sent from this screen: every visit here, in and out and in again, leaves it shut.
     */
    test(`opening a conversation whose history holds a drawing leaves the canvas shut, on a first load and every revisit, with or without a question waiting, on a laptop and a phone, in ${engine}`, async () => {
      const history = [
        { id: "asked-0", role: "user", content: "Bookings by region?" },
        {
          id: surfaceMessage(SURFACE),
          role: "activity",
          activityType: "generative-ui-surface",
          content: (whole() as { content: unknown }).content,
        },
        { id: "reply-1", role: "assistant", content: "EMEA led the rise." },
      ];
      for (const size of [
        { width: 1280, height: 860 },
        { width: 390, height: 844 },
      ])
        for (const query of ["", "pending"])
          for (const visit of [1, 2]) {
            const shown = `${size.width} wide, ${query || "nothing waiting"}, visit ${visit}`;
            const page = await open(engine, { seed: history, size, query });
            // Nothing thrown or logged as an error on the way, and the address never names the canvas.
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            page.on("console", (message) => {
              if (
                message.type() === "error" &&
                !/Failed to load resource/.test(message.text())
              )
                errors.push(message.text());
            });
            try {
              await cards(page).first().waitFor();
              await settle(page);
              await expectSettled(
                async () => `${shown}: ${await canvas(page).count()}`,
              ).toBe(`${shown}: 0`);
              expect(`${shown}: ${errors.join(" | ")}`).toBe(`${shown}: `);
              expect(new URL(page.url()).searchParams.get("panel")).toBeNull();
            } finally {
              await page.close();
            }
          }
    }, 120_000);

    test(`one part that doesn't fit leaves the rest drawn, says so, and a follow-up fixes it, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        // The whole answer in one createSurface; its chart's format is not one the catalog has.
        // The runtime checks props by name and accepts it; the browser checks their types.
        const broken = {
          ...chart(REGIONS, "region", ["q3", "q2"]),
          format: "dollars",
        };
        await play(
          page,
          [
            ...renderUiCall("call-1", "answer-1", "canvas", []),
            created(SURFACE, "canvas", {
              components: [
                ROOT,
                heading("Bookings by region, Q3 2026"),
                CAPTION,
                broken,
                table([["EMEA", "$4,100,000"]]),
              ],
            }),
            ready(SURFACE),
            rendered("call-1", 1),
            ...said("reply-1", "EMEA led the rise."),
          ],
          "What were bookings by region last quarter?",
        );
        await idle(page);
        // The rest of the answer is there, and the canvas says one part couldn't be shown.
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        await canvas(page).getByText("$4,100,000").waitFor();
        await canvas(page).locator('[data-slot="canvas-rejected"]').waitFor();
        await shoot(page, `${engine}-rejected-part`);

        // The next run tells the agent the surface exists, and which part was rejected.
        await play(
          page,
          [
            ...renderUiCall("call-2", "answer-2", "canvas", []),
            reopened(SURFACE),
            appended(
              SURFACE,
              components(SURFACE, [chart(REGIONS, "region", ["q3", "q2"])]),
            ),
            ready(SURFACE),
            rendered("call-2", 1),
            ...said("reply-2", "Fixed the chart."),
          ],
          "The chart is missing",
        );
        await idle(page);
        const inputs = await page.evaluate(
          () => (window as unknown as { __inputs: unknown[] }).__inputs,
        );
        const told = JSON.stringify(inputs[1]);
        expect(told).toContain(`"${SURFACE}":{"target":"canvas","rejected":`);
        expect(told).not.toContain('"status":"failed"');
        // And the fix lands: the chart is drawn and nothing is missing any more.
        await canvas(page).locator(".recharts-surface").first().waitFor();
        await expectSettled(() =>
          canvas(page).locator('[data-slot="canvas-rejected"]').count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`drawing leaves no empty row in the conversation, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        // In the chat this time: the call that drew is not a row of its own; the interface is.
        const ops = [
          { version: "1.0", createSurface: { surfaceId: "budget" } },
          components("budget", [
            { id: "root", component: "Column", children: ["line"] },
            {
              id: "line",
              component: "Text",
              text: "Transport $100, lodging $250.",
            },
          ]),
        ];
        await play(
          page,
          [
            ...renderUiCall("call-1", "answer-1", "chat", ops),
            created("budget", "chat"),
            appended("budget", ops[1]),
            ready("budget"),
            rendered("call-1", 2),
            ...said("reply-1", "Here is the trip budget."),
          ],
          "Build me a trip budget",
        );
        await idle(page);
        await page.getByText("Here is the trip budget.").waitFor();
        await shoot(page, `${engine}-chat-drawing`);
        await settle(page);
        const { empty, gaps } = await rows(page);
        expect(empty).toEqual([]);
        // Every row is one gap from the next, the column's own: the empty row made the question to
        // the interface two gaps (48px against 24px).
        expect(gaps.length).toBe(2);
        expect(new Set(gaps).size).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * Sam, 1.2.13: "as I continue to iterate, I have to scroll all the way back up to get to the
     * canvas". The card was the only way back to it. The header has a button for it now, there for as
     * long as the conversation has a canvas answer, wherever the transcript is scrolled.
     */
    test(`the header opens the canvas again from far down the conversation, and after a reload, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        // No canvas answer yet: nothing in the header for it.
        await expectSettled(() => canvasButton(page).count()).toBe(0);

        await play(
          page,
          stockAnswer(),
          "What were bookings by region last quarter?",
        );
        await idle(page);
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        // Open beside the conversation: the button says it closes it.
        await canvasButton(page).waitFor();
        await expectSettled(() =>
          canvasButton(page).getAttribute("aria-label"),
        ).toBe("Close canvas");
        await expectSettled(() =>
          canvasButton(page).getAttribute("aria-expanded"),
        ).toBe("true");
        await canvasButton(page).click();
        await canvas(page).waitFor({ state: "detached" });
        await expectSettled(() =>
          canvasButton(page).getAttribute("aria-label"),
        ).toBe("Open canvas");

        // The person goes on talking until the card has scrolled far out of view.
        const long = Array.from(
          { length: 12 },
          (_, index) =>
            `Point ${index + 1}: EMEA's rise came from renewals, and the new accounts closed late in the quarter.`,
        ).join("\n\n");
        for (const [index, ask] of [
          "Why did EMEA lead?",
          "And North America?",
          "What about APAC?",
        ].entries()) {
          await play(page, said(`reply-more-${index}`, long), ask);
          await idle(page);
        }
        await page.getByText(long.slice(0, 40)).last().waitFor();
        const offscreen = await cards(page).evaluate((card) => {
          let scroller = card.parentElement;
          while (
            scroller &&
            !(
              scroller.scrollHeight > scroller.clientHeight &&
              /auto|scroll/.test(getComputedStyle(scroller).overflowY)
            )
          )
            scroller = scroller.parentElement;
          if (!scroller) return false;
          scroller.scrollTop = scroller.scrollHeight;
          return (
            card.getBoundingClientRect().bottom <
            scroller.getBoundingClientRect().top
          );
        });
        expect(offscreen).toBe(true);

        // One press in the header, and the canvas is back with the answer.
        await canvasButton(page).click();
        await canvas(page).getByText("Bookings by region, Q3 2026").waitFor();
        await canvas(page).locator(".recharts-surface").first().waitFor();

        // Reloaded: the button is there from the stored history, the canvas waits to be opened.
        const stored = await page.evaluate(() =>
          (window as unknown as { __messages: () => unknown[] }).__messages(),
        );
        const again = await open(engine, { seed: stored });
        try {
          await canvasButton(again).waitFor();
          await expectSettled(() => canvas(again).count()).toBe(0);
          await canvasButton(again).click();
          await canvas(again)
            .getByText("Bookings by region, Q3 2026")
            .waitFor();
        } finally {
          await again.close();
        }
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * David, 9 Dec 2026: with the canvas open beside a conversation, a person drags the line between them to make it
     * wider or narrower, and everything reflows as they drag. The canvas here holds a Bot's drawn answer (a chart and
     * a table, A2UI), so the drag passes over it and the chart redraws at the new width.
     */
    test(`the line between the conversation and the canvas drags, both reflow, each keeps its floor, and the width is kept across a reload, in ${engine}`, async () => {
      const page = await open(engine, { size: WIDE });
      try {
        await play(page, stockAnswer(), "Bookings by region?");
        await idle(page);
        await canvas(page).locator(".recharts-surface").first().waitFor();
        await settle(page);
        const before = await sides(page);
        expect(before.canvas).toBe(560);

        const line = resizeLine(page);
        await expectSettled(() => line.getAttribute("aria-orientation")).toBe(
          "vertical",
        );
        const from = await middleOf(line);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        // Halfway, the button still down: both sides have moved already.
        await page.mouse.move(from.x - 150, from.y, { steps: 6 });
        const halfway = await sides(page);
        expect(halfway.canvas).toBe(before.canvas + 150);
        expect(halfway.conversation).toBe(before.conversation - 150);
        await page.mouse.move(from.x - 300, from.y, { steps: 6 });
        await page.mouse.up();
        await settle(page);
        const after = await sides(page);
        expect(after.canvas).toBe(before.canvas + 300);
        expect(after.conversation).toBe(before.conversation - 300);
        // The drawn answer reflowed with it: the chart is wider.
        expect(after.chart).toBeGreaterThan(before.chart + 200);

        // Each keeps its floor: the conversation 400px, the canvas 320px.
        await dragBy(page, line, -WIDE.width);
        expect((await sides(page)).conversation).toBe(400);
        await dragBy(page, line, WIDE.width);
        expect((await sides(page)).canvas).toBe(320);

        // A double-click puts it back at its own width.
        const at = await middleOf(line);
        await page.mouse.dblclick(at.x, at.y);
        await settle(page);
        expect((await sides(page)).canvas).toBe(560);

        // From the keyboard: the arrows move it.
        await line.focus();
        await page.keyboard.press("ArrowLeft");
        await settle(page);
        expect((await sides(page)).canvas).toBeGreaterThan(560);
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await settle(page);
        expect((await sides(page)).canvas).toBeLessThan(560);

        // Kept across a reload: the canvas opens again at the width it was left at.
        await dragBy(page, line, -200);
        const kept = (await sides(page)).canvas;
        const stored = await page.evaluate(() =>
          (window as unknown as { __messages: () => unknown[] }).__messages(),
        );
        await page.addInitScript((messages) => {
          (window as unknown as { __seed: unknown }).__seed = messages;
        }, stored);
        await page.reload();
        await page.locator('[data-slot="conversation-header"]').waitFor();
        await style(page);
        await canvasButton(page).click();
        await canvas(page).locator(".recharts-surface").first().waitFor();
        await settle(page);
        expect((await sides(page)).canvas).toBe(kept);
      } finally {
        await page.close();
      }
    }, 120_000);
  }

  test.skipIf(!shots)(
    "screenshots: the canvas beside the conversation before and after its line is dragged, 1440 and 1024 wide, light and dark",
    async () => {
      for (const engine of engines)
        for (const theme of ["light", "dark"] as const)
          for (const size of [WIDE, { width: 1024, height: 768 }]) {
            const page = await open(engine, { theme, size });
            try {
              await play(page, stockAnswer(), "Bookings by region?");
              await idle(page);
              await canvas(page).locator(".recharts-surface").first().waitFor();
              await shoot(
                page,
                `resize-${engine}-${theme}-${size.width}-before`,
              );
              const line = resizeLine(page);
              // Hovered: the line lights up, as VS Code's does.
              const at = await middleOf(line);
              await page.mouse.move(at.x, at.y);
              // Lit once the hover's delay has passed: its mark is drawn in a colour.
              await page.waitForFunction(() => {
                const line = document.querySelector("[data-separator]");
                return (
                  line !== null &&
                  getComputedStyle(line, "::after").backgroundColor !==
                    "rgba(0, 0, 0, 0)"
                );
              });
              await settle(page);
              await page.screenshot({
                path: join(
                  shots ?? "",
                  `canvas-resize-${engine}-${theme}-${size.width}-hover.png`,
                ),
              });
              await dragBy(page, line, size.width === 1024 ? -100 : -300);
              await page.mouse.move(10, 500);
              await shoot(
                page,
                `resize-${engine}-${theme}-${size.width}-after`,
              );
              await line.focus();
              await page.keyboard.press("ArrowLeft");
              await shoot(
                page,
                `resize-${engine}-${theme}-${size.width}-focus`,
              );
            } finally {
              await page.close();
            }
          }
    },
    240_000,
  );

  test.skipIf(!shots)(
    "screenshots: the header with and without a canvas answer, light and dark",
    async () => {
      for (const engine of engines)
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, { theme });
          try {
            const header = page.locator('[data-slot="conversation-header"]');
            await settle(page);
            await header.screenshot({
              path: join(shots ?? "", `header-${engine}-${theme}-none.png`),
            });
            await play(page, stockAnswer(), "Bookings by region?");
            await idle(page);
            await canvasButton(page).waitFor();
            await page.getByRole("button", { name: "Close details" }).click();
            await canvas(page).waitFor({ state: "detached" });
            // Not hovered: the button sits where the panel's close was.
            await page.mouse.move(10, 500);
            await settle(page);
            await header.screenshot({
              path: join(shots ?? "", `header-${engine}-${theme}-canvas.png`),
            });
            await canvasButton(page).click();
            await canvas(page).locator(".recharts-surface").first().waitFor();
            await shoot(page, `header-${engine}-${theme}-open`);
          } finally {
            await page.close();
          }
        }
    },
    240_000,
  );

  test.skipIf(!shots)(
    "screenshots: light and dark, wide and phone-width",
    async () => {
      for (const theme of ["light", "dark"] as const)
        for (const size of [
          { width: 1280, height: 860 },
          { width: 390, height: 844 },
        ]) {
          const page = await open(engines[0] ?? "chromium", { theme, size });
          try {
            await play(
              page,
              firstAnswer(),
              "What were bookings by region last quarter?",
            );
            // Half drawn, held at the gate.
            await canvas(page)
              .getByText("Bookings by region, Q3 2026")
              .waitFor();
            await shoot(page, `${theme}-${size.width}-streaming`);
            await go(page);
            await idle(page);
            await canvas(page).locator(".recharts-surface").first().waitFor();
            await shoot(page, `${theme}-${size.width}`);
            // The conversation behind it, with the canvas closed: the card that opens it.
            await page.getByRole("button", { name: "Close details" }).click();
            await canvas(page).waitFor({ state: "detached" });
            await shoot(page, `${theme}-${size.width}-closed`);
          } finally {
            await page.close();
          }
        }
    },
    240_000,
  );
});
