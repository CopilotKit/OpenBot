import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { BotSharing } from "@/lib/api/generated/model";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { lifecycleOf } from "./bots-api";
import {
  answerGroupRead,
  conversationPage,
  type GroupFixture,
} from "./conversations-api";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { waitingRequests } from "./settings-tool-cards-bot-sharing.calls";

/**
 * Bot Admin's sharing in a real browser: the Bot's Overview page as it is today and with its
 * Sharing section, each gear's popover, a person's popover, a shared conversation read at Read only
 * and one kept private by its starter, and the two chat cards. Each at a desktop window's width,
 * light and dark: nothing scrolls sideways and every control in a popover is inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-sharing-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved as bot-admin-sharing-<screen>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const WIDTH = 1280;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const ME = {
  id: "morgan",
  name: "Morgan Reyes",
  email: "morgan@northwind.example",
};

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "atlas",
  name: "Atlas",
  title: "Freight planning",
  roleDescription: "Plans freight and forecasts lanes for the operations team.",
  avatarSeed: "atlas",
  mine: true,
  canManage: true,
  withheld: false,
  hidden: false,
  pinned: false,
  visibility: "private" as const,
};

const BASE: BotSharing = {
  botId: "atlas",
  shareConversations: true,
  shareLearning: false,
  conversationAudience: "everyone",
  defaultConversationLevel: "read",
  defaultLearning: { teaches: true, benefits: true },
  principals: [
    {
      principal: { type: "user", id: "raj" },
      name: "Raj Patel",
      conversationLevel: null,
      learning: { teaches: true, benefits: true },
    },
    {
      principal: { type: "team", id: "ops" },
      name: "Operations",
      conversationLevel: "read_reply",
      learning: { teaches: true, benefits: true },
    },
    {
      principal: { type: "user", id: "dana" },
      name: "Dana Whitfield",
      conversationLevel: "none",
      learning: { teaches: false, benefits: true },
    },
  ],
};

const GROUP = (access: string): GroupFixture => ({
  bots: [{ id: "atlas", name: "Atlas" }],
  people: [
    {
      userId: "dana",
      email: "dana.whitfield@northwind.example",
      name: "Dana Whitfield",
      creator: true,
    },
    { userId: ME.id, email: ME.email, name: ME.name, creator: false, access },
  ],
  messages: [
    {
      id: "m1",
      ownerUserId: "dana",
      agentId: null,
      text: "@Atlas what does Q3 look like for the Rotterdam lane?",
      status: "completed",
      createdAt: "2026-12-16T09:00:00Z",
    },
    {
      id: "m1:atlas",
      ownerUserId: "dana",
      agentId: "atlas",
      text: "Volumes are up 12% on Q2. Two carriers have capacity left in September.",
      status: "completed",
      createdAt: "2026-12-16T09:00:20Z",
    },
  ],
});

/** One state of the screens, what the server holds for it, and what the person does to reach it. */
type Screen = {
  name: string;
  path: string;
  botAdmin?: boolean;
  sharing?: BotSharing;
  access?: string;
  ready: (page: Page) => Promise<unknown>;
};

const SCREENS: Screen[] = [
  {
    name: "bot-page-today",
    path: "/bots/atlas",
    botAdmin: false,
    ready: (page) => page.getByText("Manage").first().waitFor(),
  },
  {
    name: "bot-page-sharing",
    path: "/bots/atlas",
    ready: (page) =>
      page.getByRole("switch", { name: "Share conversations" }).waitFor(),
  },
  {
    name: "conversations-everyone",
    path: "/bots/atlas",
    ready: async (page) => {
      await page
        .getByRole("button", { name: "Conversations settings per person" })
        .click();
      await page
        .getByRole("radiogroup", { name: "Who can see conversations" })
        .waitFor();
    },
  },
  {
    name: "conversations-some",
    path: "/bots/atlas",
    sharing: { ...BASE, conversationAudience: "some" },
    ready: async (page) => {
      await page
        .getByRole("button", { name: "Conversations settings per person" })
        .click();
      await page
        .getByRole("button", { name: "Conversations for Raj Patel" })
        .waitFor();
    },
  },
  {
    name: "learning",
    path: "/bots/atlas",
    sharing: {
      ...BASE,
      shareLearning: true,
      defaultLearning: { teaches: false, benefits: true },
    },
    ready: async (page) => {
      await page
        .getByRole("button", { name: "Learning settings per person" })
        .click();
      await page.getByRole("radiogroup", { name: "Teachers" }).waitFor();
    },
  },
  {
    name: "person",
    path: "/bots/atlas",
    sharing: { ...BASE, shareLearning: true },
    ready: async (page) => {
      await page.getByRole("button", { name: "Sharing for Raj Patel" }).click();
      await page.getByRole("checkbox", { name: /^Teaches/ }).waitFor();
    },
  },
  {
    name: "person-learning-off",
    path: "/bots/atlas",
    ready: async (page) => {
      await page.getByRole("button", { name: "Sharing for Raj Patel" }).click();
      await page.locator("[data-slot=sharing-off]").waitFor();
    },
  },
  {
    name: "conversation-read-only",
    path: "/group/conv-q3",
    access: "read",
    ready: (page) => page.locator("[data-slot=read-only-composer]").waitFor(),
  },
  {
    name: "conversation-read-only-people",
    path: "/group/conv-q3",
    access: "read",
    ready: async (page) => {
      await page.locator("[data-slot=read-only-composer]").waitFor();
      await page.getByRole("button", { name: /2 people/ }).click();
      await page.locator("[data-slot=read-only-tag]").waitFor();
    },
  },
  {
    name: "conversation-shared-starter",
    path: "/group/conv-q3?starter=1",
    access: "read_reply",
    ready: (page) =>
      page.getByRole("button", { name: "Keep private" }).waitFor(),
  },
  {
    name: "conversation-private",
    path: "/group/conv-q3?private=1&starter=1",
    access: "read_reply",
    ready: (page) =>
      page.getByRole("button", { name: "Share again" }).waitFor(),
  },
  {
    name: "chat-cards-sharing-read-and-approval",
    path: "/cards?calls=call-sharing-read,call-sharing-update-waiting",
    ready: (page) =>
      page
        .getByRole("link", { name: /Open sharing/ })
        .first()
        .waitFor(),
  },
  {
    name: "chat-cards-sharing-changed",
    path: "/cards?calls=call-sharing-update-done,call-sharing-set-for-done,call-sharing-refused",
    ready: (page) =>
      page
        .getByRole("link", { name: /Open sharing/ })
        .first()
        .waitFor(),
  },
  {
    name: "chat-cards-shared-conversations",
    path: "/cards?calls=call-shared-list,call-shared-join,call-shared-private",
    ready: (page) =>
      page.getByRole("link", { name: /Open shared conversations/ }).waitFor(),
  },
];

/** What the API answers for one read, or undefined for an address these screens never ask. */
async function answer(screen: Screen, path: string): Promise<unknown> {
  if (path === `${ORGANIZATION}/deployment`)
    return {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      sharedConversations: true,
      botAdmin: screen.botAdmin ?? true,
    };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...ME, role: "member" }),
      openbotVersion: "v1.2.25",
    };
  if (path === `${ORGANIZATION}/bots`) return { bots: [BOT], nextCursor: null };
  if (path === `${ORGANIZATION}/bots/atlas`) return { bot: BOT };
  if (path === `${ORGANIZATION}/team-bots`)
    return { teamBots: [], nextCursor: null };
  // The rest of the Bot's page, empty: what's under test is the sharing.
  const empty: Record<string, unknown> = {
    [`${ORGANIZATION}/bots/atlas/lifecycle`]: lifecycleOf("atlas"),
    [`${ORGANIZATION}/bots/atlas/shared-use`]: { apps: [], pending: [] },
    [`${ORGANIZATION}/settings/apps`]: { lockedDown: false },
    [`${ORGANIZATION}/check-ins`]: {
      checkIns: [],
      allowed: true,
      nextCursor: null,
    },
    [`${ORGANIZATION}/check-in-items`]: { checkInItems: [], nextCursor: null },
    [`${ORGANIZATION}/tasks`]: { tasks: [], nextCursor: null },
    [`${ORGANIZATION}/conversations`]: conversationPage([]),
    [`${ORGANIZATION}/people/me/bot-attention`]: {
      attention: [],
      lastPingId: null,
      nextCursor: null,
    },
    [`${ORGANIZATION}/routines`]: { routines: [], nextCursor: null },
    [`${ORGANIZATION}/goals`]: { goals: [], nextCursor: null },
  };
  if (path in empty) return empty[path];
  if (path === `${ORGANIZATION}/bots/atlas/sharing`)
    return screen.sharing ?? BASE;
  if (path === `${ORGANIZATION}/bots/atlas/shared-conversations`)
    return {
      conversations: [
        {
          id: "conv-q3",
          title: "Q3 freight forecast",
          startedBy: { id: "dana", name: "Dana Whitfield" },
          lastMessageAt: new Date(Date.now() - 20 * 60_000).toISOString(),
          joined: false,
          access: "read_reply",
        },
        {
          id: "conv-carriers",
          title: "Carrier rate review",
          startedBy: { id: "ana", name: "Ana Souza" },
          lastMessageAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
          joined: true,
          access: "read",
        },
      ],
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/conversations/conv-q3`)
    return {
      conversation: {
        id: "conv-q3",
        title: "Q3 freight forecast",
        botIds: ["atlas"],
        shared: true,
      },
    };
  const group = answerGroupRead(
    `${ORIGIN}${path}`,
    undefined,
    "conv-q3",
    GROUP(screen.access ?? "read"),
  );
  if (group) return group.json();
  const approvals = approvalInboxResponse(path, {
    enabled: true,
    requests: screen.path.startsWith("/cards") ? waitingRequests() : [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals.json();
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-admin-sharing.fixture.tsx")],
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

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  const type: BrowserType = playwright.chromium;
  browser = await type.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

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

async function open(screen: Screen, theme: Theme): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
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
      if (route.request().method() !== "GET")
        return route.fulfill({ status: 204 });
      const body = await answer(screen, path);
      if (body === undefined) console.log(`unanswered ${path}`);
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
  await page.locator("#root > *").first().waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  await screen.ready(page);
  await style(page);
  await still(page);
  await style(page);
  await still(page);
  return page;
}

async function measured(page: Page) {
  return page.evaluate(() => {
    const cut = [
      ...document.querySelectorAll(
        "[role=dialog] button, [role=dialog] [role=checkbox], [role=dialog] [role=radio], [role=menu] [role=menuitemradio]",
      ),
    ]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 &&
          (rect.left < -0.5 ||
            rect.right > innerWidth + 0.5 ||
            rect.bottom > innerHeight + 0.5)
        );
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

describe.skipIf(!asked)("Bot Admin's sharing screens", () => {
  for (const screen of SCREENS)
    test(`${screen.name} fits in the window`, async () => {
      for (const theme of THEMES) {
        const page = await open(screen, theme);
        try {
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `bot-admin-sharing-${screen.name}-${theme}.png`,
              ),
              fullPage: screen.path.startsWith("/bots/"),
            });
          }
          expect(await measured(page)).toEqual({ sideways: false, cut: [] });
        } finally {
          await page.close();
        }
      }
    }, 180_000);
});
