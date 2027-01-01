import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { Team } from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { teamBotOf } from "./bots-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import { CALLS, waitingRequests } from "./settings-tool-cards-bots.calls";

/**
 * The Bots settings tools' cards (`manage_bot`, `share_bot`) hold their layout in a conversation, and
 * read as the screens they change, in light and dark, wide and at a phone's width, in Chromium and
 * WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-bots.fixture.tsx): a Bot
 * pinned, paused, copied and refused a hide; a reset and a deletion waiting with exactly what goes
 * and who loses it, then done; a hand-off allowed; a Bot's sharing read, published, assigned and
 * unpublished; the templates listed and a new Bot made from one, waiting with the template and what
 * it makes, then done; a bug report waiting with exactly what it sends, then sent, and refused from a
 * routine and where reporting is off; a delegated task stopped and a computer restored from a saved
 * copy, each waiting, done and refused. Beside them, the screens those changes show on: a Bot page's
 * Manage section, its Sharing page, its Activity and Computer pages, the Bots page's Templates tab and
 * Report a bug. Each approval is
 * titled with what it does, by the Bot's name, and each card opens its screen with the link every
 * settings card uses.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-bots-layout.test.tsx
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
const SAM = {
  id: "sam",
  name: "Sam Ortiz",
  email: "sam.ortiz@northwind.example",
};

const team = (id: string, name: string): Team => ({
  id,
  name,
  description: null,
  parentTeamId: null,
  source: "openbot",
  memberCount: 5,
  role: null,
  canManage: true,
  canMove: true,
  canDelete: true,
  createdAt: "2026-11-15T09:12:40.000Z",
});
const TEAMS = [team("team_sales", "Sales"), team("team_finance", "Finance")];

/** Scout as the Sharing page reads it after the cards' changes. */
const PUBLISHED = teamBotOf("bot_scout", "Scout", {
  title: "Research",
  roleDescription: "Finds things out and writes them up.",
  audience: "people",
  people: [SAM.email],
  teams: ["team_sales"],
  assignedGroups: ["team:team_sales"],
});

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === `${ORGANIZATION}/members`)
    return {
      members: [DANA, SAM].map((one) => ({
        ...one,
        image: null,
        role: one === DANA ? "admin" : "member",
        joinedAt: "2026-11-01T09:00:00.000Z",
        removable: one !== DANA,
        assignableRoles: [],
      })),
      nextCursor: null,
    };
  if (path === "/api/v2/people/me/organizations")
    return {
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "admin",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/teams`)
    return { teams: TEAMS, canCreate: true, nextCursor: null };
  if (path === `${ORGANIZATION}/team-bots`)
    return { teamBots: [PUBLISHED], nextCursor: null };
  // Connected Scout's switch on its Setup, as the card turned it on.
  if (path === `${ORGANIZATION}/bots/bot_scout/model-gateway`)
    return {
      on: true,
      applies: true,
      declared: true,
      inUse: true,
      changedBy: { id: DANA.id, name: DANA.name },
      changedAt: "2026-12-15T09:30:00.000Z",
    };
  // Scout's computer's saved copies, with the restore the card started, as its Computer page reads them.
  if (path === `${ORGANIZATION}/computers/bot_scout/workspace-snapshots`)
    return {
      computer: "person:dana",
      available: true,
      canRestore: true,
      snapshots: [
        {
          id: "copy-dec-10",
          takenAt: "2026-12-10T03:00:00.000Z",
          kind: "daily",
        },
        {
          id: "copy-dec-09",
          takenAt: "2026-12-09T03:00:00.000Z",
          kind: "daily",
        },
        {
          id: "copy-dec-08",
          takenAt: "2026-12-08T03:00:00.000Z",
          kind: "daily",
        },
      ],
      restore: {
        id: "restore-1",
        snapshotId: "copy-dec-09",
        snapshotTakenAt: "2026-12-09T03:00:00.000Z",
        beforeSnapshotId: null,
        state: "running",
        startedAt: "2026-12-11T10:02:00.000Z",
        finishedAt: null,
        error: null,
      },
    };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-bots.fixture.tsx"),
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
  /**
   * A card scene: held to the layout and to what a card must show, in a window tall enough to see
   * the whole conversation at once. Otherwise a screen the cards change, drawn to be looked at beside
   * them when screenshots are asked for.
   */
  cards?: boolean;
  /** Brings what the screen is about into view, once it is drawn and styled. */
  show?: (page: Page) => Promise<unknown>;
};

/** Each scene's waiting approvals, by title: what the change does to which Bot. */
const APPROVAL_TITLES: Record<string, string[]> = {
  manage: ["Pin Scout to your Bots list"],
  reset: ["Reset Scout", "Delete Ledger"],
  handoff: ["Let Scout hand work to another Bot"],
  sharing: ["Publish Scout"],
  templates: ["Make a new Bot from the Plan My Day template"],
  bugs: ["Send a bug report to OpenBot by CopilotKit"],
  "bot-page": [
    "Stop Scout's delegated task",
    "Restore Scout's computer from a saved copy",
  ],
  "computer-pause": ["Pause Scout's computer for you"],
  computer: ["Turn on Scout's computer"],
  "model-gateway": ["Let Scout use this OpenBot's models"],
};

const waitingFor = (page: Page) =>
  page
    .getByRole("region", { name: "Waiting for your approval" })
    .first()
    .waitFor();

const SCREENS: Screen[] = [
  {
    name: "cards-manage",
    path: "/conversation/manage",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Ledger").waitFor();
    },
  },
  {
    name: "cards-reset",
    path: "/conversation/reset",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Who lost it").waitFor();
    },
  },
  {
    name: "cards-handoff",
    path: "/conversation/handoff",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Setup").waitFor();
    },
  },
  {
    name: "cards-sharing",
    path: "/conversation/sharing",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByRole("button", { name: "Copy link" }).first().waitFor();
    },
  },
  {
    name: "cards-templates",
    path: "/conversation/templates",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Morning plan").waitFor();
      await page.getByText("Open Templates").waitFor();
    },
  },
  {
    name: "cards-bugs",
    path: "/conversation/bugs",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Report a bug").waitFor();
    },
  },
  {
    name: "cards-bot-page",
    path: "/conversation/bot-page",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Activity").waitFor();
      await page.getByText("Open Computer").first().waitFor();
    },
  },
  {
    name: "cards-computer",
    path: "/conversation/computer",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Computer").first().waitFor();
    },
  },
  {
    name: "cards-computer-pause",
    path: "/conversation/computer-pause",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Computer").first().waitFor();
    },
  },
  {
    name: "cards-model-gateway",
    path: "/conversation/model-gateway",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Open Setup").first().waitFor();
    },
  },
  {
    name: "screen-bot-setup",
    path: "/screens/setup",
    ready: (page) =>
      // Attached, not visible: the switch is an empty span with no size until the stylesheet lands.
      page
        .locator("[data-model-gateway]")
        .getByRole("switch", { name: "Use this OpenBot's models" })
        .waitFor({ state: "attached" }),
    // The switch is the last row of Connection, under the fold: shown as a person scrolls to it.
    show: async (page) => {
      await page.locator("[data-model-gateway]").scrollIntoViewIfNeeded();
      await still(page);
    },
  },
  {
    name: "screen-activity",
    path: "/screens/activity",
    ready: (page) => page.getByText("Stopped").first().waitFor(),
  },
  {
    name: "screen-computer",
    path: "/screens/computer",
    ready: (page) => page.getByText("Saved copies").first().waitFor(),
  },
  {
    name: "screen-templates",
    path: "/screens/templates",
    ready: (page) => page.getByText("Plan My Day").first().waitFor(),
  },
  {
    name: "screen-report-a-bug",
    path: "/screens/report-a-bug",
    ready: (page) =>
      page.getByRole("button", { name: "Send report" }).waitFor(),
  },
  {
    name: "screen-bot-manage",
    path: "/screens/manage",
    ready: (page) =>
      page
        .getByText("Delete and reset")
        .or(page.getByText("Duplicate"))
        .first()
        .waitFor(),
  },
  {
    name: "screen-bot-sharing",
    path: "/screens/sharing",
    ready: (page) => page.getByText("Assigned to").waitFor(),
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
      // What waits on the person: the approvals the waiting calls opened, with their previews.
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

/** What a person would see wrong: sideways scroll, a control cut off, words under a button. */
async function measured(page: Page) {
  return page.evaluate(() => {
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
    // Every card's contents stay inside the card.
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-slot=bot-card], [data-slot=decision-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        // A switch's own form input, kept out of sight by the switch, is not drawn.
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        /*
         * A Bot's avatar draws its shapes past its own box and clips them to it: the shapes are not
         * what is seen, the avatar's box is, and that box is held to the card like everything else.
         */
        if (child.parentElement?.closest("svg")) continue;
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
  });
}

describe.skipIf(!asked)(
  "the Bots settings cards and the screens they change",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test.skipIf(!screen.cards && !shots)(
              `${screen.name} in ${engine}, ${theme}, ${size.width}px`,
              async () => {
                // A conversation is looked at whole; a screen as it opens.
                const window = screen.cards ? { ...size, height: 3600 } : size;
                const page = await open(screen, engine, theme, window);
                try {
                  await screen.show?.(page);
                  if (shots) {
                    mkdirSync(shots, { recursive: true });
                    await page.screenshot({
                      path: join(
                        shots,
                        `${screen.name}-${engine}-${theme}-${size.width}.png`,
                      ),
                    });
                  }
                  if (!screen.cards) return;
                  expect(await measured(page)).toEqual({
                    sideways: false,
                    cut: [],
                    overlapping: [],
                    spilling: [],
                  });
                  const scene = screen.path.split("/").pop() ?? "";
                  const calls = CALLS.filter((call) => call.scene === scene);
                  // Each call that ran or was refused is drawn as its own card, in the transcript.
                  await expectSettled(() =>
                    page.locator("[data-slot=bot-card]").count(),
                  ).toBe(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
                  // Each waiting call's approval card is titled with what it does to which Bot.
                  const waiting = page.getByRole("region", {
                    name: "Waiting for your approval",
                  });
                  await expectSettled(() =>
                    waiting
                      .locator(
                        "[data-slot=decision-card] figcaption > div > p:first-child",
                      )
                      .allTextContents(),
                  ).toEqual(APPROVAL_TITLES[scene] ?? []);
                  // Each done card opens its screen with the link every settings card uses.
                  const links = await screenLinkLooks(
                    page,
                    "[data-slot=bot-card]",
                  );
                  expect(links.length).toBeGreaterThan(0);
                  for (const link of links)
                    expect(link).toMatchObject({
                      underlined: false,
                      chevron: true,
                      primary: true,
                      weight: "500",
                    });
                  // A refusal says why, in the server's words.
                  for (const call of calls.filter(
                    (one) => one.state === "refused",
                  ))
                    await page
                      .getByText(call.result?.replace(/^Refused\. /, "") ?? "")
                      .waitFor();
                } finally {
                  await page.close();
                }
              },
              60_000,
            );
  },
);
