import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { deploymentBody, overviewResponse } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import {
  CALLS,
  PAYROLL_REPLAY,
  waitingRequests,
} from "./settings-tool-cards-governance.calls";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The governance tools' cards hold their layout in a conversation, and read as the screens they come
 * from, in light and dark, wide and at a phone's width, in Chromium and WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-governance.fixture.tsx):
 * approval rules read, drafted, loosened and tightened; boundaries listed, drafted with what they'd
 * have stopped, added and put in trial mode; what would happen; and activity, a Bot's work and bug
 * reports. A change that waits leads with which way it moves protection. Beside them, the screens:
 * Admin's Approvals, Boundaries and a rule's page, What would happen, Activity, Computers' Network,
 * Bug reports and a Bot's Activity.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-governance-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <screen>-<engine>-<theme>-<width>.png.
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

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};
const BOT = getGetBotResponseMock().bot;

/** The organization's approval rules and settings, as the Approvals screen reads them. */
const INBOX = {
  requests: waitingRequests(),
  teamRules: [
    {
      id: "r1",
      botId: "*",
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      effect: "*",
      scope: "*",
      behaviour: "ask",
    },
    {
      id: "r2",
      botId: "atlas",
      toolRef: "*",
      effect: "*",
      scope: "payroll.northwind.example",
      behaviour: "hand_off",
    },
    {
      id: "r3",
      botId: "*",
      toolRef: "composio-googledrive/GOOGLEDRIVE_DOWNLOAD_FILE",
      effect: "read",
      scope: "*",
      behaviour: "allow",
    },
  ],
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "ask",
    actionKinds: {
      sending: "ask",
      publishing: "ask",
      payments: "hand_off",
      security_settings: "ask",
      credentials: "hand_off",
    },
  },
};

const PAYROLL_CEDAR =
  'forbid (principal, action == OpenBot::Action::"navigate", resource)\nwhen { context.page.host like "pay*.northwind.example" };';

const boundaryRule = (
  id: string,
  name: string,
  description: string,
  cedar: string,
  effect: "forbid" | "permit" = "forbid",
) => ({
  id,
  effect,
  language: "cedar",
  cedar,
  cel: null,
  name,
  description,
  english: description,
  englishFrom: "description",
  conversion: null,
});

const BOUNDARY_RULES = [
  boundaryRule(
    "rule_abc",
    "No payments",
    "Stops Bots paying for anything.",
    'forbid (principal, action, resource) when { context.intent == "pay" };',
  ),
  boundaryRule(
    "rule_payroll",
    "Keep Bots off the payroll site",
    "Stops a Bot opening the payroll site.",
    PAYROLL_CEDAR,
  ),
  {
    ...boundaryRule(
      "rule_else",
      "",
      "",
      "permit (principal, action, resource);",
      "permit",
    ),
    name: null,
    description: null,
    english: null,
    englishFrom: null,
  },
];

/** The replay a rule's page asks for: what the payroll rule stopped, as the API answers it. */
const REPLAY = {
  scanned: PAYROLL_REPLAY.scanned,
  wouldRefuse: 0,
  wouldAllow: PAYROLL_REPLAY.changes.length,
  unchanged: PAYROLL_REPLAY.scanned - PAYROLL_REPLAY.changes.length,
  changes: PAYROLL_REPLAY.changes.map((change, index) => ({
    id: `evt_payroll_${index}`,
    createdAt: change.when,
    kind: "computer",
    action: index === 1 ? "computer_click" : "computer_navigate",
    bot: change.bot,
    page: change.page,
    element: index === 1 ? { role: "button", name: "Approve run" } : null,
    command: null,
    file: null,
    initiator: { kind: "person", id: DANA.id },
    was: "refused",
    would: "allowed",
    rule: null,
    ruleId: null,
    reason: "Allowed.",
  })),
};

/** Activity's rows, as the trail records them. */
const TRAIL = [
  {
    id: "evt_1",
    actorUserId: null,
    initiatorKind: "routine",
    initiatorId: "routine_1",
    eventType: "computer.action_refused",
    targetType: "agent",
    targetId: "scout",
    payload: {
      action: "computer_click",
      element: { role: "button", name: "Send" },
      decision: {
        allowed: false,
        mode: "enforce",
        rule: PAYROLL_CEDAR,
        ruleId: "rule_payroll",
        ruleName: "Keep Bots off the payroll site",
      },
    },
    createdAt: "2026-12-06T09:14:00.000Z",
  },
  {
    id: "evt_2",
    actorUserId: DANA.id,
    initiatorKind: "person",
    initiatorId: null,
    eventType: "computer.action_allowed",
    targetType: "agent",
    targetId: "atlas",
    payload: { action: "computer_navigate", page: "https://northwind.example" },
    createdAt: "2026-12-06T08:52:00.000Z",
  },
];

const NETWORK = [
  {
    scopeKind: "organization",
    scopeId: "",
    mode: "allowlist_only",
    rules: [{ type: "domain", value: "github.com" }],
    locked: true,
    updatedBy: DANA.email,
    updatedAt: "2026-12-01T09:00:00.000Z",
  },
  {
    scopeKind: "team",
    scopeId: "team_emea",
    mode: "defaults_plus_allowlist",
    rules: [
      { type: "domain", value: "salesforce.com" },
      { type: "domain", value: "*.hubspot.com" },
      { type: "domain", value: "linkedin.com" },
    ],
    locked: false,
    updatedBy: DANA.email,
    updatedAt: "2026-12-01T09:00:00.000Z",
  },
];

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return deploymentBody({ edition: "team" });
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === `${ORGANIZATION}/bots`)
    return {
      bots: [
        { ...BOT, id: "atlas", name: "Atlas" },
        { ...BOT, id: "scout", name: "Scout" },
      ],
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/shared-use-requests`)
    return { sharedUseRequests: [], nextCursor: null };
  if (path === `${ORGANIZATION}/reviewer-guidance`)
    return { guidance: "Ask before any deal over $100,000." };
  if (path === `${ORGANIZATION}/boundaries`)
    return {
      mode: "enforce",
      rules: BOUNDARY_RULES,
      deny: [],
      allow: [],
      labels: {},
    };
  if (path === `${ORGANIZATION}/boundaries/replay`) return REPLAY;
  if (path === `${ORGANIZATION}/audit-events`)
    return { auditEvents: TRAIL, nextCursor: null };
  if (path === `${ORGANIZATION}/members`)
    return {
      members: [
        {
          ...DANA,
          image: null,
          role: "admin",
          joinedAt: "2026-11-01T09:00:00.000Z",
          removable: false,
          assignableRoles: [],
        },
      ],
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/teams`)
    return {
      teams: [
        {
          id: "team_emea",
          name: "Sales EMEA",
          description: null,
          parentTeamId: null,
          source: "openbot",
          memberCount: 3,
          role: null,
          canManage: true,
          canMove: true,
          canDelete: true,
          createdAt: "2026-11-15T09:12:40.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  return undefined;
}

async function overview(path: string): Promise<unknown> {
  const response = overviewResponse(path, { network: NETWORK });
  return response ? await response.json() : undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-governance.fixture.tsx"),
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
  /** A card scene, held to the layout. Otherwise a screen drawn only to be looked at beside it. */
  cards?: boolean;
};

/** Each scene's waiting approvals, by title, and the protection each leads with. */
const WAITING: Record<string, { title: string; protection: string }[]> = {
  approvals: [{ title: "Add an approval rule", protection: "loosens" }],
  allows: [
    {
      title: "Turn off something you allowed in a conversation",
      protection: "tightens",
    },
  ],
  skip: [{ title: "Turn on Skip approvals", protection: "loosens" }],
  "read-only": [
    {
      title: "Make a connector read-only for everyone's Bots",
      protection: "tightens",
    },
  ],
  boundaries: [
    { title: "Add a boundary", protection: "tightens" },
    { title: "Turn on trial mode for boundaries", protection: "loosens" },
  ],
};

const scene = (name: string, ready: string): Screen => ({
  name: `cards-${name}`,
  path: `/conversation/${name}`,
  cards: true,
  ready: async (page) => {
    await page.getByText(ready).first().waitFor();
    if (WAITING[name])
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor();
  },
});

const SCREENS: Screen[] = [
  scene("approvals", "Make shared Bots ask again before they use your apps."),
  scene("allows", "Allowed in your conversations"),
  scene("skip", "And have Scout ask me again."),
  scene(
    "boundaries",
    "It would have stopped 3 of the last 240 recorded actions.",
  ),
  scene("what-if", "It asks first: Approvals decides."),
  scene("activity", "Report #41 · Sam Ortiz · Nov 30, 2026"),
  scene("read-only", "Make Google Calendar read-only for everyone's Bots."),
  {
    name: "admin-approvals",
    path: "/admin/approvals",
    ready: (page) => page.getByText("Organization rules").first().waitFor(),
  },
  {
    name: "admin-boundaries",
    path: "/admin/boundaries",
    ready: (page) => page.getByText("No payments").waitFor(),
  },
  {
    name: "admin-boundary-rule",
    path: "/admin/boundaries/rule_payroll",
    ready: (page) => page.getByText(/It stopped 3 of the last/).waitFor(),
  },
  {
    name: "admin-what-if",
    path: "/admin/what-if",
    ready: (page) => page.getByText("Not reached").waitFor(),
  },
  {
    name: "admin-activity",
    path: "/admin/audit",
    ready: (page) => page.getByText("Blocked").first().waitFor(),
  },
  {
    name: "admin-computers-network",
    path: "/admin/computers",
    ready: (page) => page.getByText(/Organization allowlist only/).waitFor(),
  },
  {
    name: "bot-activity",
    path: "/bots/scout/activity",
    ready: (page) => page.getByText("Draft the Q4 board update").waitFor(),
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
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "Europe/London",
    locale: "en-US",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const approvals = approvalInboxResponse(path, INBOX);
      if (approvals)
        return route.fulfill({
          contentType: "application/json",
          body: await approvals.text(),
        });
      const body = answer(path) ?? (await overview(path));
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
  const key = `${screen.name}-${window.width}`;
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
  return page;
}

const CARDS =
  "[data-slot=admin-change-card], [data-settings-card], [data-slot=decision-card]";

/** What a person would see wrong: sideways scroll, a control cut off, words under a control, a spill. */
async function measured(page: Page) {
  return page.evaluate((cards) => {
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
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      if (buttons.width === 0) continue;
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(cards)) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      spilling: [...new Set(spilling)],
    };
  }, CARDS);
}

describe.skipIf(!asked)(
  "the governance cards and the screens they read and change",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test.skipIf(!screen.cards && !shots)(
              `${screen.name} in ${engine}, ${theme}, ${size.width}px`,
              async () => {
                const window = screen.cards ? { ...size, height: 7400 } : size;
                const page = await open(screen, engine, theme, window);
                try {
                  if (shots) {
                    mkdirSync(shots, { recursive: true });
                    await page.screenshot({
                      path: join(
                        shots,
                        `${screen.name}-${engine}-${theme}-${size.width}.png`,
                      ),
                      fullPage: !screen.cards,
                    });
                  }
                  if (!screen.cards) return;
                  expect(await measured(page)).toEqual({
                    sideways: false,
                    cut: [],
                    overlapping: [],
                    spilling: [],
                  });
                  const name = screen.path.split("/").pop() ?? "";
                  const calls = CALLS.filter((call) => call.scene === name);
                  // Each call that answered, was refused or broke is drawn as its own card.
                  await expectSettled(() =>
                    page
                      .locator(
                        "[data-slot=admin-change-card], [data-settings-card]",
                      )
                      .count(),
                  ).toBe(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
                  // A waiting change is titled in plain words and leads with which way it moves protection.
                  const waiting = page.getByRole("region", {
                    name: "Waiting for your approval",
                  });
                  const expected = WAITING[name] ?? [];
                  await expectSettled(() => waiting.count()).toBe(
                    expected.length,
                  );
                  for (const [index, one] of expected.entries()) {
                    const region = waiting.nth(index);
                    await region.getByText(one.title).first().waitFor();
                    await expectSettled(() =>
                      region
                        .locator("[data-governance-change] > :first-child")
                        .getAttribute("data-protection"),
                    ).toBe(one.protection);
                  }
                  // Each card opens its screens with the link every settings card uses.
                  const links = await screenLinkLooks(
                    page,
                    "[data-slot=admin-change-card], [data-settings-card]",
                  );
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
              90_000,
            );
  },
);

/** Whether the person can see and press `locator`: scrolled to, and what the browser hits at its centre. */
async function reachable(locator: ReturnType<Page["locator"]>) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return hit !== null && (element === hit || element.contains(hit));
  });
}

/**
 * An approval card's choices are never folded away with what it asks, and Review N changes shows
 * every row with one press, at the window's real height.
 *
 * FOUND BY THE CONNECTOR PERMISSIONS JOURNEY (31 Dec 2026). The waiting card folded its body and its
 * choices together: at 390 × 844 the body of a change to 26 actions took the fold's height, and only
 * "Allow once" was in view, Deny under Show all. Opening Review 26 changes showed three rows over a
 * second Show all. The card scenes above are drawn in a window tall enough never to fold; these are
 * drawn at the sizes a person reads them at.
 */
describe.skipIf(!asked)(
  "the read-only approval card at a real window's height",
  () => {
    const screen = SCREENS.find((one) => one.name === "cards-read-only");
    if (!screen) throw new Error("no read-only scene");
    for (const engine of engines)
      for (const size of [WIDE, PHONE])
        test(`every choice in view and every row one press away, in ${engine}, ${size.width}px`, async () => {
          const page = await open(screen, engine, "light", size);
          try {
            const card = page
              .getByRole("region", { name: "Waiting for your approval" })
              .first();
            const choices = card.locator("[data-slot=decision-card] label");
            await expectSettled(() => choices.count()).toBeGreaterThan(1);
            const everyChoice = async () => {
              // In no folded box, and on top where each is drawn.
              await expectSettled(() =>
                card.locator("[data-folded] input[type=radio]").count(),
              ).toBe(0);
              for (const choice of await choices.all()) {
                const name = await choice.textContent();
                await expectSettled(async () => ({
                  choice: name,
                  reachable: await reachable(choice),
                })).toEqual({ choice: name, reachable: true });
              }
            };
            await everyChoice();

            await card
              .getByRole("button", { name: "Review 26 changes" })
              .click();
            await expectSettled(() =>
              card.locator("[data-testid=before-after]").count(),
            ).toBe(26);
            await page.addStyleTag({
              content: await stylesheet(
                await page.evaluate(() => [
                  ...new Set(
                    [...document.querySelectorAll("[class]")].flatMap(
                      (element) => [...element.classList],
                    ),
                  ),
                ]),
              ),
            });
            await still(page);
            // Every row, with no second Show all under what it opened.
            await expectSettled(() =>
              card.locator("[data-folded]").count(),
            ).toBe(0);
            await expectSettled(() =>
              card.getByRole("button", { name: "Show all" }).count(),
            ).toBe(0);
            expect(
              await reachable(
                card.locator("[data-testid=before-after]").last(),
              ),
            ).toBe(true);
            await everyChoice();
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `read-only-approval-open-${engine}-${size.width}.png`,
                ),
              });
          } finally {
            await page.close();
          }
        }, 90_000);
  },
);
