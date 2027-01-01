import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import type { AppsLockDownPreview, Team } from "@/lib/api/generated/model";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The three narrowings that say first who loses a connector, in a real browser, beside the lock-down
 * dialog they share the count with (open-apps-lock-down-layout.test.tsx): Keep Notion to admins?,
 * Take Notion off a team? (a Teams dialog's Save that takes a team off), Delete “Sales”?, and Take
 * Standup off a team? (a skill's Teams dialog, where the server says `skillsNarrowingPreview`). Where
 * the server says `appsNarrowingPreview` each says how many Bots lose which connectors; a long list
 * scrolls inside the dialog's body, under its title and above its buttons. Drawn in the app's
 * stylesheet, light and dark, at a laptop's width and a phone's: nothing scrolls sideways, the body
 * never runs under the buttons, and the confirm button is there to press once the count is in.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/apps-narrowing-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as narrowing-<dialog>-<state>-<engine>-<theme>-<width>.png.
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
const PREVIEW_PATH = `${ORGANIZATION}/settings/apps/narrowing-preview`;
const TEAMS_PATH = `${ORGANIZATION}/teams`;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "apps-narrowing-layout.fixture.tsx")],
    target: "browser",
    // A team's page draws its models' marks, which the app reads with Vite's `import.meta.glob`.
    plugins: [marksPlugin],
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

type Window = { width: number; height: number };
type Kind = "keep" | "teams" | "delete" | "skill";
/** `before` is a server that doesn't say `appsNarrowingPreview`: each dialog as it was. */
type State = "before" | "count" | "many" | "failed";

const MANY: AppsLockDownPreview = {
  bots: 14,
  apps: [
    { id: "github", name: "GitHub", bots: 9 },
    { id: "notion", name: "Notion", bots: 7 },
    { id: "gmail", name: "Gmail", bots: 6 },
    { id: "google-drive", name: "Google Drive", bots: 5 },
    { id: "slack", name: "Slack", bots: 4 },
    { id: "linear", name: "Linear", bots: 3 },
    { id: "hubspot", name: "HubSpot", bots: 2 },
    { id: "salesforce", name: "Salesforce Sales Cloud", bots: 2 },
    { id: "jira", name: "Jira Service Management", bots: 1 },
    { id: "confluence", name: "Confluence", bots: 1 },
    { id: "outlook", name: "Microsoft Outlook Calendar", bots: 1 },
    { id: "figma", name: "Figma", bots: 1 },
  ],
};

/** What the server answers previewAppsNarrowing with in each state, or the status it fails with. */
const PREVIEW: Record<
  Exclude<State, "before">,
  AppsLockDownPreview | number
> = {
  count: {
    bots: 3,
    apps: [{ id: "notion", name: "Notion", bots: 3 }],
  },
  many: MANY,
  failed: 500,
};

/** What previewAppsNarrowing answers for taking teams off a skill: skills, no connectors. */
const SKILL_PREVIEW: Record<
  Exclude<State, "before">,
  AppsLockDownPreview | number
> = {
  count: {
    bots: 2,
    apps: [],
    skills: [{ id: "standup", name: "Standup", bots: 2 }],
  },
  many: {
    bots: 11,
    apps: [],
    skills: [
      { id: "standup", name: "Standup", bots: 11 },
      ...MANY.apps.map((one) => ({
        ...one,
        name: `${one.name} weekly report`,
      })),
    ],
  },
  failed: 500,
};

function team(id: string, name: string): Team {
  return {
    id,
    name,
    description: null,
    parentTeamId: null,
    source: "openbot",
    memberCount: 2,
    role: null,
    canManage: true,
    canMove: true,
    canDelete: true,
    createdAt: "2026-11-15T09:12:40.000Z",
  };
}

const TEAMS = [
  team("team_sales", "Sales"),
  team("team_support", "Support"),
  team("team_finance", "Finance"),
];

/** The API's answer to what these screens read, or undefined for anything else. */
function answer(path: string, url: URL): unknown {
  if (
    path === `${ORGANIZATION}/apps/notion/team-grants` ||
    path === `${ORGANIZATION}/skills/standup/team-grants`
  )
    return { teams: ["team_sales", "team_finance"] };
  if (path === TEAMS_PATH) {
    const search = (url.searchParams.get("search") ?? "").trim().toLowerCase();
    return {
      teams: TEAMS.filter((one) => one.name.toLowerCase().includes(search)),
      canCreate: true,
      nextCursor: null,
    };
  }
  const one = path.match(/^\/api\/v2\/organizations\/default\/teams\/([^/]+)$/);
  if (one) {
    const found = TEAMS.find((candidate) => candidate.id === one[1]);
    return found ? { team: found } : undefined;
  }
  if (path === `${TEAMS_PATH}/team_sales/members`)
    return { members: [], nextCursor: null };
  if (path === `${TEAMS_PATH}/team_sales/models`)
    return { models: null, updatedBy: null, updatedAt: null };
  return undefined;
}

/** The app's stylesheet for every class now on the page, and its fonts. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
}

/** Each dialog's name and its confirm button's, once it asks. */
const DIALOG: Record<Kind, { name: string; confirm: string }> = {
  keep: { name: "Keep Notion to admins?", confirm: "Keep to admins" },
  teams: { name: "Take Notion off a team?", confirm: "Save" },
  delete: { name: "Delete “Sales”?", confirm: "Delete team" },
  skill: { name: "Take Standup off a team?", confirm: "Save" },
};

/** The Teams dialog as it was before the count: a server that doesn't say saves at once. */
const TEAMS_BEFORE = { name: "Teams that can use Notion", confirm: "Save" };
const SKILL_TEAMS_BEFORE = {
  name: "Teams that can use Standup",
  confirm: "Save",
};

/** The dialogs that open from a Teams row, and the Teams dialog each opens from. */
const TEAMS_DIALOG: Partial<Record<Kind, typeof TEAMS_BEFORE>> = {
  teams: TEAMS_BEFORE,
  skill: SKILL_TEAMS_BEFORE,
};

/** How long one step of opening a dialog may take, well inside the test's own limit. */
const STEP_MS = 15_000;

/**
 * One step of opening a dialog, named, so a test that stops says where: every wait here has its own
 * bound (STEP_MS, or expectSettled's and still's), and its failure carries the step's name.
 */
async function step<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new Error(
      `${what}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  kind: Kind,
  state: State,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/narrowing.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === PREVIEW_PATH && state !== "before") {
      const preview = (kind === "skill" ? SKILL_PREVIEW : PREVIEW)[state];
      return typeof preview === "number"
        ? route.fulfill({
            status: preview,
            contentType: "application/problem+json",
            body: JSON.stringify({
              title: "Something went wrong",
              status: preview,
            }),
          })
        : route.fulfill({ json: preview });
    }
    const json = answer(path, url);
    if (json !== undefined) return route.fulfill({ json });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/narrowing.js"></script></body></html>`,
    });
  });
  await step("load the page", () =>
    page.goto(
      `${ORIGIN}/?dialog=${kind}${state === "before" ? "" : "&preview=1"}`,
      { timeout: STEP_MS },
    ),
  );
  const teamsDialog = TEAMS_DIALOG[kind];
  if (teamsDialog) {
    const row = page.getByRole("button", { name: /Teams/ });
    await step("find the Teams row", () =>
      row.waitFor({ state: "attached", timeout: STEP_MS }),
    );
    await step("style the page", () => style(page));
    await step("open the Teams dialog", () => row.click({ timeout: STEP_MS }));
    const teams = page.getByRole("dialog", { name: teamsDialog.name });
    await step("see the Teams dialog", () =>
      teams.waitFor({ timeout: STEP_MS }),
    );
    // The dialog came after the stylesheet, so its own classes aren't styled yet: unstyled, the
    // popup sits under the layer that keeps the page behind it inert, and a click on its
    // checkboxes lands on that layer instead. Style it and let it settle before pressing anything.
    await step("style the Teams dialog", () => style(page));
    await step("let the Teams dialog settle", () => still(page));
    await step("untick Sales", () =>
      teams
        .getByRole("checkbox", { name: "Sales" })
        .click({ timeout: STEP_MS }),
    );
    // Before the count, the Teams dialog itself is what is drawn: it saves at once.
    if (state !== "before")
      await step("press Save", () =>
        teams.getByRole("button", { name: "Save" }).click({ timeout: STEP_MS }),
      );
  } else if (kind === "delete") {
    const remove = page.getByRole("button", { name: "Delete team" });
    await step("find Delete team", () =>
      remove.waitFor({ state: "attached", timeout: STEP_MS }),
    );
    await step("style the page", () => style(page));
    await step("press Delete team", () => remove.click({ timeout: STEP_MS }));
  }
  const shown = teamsDialog && state === "before" ? teamsDialog : DIALOG[kind];
  await step(`see ${shown.name}`, () =>
    page
      .getByRole("dialog", { name: shown.name })
      .waitFor({ timeout: STEP_MS }),
  );
  // The confirm button waits for the count; once it can be pressed, the dialog says all it will say.
  await step(`wait for ${shown.confirm} to be pressable`, () =>
    expectSettled(() =>
      page
        .getByRole("dialog", { name: shown.name })
        .getByRole("button", { name: shown.confirm })
        .isEnabled(),
    ).toBe(true),
  );
  await step("style the dialog", () => style(page));
  // Styled after it was drawn, the dialog slides to the middle and fades in: measured once still.
  await step("let the dialog settle", () => still(page));
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Where the dialog's body ends (or its header, with no body), and where its buttons start. */
function bodyAndFooter(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const above =
      dialog?.querySelector('[data-slot="dialog-body"]') ??
      dialog?.querySelector('[data-slot="dialog-header"]');
    const footer = dialog?.querySelector('[data-slot="dialog-footer"]');
    if (!above || !footer || !dialog) return null;
    return {
      bodyBottom: Math.round(above.getBoundingClientRect().bottom),
      footerTop: Math.round(footer.getBoundingClientRect().top),
      footerBottom: Math.round(footer.getBoundingClientRect().bottom),
      windowHeight: innerHeight,
    };
  });
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

/** Each dialog, in each state it has: Keep Notion to admins? didn't exist before the count. */
const CASES: [Kind, State][] = [
  ["keep", "count"],
  ["keep", "many"],
  ["keep", "failed"],
  ["teams", "before"],
  ["teams", "count"],
  ["teams", "many"],
  ["teams", "failed"],
  ["delete", "before"],
  ["delete", "count"],
  ["delete", "many"],
  ["delete", "failed"],
  ["skill", "before"],
  ["skill", "count"],
  ["skill", "many"],
  ["skill", "failed"],
];

describe.skipIf(!asked)("the count before every narrowing", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS)
        for (const [kind, state] of CASES) {
          const name = `${kind}-${state}-${engine}-${theme}-${window.width}`;
          test(`${kind} is drawn ${state}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, kind, state);
            try {
              await shoot(page, `narrowing-${name}`);
              if (state === "failed")
                await expectSettled(() =>
                  page.getByRole("dialog").getByRole("alert").isVisible(),
                ).toBe(true);
              await expectSettled(() =>
                page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
              const parts = await bodyAndFooter(page);
              if (!parts) throw new Error("no dialog body or footer");
              // The body never runs under the buttons, and the buttons are on screen.
              if (parts.bodyBottom > parts.footerTop)
                throw new Error(
                  `body ends at ${parts.bodyBottom}, under buttons at ${parts.footerTop}`,
                );
              if (parts.footerBottom > parts.windowHeight)
                throw new Error(
                  `buttons end at ${parts.footerBottom}, below the window at ${parts.windowHeight}`,
                );
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});
