import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { INSTRUCTIONS_PATH, ME_PATH, PREFERENCES_PATH } from "./accounts-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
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
 * Every row of a list is a card of its own, as the design draws a list of settings: Settings →
 * General through its own route, in Settings' frame, in a real browser, light and dark.
 *
 * - Each row in `PageRows` is `Item`'s `card`: the card's fill, its hairline, 20px in from its
 *   edges, and two rows are 2px apart.
 * - Its name is 16px semibold over a 12px description; the section's title, 16px semibold too,
 *   sits 12px above its first card.
 * - A row that opens something takes `muted` under the pointer.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/card-rows-browser.test.tsx
 *
 * Chromium by default, as CI has it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("card-rows.fixture.tsx");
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

/** What Settings → General reads, as the API answers it. Nothing is written. */
class GeneralServer extends HeldServer {
  write() {
    return undefined;
  }

  read(url: URL) {
    switch (url.pathname) {
      case ME_PATH:
        return Response.json({
          user: {
            id: "dana",
            email: "dana@acme.test",
            name: "Dana Whitfield",
            role: "owner",
            onboarding: null,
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
      default:
        return undefined;
    }
  }
}

async function open(engine: string, theme: Theme): Promise<Page> {
  return openScreen({
    browser: browserOf(engine),
    script,
    server: new GeneralServer(),
    path: "/settings",
    ready: "Standing instructions",
    theme,
  });
}

/** A token's color as the page computes a fill painted with it. */
const token = (page: Page, name: string) =>
  page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.backgroundColor = `var(--${name})`;
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, name);

/** The row titled `title`, inside a `PageRows` list. */
const row = (page: Page, title: string) =>
  page
    .locator("[data-slot=page-rows] [data-slot=item]")
    .filter({
      has: page.locator("[data-slot=item-title]", { hasText: title }),
    })
    .first();

describe.skipIf(!asked)("each row of a list is a card of its own", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      test(`Settings → General: its rows are cards 2px apart, under the pointer muted, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme);
        try {
          const name = row(page, "Name");
          const instructions = row(page, "Standing instructions");
          const card = await token(page, "card");
          const border = await token(page, "border");

          for (const each of [name, instructions])
            expect(await each.getAttribute("data-variant")).toBe("card");
          const look = await name.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              fill: style.backgroundColor,
              edge: style.borderTopColor,
              edgeWidth: style.borderTopWidth,
              corner: style.borderTopLeftRadius,
              inset: [style.paddingTop, style.paddingLeft],
              shadow: style.boxShadow,
            };
          });
          expect(look).toEqual({
            fill: card,
            edge: border,
            edgeWidth: "1px",
            corner: "12px",
            inset: ["20px", "20px"],
            shadow: "none",
          });

          const first = await name.boundingBox();
          const second = await instructions.boundingBox();
          if (!first || !second) throw new Error("a row is not drawn");
          expect(Math.round(second.y - (first.y + first.height))).toBe(2);

          const words = await name.evaluate((element) => {
            const title = element.querySelector("[data-slot=item-title]");
            const line = element.querySelector("[data-slot=item-description]");
            if (!title || !line)
              throw new Error("the row has no title or line");
            return {
              title: [
                getComputedStyle(title).fontSize,
                getComputedStyle(title).fontWeight,
              ],
              description: getComputedStyle(line).fontSize,
            };
          });
          expect(words).toEqual({
            title: ["16px", "600"],
            description: "12px",
          });

          const heading = page.locator("[data-slot=page-section-title]", {
            hasText: "About you",
          });
          const headed = await heading.evaluate((element) => [
            getComputedStyle(element).fontSize,
            getComputedStyle(element).fontWeight,
          ]);
          expect(headed).toEqual(["16px", "600"]);
          const title = await heading.boundingBox();
          if (!title) throw new Error("the section's title is not drawn");
          expect(Math.round(first.y - (title.y + title.height))).toBe(12);

          // The Name row opens its own screen: under the pointer it takes `muted`.
          await name.hover();
          const muted = await token(page, "muted");
          let fill = "";
          for (let tries = 0; tries < 30 && fill !== muted; tries += 1) {
            await Bun.sleep(16);
            fill = await name.evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            );
          }
          expect(fill).toBe(muted);
        } finally {
          await page.close();
        }
      });
});
