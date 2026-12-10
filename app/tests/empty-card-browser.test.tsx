import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { notificationsResponse } from "./notifications-api";
import {
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  THEMES,
  type Theme,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * An empty list is a card the shape of the row that will be there, as the design draws it (its
 * "Horizontal Card", Empty): Settings → Notifications through its own route, in Settings' frame,
 * for an admin with no phones, no deliveries and no way out of OpenBot set up yet (so the empty
 * list offers how to set them up), in a real browser, light and dark.
 *
 * - It is the row's card with no fill: the hairline and the card's corner, 20px in, the page
 *   showing through, and no pattern behind it.
 * - Its icon is on the row's 44px tile, its title is a row's 16px semibold name, its line 12px.
 * - Its button sits at the row's end, in the row's middle, as a row keeps its control.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/empty-card-browser.test.tsx
 *
 * Chromium by default, as CI has it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("settings-switches-at-once.fixture.tsx");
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

/** Settings → Notifications, for an admin with nothing in any of its lists. */
class NothingYetServer extends HeldServer {
  write() {
    return undefined;
  }

  read(url: URL) {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ edition: "team", builtInBots: true });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "sam",
          name: "Sam Ortiz",
          email: "sam.ortiz@northwind.example",
          role: "admin",
        },
        version: "v1.2.12",
      });
    if (path === SETUP_CHECKLIST_PATH)
      return setupChecklistResponse({ audience: "admin", rows: [] });
    if (path === "/api/v2/people/me/organizations")
      return Response.json({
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
        canCreate: false,
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/check-ins`)
      return Response.json({ checkIns: [], allowed: true, nextCursor: null });
    if (path === `${ORGANIZATION}/people/me/preferences`)
      return Response.json({
        messageListEmphasis: "thread",
        selfHostBannerDismissed: true,
        dismissedNotices: [],
        narration: null,
        skin: "openbot",
        proactive: "on",
      });
    return notificationsResponse("GET", path, {});
  }
}

const open = (engine: string, theme: Theme): Promise<Page> =>
  openScreen({
    browser: browserOf(engine),
    script,
    server: new NothingYetServer(),
    path: "/settings/notifications",
    ready: "No devices yet",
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

/** The empty card whose title is `title`. */
const emptyCard = (page: Page, title: string) =>
  page
    .locator("[data-page-empty]")
    .filter({
      has: page.locator("[data-slot=item-title]", { hasText: title }),
    })
    .first();

describe.skipIf(!asked)("an empty list is a row-shaped card", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      test(`Settings → Notifications: no phones is an outlined card with the row's tile and words, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme);
        try {
          const devices = emptyCard(page, "No devices yet");
          expect(await devices.getAttribute("data-variant")).toBe("card");
          const border = await token(page, "border");
          const secondary = await token(page, "secondary");

          const look = await devices.evaluate((element) => {
            const style = getComputedStyle(element);
            const tile = element.querySelector(
              "[data-slot=item-media][data-variant=icon]",
            );
            const title = element.querySelector("[data-slot=item-title]");
            const line = element.querySelector("[data-slot=item-description]");
            if (!tile || !title || !line)
              throw new Error("the empty card has no tile, title or line");
            const box = element.getBoundingClientRect();
            const mark = tile.getBoundingClientRect();
            const name = title.getBoundingClientRect();
            return {
              fill: style.backgroundColor,
              edge: style.borderTopColor,
              edgeWidth: style.borderTopWidth,
              corner: style.borderTopLeftRadius,
              inset: [style.paddingTop, style.paddingLeft],
              pattern: element.querySelector(".empty-pattern") !== null,
              tile: [
                Math.round(mark.width),
                Math.round(mark.height),
                getComputedStyle(tile).backgroundColor,
              ],
              // The words start 12px after the tile, at the card's left, not centered in it.
              wordsAfterTile: Math.round(name.left - mark.right),
              tileFromEdge: Math.round(mark.left - box.left),
              title: [
                getComputedStyle(title).fontSize,
                getComputedStyle(title).fontWeight,
              ],
              line: getComputedStyle(line).fontSize,
            };
          });
          expect(look).toEqual({
            fill: "rgba(0, 0, 0, 0)",
            edge: border,
            edgeWidth: "1px",
            corner: "12px",
            inset: ["20px", "20px"],
            pattern: false,
            tile: [44, 44, secondary],
            wordsAfterTile: 12,
            tileFromEdge: 21,
            title: ["16px", "600"],
            line: "12px",
          });

          // With a button: the button at the row's end, in the row's middle.
          const routed = emptyCard(page, "Updates stay in OpenBot");
          const placed = await routed.evaluate((element) => {
            const button = element.querySelector("button, a[href]");
            if (!button) throw new Error("the empty card has no button");
            const box = element.getBoundingClientRect();
            const press = button.getBoundingClientRect();
            return {
              fromEnd: Math.round(box.right - press.right),
              offMiddle: Math.abs(
                press.top + press.height / 2 - (box.top + box.height / 2),
              ),
            };
          });
          expect(placed.fromEnd).toBe(21);
          expect(placed.offMiddle).toBeLessThan(1);
        } finally {
          await page.close();
        }
      });
});
