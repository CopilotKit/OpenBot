import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import {
  PROACTIVITY_CALLS,
  proactivityWaitingRequests,
} from "./settings-tool-cards-proactivity.calls";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * `manage_bot`'s Proactivity cards hold their layout in a conversation, and read as the Bot's
 * Proactivity page they change, in light and dark, wide and at a phone's width, in Chromium and
 * WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-proactivity.fixture.tsx): what
 * a Bot has learned and raised, read; lines taught, waiting and then done; the note rewritten; Not
 * useful on one thing it raised; its paused proactivity read, turned back on (waiting, then done) and
 * refused in a routine. Beside them, the Proactivity page itself. Each approval is titled with what it
 * does, by the Bot's name, and each card opens the page with the link every settings card uses.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-proactivity-layout.test.tsx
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
const NOW = "2026-12-09T09:00:00.000Z";

const item = (id: string, title: string, detail: string, useful = false) => ({
  id,
  botId: "inbox",
  checkInId: "c1",
  status: "open",
  deliveredAt: NOW,
  resolvedAt: null,
  title,
  detail,
  sourceApp: "Gmail",
  sourceRef: null,
  sourceLink: "https://mail.google.com/mail/u/0/#inbox/1",
  pingId: null,
  createdAt: NOW,
  feedback: useful
    ? { verdict: "useful", reasons: [], ownWords: null, at: NOW }
    : null,
});

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "member" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === "/api/v2/people/me/organizations")
    return {
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "member",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  // The Proactivity page, as the cards left it after Turn back on and the teaching.
  if (path === `${ORGANIZATION}/check-in-items`)
    return {
      checkInItems: [
        item(
          "i1",
          "Acme's renewal quote expires Friday",
          "Dana asked twice whether you'll sign before the price goes up on the 1st.",
        ),
        item(
          "i2",
          "The board pack moved to Thursday",
          "Sam sent the new date and asked for your section by Wednesday noon.",
          true,
        ),
      ],
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/bots/inbox/check-in-note`)
    return {
      checkInNote: {
        botId: "inbox",
        content: [
          '- Worth raising: "The board pack moved to Thursday"',
          "Only raise invoices over $5,000.",
          "Never raise newsletters.",
        ].join("\n"),
        updatedAt: NOW,
        editedAt: NOW,
      },
    };
  if (path === `${ORGANIZATION}/bots/inbox/check-in-pause`)
    return { pause: null };
  if (path === `${ORGANIZATION}/check-ins`)
    return { checkIns: [], allowed: true, nextCursor: null };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-proactivity.fixture.tsx"),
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
  /** A card scene, held to the layout; otherwise the page the cards change, to be looked at. */
  cards?: boolean;
};

/** Each scene's waiting approvals, by title: what the change does to which Bot. */
const APPROVAL_TITLES: Record<string, string[]> = {
  teach: ["Teach Inbox Bot what's worth raising"],
  resume: ["Turn Inbox Bot's proactivity back on"],
};

const waitingFor = (page: Page) =>
  page
    .getByRole("region", { name: "Waiting for your approval" })
    .first()
    .waitFor();

const SCREENS: Screen[] = [
  {
    name: "cards-proactivity-teach",
    path: "/conversation/teach",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("It learned").first().waitFor();
    },
  },
  {
    name: "cards-proactivity-resume",
    path: "/conversation/resume",
    cards: true,
    ready: async (page) => {
      await waitingFor(page);
      await page.getByText("Proactivity is paused").first().waitFor();
    },
  },
  {
    name: "screen-bot-proactivity",
    path: "/screens/proactivity",
    ready: (page) =>
      page.getByRole("textbox", { name: "What it has learned" }).waitFor(),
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
      const approvals = approvalInboxResponse(path, {
        requests: proactivityWaitingRequests(),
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

/** What a person would see wrong: sideways scroll, a control cut off, words under a badge. */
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
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-slot=bot-card], [data-slot=decision-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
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
  "a Bot's Proactivity cards and the page they change",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test.skipIf(!screen.cards && !shots)(
              `${screen.name} in ${engine}, ${theme}, ${size.width}px`,
              async () => {
                const window = screen.cards ? { ...size, height: 4200 } : size;
                const page = await open(screen, engine, theme, window);
                try {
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
                  const calls = PROACTIVITY_CALLS.filter(
                    (call) => call.scene === scene,
                  );
                  await expectSettled(() =>
                    page.locator("[data-slot=bot-card]").count(),
                  ).toBe(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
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
                } finally {
                  await page.close();
                }
              },
              60_000,
            );
  },
);
