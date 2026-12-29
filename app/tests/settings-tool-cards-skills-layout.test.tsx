import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  LEARNING,
  learningConfigurationBody,
  MEMORY,
  memoryBody,
  memorySourceBody,
  overviewBody,
  personalSkillBody,
  personLearning,
  personLearningBody,
  proposalBody,
  reviewBody,
  spaceBody,
  testId,
} from "./learning-api";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import { CALLS, waitingRequests } from "./settings-tool-cards-skills.calls";
import { SKILLS_PATH, skillBody } from "./skills-api";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The skills, learning and memory settings tools' cards hold their layout in a conversation, and
 * read as the screens they match, in light and dark, wide and at a phone's width, in Chromium and
 * WebKit.
 *
 * Drawn in a real browser in the app's real frame (settings-tool-cards-skills.fixture.tsx): the
 * skills listed, a skill given to a Bot, one written for everyone waiting for approval, and one
 * refused; a skill deleted (waiting, then done) and its teams chosen; a person's learned skills,
 * one approved, all opened to everyone's Bots (waiting) and automatic approval turned on; an
 * admin's Automatic learning, a request to share approved (waiting), a skill published and a run
 * that broke; and memory listed, a memory changed (waiting, then done), one turned off, and a source
 * added. Beside them, the screens they match: Skills, a skill's page, Memory, and Admin's Automatic
 * learning. Each card stays inside the conversation's column, and opens its screen with the link
 * every settings card uses.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-skills-layout.test.tsx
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

const SKILLS = [
  {
    slug: "weekly-report",
    title: "Weekly report",
    summary:
      "Sums up the week's support tickets every Friday at 4pm and posts it to #support.",
    instructions:
      "Read every ticket closed this week in the support inbox.\nGroup them by product area.\nPost the summary to #support at 4pm on Friday.",
    ownerUserId: DANA.id,
    grantedTo: ["bot-scout", "bot-ledger"],
  },
  {
    slug: "refund-triage",
    title: "Refund triage",
    summary:
      "Checks a refund request against the policy and drafts the reply for a person to send.",
    ownerUserId: null,
    grantedTo: ["bot-scout", "bot-ledger", "bot-atlas"],
  },
];

const ME = personLearning("me");

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" as never }),
      openbotVersion: "v1.4.0",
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
  if (path === SKILLS_PATH)
    return { skills: SKILLS.map(skillBody), nextCursor: null };
  if (path === ME.settings)
    return personLearningBody({
      mode: "choose",
      sharingAllowed: true,
      autoApprove: true,
      skills: [
        personalSkillBody({
          name: "invoice-follow-up",
          description:
            "Chases an unpaid invoice with a polite reminder after 14 days.",
          open: true,
          approvedBy: "person",
          sharing: "approved",
        }),
        personalSkillBody({
          name: "expense-receipts",
          description: "Matches receipts in Drive to card transactions.",
          open: false,
          approvedBy: "person",
          sharing: "requested",
        }),
      ],
    });
  if (path === ME.review)
    return reviewBody({
      canReview: true,
      autoApprove: true,
      spaces: [
        spaceBody({
          proposals: [
            proposalBody({
              id: testId("p1"),
              title: "vendor-payments-house-format",
              description:
                "Formats a vendor payment run the way finance files it, with the cost centre on every line.",
            }),
          ],
        }),
      ],
    });
  if (path === MEMORY.memories)
    return {
      memories: [
        memoryBody({
          id: "mem-1",
          content: "Prefers meetings before 11am, and never on Fridays.",
        }),
        memoryBody({
          id: "mem-2",
          content: "Works with the Lisbon team on the Q1 launch",
          provenance: "Gmail",
          reviewState: "unreviewed",
          formedBy: "import",
          sourceApp: "Gmail",
        }),
        memoryBody({
          id: "mem-3",
          content:
            "Always copies finance on every invoice over 10,000 EUR, and wants the purchase order number in the subject line.",
          provenance: "Notion",
          enabled: false,
          sourceApp: "Notion",
        }),
      ],
      nextCursor: null,
    };
  if (path === MEMORY.sources)
    return {
      sources: [
        memorySourceBody({
          id: "src-1",
          botId: "bot-atlas",
          title: "Project documents",
          lastSyncAt: "2026-12-06T08:30:00.000Z",
        }),
      ],
      nextCursor: null,
    };
  if (path === LEARNING.settings)
    return learningConfigurationBody({
      settings: {
        enabled: true,
        personalReview: "people",
        defaultTarget: { containerId: "openbot" },
      },
    });
  if (path === LEARNING.overview) return overviewBody();
  if (path === LEARNING.proposals)
    return {
      proposals: [
        proposalBody({
          id: testId("p8"),
          title: "customs-hold-escalation",
          description: "Escalates a shipment held at customs to the broker.",
          operation: "update",
        }),
      ],
      nextCursor: null,
    };
  if (path === LEARNING.skills)
    return {
      containerId: "openbot",
      skills: [
        {
          name: "carrier-delay-notice",
          description:
            "Writes the customer notice when a carrier reports a delay over 48 hours.",
        },
      ],
      nextCursor: null,
    };
  if (path === LEARNING.runs) return { runs: [], nextCursor: null };
  if (path === LEARNING.peopleProposals)
    return {
      people: [
        {
          personId: "tom",
          name: "Tom Becker",
          containerId: "user-tom",
          proposals: [
            proposalBody({
              id: testId("p7"),
              title: "carrier-delay-notice",
              description:
                "Writes the customer notice when a carrier reports a delay over 48 hours.",
            }),
          ],
        },
      ],
      nextCursor: null,
    };
  if (path === LEARNING.sharingRequests)
    return {
      requests: [
        {
          id: testId("req1"),
          personId: "priya",
          name: "Priya Nair",
          skillName: "invoice-follow-up",
          requestedAt: "2026-12-03T15:00:00.000Z",
        },
      ],
      nextCursor: null,
    };
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-skills.fixture.tsx"),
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
   * the whole conversation at once. Otherwise a screen the cards match, drawn only to be looked at
   * beside them when screenshots are asked for: other areas' screens, held to nothing here.
   */
  cards?: boolean;
};

const conversation = (scene: string, last: string): Screen => ({
  name: `cards-${scene}`,
  path: `/conversation/${scene}`,
  cards: true,
  ready: async (page) => {
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .first()
      .waitFor();
    await page.getByText(last).first().waitFor();
  },
});

const SCREENS: Screen[] = [
  conversation("skills", "Choose which Bots offer /refund-triage"),
  conversation("delete", "Choose which teams can use /refund-triage"),
  conversation("learning", "Turn on automatic approval"),
  conversation("organization", "Didn't work"),
  conversation("memory", "Memory source added"),
  conversation("memory-source", "Memory source paused"),
  conversation("bring-over", "Memory brought over"),
  {
    name: "screen-memory-import",
    path: "/memory/import",
    ready: (page) => page.getByText("Copy this prompt").first().waitFor(),
  },
  {
    name: "screen-skills",
    path: "/skills",
    ready: (page) => page.getByText("Weekly report").first().waitFor(),
  },
  {
    name: "screen-skill-page",
    path: "/skills/weekly-report",
    ready: (page) => page.getByText("Instructions").first().waitFor(),
  },
  {
    name: "screen-memory",
    path: "/memory",
    ready: (page) =>
      page.getByText("Works with the Lisbon team").first().waitFor(),
  },
  {
    name: "screen-admin-learning",
    path: "/admin/learning",
    ready: (page) => page.getByText("Automatic learning").first().waitFor(),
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

/**
 * What a person would see wrong: sideways scroll, a control cut off, words under a button, a card's
 * contents spilling out of it, or a card wider than the conversation's column.
 */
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
      .filter((control) => !control.matches("input[aria-hidden=true]"))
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
    const cards = [
      ...document.querySelectorAll(
        "[data-settings-card], [data-slot=decision-card]",
      ),
    ];
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        // A switch's own form input, kept out of sight by the switch, is not drawn.
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    // Every card sits in the conversation's column, never wider than it.
    const outside = cards.flatMap((card) => {
      const column = card.closest("[data-transcript-column]");
      if (!column) return [card.textContent?.trim().slice(0, 40) ?? "card"];
      const box = column.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      return rect.left < box.left - 0.5 || rect.right > box.right + 0.5
        ? [card.textContent?.trim().slice(0, 40) ?? "card"]
        : [];
    });
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      spilling: [...new Set(spilling)],
      outside,
    };
  });
}

describe.skipIf(!asked)(
  "the skills, learning and memory cards and the screens they match",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test.skipIf(!screen.cards && !shots)(
              `${screen.name} in ${engine}, ${theme}, ${size.width}px`,
              async () => {
                // A conversation is looked at whole; a screen as it opens.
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
                    // Each card on its own too, to be looked at beside its screen.
                    const cards = page.locator(
                      "[data-settings-card], [data-slot=decision-card]",
                    );
                    const count = await cards.count();
                    for (let index = 0; index < count; index++)
                      await cards.nth(index).screenshot({
                        path: join(
                          shots,
                          `${screen.name}-card${index + 1}-${engine}-${theme}-${size.width}.png`,
                        ),
                      });
                  }
                  if (!screen.cards) return;
                  expect(await measured(page)).toEqual({
                    sideways: false,
                    cut: [],
                    overlapping: [],
                    spilling: [],
                    outside: [],
                  });
                  const scene = screen.path.split("/").pop();
                  const calls = CALLS.filter((call) => call.scene === scene);
                  // Each call that ran, was refused or broke is drawn as its own card.
                  await expectSettled(() =>
                    page.locator("[data-settings-card]").count(),
                  ).toBe(
                    calls.filter((call) => call.state !== "waiting").length,
                  );
                  // A waiting call's approval card draws the tool's own body.
                  const waiting = calls.filter(
                    (call) => call.state === "waiting",
                  ).length;
                  await expectSettled(() =>
                    page
                      .getByRole("region", {
                        name: "Waiting for your approval",
                      })
                      .count(),
                  ).toBe(waiting);
                  await expectSettled(() =>
                    page.locator("[data-skills-approval]").count(),
                  ).toBe(waiting);
                  // Each card that ran opens its screen with the link every settings card uses.
                  const links = await screenLinkLooks(page);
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
