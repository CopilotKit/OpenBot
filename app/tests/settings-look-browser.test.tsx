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
import { notificationsResponse } from "./notifications-api";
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
 * - Setup: each check has its tile, "Ready" is the status badge with its check, a fix's link sits
 *   under the row's words, not under its tile, and Check again at the checks' left on any width.
 * - Notifications: each kind's switches sit at the row's end, beside its words.
 * - Vault: deleting a saved login is in the destructive color, light and dark.
 * - Components gallery: three cards a row on a desktop window, each a card with a 160px preview
 *   that its field fills to the edges.
 * - Activity: the trail's table is on a card, with no square at a row's start.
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
    const reach = notificationsResponse("GET", url.pathname, {
      available: { push: true },
    });
    if (reach) return reach;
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
      case `${ORGANIZATION}/check-ins`:
        return Response.json({ checkIns: [], allowed: true, nextCursor: null });
      case `${ORGANIZATION}/people/me/saved-logins`:
        return Response.json({
          savedLogins: [
            {
              id: "l1",
              origin: "https://app.hubspot.com",
              username: "dana@acme.test",
              createdAt: "2026-12-01T09:00:00.000Z",
              updatedAt: "2026-12-01T09:00:00.000Z",
              lastUsedAt: null,
            },
          ],
          passwordManager: true,
          nextCursor: null,
        });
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
        // Check again sits at the checks' left edge, on a phone as on a desktop window.
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 860 });
          const offset = await page.evaluate(() => {
            const list = document.querySelector("ul[aria-label=Setup]");
            const button = [...document.querySelectorAll("button")].find(
              (each) => each.textContent?.includes("Check again"),
            );
            if (!list || !button) return null;
            return Math.round(
              button.getBoundingClientRect().left -
                list.getBoundingClientRect().left,
            );
          });
          expect({ width, offset }).toEqual({ width, offset: 0 });
        }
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
              const field = preview?.querySelector("svg");
              const stops = [...(field?.querySelectorAll("stop") ?? [])].map(
                (stop) => getComputedStyle(stop).stopColor,
              );
              return {
                top: Math.round(box.top),
                card: card !== null,
                preview: preview
                  ? Math.round(preview.getBoundingClientRect().height)
                  : 0,
                // The field fills the preview to its edges: nothing of the box is left unpainted.
                filled:
                  field !== null &&
                  field !== undefined &&
                  Math.round(field.getBoundingClientRect().height) ===
                    (preview?.clientHeight ?? -1) &&
                  Math.round(field.getBoundingClientRect().width) ===
                    (preview?.clientWidth ?? -1) &&
                  // Stretched to the box, so no part of the picture is cut off at its edge.
                  field.getAttribute("preserveAspectRatio") === "none",
                // The design's blue field, not the green and pink it was.
                blue: stops.includes("rgb(49, 181, 255)"),
                // Under CopilotKit's square-dot matrix, as the design lays it on the field.
                matrix: [
                  ...(preview?.querySelectorAll(
                    "[data-slot=preview-field] > div",
                  ) ?? []),
                ].some((layer) => {
                  const style = getComputedStyle(layer);
                  const mask = style.maskImage || style.webkitMaskImage;
                  return (
                    mask.includes("dot-matrix") &&
                    style.mixBlendMode === "soft-light"
                  );
                }),
              };
            },
          ),
        );
        expect(cards.length).toBe(GALLERY.length);
        expect(
          cards.every(
            (card) =>
              card.card &&
              card.preview === 160 &&
              card.filled &&
              card.blue &&
              card.matrix,
          ),
        ).toBe(true);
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
        // The outcome is the Decision's words and the row's tint: no square at a row's start.
        expect(
          await page
            .locator("td[data-column=mark], th[data-column=mark]")
            .count(),
        ).toBe(0);
        expect(await page.locator("thead th").first().textContent()).toContain(
          "When",
        );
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

  for (const engine of engines)
    test(`Notifications: each kind's switches sit at the row's end, in ${engine}`, async () => {
      const page = await open(
        engine,
        "light",
        "/settings/notifications",
        "Where updates go",
      );
      try {
        const placed = await page.evaluate(() => {
          const toggle = document.querySelector(
            "[role=switch][aria-label='Progress by Push']",
          );
          const row = toggle?.closest("[data-slot=item]");
          const title = row?.querySelector("[data-slot=item-title]");
          if (!toggle || !row || !title) return null;
          const card = row.getBoundingClientRect();
          const box = toggle.getBoundingClientRect();
          return {
            fromEnd: Math.round(card.right - box.right),
            // Beside the row's words, not on a line under them.
            beside: box.top < title.getBoundingClientRect().bottom + 24,
          };
        });
        expect(placed).toEqual({ fromEnd: 21, beside: true });
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      test(`Vault: deleting a saved login is in the destructive color, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "/settings/vault",
          "https://app.hubspot.com",
        );
        try {
          const destructive = await page.evaluate(() => {
            const probe = document.body.appendChild(
              document.createElement("div"),
            );
            probe.style.color = "var(--destructive)";
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
          });
          const trash = page.getByRole("button", {
            name: "Delete login for https://app.hubspot.com",
          });
          expect(
            await trash.evaluate((node) => getComputedStyle(node).color),
          ).toBe(destructive);
        } finally {
          await page.close();
        }
      }, 60_000);
});
