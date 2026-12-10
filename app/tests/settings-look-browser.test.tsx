import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import {
  INSTRUCTIONS_PATH,
  ME_PATH,
  meResponse,
  PREFERENCES_PATH,
} from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { bundle } from "./artifacts-screens.harness";
import { AUDIT_PATH, auditPage } from "./audit-api";
import { WORK_ROWS } from "./bot-work-audit-rows";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { COMPONENTS_PATH, componentsResponse } from "./components-api";
import {
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  style,
  THEMES,
  type Theme,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * Settings drawn as the design draws it, through each page's own route, in Settings' frame, in a
 * real browser:
 *
 * - General: a setting's row carries its icon on the 44px tile; the message list's preview sits in
 *   its row's card, under the row's words; a shortcut's keys are the design's 32px keys.
 * - Setup: each check has its tile, "Ready" is the status badge with its check, and a fix's link
 *   sits under the row's words, not under its tile.
 * - Components gallery: three cards a row on a desktop window, each a card with a 160px preview.
 * - Activity: the trail's table is on a card.
 * - Approvals: its settings rows carry their tiles, and "Add a rule" its plus.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/settings-look-browser.test.tsx
 *
 * Chromium by default, as CI has it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("settings-look.fixture.tsx");
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
});

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

const BOTS = [
  {
    id: "pa",
    name: "Personal Assistant",
    title: "Everyday life agent",
    roleDescription: "Help with email, your calendar and everyday errands.",
    avatarSeed: "Personal Assistant",
    visibility: "private",
    endpoint: null,
    builtIn: true,
    systemOwned: true,
    canManage: true,
    mine: false,
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    lastConversationAt: null,
  },
];

const GALLERY = [
  ["showChecklist", "Checklist"],
  ["showTable", "Data table"],
  ["showMetrics", "Headline figures"],
  ["showNotice", "Notice"],
  ["showQuote", "Quotation"],
  ["showRecord", "Record"],
] as const;

/** What these Settings pages read, as the API answers it, for an admin on their own OpenBot. */
class SettingsServer extends HeldServer {
  write() {
    return undefined;
  }

  read(url: URL, body?: unknown) {
    const init = body
      ? { method: "POST", body: JSON.stringify(body) }
      : { method: "GET" };
    const answered =
      answerBotsList(url, init, { visible: BOTS as never }) ??
      approvalInboxResponse(url.toString(), {
        enabled: true,
        preferences: { enabled: true, autoReview: false, hostCommands: "ask" },
      });
    if (answered) return answered;
    switch (url.pathname) {
      case DEPLOYMENT_PATH:
        return deploymentResponse({
          generativeUi: true,
          edition: "personal",
        });
      case ME_PATH:
        return meResponse({
          user: {
            id: "dana",
            email: "dana@acme.test",
            name: "Dana Whitfield",
            role: "owner",
          },
          version: null,
        });
      case PREFERENCES_PATH:
        return Response.json({
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          dismissedNotices: [],
          noticesDue: [],
          narration: null,
          skin: "openbot",
          proactive: "on",
        });
      case INSTRUCTIONS_PATH:
        return Response.json({ instructions: "Keep replies short." });
      case `${ORGANIZATION}/people/me/company-sign-in`:
        return Response.json({ required: false, met: true, providers: [] });
      case "/api/v2/people/me/organizations":
        return Response.json({
          organizations: [
            {
              id: "default",
              slug: "acme",
              name: "Acme Freight",
              role: "owner",
              personal: false,
              active: true,
            },
          ],
          canCreate: true,
          nextCursor: null,
        });
      case SETUP_CHECKLIST_PATH:
        return setupChecklistResponse({
          audience: "admin",
          rows: [
            {
              id: "intelligence",
              scope: "deployment",
              title: "Backend",
              required: true,
              status: "ready",
              ready: true,
              detail: "Keeps your conversations and skills.",
              fix: null,
            },
            {
              id: "apps",
              scope: "deployment",
              title: "Apps",
              required: false,
              status: "needs_setup",
              ready: false,
              detail:
                "Bots can't use Gmail, Slack and other apps until an app key is added.",
              fix: { kind: "page", label: "Apps", path: "/admin/plugins" },
            },
          ],
        });
      case COMPONENTS_PATH:
        return componentsResponse(
          GALLERY.map(([name, title]) => ({ name, title, kind: "card" })),
        );
      case AUDIT_PATH:
        return auditPage(WORK_ROWS);
      case `${ORGANIZATION}/skills`:
        return Response.json({ skills: [], nextCursor: null });
      default:
        return undefined;
    }
  }
}

const open = (
  engine: string,
  theme: Theme,
  path: string,
  ready: string,
): Promise<Page> =>
  openScreen({
    browser: browserOf(engine),
    script,
    server: new SettingsServer(),
    path,
    ready,
    theme,
  });

/** A token's color as the page computes a fill painted with it. */
const token = (page: Page, name: string) =>
  page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.backgroundColor = `var(--${name})`;
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, name);

/** Each row titled one of `titles`: its tile's size, or null when it has none. */
const tiles = (page: Page, titles: readonly string[]) =>
  page.evaluate((titles) => {
    const rows = [...document.querySelectorAll("[data-slot=item]")];
    return Object.fromEntries(
      titles.map((title) => {
        const row = rows.find((each) =>
          each
            .querySelector(
              ":scope > [data-slot=item-content] [data-slot=item-title]",
            )
            ?.textContent?.trim()
            .startsWith(title),
        );
        const tile = row?.querySelector(
          ":scope > [data-slot=item-media][data-variant=icon]",
        );
        if (!tile) return [title, null];
        const box = tile.getBoundingClientRect();
        return [
          title,
          [
            Math.round(box.width),
            Math.round(box.height),
            tile.querySelector("svg") !== null,
          ],
        ];
      }),
    );
  }, titles);

describe.skipIf(!asked)("Settings, drawn as the design draws it", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      test(`General: rows carry tiles, the preview sits in its row's card, the keys are 32px, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "/settings",
          "Standing instructions",
        );
        try {
          expect(
            await tiles(page, [
              "Name",
              "Standing instructions",
              "Theme",
              "Skin",
              "Conversation list",
              "New conversation",
            ]),
          ).toEqual({
            Name: [44, 44, true],
            "Standing instructions": [44, 44, true],
            Theme: [44, 44, true],
            Skin: [44, 44, true],
            "Conversation list": [44, 44, true],
            "New conversation": [44, 44, true],
          });

          // The preview draws once the person's preferences are in: style what it brought.
          await page
            .locator("figure[aria-label='Message list preview']")
            .waitFor();
          await style(page);
          const preview = await page.evaluate(() => {
            const figure = document.querySelector(
              "figure[aria-label='Message list preview']",
            );
            const row = figure?.closest("[data-slot=item]");
            const title = row?.querySelector("[data-slot=item-title]");
            if (!figure || !row || !title) return null;
            const card = row.getBoundingClientRect();
            const box = figure.getBoundingClientRect();
            const words = title.getBoundingClientRect();
            return {
              row: title.textContent?.trim(),
              // In the card, under its words, at the card's left (20px in, past the hairline).
              inside: box.bottom <= card.bottom && box.top > words.bottom,
              fromLeft: Math.round(box.left - card.left),
            };
          });
          expect(preview).toEqual({
            row: "Conversation list",
            inside: true,
            fromLeft: 21,
          });

          const secondary = await token(page, "secondary");
          const keys = await page.evaluate(() =>
            [...document.querySelectorAll("kbd")].slice(0, 2).map((key) => {
              const box = key.getBoundingClientRect();
              return [
                Math.round(box.height),
                getComputedStyle(key).backgroundColor,
                getComputedStyle(key).fontSize,
              ];
            }),
          );
          expect(keys.length).toBe(2);
          for (const key of keys) expect(key).toEqual([32, secondary, "16px"]);
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`Setup: checks carry tiles, Ready is the badge with its check, a fix sits under the words, in ${engine}`, async () => {
      const page = await open(engine, "light", "/settings/setup", "Backend");
      try {
        expect(await tiles(page, ["Backend", "Apps"])).toEqual({
          Backend: [44, 44, true],
          Apps: [44, 44, true],
        });
        const ready = page
          .locator("[data-setup-row=intelligence] [data-slot=badge]")
          .first();
        expect(await ready.textContent()).toBe("Ready");
        expect(await ready.locator("svg").count()).toBe(1);
        const fix = await page.evaluate(() => {
          const row = document.querySelector(
            "[data-setup-row=apps] [data-slot=item]",
          );
          const title = row?.querySelector("[data-slot=item-title]");
          const footer = row?.querySelector("[data-slot=item-footer]");
          if (!title || !footer) return null;
          return Math.round(
            footer.getBoundingClientRect().left +
              Number.parseFloat(getComputedStyle(footer).paddingLeft) -
              title.getBoundingClientRect().left,
          );
        });
        expect(fix).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`Components gallery: three cards a row, each a card with a 160px preview, in ${engine}`, async () => {
      const page = await open(
        engine,
        "light",
        "/settings/components-gallery/",
        "Checklist",
      );
      try {
        const cards = await page.evaluate(() =>
          [...document.querySelectorAll("a[data-testid^=gallery-]")].map(
            (link) => {
              const card = link.querySelector("[data-slot=card]");
              const preview = card?.lastElementChild;
              const box = link.getBoundingClientRect();
              return {
                top: Math.round(box.top),
                card: card !== null,
                preview: preview
                  ? Math.round(preview.getBoundingClientRect().height)
                  : 0,
              };
            },
          ),
        );
        expect(cards.length).toBe(GALLERY.length);
        expect(cards.every((card) => card.card && card.preview === 160)).toBe(
          true,
        );
        const firstRow = cards.filter((card) => card.top === cards[0]?.top);
        expect(firstRow.length).toBe(3);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`Activity: the trail's table is on a card, in ${engine}`, async () => {
      const page = await open(engine, "light", "/settings/activity", "When");
      try {
        const onCard = await page.evaluate(
          () =>
            document
              .querySelector("[data-slot=table]")
              ?.closest("[data-slot=card]") !== null,
        );
        expect(onCard).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`Approvals: its settings rows carry tiles, and Add a rule its plus, in ${engine}`, async () => {
      const page = await open(
        engine,
        "light",
        "/settings/approvals",
        "Commands on your computer",
      );
      try {
        expect(
          await tiles(page, [
            "Auto-review",
            "Commands on your computer",
            "Add a rule",
          ]),
        ).toEqual({
          "Auto-review": [44, 44, true],
          "Commands on your computer": [44, 44, true],
          "Add a rule": [44, 44, true],
        });
      } finally {
        await page.close();
      }
    }, 60_000);
});
