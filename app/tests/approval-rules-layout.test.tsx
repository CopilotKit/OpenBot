import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { Bot } from "@/lib/api/generated/model";
import type { RuleBehaviour } from "@/lib/approvals";
import { answerAccountMenu, ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import { APPS_PATH, appBody } from "./apps-api";
import { approvalInboxResponse, type TestInbox } from "./approvals-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, BOTS_PATH, botResponse } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Every list of approval rules in a real browser: Admin → Approvals' organization rules, Settings →
 * Approvals' rules for every Bot (the organization's among them, locked) and for other Bots, and one
 * Bot's Approvals. Each rule row has a behaviour select, and the rows an admin or a person may change
 * have a Remove button beside it. On a phone the longest behaviour, "Ask before taking action
 * (organization rule)", and Remove once ran off the right edge of the row and the window, and Remove
 * was cut in half, and a rule's line broke inside plain words ("for E / xpense Review"). Nothing
 * may run past its row, the window or a scrolling panel, no select's words may be cut off, and only
 * a site or an address may break inside itself, wide and on a phone, in light and dark, with as
 * many rules as an organization keeps and every behaviour among them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-rules-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-<engine>-<theme>-<width>.png, scrolled to
 * its rules.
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

const BEHAVIOURS: RuleBehaviour[] = [
  "ask",
  "allow",
  "pre_approved",
  "hand_off",
];

/** What rules are written about, as OpenBot names the tools: an app's, the computer's, a site's. */
const TOOLS = [
  "composio-gmail/GMAIL_SEND_EMAIL",
  "composio-googledrive/*",
  "firecrawl/firecrawl_scrape",
  "computer_click",
  "composio-salesforce/SALESFORCE_UPDATE_OPPORTUNITY_WITH_ALL_RELATED_CONTACT_ROLES",
  "host/*",
  "composio-notion/NOTION_CREATE_PAGE",
  "computer_type",
];
const SCOPES = [
  "*",
  "*.example.com",
  "https://例え.テスト/経費精算/申請書/二〇二六年十一月分/承認待ち一覧?部署=営業本部",
  "billing.northwind-partners.example",
];
const EFFECTS = ["*", "write", "read", "destructive", "delegate"];

const BOTS: Bot[] = [
  bot("general", "General Assistant for the Northwind Finance Operations Team"),
  bot("expenses", "Expense Review"),
  bot("research", "Researcher"),
];

function bot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: "",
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

/** `count` rules, every behaviour, tool, target and kind of action among them. */
function rules(
  prefix: string,
  count: number,
  botIds: readonly string[],
  account = false,
) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    botId: botIds[index % botIds.length] as string,
    toolRef: TOOLS[index % TOOLS.length] as string,
    effect: EFFECTS[index % EFFECTS.length] as string,
    scope: SCOPES[index % SCOPES.length] as string,
    behaviour: BEHAVIOURS[index % BEHAVIOURS.length] as RuleBehaviour,
    ...(account && index % 3 === 0
      ? {
          account:
            "finance.operations.shared.mailbox@northwind-partners.example",
        }
      : {}),
  }));
}

const INBOX: TestInbox = {
  enabled: false,
  // Rules for every Bot, for each Bot, for a Bot pattern, and for a Bot no longer here.
  rules: [
    ...rules("mine", 48, ["*", "expenses", "general", "research-*"], true),
    ...rules("gone", 4, ["bot-deleted-last-week"]),
  ],
  teamRules: rules("org", 64, ["*", "expenses", "*", "general"]),
  preferences: { enabled: false, autoReview: false, hostCommands: "ask" },
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "allow",
  },
};

const json = (body: unknown) => Response.json(body);

/** What the API answers for one request, or undefined for an address these screens never ask. */
function answer(method: string, url: URL): Response | undefined {
  const path = url.pathname;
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
  if (path === `${ORGANIZATION}/shared-use-requests`)
    return json({ sharedUseRequests: [], nextCursor: null });
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  // The deployment's apps, which a rule naming an app reads its name from (OpenBot's own Firecrawl
  // keeps its own name whatever the list says).
  if (path === APPS_PATH)
    return json({
      apps: [
        appBody({
          id: "firecrawl",
          title:
            "Firecrawl web scraping for the Northwind finance research desk",
          url: "https://mcp.firecrawl.example/mcp",
          provenance: "custom",
          tools: [{ name: "firecrawl_scrape" }],
        }),
      ],
      nextCursor: null,
    });
  // Settings' sidebar: Setup with nothing left to do, and the one organization.
  if (path === SETUP_CHECKLIST_PATH)
    return setupChecklistResponse({ audience: "admin", rows: [] });
  if (path === "/api/v2/people/me/organizations")
    return json({
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "owner",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/reviewer-guidance`)
    return json({ guidance: null });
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
  const expenses = BOTS.find((one) => one.id === "expenses");
  if (path === `${BOTS_PATH}/expenses`) return botResponse(expenses);
  return (
    approvalInboxResponse(url.href, INBOX) ??
    answerBotsList(url.href, { method }, { visible: BOTS, hidden: [] }) ??
    answerAccountMenu(method, path)
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "approval-rules-layout.fixture.tsx")],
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

type Screen = {
  name: string;
  path: string;
  /** A rule row's select on the screen, waited for before it is measured and scrolled to after. */
  ready: string;
  /** How many rule rows the screen lists, each with its behaviour select. */
  rows: number;
  /** How many of them have a Remove button. */
  removable: number;
};

const forExpenses = (rule: { botId: string }) =>
  rule.botId === "*" || rule.botId === "expenses";
const mine = INBOX.rules as { botId: string }[];
const org = INBOX.teamRules as { botId: string }[];
/** The person's rules Settings lists: for every Bot, and for a Bot they can't open. */
const inSettings = mine.filter(
  (rule) => rule.botId === "*" || !BOTS.some((one) => one.id === rule.botId),
);

const SCREENS: Screen[] = [
  {
    name: "admin-organization-rules",
    path: "/admin/approvals",
    ready: "Ask before taking action (organization rule)",
    rows: org.length,
    removable: org.length,
  },
  {
    // The organization's rules locked, then the person's own for every Bot, then for other Bots.
    name: "settings-rules",
    path: "/settings/approvals",
    ready: "Ask before taking action (organization rule)",
    rows: org.length + inSettings.length,
    removable: inSettings.length,
  },
  {
    name: "bot-rules",
    path: "/bots/expenses/approvals",
    ready: "Ask before taking action (organization rule)",
    rows:
      org.filter(forExpenses).length +
      mine.filter((rule) => rule.botId === "expenses").length,
    removable: mine.filter((rule) => rule.botId === "expenses").length,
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
      const response = answer(request.method(), url);
      if (!response) unanswered.push(`${request.method()} ${path}`);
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
  const first = page.getByRole("combobox", { name: /^Behaviour for / }).first();
  await first.waitFor().catch(async (error) => {
    // What the page drew instead, to say why.
    console.error(await page.evaluate(() => document.body.innerText));
    throw error;
  });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await page.getByText(screen.ready).first().scrollIntoViewIfNeeded();
  await still(page);
  return { page, unanswered };
}

/**
 * What a person would see wrong, on every rule row however far down the page: a control past its
 * row or the window, a select whose words are cut off, a panel that scrolls sideways.
 */
async function measured(page: Page) {
  return page.evaluate(() => {
    const drawn = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const name = (element: Element) =>
      element.getAttribute("aria-label") ||
      element.textContent?.trim() ||
      element.tagName;
    const rows = [...document.body.querySelectorAll("[data-slot=item]")].filter(
      (row) =>
        drawn(row) &&
        row.querySelector("[aria-label^='Behaviour for ']") !== null,
    );
    const cut: string[] = [];
    const outside: string[] = [];
    for (const row of rows) {
      const card = row.getBoundingClientRect();
      for (const control of row.querySelectorAll(
        "button, [role=combobox], a, input",
      )) {
        // The select's own input carries its value for a form and is never seen or reached.
        if (!drawn(control) || control.closest("[aria-hidden=true]")) continue;
        if (control instanceof HTMLInputElement && control.tabIndex < 0)
          continue;
        const rect = control.getBoundingClientRect();
        if (rect.left < -0.5 || rect.right > innerWidth + 0.5)
          cut.push(name(control));
        if (rect.left < card.left - 0.5 || rect.right > card.right + 0.5)
          outside.push(name(control));
      }
    }
    // A select's words that run past it, cut off with nothing to say so.
    const clipped = [
      ...document.body.querySelectorAll("[data-slot=select-value]"),
    ]
      .filter(drawn)
      .filter((value) => {
        const box = value.getBoundingClientRect();
        const trigger = value
          .closest("[data-slot=select-trigger]")
          ?.getBoundingClientRect();
        return (
          value.scrollWidth > value.clientWidth + 1 ||
          (trigger !== undefined && box.right > trigger.right + 0.5)
        );
      })
      .map((value) => value.textContent?.trim() ?? "");
    // A title or a description cut off inside a rule's row.
    for (const row of rows)
      for (const text of row.querySelectorAll(
        "[data-slot=item-title], [data-slot=item-description]",
      ))
        if (drawn(text) && text.scrollWidth > text.clientWidth + 1)
          clipped.push(text.textContent?.trim() ?? "");
    // A plain word in a rule's line split over two lines ("for E / xpense Review"): only a site, a
    // folder or an address, which has nowhere else to break, may break inside itself.
    const brokenWords: string[] = [];
    for (const row of rows)
      for (const line of row.querySelectorAll("[data-slot=item-description]")) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? "";
          for (const word of text.matchAll(/(?<=^|\s)[A-Za-z]{2,}(?=\s|$)/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const lines = new Set(
              [...range.getClientRects()].map((rect) => Math.round(rect.top)),
            );
            if (lines.size > 1) brokenWords.push(word[0]);
          }
        }
      }
    // Any panel the page scrolls in that would scroll sideways.
    const sidewaysPanels = [...document.body.querySelectorAll("*")]
      .filter((element) => {
        const overflow = getComputedStyle(element).overflowX;
        return (
          (overflow === "auto" || overflow === "scroll") &&
          element.scrollWidth > element.clientWidth + 1
        );
      })
      .map((element) => element.getAttribute("data-slot") ?? element.tagName);
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      sidewaysPanels,
      rows: rows.length,
      removes: rows.filter((row) =>
        [...row.querySelectorAll("button")].some(
          (button) => button.textContent?.trim() === "Remove",
        ),
      ).length,
      cut,
      outside,
      clipped,
      brokenWords,
      alerts: [...document.querySelectorAll("[role=alert]")]
        .filter(drawn)
        .map((alert) => alert.textContent?.trim() ?? ""),
    };
  });
}

describe.skipIf(!asked)("every list of approval rules holds its row", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of [WIDE, PHONE]) {
          test(`${screen.name} in ${engine}, ${theme}, ${window.width}px`, async () => {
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
                // And the last rule a person can remove, at the end of the list.
                const remove = page.getByRole("button", { name: "Remove" });
                if ((await remove.count()) > 0) {
                  await remove.last().scrollIntoViewIfNeeded();
                  await still(page);
                  await page.screenshot({
                    path: join(
                      shots,
                      `${screen.name}-end-${engine}-${theme}-${window.width}.png`,
                    ),
                  });
                }
              }
              expect({ ...(await measured(page)), unanswered }).toEqual({
                sideways: false,
                sidewaysPanels: [],
                rows: screen.rows,
                removes: screen.removable,
                cut: [],
                outside: [],
                clipped: [],
                brokenWords: [],
                alerts: [],
                unanswered: [],
              });
            } finally {
              await page.close();
            }
          }, 60_000);
        }
});
