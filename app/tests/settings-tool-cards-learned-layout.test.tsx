import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import type { BotDetermined } from "@/lib/api/generated/model";
import { danglingSeparators } from "./dangling-separators";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import { CALLS, waitingRequests } from "./settings-tool-cards-learned.calls";

/**
 * Bot admin's learned-skill cards hold their layout in a conversation and read as the learned/
 * folder they match, in light and dark, wide and at a phone's width, in Chromium and WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-learned.fixture.tsx): a
 * learned skill's edit waiting with its diff, then done, and one refused; a learned skill's forget
 * waiting, then done. Beside them, the learned/ folder itself. Each card stays inside the
 * conversation's column, and opens its screen with the link every settings card uses.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-learned-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <screen>-<engine>-<theme>-<width>.png, and each card on its own.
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
const ORGANIZATION = "/api/v2/organizations/default";
const LEARNED = `${ORGANIZATION}/bots/bot-dealdesk/learned`;

const WIDE = { width: 1440, height: 900 };
/**
 * The narrowest common phone (most Android phones are 360 wide), where every card's line of facts
 * wraps with room to spare whatever the system's text. At 390 the forget card's line was under 3%
 * too long for one line on a Mac and fitted on one in CI's Linux Chromium, so the wrap the dangling
 * check needs depended on the OS.
 */
const PHONE = { width: 360, height: 800 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const MAYA = {
  id: "maya",
  name: "Maya Chen",
  email: "maya.chen@northwind.example",
};

const SCORE = {
  name: "Score deal risk",
  description: "Use before a pipeline review to rank open deals by risk.",
  scope: "global",
  source: {
    revision: "17",
    approvedAt: "2026-12-09T10:00:00.000Z",
    approvedBy: { id: "maya", name: "Maya Chen" },
    editedAt: "2026-12-12T15:30:00.000Z",
    editedBy: { id: "dev", name: "Dev Patel" },
  },
};

/** The Move to determined/ the open screen answers, and whether it has moved the skill yet. */
let move: { answer: "moved" | "taken"; done: boolean } = {
  answer: "moved",
  done: false,
};

const PREFERENCES = {
  name: "Preferences",
  description: "How you like risk answers laid out.",
  scope: "personal",
  source: {
    revision: "4",
    approvedAt: null,
    approvedBy: null,
    editedAt: null,
    editedBy: null,
  },
};

/** What the API answers a Move to determined/, as the spec has it: 204, or 409 with its problem. */
function moved(): { status: number; json?: unknown } {
  if (move.answer === "taken")
    return {
      status: 409,
      json: {
        type: "https://open.bot/errors/determined-skill-exists",
        title: "A skill by that name exists.",
        status: 409,
        detail:
          "This Bot already has a skill called Score deal risk in determined/. Rename one first.",
        code: "DETERMINED_SKILL_EXISTS",
        category: "conflict",
        retryable: false,
      },
    };
  move.done = true;
  return { status: 204 };
}

/**
 * The Bot's determined/ folder (getBotDetermined), which the tab draws above learned/: its
 * INSTRUCTIONS.md, and once Move to determined/ has run, the skill it moved there.
 */
function determined(): BotDetermined {
  return {
    botId: "bot-dealdesk",
    instructions: {
      path: "INSTRUCTIONS.md",
      supported: true,
      text: "# Deal Desk\n\nLead with the riskiest deal, then the evidence.\n",
      edited: false,
      editedBy: null,
      editedAt: null,
      maxLength: 32000,
    },
    skills: move.done
      ? [
          {
            slug: "score-deal-risk",
            title: SCORE.name,
            summary: SCORE.description,
            ownBot: true,
            otherBots: 0,
            files: [
              {
                path: "SKILL.md",
                bytes: 180,
                mediaType: "text/markdown",
                text: true,
              },
              {
                path: "score_deal_risk.ts",
                bytes: 220,
                mediaType: "text/x-typescript",
                text: true,
              },
            ],
            editedBy: { id: "maya", name: "Maya Chen" },
            editedAt: "2026-12-12T15:30:00.000Z",
          },
        ]
      : [],
  };
}

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return { ...deploymentBody(), botAdmin: true };
  if (path === `${ORGANIZATION}/bots/bot-dealdesk/determined`)
    return determined();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...MAYA, role: "member" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === LEARNED)
    return {
      globalReadable: true,
      global: move.done
        ? []
        : [
            {
              ...SCORE,
              files: [
                { path: "SKILL.md", binary: false },
                { path: "score_deal_risk.ts", binary: false },
              ],
            },
          ],
      personal: [
        { ...PREFERENCES, files: [{ path: "SKILL.md", binary: false }] },
      ],
    };
  if (path === `${LEARNED}/personal/Preferences`)
    return {
      ...PREFERENCES,
      files: [
        {
          path: "SKILL.md",
          text: "Show risk scores as a table, riskiest first. Keep each driver to one line.",
        },
      ],
    };
  if (path === `${LEARNED}/global/Score deal risk`)
    return {
      ...SCORE,
      files: [
        {
          path: "SKILL.md",
          text: "Use before a pipeline review to rank open deals by risk.\n\n1. Run `score_deal_risk.ts` on each open deal.\n2. Explain the top 3 drivers for any deal above 60.",
        },
        {
          path: "score_deal_risk.ts",
          text: 'export function scoreDealRisk(deal: Deal): number {\n  let score = deal.daysInStage > 30 ? 25 : 0;\n  if (deal.stage === "negotiation" && deal.legalOpen && !deal.championEngaged) score += 20;\n  return score;\n}',
        },
      ],
    };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-learned.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Screen = {
  name: string;
  path: string;
  ready: (page: Page) => Promise<unknown>;
  /** A card scene, held to the layout; otherwise the screen the cards match, only looked at. */
  cards?: boolean;
  /** A learned/ screen held to its meta lines and its code scrolling, with or without screenshots. */
  held?: boolean;
  /** What the server answers a Move to determined/: done, or determined/ has that name already. */
  move?: "moved" | "taken";
  /** What a person does once the screen is drawn, before it is looked at. */
  act?: (page: Page) => Promise<unknown>;
};

const conversation = (scene: string, last: string): Screen => ({
  name: `cards-${scene}`,
  path: `/conversation/${scene}`,
  cards: true,
  ready: async (page) => {
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .first()
      .waitFor();
    await page.getByText(last).first().waitFor();
  },
});

/**
 * The learned skill's SKILL.md, opened by its address as a link to it does: the tab opens
 * determined/INSTRUCTIONS.md first, since determined/ comes before learned/.
 */
const LEARNED_SKILL = `/bots/bot-dealdesk/skills?file=${encodeURIComponent(
  "learned/global/Score deal risk/SKILL.md",
)}`;
const learnedOpen = (page: Page) =>
  page.getByText("Explain the top 3 drivers").first().waitFor();
const pressMove = (page: Page) =>
  page.getByRole("button", { name: "Move to determined/" }).click();

const SCREENS: Screen[] = [
  conversation("edit", "can't be emptied"),
  conversation("forget", "Forgotten"),
  conversation("move", "Rename one first"),
  {
    name: "screen-learned",
    path: LEARNED_SKILL,
    held: true,
    ready: learnedOpen,
  },
  {
    name: "screen-learned-code",
    path: LEARNED_SKILL,
    held: true,
    ready: learnedOpen,
    act: async (page) => {
      await page.getByRole("button", { name: "score_deal_risk.ts" }).click();
      await page.getByText("scoreDealRisk").first().waitFor();
    },
  },
  {
    name: "screen-learned-move-taken",
    path: LEARNED_SKILL,
    held: true,
    move: "taken",
    ready: learnedOpen,
    act: async (page) => {
      await pressMove(page);
      await page.getByRole("alert").waitFor();
    },
  },
  {
    name: "screen-learned-moved",
    path: LEARNED_SKILL,
    held: true,
    move: "moved",
    ready: learnedOpen,
    act: async (page) => {
      await pressMove(page);
      await page
        .getByRole("button", { name: "Score deal risk/", exact: true })
        .waitFor({ state: "detached" });
    },
  },
];

const css = new Map<string, string>();

async function open(
  screen: Screen,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  move = { answer: screen.move ?? "moved", done: false };
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = decodeURIComponent(url.pathname);
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      if (
        route.request().method() === "POST" &&
        path === `${LEARNED}/global/Score deal risk/move-to-determined`
      ) {
        const { status, json } = moved();
        return json === undefined
          ? route.fulfill({ status })
          : route.fulfill({
              status,
              contentType: "application/problem+json",
              body: JSON.stringify(json),
            });
      }
      const approvals = approvalInboxResponse(path, {
        requests: waitingRequests(),
      });
      if (approvals)
        return route.fulfill({
          contentType: "application/json",
          body: await approvals.text(),
        });
      const body = answer(path);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${screen.path}`);
  await screen.ready(page);
  await styled(page, `${screen.name}-${window.width}`);
  return page;
}

/**
 * The app's stylesheet for every class now on the page. Run again after a screen's act, since a click
 * can draw what wasn't there before (a code file's block), and its classes need styling too.
 */
async function styled(page: Page, key: string): Promise<void> {
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

/**
 * What a person would see wrong: sideways scroll, a control cut off, a card's contents spilling out
 * of it, or a card wider than the conversation's column. A diff's own lines scroll inside it.
 */
async function measured(page: Page) {
  const seen = await page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !control.matches("input[aria-hidden=true]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const cards = [
      ...document.querySelectorAll(
        "[data-settings-card], [data-learned-approval]",
      ),
    ];
    // Inside something that scrolls sideways, as a diff's lines do: not spilling, scrolled to.
    const scrolledIn = (element: Element, card: Element) => {
      for (
        let parent = element.parentElement;
        parent && parent !== card;
        parent = parent.parentElement
      ) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow === "auto" || overflow === "scroll") return true;
      }
      return false;
    };
    const spilling: string[] = [];
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        if (scrolledIn(child, card)) continue;
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    const outside = [
      ...document.querySelectorAll("[data-settings-card]"),
    ].flatMap((card) => {
      const column = card.closest("[data-transcript-column]");
      if (!column) return [card.textContent?.trim().slice(0, 40) ?? "card"];
      const box = column.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      return rect.left < box.left - 0.5 || rect.right > box.right + 0.5
        ? [card.textContent?.trim().slice(0, 40) ?? "card"]
        : [];
    });
    // A diff line longer than the card scrolls sideways inside its frame, never cut off: every diff
    // body's rows sit in a box that scrolls, and a scroller that is narrower than its rows does scroll.
    const unscrollable: string[] = [];
    for (const body of document.querySelectorAll(
      "[data-streamdown=code-block-body]",
    )) {
      const scroller = [body, ...body.querySelectorAll("*")].find((element) =>
        ["auto", "scroll"].includes(getComputedStyle(element).overflowX),
      );
      if (!scroller) {
        unscrollable.push(body.textContent?.trim().slice(0, 40) ?? "diff");
        continue;
      }
      if (scroller.scrollWidth > scroller.clientWidth + 1) {
        scroller.scrollLeft = 40;
        if (scroller.scrollLeft === 0)
          unscrollable.push(body.textContent?.trim().slice(0, 40) ?? "diff");
        scroller.scrollLeft = 0;
      }
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      spilling: [...new Set(spilling)],
      outside,
      unscrollable,
    };
  });
  return { ...seen, dangling: await page.evaluate(danglingSeparators) };
}

describe.skipIf(!asked)(
  "the learned-skill cards and the learned/ folder they match",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test.skipIf(!screen.cards && !screen.held && !shots)(
              `${screen.name} in ${engine}, ${theme}, ${size.width}px`,
              async () => {
                const window = screen.cards ? { ...size, height: 3200 } : size;
                const page = await open(screen, engine, theme, window);
                try {
                  if (screen.act) {
                    await screen.act(page);
                    await styled(
                      page,
                      `${screen.name}-${window.width}-${theme}-acted`,
                    );
                  }
                  if (shots) {
                    mkdirSync(shots, { recursive: true });
                    await page.screenshot({
                      path: join(
                        shots,
                        `${screen.name}-${engine}-${theme}-${size.width}.png`,
                      ),
                    });
                    const cards = page.locator(
                      "[data-settings-card], [data-learned-approval]",
                    );
                    const count = await cards.count();
                    for (let index = 0; index < count; index++)
                      await cards.nth(index).screenshot({
                        path: join(
                          shots,
                          `${screen.name}-card${index + 1}-${engine}-${theme}-${size.width}.png`,
                        ),
                      });
                  }
                  const seen = await measured(page);
                  // Every screen: no "·" left dangling, and long lines scroll sideways.
                  expect({
                    dangling: seen.dangling,
                    unscrollable: seen.unscrollable,
                    sideways: seen.sideways,
                  }).toEqual({
                    dangling: [],
                    unscrollable: [],
                    sideways: false,
                  });
                  if (screen.move === "taken") {
                    // The server's own words, in place, and the skill stays.
                    await page
                      .getByRole("alert")
                      .getByText(
                        "already has a skill called Score deal risk in determined/",
                        { exact: false },
                      )
                      .waitFor();
                    await page
                      .getByRole("button", {
                        name: "Score deal risk/",
                        exact: true,
                      })
                      .waitFor();
                  }
                  if (!screen.cards) return;
                  expect(seen).toEqual({
                    sideways: false,
                    cut: [],
                    spilling: [],
                    outside: [],
                    unscrollable: [],
                    dangling: [],
                  });
                  // At a phone's width a card's line of facts wraps: what the dangling check is for.
                  if (size === PHONE)
                    expect(
                      await page
                        .locator("[data-meta-line]")
                        .evaluateAll((lines) =>
                          lines.some(
                            (line) =>
                              new Set(
                                [
                                  ...line.querySelectorAll(
                                    "[data-meta-separator]",
                                  ),
                                ].map((one) =>
                                  Math.round(one.getBoundingClientRect().top),
                                ),
                              ).size > 1,
                          ),
                        ),
                    ).toBe(true);
                  const scene = screen.path.split("/").pop();
                  const calls = CALLS.filter((call) => call.scene === scene);
                  await expectSettled(() =>
                    page.locator("[data-settings-card]").count(),
                  ).toBe(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
                  const waiting = calls.filter(
                    (call) => call.state === "waiting",
                  ).length;
                  await expectSettled(() =>
                    page.locator("[data-learned-approval]").count(),
                  ).toBe(waiting);
                  const links = await screenLinkLooks(page);
                  expect(links.length).toBeGreaterThan(0);
                  for (const link of links)
                    expect(link).toMatchObject({
                      underlined: false,
                      chevron: true,
                      primary: true,
                      weight: "500",
                    });
                } finally {
                  await page.close();
                }
              },
              60_000,
            );
  },
);
