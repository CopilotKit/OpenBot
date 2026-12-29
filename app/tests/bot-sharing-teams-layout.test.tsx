import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { Team, TeamBot } from "@/lib/api/generated/model";
import { personBody } from "./accounts-api";
import { teamBotOf } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's Sharing page in an organization of hundreds of teams, in a real browser.
 *
 * The page names the teams a Bot is published and assigned to by reading those teams alone, the
 * Publish dialog lists a short first page of teams to tick with a search box above it, and the
 * Assign dialog finds a team by searching. No request reads the organization's teams to the end:
 * each listTeams read asks for one short page, and none follows a cursor unless the person asks
 * for more. Each screen is drawn at a phone's width and a desktop window's, light and dark: nothing
 * scrolls sideways and every control is inside the window.
 *
 * Drawn from teams-screens.fixture.tsx (the real Sharing page in its frame), the server's answers
 * served at the API's addresses as the spec has them: listTeams 50 a page unless `limit` says (at
 * most 100), `search` matched anywhere in the name without regard to case, getTeam by id.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-sharing-teams-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as sharing-<screen>-<engine>-<theme>-<width>.png, light and dark.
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
const WIDTHS = [400, 1280] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** 320 teams, "Team 001" to "Team 320", in the order they were made, with a long name among them. */
const TEAMS: Team[] = Array.from({ length: 320 }, (_, index) => {
  const number = String(index + 1).padStart(3, "0");
  return {
    id: `team_${number}`,
    name:
      index === 2
        ? "Team 003 Customer Success and Renewals, North America and Latin America"
        : `Team ${number}`,
    description: null,
    parentTeamId: null,
    source: "openbot",
    memberCount: 4,
    role: null,
    canManage: true,
    canMove: true,
    canDelete: true,
    createdAt: "2026-11-15T09:12:40.000Z",
  };
});

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "expenses",
  name: "Expenses",
  mine: true,
  canManage: true,
  visibility: "private" as const,
};

/** Published to a person and two teams far apart in the list, and assigned to a third. */
const PUBLISHED: TeamBot = teamBotOf("expenses", "Expenses", {
  audience: "people",
  people: ["sam.ortiz@northwind.example"],
  teams: ["team_240", "team_012"],
  groups: [],
  assignedGroups: ["team:team_250"],
});

/** Every listTeams request the page made, by the query it sent. */
let teamReads: URLSearchParams[] = [];

/** What the API answers for one read, or undefined for an address this page never asks. */
function answer(path: string, query: URLSearchParams): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" }),
      openbotVersion: "v1.0.3",
    };
  if (path === `${ORGANIZATION}/members`)
    return { members: [], nextCursor: null };
  if (path === `${ORGANIZATION}/teams`) {
    teamReads.push(query);
    const search = (query.get("search") ?? "").trim().toLowerCase();
    const limit = Math.min(Number(query.get("limit") ?? 50), 100);
    const cursor = query.get("cursor");
    const found = TEAMS.filter((one) =>
      one.name.toLowerCase().includes(search),
    );
    const start = cursor ? Number(atob(cursor)) : 0;
    const next = start + limit;
    return {
      teams: found.slice(start, next),
      canCreate: true,
      nextCursor: next < found.length ? btoa(String(next)) : null,
    };
  }
  const one = /\/teams\/([^/]+)$/.exec(path);
  if (one) {
    const found = TEAMS.find((candidate) => candidate.id === one[1]);
    return found ? { team: found } : undefined;
  }
  if (path === `${ORGANIZATION}/bots`) return { bots: [BOT], nextCursor: null };
  if (path === `${ORGANIZATION}/team-bots`)
    return { teamBots: [PUBLISHED], nextCursor: null };
  if (path === `${ORGANIZATION}/bots/expenses`) return { bot: BOT };
  if (path.includes("/shared-use/bot/")) return { apps: [] };
  if (path.includes("/shared-use")) return { requests: [] };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "teams-screens.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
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

/** Every class the page draws with, styled by one stylesheet built from them. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
}

/** One state of the page, and what the person does to reach it. */
type Screen = { name: string; ready: (page: Page) => Promise<unknown> };

const dialog = (page: Page) => page.getByRole("dialog");

const SCREENS: Screen[] = [
  {
    name: "page",
    ready: (page) => page.getByText("Team 250", { exact: true }).waitFor(),
  },
  {
    name: "publish",
    ready: async (page) => {
      await page.getByRole("button", { name: /Audience/ }).click();
      await dialog(page)
        .getByRole("checkbox", { name: "Team 001", exact: true })
        .waitFor();
    },
  },
  {
    name: "publish-search",
    ready: async (page) => {
      await page.getByRole("button", { name: /Audience/ }).click();
      await dialog(page).getByLabel("Search teams").fill("237");
      await dialog(page)
        .getByRole("checkbox", { name: "Team 237", exact: true })
        .waitFor();
      await dialog(page)
        .getByRole("checkbox", { name: "Team 001", exact: true })
        .waitFor({ state: "detached" });
    },
  },
  {
    name: "assign",
    ready: async (page) => {
      await openAssign(page);
      await dialog(page).getByRole("combobox", { name: "Assign to" }).click();
      await page.getByRole("option").first().waitFor();
    },
  },
  {
    name: "assign-search",
    ready: async (page) => {
      await openAssign(page);
      await dialog(page).getByRole("combobox", { name: "Assign to" }).click();
      await page.getByRole("option").first().waitFor();
      await settle(page);
      await page.getByRole("option", { name: "A team" }).click();
      await settle(page);
      await dialog(page).getByRole("combobox", { name: "Team" }).click();
      await page.getByLabel("Search teams").waitFor();
      await settle(page);
      await page.getByLabel("Search teams").fill("275");
      await page.getByRole("option", { name: "Team 275" }).waitFor();
    },
  },
];

/** What was just opened, styled and still, so the next press lands where a person's would. */
async function settle(page: Page) {
  await style(page);
  await still(page);
}

/** The Assign dialog, open and styled. */
async function openAssign(page: Page) {
  await page
    .getByRole("button", { name: /Assign to a team or everyone/ })
    .click();
  await dialog(page).getByRole("combobox", { name: "Assign to" }).waitFor();
  await settle(page);
}

async function open(
  screen: Screen,
  engine: string,
  theme: Theme,
  width: number,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  teamReads = [];
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      if (route.request().method() !== "GET")
        return route.fulfill({ json: {} });
      const body = answer(path, url.searchParams);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/bots/expenses/sharing`);
  // The page styled first, so what the person presses is drawn where they would press it.
  await page.getByText("Team 250", { exact: true }).waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  await screen.ready(page);
  await style(page);
  await still(page);
  // Styled, a popup measures itself again and may draw classes it had not drawn yet.
  await style(page);
  await still(page);
  return page;
}

/** Whether anything scrolls sideways, and which controls are outside the window. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(element).visibility !== "hidden" &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [
      ...document.querySelectorAll(
        "[role=dialog] button, [role=dialog] input, [role=dialog] [role=combobox], [role=dialog] [role=checkbox], [role=listbox] [role=option]",
      ),
    ]
      .filter(shown)
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.left < -0.5 || rect.right > innerWidth + 0.5;
      })
      .map(
        (control) =>
          control.getAttribute("aria-label") ||
          control.textContent?.trim() ||
          control.tagName,
      );
    return {
      sideways: document.documentElement.scrollWidth > innerWidth + 1,
      cut,
    };
  });
}

describe.skipIf(!asked)("a Bot's Sharing page with hundreds of teams", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const width of WIDTHS)
        test(`${screen.name} reads only short pages of teams and fits in ${engine} at ${width}px`, async () => {
          for (const theme of shots ? THEMES : []) {
            const page = await open(screen, engine, theme, width);
            try {
              mkdirSync(shots as string, { recursive: true });
              await page.screenshot({
                path: join(
                  shots as string,
                  `sharing-${screen.name}-${engine}-${theme}-${width}.png`,
                ),
              });
            } finally {
              await page.close();
            }
          }
          const page = await open(screen, engine, "light", width);
          try {
            // Never the organization's teams to the end: one short page per read, and no cursor.
            for (const query of teamReads) {
              expect(Number(query.get("limit"))).toBeLessThanOrEqual(20);
              expect(query.get("cursor")).toBeNull();
            }
            expect(await measured(page)).toEqual({ sideways: false, cut: [] });
          } finally {
            await page.close();
          }
        }, 180_000);
});
