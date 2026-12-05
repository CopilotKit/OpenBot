import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { launchBrowserEngines } from "./browser-engines";
import { conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot that waits on the person says so with its orb in the Bots panel: two short arcs of the
 * orb's own color at its upper right, like a phone ringing. It was an orange dot at the end of the
 * Bot's row. In the Conversations panel a conversation with something new in it says so the same
 * way, on its Bot's smaller orb, where it was a dot too. And one a routine spoke in last has a small
 * clock drawn inside its orb, and nothing outside it.
 *
 * Rendered in a real browser, because what matters is what a person sees: that the arcs are drawn
 * where they should be, clear of the orb and never over it, with the surface between them and
 * between arc and orb, nowhere else round the orb, and that they stand out from that surface on an
 * orb of every color, the pale ones included, in light and in dark. The strip, the panel and the shell are the app's own,
 * with the app's stylesheet (bots-panel-start-conversation.fixture.tsx); only OpenBot's API is the
 * routes below.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bots-panel-waiting-arcs.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both. With
 * OPENBOT_APP_SHOTS=<dir> it saves the panel, light and dark, with every Bot closed and with a
 * waiting one open, as bots-panel-arcs-<engine>-<theme>-<closed|open>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

/**
 * One Bot of each of the eight Bot colors (lib/orb-palette.ts), each seed picked for its color, and
 * one more that waits on nobody. Newest conversation first, so they list in this order.
 */
const BOTS = [
  ["research", "Research", "Research", "orange"],
  ["procurement", "Procurement", "Procure", "red"],
  ["expenses", "Expense Review", "Expense Review", "yellow"],
  ["writer", "Writer", "Writer", "pink"],
  ["board-prep", "Board Prep", "Board Prep", "lilac"],
  ["travel", "Travel", "Travel", "sky"],
  ["finance", "Finance Ops", "Finance Ops", "teal"],
  ["hiring", "Hiring", "Hiring", "mint"],
  ["docs", "Docs", "Docs", "sky"],
].map(([id, name, avatarSeed, palette], index) => ({
  id,
  name,
  avatarSeed,
  palette,
  title: "",
  roleDescription: "",
  lastConversationAt: new Date(
    Date.UTC(2026, 10, 20, 10 - index),
  ).toISOString(),
}));

/** Every Bot but Docs has a question waiting on the person. */
const WAITING = BOTS.filter((bot) => bot.id !== "docs").map((bot) => ({
  botId: bot.id,
  name: bot.name,
  questions: 1,
  approvals: 0,
  handoffs: 0,
  unread: 0,
  paused: false,
  notify: "all",
  items: 0,
  tasks: { needsInput: 0, ready: 0, failed: 0 },
}));

/** Research's conversation, with a reply the person has not read. */
const CONVERSATION = {
  id: "c-1",
  name: "",
  agentIds: ["research"],
  threadId: "t-c-1",
  active: true,
  lastMessageAt: "2026-11-20T10:00:00.000Z",
  summary: "Which vendors to shortlist",
  lastMessage: "Which vendors to shortlist",
  lastMessageAgentId: "research",
  createdAt: "2026-11-20T10:00:00.000Z",
  pinned: false,
  lastReadAt: "2026-11-20T09:00:00.000Z",
};

/** Docs' conversation, read to its last reply. */
const READ = {
  ...CONVERSATION,
  id: "c-2",
  agentIds: ["docs"],
  threadId: "t-c-2",
  lastMessageAt: "2026-11-20T08:00:00.000Z",
  summary: "Where the style guide lives",
  lastMessage: "Where the style guide lives",
  lastMessageAgentId: "docs",
  lastReadAt: "2026-11-20T08:00:00.000Z",
};

/** Travel's conversation, where its routine spoke last, and unread. */
const ROUTINE = {
  ...CONVERSATION,
  id: "c-3",
  agentIds: ["travel"],
  threadId: "t-c-3",
  lastMessageAt: "2026-11-20T09:30:00.000Z",
  summary: "Flights for next week",
  lastMessage: "Flights for next week",
  lastMessageAgentId: "travel",
  lastTurnInitiator: "routine",
  lastReadAt: "2026-11-20T09:00:00.000Z",
};

/** What the server answers: a person of a company's own OpenBot with the Bots above. */
function answer(path: string, search: URLSearchParams): unknown {
  switch (path) {
    case `${ORGANIZATION}/conversations`: {
      const botId = search.get("botId");
      return conversationPage(
        [CONVERSATION, ROUTINE, READ].filter(
          (each) => !botId || each.agentIds.includes(botId),
        ),
      );
    }
    case `${ORGANIZATION}/bots`:
      return {
        bots: BOTS.map(({ palette: _, ...bot }) => bot),
        nextCursor: null,
      };
    case `${ORGANIZATION}/people/me/bot-attention`:
      return { attention: WAITING, lastPingId: null, nextCursor: null };
    case `${ORGANIZATION}/people/me`:
      return {
        person: personBody({
          id: "dana",
          name: "Dana Whitfield",
          email: "dana@example.com",
          role: "user",
        }),
        openbotVersion: "v1.2.0",
      };
    case `${ORGANIZATION}/deployment`:
      return {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      };
    case "/api/v2/people/me/organizations":
      return {
        organizations: [
          {
            id: "default",
            slug: "default",
            name: "Acme Freight",
            role: "user",
            personal: false,
            active: true,
          },
        ],
        canCreate: true,
        nextCursor: null,
      };
    default:
      return undefined;
  }
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "bots-panel-start-conversation.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

let script: string;
let css: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // Every class the shell, the strip, the panels and the page here can draw, read from their source.
  const sources = [
    ...["ui", "layout", "app-sidebar", "bot-profile", "agents"].flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => `components/${dir}/${file}`),
    ),
    "components/browser/browser-nav-item.tsx",
    "../tests/bots-panel-start-conversation.fixture.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`]+/),
  );
  css = await stylesheet([...new Set(sources)].sort());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
});

/** The app opened on the Bots page, its panel beside it, every Bot listed and closed. */
async function open(
  browser: Browser,
  {
    theme = "light",
    reducedMotion = "no-preference",
  }: {
    theme?: "light" | "dark";
    reducedMotion?: "reduce" | "no-preference";
  } = {},
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 640 },
    deviceScaleFactor: 2,
    reducedMotion,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname;
    if (at === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
      });
    if (at === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/")) {
      const json = answer(at, url.searchParams);
      return json === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(
    `${ORIGIN}/?${new URLSearchParams({ path: "/bots", look: "orb" })}`,
  );
  await page.locator("[data-page]").waitFor();
  // Every Bot listed, and what waits on the person read: Research's arcs are on.
  await orb(page, "Research")
    .and(page.locator("[data-state=waiting]"))
    .waitFor();
  await page.mouse.move(900, 600);
  await still(page);
  return page;
}

/** The Bots panel, the one section panel on screen with the heading Bots. */
function panel(page: Page): Locator {
  return page.locator('[data-slot="section-panel"]', {
    has: page.getByRole("heading", { level: 2, name: "Bots" }),
  });
}

/** One Bot's row in the panel. */
function botRow(page: Page, name: string): Locator {
  return panel(page)
    .locator('[data-slot="bot-row"]')
    .filter({
      has: page.getByRole("button", { name: new RegExp(`^${name}`) }),
    });
}

/** A Bot's orb in its row. */
function orb(page: Page, name: string): Locator {
  return botRow(page, name).locator(".bot-orb");
}

type Rgb = [number, number, number];

/** CSS pixels of the surface round an orb that are screenshotted with it: past the far arc. */
const MARGIN = 7;

/**
 * Where on a 24px orb to look, as an angle clockwise from twelve o'clock and a distance from the
 * orb's middle, in CSS pixels. The orb's edge is 12 out; the near arc's line runs from 14.25 to
 * 15.25 and the far one's from 17.25 to 17.75, each over a sweep centred at about twenty to two
 * (50°). The orb's upper left and other sides are bare.
 */
const POINTS = {
  near: [50, 14.75],
  far: [50, 17.5],
  gap: [50, 13.1],
  between: [50, 16.25],
  upperLeft: [315, 14.75],
  left: [270, 14.75],
  below: [180, 14.75],
  lowerLeft: [225, 14.75],
  surface: [270, 18.5],
} as const;

/**
 * What is drawn on and around one Bot's orb, at `POINTS`, in the screenshot's own pixels, decoded
 * by the browser itself; and the color its arcs are drawn in (`--bot-orb-call`), as the browser
 * paints it.
 */
async function around(page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("no orb");
  const png = await page.screenshot({
    clip: {
      x: box.x - MARGIN,
      y: box.y - MARGIN,
      width: box.width + 2 * MARGIN,
      height: box.height + 2 * MARGIN,
    },
  });
  // The arcs' color with every variable in it filled in, then as a color the canvas takes.
  const call = await target.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = getComputedStyle(element)
      .getPropertyValue("--bot-orb-call")
      .trim();
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  return page.evaluate(
    async ({ base64, margin, size, call, points }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const scale = image.naturalWidth / (size + 2 * margin);
      const middle = margin + size / 2;
      // The pixel at an angle and a distance from the orb's middle, both scaled with the orb.
      const at = ([angle, distance]: readonly [number, number]) => {
        const radians = (angle * Math.PI) / 180;
        const reach = (distance * size) / 24;
        const data = context.getImageData(
          Math.floor((middle + reach * Math.sin(radians)) * scale),
          Math.floor((middle - reach * Math.cos(radians)) * scale),
          1,
          1,
        ).data;
        return [data[0], data[1], data[2]] as [number, number, number];
      };
      context.fillStyle = call;
      context.fillRect(0, 0, 1, 1);
      const painted = context.getImageData(0, 0, 1, 1).data;
      return {
        call: [painted[0], painted[1], painted[2]] as [number, number, number],
        ...(Object.fromEntries(
          Object.entries(points).map(([key, point]) => [key, at(point)]),
        ) as Record<keyof typeof points, [number, number, number]>),
      };
    },
    {
      base64: png.toString("base64"),
      margin: MARGIN,
      size: box.width,
      call,
      points: POINTS,
    },
  );
}

const distance = (a: Rgb, b: Rgb) =>
  Math.max(...a.map((value, index) => Math.abs(value - (b[index] ?? 0))));

/** WCAG's contrast ratio between two colors. */
function contrast(a: Rgb, b: Rgb): number {
  const luminance = ([r, g, b]: Rgb) => {
    const [lr, lg, lb] = [r, g, b].map((value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (lr ?? 0) + 0.7152 * (lg ?? 0) + 0.0722 * (lb ?? 0);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** Whether a pixel is the surface the row is drawn on, nothing over it. */
const bareAt = (seen: Rgb, surface: Rgb) => distance(seen, surface) <= 12;

/**
 * How a waiting Bot's orb reads: the near arc in its own color, standing out from the surface; the
 * far one drawn too, a shade fainter; the surface between them, between arc and orb, and all round
 * the rest of the orb.
 */
async function calling(
  page: Page,
  name: string,
  target: Locator = orb(page, name),
) {
  const seen = await around(page, target);
  if (process.env.ORB_ARCS_DEBUG)
    console.log(name, JSON.stringify(seen), contrast(seen.near, seen.surface));
  return {
    name,
    near: distance(seen.near, seen.call) <= 24,
    far:
      !bareAt(seen.far, seen.surface) &&
      contrast(seen.far, seen.surface) < contrast(seen.near, seen.surface),
    clear: bareAt(seen.gap, seen.surface) && bareAt(seen.between, seen.surface),
    upperRight:
      bareAt(seen.upperLeft, seen.surface) &&
      bareAt(seen.left, seen.surface) &&
      bareAt(seen.below, seen.surface) &&
      bareAt(seen.lowerLeft, seen.surface),
    standsOut: contrast(seen.near, seen.surface) >= STANDS_OUT,
  };
}

/**
 * The contrast the near arc keeps with the surface, on an orb of every color, in either theme. In
 * dark every color clears 7; in light the pale ones are lowest, yellow at 1.8 and orange at 2.1,
 * under the 3 that WCAG asks of a graphic. What waits on the person is said in words too, to a screen
 * reader, in the Bots panel.
 */
const STANDS_OUT = 1.75;

/** How a Bot's orb reads with nothing waiting: the surface all round it, no arcs. */
async function bare(
  page: Page,
  name: string,
  target: Locator = orb(page, name),
) {
  const seen = await around(page, target);
  return {
    name,
    arcs: bareAt(seen.near, seen.surface) && bareAt(seen.far, seen.surface),
  };
}

const THEMES = ["light", "dark"] as const;

describe.skipIf(!asked)(
  "a Bot waiting on the person, in the Bots panel",
  () => {
    test("its orb wears two arcs of its own color at its upper right, clear of the orb, that stand out on an orb of every color, in light and dark; a Bot with nothing waiting has none, and no row has a dot", async () => {
      for (const [engine, browser] of engines) {
        for (const theme of THEMES) {
          const page = await open(browser, { theme });
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              writeFileSync(
                join(shots, `bots-panel-arcs-${engine}-${theme}-closed.png`),
                await panel(page).screenshot(),
              );
            }
            const waiting = BOTS.filter((bot) => bot.id !== "docs");
            // Every one of the eight colors is here.
            expect(new Set(waiting.map((bot) => bot.palette)).size).toBe(8);
            for (const bot of waiting) {
              expect({
                engine,
                theme,
                ...(await calling(page, bot.name)),
              }).toEqual({
                engine,
                theme,
                name: bot.name,
                near: true,
                far: true,
                clear: true,
                upperRight: true,
                standsOut: true,
              });
            }
            expect({ engine, theme, ...(await bare(page, "Docs")) }).toEqual({
              engine,
              theme,
              name: "Docs",
              arcs: true,
            });
            // The orb is the sign now: no row has a dot of warning.
            const dots = await panel(page)
              .locator('[data-slot="bot-row"] .bg-warning')
              .count();
            expect({ engine, theme, dots }).toEqual({ engine, theme, dots: 0 });
            // Every caret in one column.
            const carets = await panel(page)
              .locator('[data-slot="bot-caret"]')
              .evaluateAll((all) =>
                all.map((each) => Math.round(each.getBoundingClientRect().x)),
              );
            expect({ engine, theme, columns: new Set(carets).size }).toEqual({
              engine,
              theme,
              columns: 1,
            });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);

    /*
     * Opening a Bot answers nothing that waits on the person, so its arcs stay while it is open. Its
     * conversations under it have no orb of their own, so the unread one says it with the same arcs,
     * coming out of the end of its title at the last letter's upper-right corner, in the dot's
     * color: at the end of the text, clear of its letters, inside the row and clear of the row above,
     * and standing out from the surface.
     */
    test("the arcs stay while the Bot is open and after it closes; its unread conversation under it has the arcs at its title's end", async () => {
      for (const [engine, browser] of engines) {
        for (const theme of THEMES) {
          const page = await open(browser, { theme });
          try {
            const research = botRow(page, "Research");
            await research.getByRole("button", { name: /^Research/ }).click();
            await panel(page).getByText("Which vendors to shortlist").waitFor();
            await page.mouse.move(900, 600);
            await still(page);
            if (shots)
              writeFileSync(
                join(shots, `bots-panel-arcs-${engine}-${theme}-open.png`),
                await panel(page).screenshot(),
              );
            expect({
              engine,
              theme,
              ...(await calling(page, "Research")),
            }).toEqual({
              engine,
              theme,
              name: "Research",
              near: true,
              far: true,
              clear: true,
              upperRight: true,
              standsOut: true,
            });
            const rows = panel(page).locator(
              '[data-slot="bot-conversation-row"]',
            );
            const row = rows.filter({ hasText: "Which vendors to shortlist" });
            // From a little before the end of the title's text to the row's end, and from a little
            // above the row to the title's foot, in CSS pixels. The title is only as wide as its text.
            const where = await row.evaluate((row) => {
              const title = row.querySelector(
                "[data-slot=unread-arcs]",
              )?.previousElementSibling;
              if (!title) return null;
              const t = title.getBoundingClientRect();
              const r = row.getBoundingClientRect();
              return {
                textEnd: t.right,
                rowRight: r.right,
                rowTop: r.top,
                bottom: t.bottom,
              };
            });
            if (!where) throw new Error("no row");
            const ABOVE = 4;
            const BEFORE = 16;
            const clip = {
              x: where.textEnd - BEFORE,
              y: where.rowTop - ABOVE,
              width: where.rowRight - (where.textEnd - BEFORE),
              height: where.bottom - (where.rowTop - ABOVE),
            };
            // The arcs' ink is what changes when they are hidden; the title's is what is left.
            const arcs = row.locator(".waiting-arcs-right");
            const drawn = await page.screenshot({ clip });
            await arcs.evaluate((each) => {
              (each as HTMLElement).style.visibility = "hidden";
            });
            const bare = await page.screenshot({ clip });
            await arcs.evaluate((each) => {
              (each as HTMLElement).style.visibility = "";
            });
            const ink = await page.evaluate(
              async ({ shots, theme, width }) => {
                const pixels = async (base64: string) => {
                  const image = new Image();
                  image.src = `data:image/png;base64,${base64}`;
                  await image.decode();
                  const canvas = document.createElement("canvas");
                  canvas.width = image.naturalWidth;
                  canvas.height = image.naturalHeight;
                  const context = canvas.getContext("2d");
                  if (!context) throw new Error("no 2d context");
                  context.drawImage(image, 0, 0);
                  return context.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                  );
                };
                const [drawn, bare] = await Promise.all(shots.map(pixels));
                if (!drawn || !bare) throw new Error("no shots");
                const scale = drawn.width / width;
                const level = (data: Uint8ClampedArray, at: number) =>
                  ((data[at] ?? 0) +
                    (data[at + 1] ?? 0) +
                    (data[at + 2] ?? 0)) /
                  3;
                const surface = level(bare.data, 0);
                const arcs: [number, number][] = [];
                const text: [number, number][] = [];
                let best = surface;
                for (let y = 0; y < drawn.height; y++)
                  for (let x = 0; x < drawn.width; x++) {
                    const at = (y * drawn.width + x) * 4;
                    const with_ = level(drawn.data, at);
                    const without = level(bare.data, at);
                    if (Math.abs(with_ - without) >= 40) {
                      arcs.push([x, y]);
                      best =
                        theme === "light"
                          ? Math.min(best, with_)
                          : Math.max(best, with_);
                    }
                    if (Math.abs(without - surface) >= 40) text.push([x, y]);
                  }
                let first = Infinity;
                let last = -Infinity;
                let top = Infinity;
                let nearest = Infinity;
                for (const [x, y] of arcs) {
                  first = Math.min(first, x / scale);
                  last = Math.max(last, (x + 1) / scale);
                  top = Math.min(top, y / scale);
                  for (const [u, v] of text)
                    nearest = Math.min(
                      nearest,
                      Math.hypot(x - u, y - v) / scale,
                    );
                }
                return { count: arcs.length, first, last, top, nearest, best };
              },
              {
                shots: [drawn, bare].map((shot) => shot.toString("base64")),
                theme,
                width: clip.width,
              },
            );
            expect({
              engine,
              theme,
              dots: await rows.locator('[data-slot="unread-dot"]').count(),
              arcs: await rows.locator('[data-slot="unread-arcs"]').count(),
              drawn: ink.count > 0,
              atTheEnd: ink.first >= BEFORE - 4,
              inItsRow: ink.top >= ABOVE && ink.last <= clip.width - 1,
              clearOfTitle: ink.nearest >= 1,
              inked: theme === "light" ? ink.best < 90 : ink.best > 165,
            }).toEqual({
              engine,
              theme,
              dots: 0,
              arcs: 1,
              drawn: true,
              atTheEnd: true,
              inItsRow: true,
              clearOfTitle: true,
              inked: true,
            });

            await research.getByRole("button", { name: /^Research/ }).click();
            await panel(page)
              .getByText("Which vendors to shortlist")
              .waitFor({ state: "detached" });
            await page.mouse.move(900, 600);
            await still(page);
            expect({
              engine,
              theme,
              ...(await calling(page, "Research")),
            }).toEqual({
              engine,
              theme,
              name: "Research",
              near: true,
              far: true,
              clear: true,
              upperRight: true,
              standsOut: true,
            });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);

    /*
     * In the Conversations panel a conversation with something new in it has the arcs on its Bot's
     * orb, at the panel's 20px, in place of the dot at its row's end; one read to its last reply has
     * none.
     */
    test("in the Conversations panel, an unread conversation's orb wears the arcs in place of the dot, in light and dark; a read one's has none", async () => {
      for (const [engine, browser] of engines) {
        for (const theme of THEMES) {
          const page = await open(browser, { theme });
          try {
            await page.getByRole("button", { name: /^Chats/ }).click();
            const conversations = page.locator('[data-slot="section-panel"]', {
              has: page.getByRole("heading", {
                level: 2,
                name: "Conversations",
              }),
            });
            const row = (title: string) =>
              conversations.locator("a", { hasText: title });
            await row("Which vendors to shortlist").waitFor();
            await row("Where the style guide lives").waitFor();
            await page.mouse.move(900, 600);
            await still(page);
            if (shots)
              writeFileSync(
                join(shots, `conversations-panel-arcs-${engine}-${theme}.png`),
                await conversations.screenshot(),
              );
            const unread = row("Which vendors to shortlist").locator(
              ".bot-orb",
            );
            expect(
              await unread.evaluate((element) => element.clientWidth),
            ).toBe(20);
            expect({
              engine,
              theme,
              ...(await calling(page, "Research", unread)),
            }).toEqual({
              engine,
              theme,
              name: "Research",
              near: true,
              far: true,
              clear: true,
              upperRight: true,
              standsOut: true,
            });
            expect({
              engine,
              theme,
              ...(await bare(
                page,
                "Docs",
                row("Where the style guide lives").locator(".bot-orb"),
              )),
            }).toEqual({ engine, theme, name: "Docs", arcs: true });
            const dots = await conversations
              .locator('[data-slot="unread-dot"]')
              .count();
            expect({ engine, theme, dots }).toEqual({ engine, theme, dots: 0 });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);

    /*
     * A conversation a routine spoke in last wears a small clock inside its Bot's orb. Drawn with
     * the clock and again without it, the orb differs inside and not a pixel outside: not past its
     * edge, and not in the waiting arcs beside it, since this one is unread too.
     */
    test("in the Conversations panel, a conversation a routine spoke in last has a clock inside its orb and nothing outside, in light and dark", async () => {
      for (const [engine, browser] of engines) {
        for (const theme of THEMES) {
          const page = await open(browser, { theme });
          try {
            await page.getByRole("button", { name: /^Chats/ }).click();
            const conversations = page.locator('[data-slot="section-panel"]', {
              has: page.getByRole("heading", {
                level: 2,
                name: "Conversations",
              }),
            });
            const row = (title: string) =>
              conversations.locator("a", { hasText: title });
            await row("Flights for next week").waitFor();
            await page.mouse.move(900, 600);
            await still(page);
            const routine = row("Flights for next week").locator(".bot-orb");
            expect({
              engine,
              theme,
              startedBy: await routine.getAttribute("data-started-by"),
              state: await routine.getAttribute("data-state"),
              others: await conversations
                .locator(".bot-orb[data-started-by]")
                .count(),
            }).toEqual({
              engine,
              theme,
              startedBy: "routine",
              state: "waiting",
              others: 1,
            });
            const box = await routine.boundingBox();
            if (!box) throw new Error("no orb");
            const clip = {
              x: box.x - MARGIN,
              y: box.y - MARGIN,
              width: box.width + 2 * MARGIN,
              height: box.height + 2 * MARGIN,
            };
            // Every entrance on the orb done first, the arcs' and the clock's, so the two pictures
            // differ by the clock alone.
            const settled = () =>
              routine.evaluate((element) =>
                Promise.all(
                  element
                    .getAnimations({ subtree: true })
                    .map((animation) => animation.finished),
                ).then(() => undefined),
              );
            await settled();
            const withClock = await page.screenshot({ clip });
            await routine.evaluate((element) => {
              delete (element as HTMLElement).dataset.startedBy;
            });
            await still(page);
            await settled();
            const without = await page.screenshot({ clip });
            const seen = await page.evaluate(
              async ({ a, b, margin, size }) => {
                const decode = async (base64: string) => {
                  const image = new Image();
                  image.src = `data:image/png;base64,${base64}`;
                  await image.decode();
                  const canvas = document.createElement("canvas");
                  canvas.width = image.naturalWidth;
                  canvas.height = image.naturalHeight;
                  const context = canvas.getContext("2d");
                  if (!context) throw new Error("no 2d context");
                  context.drawImage(image, 0, 0);
                  return context.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                  );
                };
                const [one, two] = [await decode(a), await decode(b)];
                const scale = one.width / (size + 2 * margin);
                const middle = (margin + size / 2) * scale;
                let inside = 0;
                let outside = 0;
                for (let y = 0; y < one.height; y++)
                  for (let x = 0; x < one.width; x++) {
                    const at = (y * one.width + x) * 4;
                    const differs = Math.max(
                      Math.abs((one.data[at] ?? 0) - (two.data[at] ?? 0)),
                      Math.abs(
                        (one.data[at + 1] ?? 0) - (two.data[at + 1] ?? 0),
                      ),
                      Math.abs(
                        (one.data[at + 2] ?? 0) - (two.data[at + 2] ?? 0),
                      ),
                    );
                    const reach =
                      Math.hypot(x + 0.5 - middle, y + 0.5 - middle) / scale;
                    if (reach < size / 2 - 1)
                      inside = Math.max(inside, differs);
                    else if (reach > size / 2 + 0.5)
                      outside = Math.max(outside, differs);
                  }
                return { inside, outside };
              },
              {
                a: withClock.toString("base64"),
                b: without.toString("base64"),
                margin: MARGIN,
                size: box.width,
              },
            );
            expect({
              engine,
              theme,
              drawnInside: seen.inside >= 48,
              outside: seen.outside,
            }).toEqual({ engine, theme, drawnInside: true, outside: 0 });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);

    /* The arcs come in once, as the state comes, and nothing about them repeats. */
    test("the arcs arrive once, fading in and settling out from the orb; under reduced motion they only fade; nothing about them loops", async () => {
      for (const [engine, browser] of engines) {
        for (const reducedMotion of ["no-preference", "reduce"] as const) {
          const page = await open(browser, { reducedMotion });
          try {
            const moves = await orb(page, "Research").evaluate((element) => ({
              transitions: getComputedStyle(element, "::before")
                .transitionProperty.split(",")
                .map((each) => each.trim()),
              looping: element
                .getAnimations({ subtree: true })
                .filter(
                  (animation) =>
                    animation.effect?.getComputedTiming().iterations ===
                    Infinity,
                ).length,
            }));
            expect({ engine, reducedMotion, ...moves }).toEqual({
              engine,
              reducedMotion,
              transitions:
                reducedMotion === "reduce"
                  ? ["opacity"]
                  : ["opacity", "transform"],
              looping: 0,
            });
            // At rest the layer the arcs are drawn on is the orb's own box: nothing of it reaches
            // past the orb, where a scroller would scroll to it.
            const rest = await orb(page, "Docs").evaluate((element) => {
              const layer = getComputedStyle(element, "::before");
              return [layer.top, layer.right, layer.bottom, layer.left];
            });
            expect({ engine, reducedMotion, rest }).toEqual({
              engine,
              reducedMotion,
              rest: ["0px", "0px", "0px", "0px"],
            });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);
  },
);
