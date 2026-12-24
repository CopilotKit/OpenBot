import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { Bot } from "@/lib/api/generated/model";
import { answerAccountMenu, ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  overviewResponse,
} from "./admin-settings-api";
import { type AppsFixture, answerAppsApi } from "./apps-api";
import { approvalInboxResponse, TODAY_INBOX } from "./approvals-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, BOTS_PATH } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  connectionPage,
  MY_CONNECTIONS_PATH,
  sharedConnectionPath,
  sharedConnectionResponse,
} from "./connections-api";
import catalogues from "./fixtures/composio-action-names.json";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { SKILLS_PATH, skillsResponse } from "./skills-api";
import { browserBuild } from "./browser-bundle";

/**
 * The Admin screens that list an app's actions for a person to choose from hold their layout, wide
 * and on a phone, in light and dark, with each action named in words and a search over them.
 *
 * FOUND IN DOGFOODING (9 Dec 2026): pickers listed hundreds of raw action names as one flat list.
 * An app's Tools list and its Grant tools dialog, one tool's page, a Bot's switches for an app, What
 * would happen's Tool chip and a skill's tools are drawn in a real browser, in Admin's real frame,
 * with GitHub's actions as Composio lists them: the page never scrolls sideways, every control is
 * whole inside the window, a row's actions never sit on its words, a dialog and a popup stay inside
 * the window, nothing says it couldn't load, and no stored name (`GITHUB_…`) is on screen.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/readable-actions-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-<engine>-<theme>-<width>.png, before the
 * checks, so a checkout from before the change can be drawn beside it.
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
const GITHUB = "composio-github";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const bot = (id: string, name: string, title: string): Bot => ({
  id,
  name,
  title,
  roleDescription: "",
  avatarSeed: id,
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
});
const BOTS = [
  bot("helpdesk", "Helpdesk", "Answers support tickets"),
  bot("research", "Research", "Reads the market"),
];

type Recorded = { slug: string; name: string; description?: string };
/** GitHub's actions as Composio lists them, a few of them writes. */
const RECORDED = (catalogues.apps as Record<string, Recorded[]>)[GITHUB] ?? [];
const writes = (slug: string) =>
  /_(CREATE|DELETE|UPDATE|ADD|REMOVE|SET|ACCEPT|CANCEL|APPROVE)_/.test(slug);
const TOOLS = RECORDED.map((action) => ({
  name: action.slug,
  description: action.description ?? "",
  effect: writes(action.slug) ? ("write" as const) : ("read" as const),
  grantedTo: action.slug.startsWith("GITHUB_DOWNLOAD_") ? ["helpdesk"] : [],
}));

const APPS: AppsFixture = {
  catalogue: [],
  servers: [
    {
      id: GITHUB,
      title: "GitHub",
      vendor: "GitHub",
      url: "https://backend.composio.dev/mcp/github",
      summary: "Issues, pull requests and workflow runs.",
      docsUrl: "",
      provenance: "first-party",
      hasCredential: true,
      toolsRefreshedAt: null,
      lastError: null,
      addedBy: "dana",
      dynamicClient: false,
      authScheme: null,
      accountMode: null,
      sharedVendorConnected: false,
      ownerGrants: "any",
      ownerGrantsChosen: null,
      withdrawn: [],
      tools: TOOLS,
    },
  ],
  botsMayCallBack: true,
  redirectUri: "https://openbot.example/callback",
  composioConfigured: true,
  provider: "composio",
  authorizesPerAction: false,
};

/** What would happen, on GitHub, handed over in the address as Audit hands it over. */
const ACTION = {
  bot: "helpdesk",
  person: "dana",
  group: "",
  initiator: "person",
  surface: "app",
  app: GITHUB,
  tool: "GITHUB_DOWNLOAD_WORKFLOW_RUN_LOGS",
  intent: "",
  host: "",
  label: "",
  command: "",
  file: "",
};
const VOCABULARY = {
  bots: [{ id: "helpdesk", name: "Helpdesk", owner: "dana" }],
  people: [
    {
      id: "dana",
      name: "Dana Whitfield",
      email: "dana.whitfield@northwind.example",
    },
  ],
  groups: [],
  teams: [],
  apps: [
    {
      id: GITHUB,
      name: "GitHub",
      tools: TOOLS.map((tool) => ({
        name: tool.name,
        effect: tool.effect,
        destructive: false,
      })),
    },
  ],
};
const WHAT_IF = `/admin/what-if?action=${encodeURIComponent(
  JSON.stringify(JSON.stringify(ACTION)),
)}`;

const json = (body: unknown) => Response.json(body);

/** What the API answers for one request, or undefined for an address these screens never ask. */
function answer(
  method: string,
  url: URL,
  body: string | null = null,
): Response | undefined {
  const path = url.pathname;
  if (method === "POST") {
    if (path === `${BOTS_PATH}/read`)
      return answerBotsList(
        url.href,
        { method, body: body ?? "{}" },
        { visible: BOTS, hidden: [] },
      );
    if (path === `${ORGANIZATION}/members/read`)
      return json({
        members: VOCABULARY.people.map((person) => ({
          ...person,
          image: null,
          role: "admin",
          joinedAt: "2026-11-01T09:00:00.000Z",
          removable: false,
          assignableRoles: [],
        })),
      });
    return undefined;
  }
  if (method !== "GET") return undefined;
  if (path === `${ORGANIZATION}/settings/apps`)
    return json({ lockedDown: false });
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
  if (path === DEPLOYMENT_PATH)
    return deploymentResponse({
      edition: "team",
      generativeUi: true,
      builtInBots: true,
      isolatedBots: true,
    });
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "admin",
      },
      version: "v1.0.4",
    });
  if (path === `${ORGANIZATION}/what-if/vocabulary`) {
    const omit = (url.searchParams.get("omit") ?? "").split(",");
    return json({
      ...VOCABULARY,
      ...(omit.includes("bots") ? { bots: [] } : {}),
      ...(omit.includes("people") ? { people: [] } : {}),
    });
  }
  if (path === `${ORGANIZATION}/what-if/vocabulary/bots`)
    return json({
      bots: [
        {
          id: "helpdesk",
          name: "Helpdesk",
          owner: {
            id: "dana",
            name: "Dana Whitfield",
            email: "dana.whitfield@northwind.example",
          },
        },
      ],
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/members`)
    return json({
      members: VOCABULARY.people.map((person) => ({
        ...person,
        image: null,
        role: "admin",
        joinedAt: "2026-11-01T09:00:00.000Z",
        removable: false,
        assignableRoles: [],
      })),
      nextCursor: null,
    });
  if (/\/bots\/[^/]+\/shared-use$/.test(path))
    return json({ apps: [], pending: [] });
  if (path === `${ORGANIZATION}/apps/${GITHUB}/team-grants`)
    return json({ teams: [] });
  if (path === `${ORGANIZATION}/teams`)
    return json({ teams: [], nextCursor: null });
  if (path === sharedConnectionPath(GITHUB))
    return sharedConnectionResponse({ appId: GITHUB, connected: false });
  if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  if (path === SKILLS_PATH) return skillsResponse([]);
  return (
    overviewResponse(path, { groups: [], capabilities: [], network: [] }) ??
    answerBotsList(url.href, { method }, { visible: BOTS, hidden: [] }) ??
    answerAppsApi(url.href, { method }, APPS) ??
    // An app's Tools list reads the person's approvals to offer each action's level.
    approvalInboxResponse(url.href, TODAY_INBOX)
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "readable-actions-screens.fixture.tsx"),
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

/** One thing a person does on the way to a screen, ending on what shows it has happened. */
type Step = (page: Page) => Promise<unknown>;

type Screen = {
  name: string;
  path: string;
  steps: Step[];
  lookAt?: (page: Page) => Promise<unknown>;
};

const lookAtHeading = (name: string) => (page: Page) =>
  page
    .getByRole("heading", { name, exact: true })
    .evaluate((heading) => heading.scrollIntoView({ block: "start" }));

const toolChip = (page: Page) =>
  page.locator('[data-what-if-chip="tool"]').getByRole("button");

const SCREENS: Screen[] = [
  {
    name: "class-bot-app-actions",
    path: `/admin/plugins/${GITHUB}/bots/helpdesk`,
    steps: [
      (page) =>
        page.getByRole("heading", { name: "Reads", exact: true }).waitFor(),
    ],
    lookAt: lookAtHeading("Reads"),
  },
  {
    name: "class-bot-app-actions-search",
    path: `/admin/plugins/${GITHUB}/bots/helpdesk`,
    steps: [
      (page) =>
        page.getByRole("heading", { name: "Reads", exact: true }).waitFor(),
      async (page) => {
        await page
          .getByRole("searchbox", { name: "Search GitHub actions" })
          .fill("workflow run logs");
        await page
          .getByRole("heading", { name: "Reads", exact: true })
          .waitFor();
      },
    ],
    lookAt: lookAtHeading("Reads"),
  },
  {
    name: "class-app-tools",
    path: `/admin/plugins/${GITHUB}`,
    steps: [
      (page) =>
        page.getByRole("heading", { name: "Tools", exact: true }).waitFor(),
    ],
    lookAt: lookAtHeading("Tools"),
  },
  {
    name: "class-grant-tools",
    path: `/admin/plugins/${GITHUB}`,
    steps: [
      (page) => page.getByRole("button", { name: "Grant tools…" }).waitFor(),
      async (page) => {
        await page.getByRole("button", { name: "Grant tools…" }).click();
        await page.getByRole("dialog", { name: "Grant tools" }).waitFor();
      },
    ],
  },
  {
    name: "class-tool-page",
    path: `/admin/plugins/${GITHUB}/tools/GITHUB_DOWNLOAD_WORKFLOW_RUN_LOGS`,
    steps: [
      (page) =>
        page
          .getByRole("heading", { name: "What it does", exact: true })
          .waitFor(),
    ],
  },
  {
    name: "class-what-if-tool",
    path: WHAT_IF,
    steps: [
      (page) => toolChip(page).waitFor(),
      async (page) => {
        await toolChip(page).click();
        await page.locator("[role=listbox], [role=menu]").first().waitFor();
      },
      // Once styled, a key down and back up: the list keeps the chosen tool in view.
      async (page) => {
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowUp");
      },
    ],
  },
  {
    name: "class-skill-tools",
    path: "/admin/skills/new",
    steps: [
      (page) => page.getByRole("button", { name: /^GitHub/ }).waitFor(),
      async (page) => {
        await page.getByRole("button", { name: /^GitHub/ }).click();
        await page.getByRole("dialog", { name: "GitHub" }).waitFor();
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
  await screen.lookAt?.(page);
  await still(page);
  return { page, unanswered };
}

/**
 * What a person would see wrong: sideways scroll, a control cut off, words under a row's actions, a
 * dialog or a popup off the window, a line saying something couldn't load, a stored name on screen.
 */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const whole = (rect: DOMRect) =>
      inside(rect) && rect.top >= 0 && rect.bottom <= innerHeight + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== "hidden" &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const dialog = document.querySelector("[data-slot=dialog-content]");
    const scope: Element = dialog ?? document.body;
    const controls = [
      ...scope.querySelectorAll(
        "button, a, input, textarea, [role=combobox], [role=checkbox], [role=switch]",
      ),
    ].filter(shown);
    const cut = controls
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of scope.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    const box = dialog?.getBoundingClientRect();
    const popups = [
      ...document.querySelectorAll("[role=menu], [role=listbox]"),
    ].filter(shown);
    // The tool's own page names its stored name once, on a row of its own.
    const stored = [
      ...document.body.innerText.matchAll(/\bGITHUB_[A-Z_]+\b/g),
    ].map((match) => match[0]);
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      dialogInside: box ? whole(box) : true,
      popupInside: popups.every((popup) =>
        whole(popup.getBoundingClientRect()),
      ),
      alerts: [...document.querySelectorAll("[role=alert]")]
        .filter(shown)
        .map((alert) => alert.textContent?.trim() ?? ""),
      storedNames: [...new Set(stored)].length,
    };
  });
}

describe.skipIf(!asked)("the screens that list an app's actions", () => {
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
                dialogInside: true,
                popupInside: true,
                alerts: [],
                storedNames: screen.name === "class-tool-page" ? 1 : 0,
                unanswered: [],
              });
            } finally {
              await page.close();
            }
          }, 60_000);
        }
});
