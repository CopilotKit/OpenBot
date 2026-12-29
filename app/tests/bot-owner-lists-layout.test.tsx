import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { Bot, BotOwner } from "@/lib/api/generated/model";
import type { BotCheckInMetrics } from "@/lib/enterprise/queries";
import { answerAccountMenu, ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
  overviewResponse,
} from "./admin-settings-api";
import { answerAppsApi, type TodayServer } from "./apps-api";
import { approvalInboxResponse, TODAY_INBOX } from "./approvals-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, BOTS_PATH } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { COMPONENTS_PATH, componentBody } from "./components-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { CHECK_IN_USAGE_PATH } from "./schedules-api";
import { SKILLS_PATH, skillsResponse } from "./skills-api";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Admin's lists of every Bot in a real browser, each saying whose its Bot is: a skill's Bots, an
 * app's By Bot, one of its tools, one person's Bot on it, and Check-ins. An organization of sixty
 * people, each with their own copy of General Assistant, with a Bot made for everyone and two
 * people's Bots of the same name. The copies gather under one row that opens, and nothing runs off
 * the row or the window, wide and on a phone, in light and dark. A UI component's Available to,
 * the screen these follow, is drawn the same way to look at beside them.
 * bot-owner-lists.test.tsx holds the behaviour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-owner-lists-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-<engine>-<theme>-<width>.png.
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

const APP_DIR = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const COMPONENT = "refund_card";
const APP = "fernhill-seed-shop";
const TOOL = "look_up_stock";
const FIRST = ["Ada", "Priya", "Sam", "Jonas", "Mei", "Tomás", "Grace", "Omar"];
const LAST = ["Okafor", "Nair", "Rivera", "Becker", "Chen", "Alvarez"];

/** One of the sixty: a name and an address. */
function person(index: number): BotOwner {
  const first = FIRST[index % FIRST.length] as string;
  const last = LAST[Math.floor(index / FIRST.length) % LAST.length] as string;
  return {
    id: `user_${index}`,
    name: `${first} ${last}`,
    email: `${first.toLowerCase()}.${last.toLowerCase()}${index}@northwind.example`,
    image: null,
  };
}

function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: "General Assistant",
    title: "",
    roleDescription: "",
    avatarSeed: "general-assistant",
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: false,
    mine: false,
    withheld: false,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

const ME: BotOwner = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
  image: null,
};

const BOTS: Bot[] = [
  bot("ga-me", { mine: true, canManage: true, owner: ME }),
  ...Array.from({ length: 60 }, (_, index) =>
    bot(`ga-${index}`, { owner: person(index) }),
  ),
  bot("ga-nameless", {
    owner: {
      id: "user_x",
      name: null,
      email: "contractor.with.a.very.long.address@northwind-partners.example",
      image: null,
    },
  }),
  bot("knowledge", {
    name: "Knowledge",
    ownerless: true,
    visibility: "public",
  }),
  bot("research-1", { name: "Researcher", owner: person(3) }),
  bot("research-2", { name: "Researcher", owner: person(12) }),
  bot("expenses", { name: "Expenses", owner: person(5) }),
];

const HOLDERS = ["ga-me", "ga-3", "ga-7", "knowledge", "research-1"];

const shop = {
  id: APP,
  title: "Fernhill Seed Shop",
  vendor: "Fernhill",
  url: "https://shop.example/mcp",
  summary: "Seed stock and orders.",
  docsUrl: "",
  provenance: "first-party",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: null,
  tools: [
    {
      name: TOOL,
      ref: `${APP}/${TOOL}`,
      description: "Look up how many of a seed are in stock.",
      serverId: APP,
      inputSchema: {},
      effect: "read",
      destructive: false,
      grantedTo: HOLDERS,
    },
  ],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
} as TodayServer;

const skipped = {
  off_admin: 0,
  off_person: 0,
  paused: 0,
  capped: 0,
  unreachable: 0,
  no_sources: 0,
  busy: 0,
};

const CHECK_INS: BotCheckInMetrics[] = BOTS.map((one, index) => ({
  botId: one.id,
  name: one.name,
  avatarSeed: one.avatarSeed,
  peopleOn: 1,
  runs: { quiet: 40 + index, raised: index % 4, failed: 0, skipped },
  items: {
    raised: index % 4,
    started: index % 2,
    hidden: 0,
    cleared: 0,
    open: 0,
  },
  acceptance: index % 4 === 0 ? null : (index % 2) / 2,
  pinged: 0,
}));

const json = (body: unknown) => Response.json(body);

/** What the API answers for one request, or undefined for an address these screens never ask. */
function answer(
  method: string,
  url: URL,
  body: string | null = null,
): Response | undefined {
  const path = url.pathname;
  // readBots, a POST that writes nothing: the Bots a screen names by id.
  if (method === "POST" && path === `${BOTS_PATH}/read`)
    return answerBotsList(
      url.href,
      { method, body: body ?? "{}" },
      { visible: BOTS, hidden: [] },
    );
  if (method !== "GET") return undefined;
  if (path === DEPLOYMENT_PATH)
    return deploymentResponse({
      edition: "team",
      generativeUi: true,
      builtInBots: true,
    });
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: ME.id,
        name: ME.name as string,
        email: ME.email,
        role: "admin",
      },
      version: "v1.2.8",
    });
  // Managed updates don't apply to this OpenBot, so Admin doesn't list them.
  if (path === `${ORGANIZATION}/management`)
    return Response.json(
      {
        type: "https://open.bot/errors/management-unavailable",
        title: "Managed updates aren't available here.",
        status: 404,
        detail: "Managed updates aren't available for this OpenBot.",
        code: "MANAGEMENT_UNAVAILABLE",
        category: "not_found",
        retryable: false,
        requestId: "req_test",
        traceId: "trace_test",
      },
      { status: 404 },
    );
  if (path === COMPONENTS_PATH)
    return json({
      components: [
        componentBody({
          name: COMPONENT,
          title: "Refund card",
          kind: "card",
          publishedDescription:
            "Show a refund with its amount, reason and status.",
          withheldFrom: ["ga-3", "ga-7", "research-2"],
        }),
      ],
      nextCursor: null,
    });
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  if (path === `${ORGANIZATION}/teams`)
    return json({ teams: [], canCreate: true, nextCursor: null });
  if (path === `${SKILLS_PATH}/triage/team-grants`) return json({ teams: [] });
  if (path === `${ORGANIZATION}/apps/${APP}/team-grants`)
    return json({ teams: [] });
  if (path === SKILLS_PATH)
    return skillsResponse([
      {
        slug: "triage",
        title: "Triage the inbox",
        summary: "Sorts new mail by what needs an answer",
        grantedTo: HOLDERS,
      },
    ]);
  if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === CHECK_IN_USAGE_PATH)
    return json({
      days: 7,
      dailyRuns: 24,
      bots: CHECK_INS,
      pings: { sent: 182, itemsPerPing: 1.8 },
    });
  const overview = overviewResponse(path, {
    capabilities: [
      {
        capability: "proactive",
        title: "Proactivity",
        description:
          "Bots check people's apps in the background and tell them when something needs them.",
        default: true,
        organization: true,
        roles: {},
        groups: {},
      },
    ],
  });
  if (overview) return overview;
  return (
    answerAppsApi(
      url.href,
      { method },
      {
        catalogue: [],
        servers: [shop],
        botsMayCallBack: true,
        redirectUri: null,
        composioConfigured: true,
        provider: "composio",
        authorizesPerAction: false,
      },
    ) ??
    answerBotsList(url.href, { method }, { visible: BOTS, hidden: [] }) ??
    // An app's Tools list reads the person's approvals to offer each action's level.
    approvalInboxResponse(url.href, TODAY_INBOX)
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-owner-lists-layout.fixture.tsx")],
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
    join(APP_DIR, "node_modules", name),
    join(APP_DIR, "..", "node_modules", name),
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
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", APP_DIR),
  );
  const entry = join(APP_DIR, "src", "styles.css");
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

type Step = (page: Page) => Promise<unknown>;
type Screen = { name: string; path: string; steps: Step[] };

const copiesRow = (page: Page) =>
  page.getByRole("button", { name: /^General Assistant/ });

/** The copies' row, opened onto a row per person. */
const openCopies: Step[] = [
  (page) => copiesRow(page).waitFor(),
  async (page) => {
    await copiesRow(page).click();
    await page
      .locator('[data-bot="ga-me"]')
      .getByText("Dana Whitfield", { exact: true })
      .waitFor();
  },
];

const SCREENS: Screen[] = [
  {
    name: "available-to-open",
    path: `/admin/components/${COMPONENT}/bots`,
    steps: openCopies,
  },
  {
    name: "skill-page-closed",
    path: "/admin/skills/triage",
    steps: [(page) => copiesRow(page).waitFor()],
  },
  {
    name: "skill-page-open",
    path: "/admin/skills/triage",
    steps: openCopies,
  },
  {
    name: "app-by-bot-open",
    path: `/admin/plugins/${APP}`,
    steps: [
      (page) => page.getByText("By Bot").waitFor(),
      ...openCopies,
      // By Bot is under the tools: scrolled to, as a person reaches it.
      (page) => page.getByText("By Bot").scrollIntoViewIfNeeded(),
    ],
  },
  {
    name: "app-tool-open",
    path: `/admin/plugins/${APP}/tools/${TOOL}`,
    steps: openCopies,
  },
  {
    name: "app-one-bot",
    path: `/admin/plugins/${APP}/bots/ga-7`,
    steps: [
      (page) => page.getByText(/^General Assistant is Omar Okafor's/).waitFor(),
    ],
  },
  {
    name: "check-ins-open",
    path: "/admin/proactive",
    steps: [...openCopies, (page) => copiesRow(page).scrollIntoViewIfNeeded()],
  },
  {
    /*
     * Regression (dogfooding, Dec 8): Admin's entry and this page both read "Routines" and held
     * only proactivity. The page is titled Proactivity, and so is the entry Admin's rail marks as
     * the open page, under Routines.
     */
    name: "proactivity-top",
    path: "/admin/proactive",
    steps: [
      (page) =>
        page
          .getByRole("heading", { level: 1, name: "Proactivity", exact: true })
          .waitFor({ timeout: 15_000 }),
      async (page) => {
        if ((page.viewportSize()?.width ?? 0) < 768) return;
        const current = page.locator(
          '[data-sidebar="sidebar"] a[data-sidebar="menu-button"][aria-current="page"]',
        );
        await expectSettled(() => current.allTextContents()).toEqual([
          "Proactivity",
        ]);
      },
    ],
  },
];

/** Each stylesheet built so far, by the classes it was built for. */
const css = new Map<string, string>();

/** Styles the page for the classes on it now, as the app's build styles it. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const key = [...new Set(classes)].sort().join(" ");
  let sheet = css.get(key);
  if (!sheet) {
    sheet = await stylesheet(key.split(" "));
    css.set(key, sheet);
  }
  await page.evaluate((content) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = content;
  }, sheet);
}

async function open(
  screen: Screen,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<{ page: Page; unanswered: string[] }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  /** Each request to the API these routes had no answer for: a screen that would say it failed. */
  const unanswered: string[] = [];
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const method = request.method();
      const response =
        answer(method, url, request.postData()) ??
        answerAccountMenu(method, path);
      if (!response) unanswered.push(`${method} ${path}`);
      return response
        ? route.fulfill({
            status: response.status,
            contentType:
              response.headers.get("content-type") ?? "application/json",
            body: await response.text(),
          })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${screen.path}`);
  for (const step of screen.steps) {
    await step(page);
    await style(page);
  }
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return { page, unanswered };
}

/** What a person would see wrong: sideways scroll, a control cut off, words under a control. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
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
    const controls = [
      ...document.body.querySelectorAll(
        "button, a, input, textarea, [role=switch]",
      ),
    ].filter(shown);
    const cut = controls
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of document.body.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const content = row.querySelector("[data-slot=item-content]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!content || !actions) continue;
      const words = content.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(content.textContent?.trim() ?? "");
      const card = row.getBoundingClientRect();
      if (buttons.right > card.right + 0.5 || buttons.left < card.left - 0.5)
        overlapping.push(`${content.textContent?.trim()} (outside its row)`);
    }
    // A name or an address that runs past its row's column, cut off with nothing to say so.
    const clipped = [
      ...document.body.querySelectorAll(
        "[data-slot=item-title], [data-slot=item-description]",
      ),
    ]
      .filter(shown)
      .filter((text) => text.scrollWidth > text.clientWidth + 1)
      .map((text) => text.textContent?.trim() ?? "");
    // Rows of one Bot's copies, each naming a different person.
    const owners = [...document.querySelectorAll("[data-bot^='ga-']")]
      .filter(shown)
      .map(
        (row) =>
          row.querySelector("[data-slot=item-title]")?.textContent?.trim() ??
          "",
      );
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      clipped,
      unnamedCopies: owners.filter((owner) => owner === "General Assistant"),
      alerts: [...document.querySelectorAll("[role=alert]")]
        .filter(shown)
        .map((alert) => alert.textContent?.trim() ?? ""),
    };
  });
}

describe.skipIf(!asked)("Admin's lists of every Bot say whose each is", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of [WIDE, PHONE]) {
          test(`${screen.name} holds its layout in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { page, unanswered } = await open(
              screen,
              engine,
              theme,
              window,
            );
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `${screen.name}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              }
              expect({ ...(await measured(page)), unanswered }).toEqual({
                sideways: false,
                cut: [],
                overlapping: [],
                clipped: [],
                unnamedCopies: [],
                alerts: [],
                unanswered: [],
              });
            } finally {
              await page.close();
            }
          }, 60_000);
        }
});
