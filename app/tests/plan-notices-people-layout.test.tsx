import { describe, expect } from "bun:test";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { ownBrowsersAsked } from "./browser-engines";
import {
  ADD_CARD,
  DEFAULT_WIDTH,
  PEOPLE_STATES,
  shot,
  sideways,
  THEMES,
  withPlanBrowser,
} from "./plan-notices-layout.harness";
import { test } from "./renderer-crash";

/**
 * The plan naming people, drawn by a real Chromium with the app's stylesheet: to a member whose
 * Bots can't run, the bar over every page with the owner and admin to write to, and the Organization
 * page's "Who can add a card"; to an owner, the bar with how many people can't run Bots and who,
 * with Add a card, and the Organization page's "Can't run Bots". At OpenBot Desktop's default window
 * and on a phone, light and dark. A file of its own beside plan-notices-layout.test.tsx, for its
 * own browser (plan-notices-layout.harness.ts says why).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/plan-notices-people-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each as plan-<scene>-<state>-<width>-<theme>.png.
 */
const asked = ownBrowsersAsked();
/** The moment each page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const { open } = await withPlanBrowser(
  asked,
  "plan-notices-layout.fixture.tsx",
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  (page) => page.clock.setFixedTime(DRAWN_AT),
);

// Side by side: each test opens and closes its own page (renderer-crash.ts, `test`).
describe.concurrent.skipIf(!asked)("the plan names people", () => {
  endWaitsAfterAll();
  for (const state of PEOPLE_STATES)
    for (const width of [DEFAULT_WIDTH, 390])
      for (const theme of THEMES)
        test(`the plan names people, ${state.name}, ${width}px, ${theme}`, async () => {
          for (const scene of ["shell", "settings"] as const) {
            const page = await open(scene, state, { width, theme });
            try {
              await shot(page, `${scene}-${state.name}-${width}-${theme}`);
              // Nothing runs off the side, the bar included.
              expect(await sideways(page)).toBe(false);
              const overflow = await page.evaluate(() => {
                const bar = document.querySelector('[aria-label="Plan"]');
                return bar ? bar.scrollWidth - bar.clientWidth : -1;
              });
              expect(overflow).toBe(0);
              const bar = page.getByRole("complementary", { name: "Plan" });
              if (state.admin) {
                await expectSettled(() =>
                  bar.getByRole("link", { name: /card/ }).getAttribute("href"),
                ).toBe(ADD_CARD);
                // Three named, and a row of its own for the two more.
                if (scene === "settings")
                  await expectSettled(() =>
                    page.locator("#plan-held-back [data-slot=item]").count(),
                  ).toBe(4);
              } else {
                await expectSettled(() =>
                  bar
                    .getByRole("list", { name: "Admins to ask" })
                    .getByRole("link")
                    .count(),
                ).toBe(2);
                if (scene === "settings")
                  await expectSettled(() =>
                    page.locator("#plan-admins a[href^='mailto:']").count(),
                  ).toBe(2);
              }
            } finally {
              await page.close();
            }
          }
        }, 60_000);
});
