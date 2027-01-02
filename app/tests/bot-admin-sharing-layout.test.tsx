import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import {
  botAccessCheckOf,
  botAccessCheckPath,
  botAccessOf,
  botAccessPath,
  viewerAccessOf,
} from "./bot-access-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's Sharing tab in Bot Admin, in a real browser: Shared with (the locked owner, a team and a
 * person each with their role, Add people or teams, and the count beside the heading), the owner
 * being changed, and Check someone's access with each source and the most permissive result.
 *
 * Drawn from teams-screens.fixture.tsx (the real Sharing page in its frame), the server's answers at
 * the API's addresses as the spec has them. Each screen at a phone's width and a desktop window's,
 * light and dark: nothing scrolls sideways and every control is inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-sharing-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as bot-admin-sharing-<screen>-<engine>-<theme>-<width>.png.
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

const MAYA = { id: "maya", name: "Maya Chen", email: "maya@example.test" };
const MEMBERS = [
  { id: "ana", email: "a@example.test", name: "Ana Ruiz" },
  { id: "bo", email: "bo@example.test", name: "Bo Lind" },
  MAYA,
].map((one) => ({
  ...one,
  image: null,
  role: "member" as const,
  joinedAt: "2026-11-01T09:00:00.000Z",
  removable: true,
  assignableRoles: [],
}));

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "expenses",
  name: "Expenses",
  mine: true,
  canManage: true,
  visibility: "private" as const,
  systemOwned: false,
  viewerAccess: viewerAccessOf("owner"),
};

const ACCESS = botAccessOf("expenses");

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
      botAdmin: true,
    };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...MAYA, role: "member" }),
      openbotVersion: "v1.0.3",
    };
  if (path === `${ORGANIZATION}/members`) {
    const typed = (query.get("search") ?? "").toLowerCase();
    return {
      members: MEMBERS.filter(
        (one) =>
          one.email.includes(typed) || one.name.toLowerCase().includes(typed),
      ),
      nextCursor: null,
    };
  }
  if (path === `${ORGANIZATION}/teams`)
    return { teams: [], canCreate: false, nextCursor: null };
  if (path === `${ORGANIZATION}/bots`) return { bots: [BOT], nextCursor: null };
  if (path === `${ORGANIZATION}/team-bots`)
    return { teamBots: [], nextCursor: null };
  if (path === `${ORGANIZATION}/bots/expenses`) return { bot: BOT };
  if (path === botAccessPath("expenses")) return ACCESS;
  if (path === botAccessCheckPath("expenses"))
    return botAccessCheckOf(query.get("userId") ?? "");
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

/** What was just opened, styled and still, so the next press lands where a person's would. */
async function settle(page: Page) {
  await style(page);
  await still(page);
}

/** One state of the tab, and what the person does to reach it. */
type Screen = { name: string; ready: (page: Page) => Promise<unknown> };

const SCREENS: Screen[] = [
  {
    name: "shared-with",
    ready: (page) =>
      page
        .getByRole("button", { name: "Remove access for Ana Ruiz" })
        .waitFor(),
  },
  {
    name: "change-owner",
    ready: async (page) => {
      await page.getByRole("button", { name: "Change owner" }).click();
      await settle(page);
      await page
        .getByRole("combobox", { name: "New owner's name or email" })
        .fill("bo");
      await page.getByRole("option", { name: /^Bo Lind,/ }).waitFor();
    },
  },
  {
    name: "check-access",
    ready: async (page) => {
      const field = page.getByRole("combobox", {
        name: "Name or email",
        exact: true,
      });
      await field.scrollIntoViewIfNeeded();
      await field.fill("ana");
      const ana = page.getByRole("option", { name: /^Ana Ruiz,/ });
      await ana.waitFor();
      await settle(page);
      await ana.click();
      // Exact: "Remove access for Ana Ruiz" on her Shared with row holds these words too.
      const rows = page.getByLabel("Access for Ana Ruiz", { exact: true });
      await rows.waitFor();
      await rows.scrollIntoViewIfNeeded();
    },
  },
];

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
        return route.fulfill({ json: ACCESS });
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
  await page
    .getByRole("button", { name: "Remove access for Ana Ruiz" })
    .waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  await screen.ready(page);
  await settle(page);
  // Styled, a popup measures itself again and may draw classes it had not drawn yet.
  await settle(page);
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
        getComputedStyle(element).visibility !== "hidden"
      );
    };
    const cut = [
      ...document.querySelectorAll(
        "main button, main input, main [role=combobox], [role=listbox] [role=option]",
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

describe.skipIf(!asked)("a Bot's Sharing tab in Bot Admin", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const width of WIDTHS)
        test(`${screen.name} fits in ${engine} at ${width}px`, async () => {
          for (const theme of shots ? THEMES : []) {
            const page = await open(screen, engine, theme, width);
            try {
              mkdirSync(shots as string, { recursive: true });
              await page.screenshot({
                path: join(
                  shots as string,
                  `bot-admin-sharing-${screen.name}-${engine}-${theme}-${width}.png`,
                ),
                fullPage: true,
              });
            } finally {
              await page.close();
            }
          }
          const page = await open(screen, engine, "light", width);
          try {
            expect(await measured(page)).toEqual({ sideways: false, cut: [] });
            // The owner's row is locked, and the count reads as people say it.
            await expectSettled(() =>
              page
                .getByRole("button", { name: /Remove access for Maya/ })
                .count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByText("1 team, 1 person").count(),
            ).toBe(1);
          } finally {
            await page.close();
          }
        }, 180_000);
});
