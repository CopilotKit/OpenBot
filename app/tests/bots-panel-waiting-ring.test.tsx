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
 * A Bot that waits on the person says so with its orb in the Bots panel: a ring around it, in
 * `warning`, with a gap between ring and orb. It was an orange dot at the end of the Bot's row.
 *
 * Rendered in a real browser, because what matters is what a person sees: that the ring is drawn
 * round, not as the orb's square box, outside the orb and never over it, with the surface behind it
 * showing through the gap, and that it stands out from that surface on an orb of every color, the
 * warm ones included, in light and in dark. The strip, the panel and the shell are the app's own,
 * with the app's stylesheet (bots-panel-start-conversation.fixture.tsx); only OpenBot's API is the
 * routes below.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bots-panel-waiting-ring.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both. With
 * OPENBOT_APP_SHOTS=<dir> it saves the panel, light and dark, with every Bot closed and with a
 * waiting one open, as bots-panel-ring-<engine>-<theme>-<closed|open>.png.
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

/** What the server answers: a person of a company's own OpenBot with the Bots above. */
function answer(path: string, search: URLSearchParams): unknown {
  switch (path) {
    case `${ORGANIZATION}/conversations`:
      return conversationPage(
        search.get("botId") === "research" ? [CONVERSATION] : [],
      );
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
  await page.goto(`${ORIGIN}/?${new URLSearchParams({ path: "/bots" })}`);
  await page.locator("[data-page]").waitFor();
  // Every Bot listed, and what waits on the person read: Research's ring is on.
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

/** CSS pixels of the surface round an orb that are screenshotted with it. */
const MARGIN = 6;

/**
 * What is drawn on and around one Bot's orb, at points on the line through its middle and at the
 * corner of the square round it, in the screenshot's own pixels, decoded by the browser itself; and
 * `warning` as the browser paints it.
 */
async function around(page: Page, name: string) {
  const box = await orb(page, name).boundingBox();
  if (!box) throw new Error(`no orb for ${name}`);
  const png = await page.screenshot({
    clip: {
      x: box.x - MARGIN,
      y: box.y - MARGIN,
      width: box.width + 2 * MARGIN,
      height: box.height + 2 * MARGIN,
    },
  });
  const ring = await orb(page, name).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      width: Number.parseFloat(style.outlineWidth),
      gap: Number.parseFloat(style.outlineOffset),
    };
  });
  return page.evaluate(
    async ({ base64, margin, size, ring }) => {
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
      const at = (x: number, y: number): [number, number, number] => {
        const data = context.getImageData(
          Math.floor(x * scale),
          Math.floor(y * scale),
          1,
          1,
        ).data;
        return [data[0], data[1], data[2]];
      };
      const middle = margin + size / 2;
      // Where the sidebar's ring is, 1px with a 2px gap, whatever is drawn now: with none, the
      // outline is still there, transparent and against the orb.
      const width = ring.width || 1;
      const gap = ring.gap || 2;
      context.fillStyle = getComputedStyle(document.documentElement)
        .getPropertyValue("--warning")
        .trim();
      context.fillRect(0, 0, 1, 1);
      const painted = context.getImageData(0, 0, 1, 1).data;
      return {
        ring,
        warning: [painted[0], painted[1], painted[2]] as [
          number,
          number,
          number,
        ],
        // A way out from the orb, past any ring: the surface the row is drawn on.
        surface: at(1, middle),
        // In the middle of the ring's line, left of the orb.
        line: at(margin - gap - width / 2, middle),
        // In the middle of the gap between ring and orb.
        gap: at(margin - gap / 2, middle),
        // The corner of the square round the ring: painted only if the ring were square.
        corner: at(margin - gap - width / 2, margin - gap - width / 2),
      };
    },
    {
      base64: png.toString("base64"),
      margin: MARGIN,
      size: box.width,
      ring,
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

/** How a waiting Bot's orb reads: a round ring of `warning` that stands out, the surface in its gap. */
async function ringed(page: Page, name: string) {
  const seen = await around(page, name);
  return {
    name,
    line: distance(seen.line, seen.warning) <= 24,
    gap: distance(seen.gap, seen.surface) <= 12,
    round: distance(seen.corner, seen.surface) <= 12,
    standsOut: contrast(seen.line, seen.surface) >= 3,
  };
}

/** How a Bot's orb reads with nothing waiting: the surface all round it, no ring. */
async function bare(page: Page, name: string) {
  const seen = await around(page, name);
  return {
    name,
    line: distance(seen.line, seen.surface) <= 12,
    gap: distance(seen.gap, seen.surface) <= 12,
  };
}

const THEMES = ["light", "dark"] as const;

describe.skipIf(!asked)(
  "a Bot waiting on the person, in the Bots panel",
  () => {
    test("its orb wears a round ring of warning, the surface in the gap between, that stands out on an orb of every color, in light and dark; a Bot with nothing waiting has none, and no row has a dot", async () => {
      for (const [engine, browser] of engines) {
        for (const theme of THEMES) {
          const page = await open(browser, { theme });
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              writeFileSync(
                join(shots, `bots-panel-ring-${engine}-${theme}-closed.png`),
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
                ...(await ringed(page, bot.name)),
              }).toEqual({
                engine,
                theme,
                name: bot.name,
                line: true,
                gap: true,
                round: true,
                standsOut: true,
              });
            }
            expect({ engine, theme, ...(await bare(page, "Docs")) }).toEqual({
              engine,
              theme,
              name: "Docs",
              line: true,
              gap: true,
            });
            // The orb is the sign now: nothing in a row is drawn in warning but the ring.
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
     * An open Bot's conversations carry their own unread dots, so the ring is a closed Bot's, as the
     * dot was: it goes as the Bot opens and comes back as it closes.
     */
    test("the ring goes while the Bot is open, and comes back as it closes", async () => {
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
                join(shots, `bots-panel-ring-${engine}-${theme}-open.png`),
                await panel(page).screenshot(),
              );
            expect({
              engine,
              theme,
              ...(await bare(page, "Research")),
            }).toEqual({
              engine,
              theme,
              name: "Research",
              line: true,
              gap: true,
            });
            // The Bot below it keeps its own.
            expect(
              { engine, theme, ...(await ringed(page, "Procurement")) }.round,
            ).toBe(true);

            await research.getByRole("button", { name: /^Research/ }).click();
            await panel(page)
              .getByText("Which vendors to shortlist")
              .waitFor({ state: "detached" });
            await page.mouse.move(900, 600);
            await still(page);
            expect({
              engine,
              theme,
              ...(await ringed(page, "Research")),
            }).toEqual({
              engine,
              theme,
              name: "Research",
              line: true,
              gap: true,
              round: true,
              standsOut: true,
            });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);

    /* The ring comes in once, as the state comes, and nothing about it repeats. */
    test("the ring arrives once, fading in and settling out from the orb; under reduced motion it only fades; nothing about it loops", async () => {
      for (const [engine, browser] of engines) {
        for (const reducedMotion of ["no-preference", "reduce"] as const) {
          const page = await open(browser, { reducedMotion });
          try {
            const moves = await orb(page, "Research").evaluate((element) => ({
              transitions: getComputedStyle(element)
                .transitionProperty.split(",")
                .map((each) => each.trim()),
              looping: element
                .getAnimations()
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
                  ? ["outline-color"]
                  : ["outline-color", "outline-offset"],
              looping: 0,
            });
          } finally {
            await page.close();
          }
        }
      }
    }, 120_000);
  },
);
