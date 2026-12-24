import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { Bot, Team } from "@/lib/api/generated/model";
import type { ApprovalRuleTranslation } from "@/lib/approval-rules/translate";
import { answerAccountMenu, ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import { approvalInboxResponse, type TestInbox } from "./approvals-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, BOTS_PATH, botResponse } from "./bots-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A name a person chose, as long as OpenBot lets it be, in a header or a select, in a real browser:
 * a Bot's page, whose title is the Bot's name; the pages under it, whose Back link at the top is the
 * Bot's name; Admin → Approvals → Describe it in words, where each rule the model writes picks its
 * Bot by name; and a team's page in Admin, titled by the team's name, whose parent team is picked
 * by name. On a phone a long Bot's name in the Back link once ran off the right edge of the window.
 *
 * Each Bot is named in a different way a name can be long: words, one unbroken word, Japanese and
 * Cyrillic, each 70 to 80 characters (the most a Bot's name may have). Nothing may run past the
 * window, a select or a scrolling panel, wide and on a phone, in light and dark. A name on one line
 * (a Back link, a select) gives way with an ellipsis and keeps its whole name for a screen reader;
 * a title wraps; and the names in an open list wrap, so two long names that begin alike can be told
 * apart.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/long-names-layout.test.tsx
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

/** Bot names as long as the server lets them be (80 characters), each long in its own way. */
const NAMES = {
  words:
    "General Assistant for the Northwind Finance Operations and Quarterly Reporting",
  unbroken:
    "NorthwindFinanceOperationsQuarterlyReportingAndExpenseReviewAssistant2026",
  japanese:
    "北風フレイト株式会社経理部門の四半期決算報告書と経費精算と請求書の承認を担当するアシスタント",
  cyrillic:
    "Помощник отдела финансовых операций Северного ветра по квартальной отчётности",
} as const;
type Kind = keyof typeof NAMES;
const KINDS = Object.keys(NAMES) as Kind[];

const BOTS: Bot[] = KINDS.map((kind) => bot(kind, NAMES[kind]));

function bot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: "Finance operations",
    roleDescription: "Reviews expenses and drafts the quarterly report.",
    avatarSeed: id,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: true,
    mine: true,
    withheld: false,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

const team = (id: string, name: string, rest: Partial<Team> = {}): Team => ({
  id,
  name,
  description: null,
  parentTeamId: null,
  source: "openbot",
  memberCount: 3,
  role: null,
  canManage: true,
  canMove: true,
  canDelete: true,
  createdAt: "2026-11-15T09:12:40.000Z",
  ...rest,
});

/** Teams named as long as their Bots are, the one opened under another. */
const TEAMS: Team[] = [
  team(
    "team_long",
    "Customer Success, Renewals and Partner Escalations for North America and EMEA",
    {
      description: "Everybody who keeps a customer once they have signed.",
      parentTeamId: "team_parent",
    },
  ),
  team(
    "team_parent",
    "NorthwindFreightLogisticsGlobalRevenueOperationsAndCustomerExperience",
  ),
  team("team_japanese", NAMES.japanese),
  team("team_cyrillic", NAMES.cyrillic),
];

/** One rule for each Bot, as the model writes them from a sentence. */
const WRITTEN: ApprovalRuleTranslation = {
  rules: BOTS.map((one) => ({
    toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
    effect: "write",
    scope: "*",
    botId: one.id,
    behaviour: "ask",
  })),
  summary: "Each finance Bot asks before it sends email from Gmail.",
  explanation:
    "Each of the four finance Bots asks before it sends an email from Gmail.",
  check: { ok: true },
  warning: null,
};

const INBOX: TestInbox = {
  enabled: false,
  rules: [],
  teamRules: [],
  preferences: { enabled: false, autoReview: false, hostCommands: "ask" },
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "allow",
  },
};

const json = (body: unknown) => Response.json(body);

/** What the API answers for one request, or undefined for an address these screens never ask. */
function answer(method: string, url: URL, body: string): Response | undefined {
  const path = url.pathname;
  if (method === "POST" && path === `${ORGANIZATION}/approval-rules/translate`)
    return json(WRITTEN);
  if (method === "POST" && path === `${ORGANIZATION}/approval-rules/replay`)
    return json({
      check: { ok: true },
      warning: null,
      report: {
        scanned: 120,
        matched: 0,
        changed: 0,
        removedAsks: 0,
        removedDenied: 0,
        addedAsks: 0,
        fixed: 0,
        changes: [],
      },
      rules: JSON.parse(body || "{}").rules,
    });
  // readBots, which writes nothing: each rule's Bot, named by id in its picker.
  if (method === "POST" && path === `${BOTS_PATH}/read`)
    return answerBotsList(
      url.href,
      { method, body: body || "{}" },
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
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "admin",
      },
      version: "v1.2.8",
    });
  if (path === SETUP_CHECKLIST_PATH)
    return setupChecklistResponse({ audience: "admin", rows: [] });
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  if (path === `${ORGANIZATION}/shared-use-requests`)
    return json({ sharedUseRequests: [], nextCursor: null });
  if (path === `${ORGANIZATION}/teams`)
    return json({ teams: TEAMS, canCreate: true, nextCursor: null });
  if (/\/teams\/[^/]+\/models$/.test(path))
    return json({ models: null, updatedBy: null, updatedAt: null });
  const oneTeam = /\/teams\/([^/]+)(\/members)?$/.exec(path);
  if (oneTeam) {
    const found = TEAMS.find((candidate) => candidate.id === oneTeam[1]);
    if (!found) return undefined;
    return oneTeam[2]
      ? json({ members: [], nextCursor: null })
      : json({ team: found });
  }
  const oneBot = new RegExp(`^${BOTS_PATH}/([^/]+)$`).exec(path);
  if (oneBot) {
    const found = BOTS.find((candidate) => candidate.id === oneBot[1]);
    return found ? botResponse(found) : undefined;
  }
  return (
    approvalInboxResponse(url.href, INBOX) ??
    answerBotsList(url.href, { method }, { visible: BOTS, hidden: [] }) ??
    answerAccountMenu(method, path)
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "long-names-layout.fixture.tsx")],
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

type Screen = {
  name: string;
  path: string;
  /** Waits for the screen to be drawn, and does what a person does to reach the state measured. */
  ready: (page: Page) => Promise<void>;
  /** The names a person chose that this screen shows, each to be found whole in it. */
  names: string[];
  /** An open select's list, to measure its options too. */
  list?: (page: Page) => Promise<void>;
};

/** The Back link at the top of the page, named by the Bot it leads back to. */
const backTo = (name: string) => (page: Page) =>
  page.locator("a", { hasText: name }).first().waitFor();

const SCREENS: Screen[] = [
  // A Bot's page, titled by its name, for every kind of long name.
  ...KINDS.map(
    (kind): Screen => ({
      name: `bot-page-${kind}`,
      path: `/bots/${kind}`,
      ready: (page) =>
        page.getByRole("heading", { level: 1, name: NAMES[kind] }).waitFor(),
      names: [NAMES[kind]],
    }),
  ),
  // The pages under a Bot, whose Back link is the Bot's name.
  ...KINDS.map(
    (kind): Screen => ({
      name: `bot-approvals-${kind}`,
      path: `/bots/${kind}/approvals`,
      ready: backTo(NAMES[kind]),
      names: [NAMES[kind]],
    }),
  ),
  {
    name: "bot-memory",
    path: "/bots/unbroken/memory",
    ready: backTo(NAMES.unbroken),
    names: [NAMES.unbroken],
  },
  {
    name: "bot-setup",
    path: "/bots/japanese/setup",
    ready: backTo(NAMES.japanese),
    names: [NAMES.japanese],
  },
  // Describe it in words: one rule written for each Bot, each Bot picked by name.
  {
    name: "admin-describe",
    path: "/admin/approvals/describe",
    ready: async (page) => {
      await page
        .getByLabel("Describe the rules")
        .fill("Every finance Bot asks before it sends email from Gmail");
      await page.getByRole("button", { name: "Write rules" }).click();
      await page.getByText(WRITTEN.explanation as string).waitFor();
      await page.locator("[id$='-botId']").first().waitFor();
    },
    names: KINDS.map((kind) => NAMES[kind]),
    list: async (page) => {
      const select = page.locator("[id$='-botId']").first();
      await select.scrollIntoViewIfNeeded();
      await select.click();
      await page.getByRole("listbox").waitFor();
    },
  },
  // A team's page in Admin: its title, and its parent picked by name.
  {
    name: "admin-team",
    path: "/admin/teams/team_long",
    ready: (page) =>
      page.getByRole("heading", { level: 1, name: TEAMS[0]?.name }).waitFor(),
    names: [TEAMS[0]?.name as string],
  },
  {
    name: "admin-team-parent",
    path: "/admin/teams/team_long",
    ready: async (page) => {
      await page.getByRole("button", { name: /^Parent team/ }).click();
      await page.getByRole("dialog", { name: "Parent team" }).waitFor();
    },
    names: [TEAMS[1]?.name as string],
    list: async (page) => {
      await page.getByRole("combobox", { name: "Parent team" }).click();
      await page.getByRole("listbox").waitFor();
    },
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
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  page.setDefaultTimeout(15_000);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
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
      const response = answer(request.method(), url, request.postData() ?? "");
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
  await screen.ready(page).catch(async (error) => {
    // What the page drew instead, to say why.
    console.error(await page.evaluate(() => document.body.innerText));
    throw error;
  });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/**
 * What a person would see wrong: a control or a title past the window, a select's words past the
 * select, a name on one line cut off with no ellipsis to say so, an option in an open list cut off,
 * a panel that scrolls sideways.
 */
async function measured(page: Page, names: string[]) {
  return page.evaluate((names) => {
    const drawn = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const label = (element: Element) =>
      element.getAttribute("aria-label") ||
      element.textContent?.trim() ||
      element.tagName;
    const pastWindow: string[] = [];
    for (const element of document.body.querySelectorAll(
      "button, a, [role=combobox], input, textarea, h1, h2, [data-slot=select-value], [role=option]",
    )) {
      if (!drawn(element) || element.closest("[aria-hidden=true]")) continue;
      if (element instanceof HTMLInputElement && element.tabIndex < 0) continue;
      const rect = element.getBoundingClientRect();
      if (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        pastWindow.push(label(element));
    }
    /** Text that runs past its own box: cut off, or drawn over what is beside it. */
    const spills = (element: Element) =>
      element.scrollWidth > element.clientWidth + 1;
    /** Cut off on one line, the app's way: an ellipsis says there is more. */
    const ellipsed = (element: Element) =>
      getComputedStyle(element).textOverflow === "ellipsis" &&
      getComputedStyle(element).overflowX === "hidden";
    const cut: string[] = [];
    // A title wraps: it never runs past its box.
    for (const title of document.body.querySelectorAll("h1"))
      if (drawn(title) && spills(title)) cut.push(`title: ${label(title)}`);
    // A one-line name in a link or a select gives way with an ellipsis, inside its control.
    for (const element of document.body.querySelectorAll(
      "a, button, [data-slot=select-value]",
    )) {
      if (!drawn(element)) continue;
      // Decorative art can spill beyond its own box. Screen-reader-only words are a pixel wide.
      const texts = [element, ...element.querySelectorAll("*")].filter(
        (one) =>
          one.childNodes.length > 0 &&
          !one.closest("[aria-hidden=true]") &&
          one.getBoundingClientRect().width > 1 &&
          spills(one),
      );
      for (const text of texts)
        if (!ellipsed(text)) cut.push(`one line: ${label(element)}`);
      const control = element.closest("[data-slot=select-trigger]") ?? element;
      const box = element.getBoundingClientRect();
      const edge = control.getBoundingClientRect();
      if (box.right > edge.right + 0.5 || box.left < edge.left - 0.5)
        cut.push(`past its control: ${label(element)}`);
    }
    // An option in an open list is read whole: it wraps.
    for (const option of document.body.querySelectorAll("[role=option]"))
      if (drawn(option))
        for (const text of [option, ...option.querySelectorAll("*")])
          if (spills(text)) cut.push(`option: ${label(option)}`);
    const sidewaysPanels = [...document.body.querySelectorAll("*")]
      .filter((element) => {
        const overflow = getComputedStyle(element).overflowX;
        return (
          (overflow === "auto" || overflow === "scroll") &&
          element.scrollWidth > element.clientWidth + 1
        );
      })
      .map((element) => element.getAttribute("data-slot") ?? element.tagName);
    // Every name is on the screen whole, for a screen reader if not for the eye.
    const text = document.body.textContent ?? "";
    const missing = names.filter((name) => !text.includes(name));
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      sidewaysPanels,
      pastWindow: [...new Set(pastWindow)],
      cut: [...new Set(cut)],
      missing,
    };
  }, names);
}

const CLEAN: Awaited<ReturnType<typeof measured>> = {
  sideways: false,
  sidewaysPanels: [],
  pastWindow: [],
  cut: [],
  missing: [],
};

describe.skipIf(!asked)("a long name holds its header or select", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of [WIDE, PHONE]) {
          test(`${screen.name} in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(screen, engine, theme, window);
            try {
              const shot = async (suffix: string) => {
                if (!shots) return;
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `${screen.name}${suffix}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              };
              await page.evaluate(() => scrollTo(0, 0));
              await shot("");
              const closed = await measured(page, screen.names);
              let listed = CLEAN;
              if (screen.list) {
                await screen.list(page);
                await style(page);
                await still(page);
                await shot("-list");
                listed = await measured(page, screen.names);
              }
              // A Bot's page reads a good deal beside its title (its routines, apps, conversations);
              // those reads answer "not found" here and their sections say so, which is still a
              // layout to hold. Only the reads behind the names measured are answered.
              expect({ closed, listed }).toEqual({
                closed: CLEAN,
                listed: CLEAN,
              });
            } finally {
              await page.close();
            }
          }, 60_000);
        }
});
