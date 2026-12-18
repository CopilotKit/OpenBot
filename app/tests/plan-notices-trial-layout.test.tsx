import { describe, expect } from "bun:test";
import { ownBrowsersAsked } from "./browser-engines";
import {
  ADD_CARD,
  EMPLOYEE,
  STATES,
  shot,
  sideways,
  THEMES,
  WINDOWS,
  withPlanBrowser,
} from "./plan-notices-layout.harness";
import { test } from "./renderer-crash";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * The free trial's screens, drawn by a real Chromium with the app's stylesheet, wide and on a
 * phone, light and dark: the Plan row's bar, the dialog once the trial is used up for an admin and
 * for a member, the same for a plan read still marking a CopilotKit employee, beside one of the
 * app's own dialogs.
 * Where the plan shows in each state, and the sign-in, are in plan-notices-layout.test.tsx
 * (plan-notices-layout.harness.ts says why two files).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/plan-notices-trial-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen in light and dark, wide and on a phone.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const { open, restyle } = await withPlanBrowser(
  asked,
  "plan-notices-layout.fixture.tsx",
);

// Side by side: each test opens and closes its own page (renderer-crash.ts, `test`).
describe.concurrent.skipIf(!asked)(
  "the free trial's screens, wide and on a phone, light and dark",
  () => {
    endWaitsAfterAll();
    for (const theme of THEMES)
      for (const width of WINDOWS) {
        test(`the Plan row's bar, ${theme}, ${width}px`, async () => {
          const page = await open("settings", STATES[0], {
            width,
            theme,
            ready: "[role=progressbar]",
          });
          try {
            await shot(page, `settings-free-${theme}-${width}`);
            const track = await page
              .locator("[data-slot=progress-track]")
              .boundingBox();
            // A bar to read, not a hairline squeezed beside the label.
            expect(track?.width ?? 0).toBeGreaterThan(width < 600 ? 200 : 400);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        for (const state of [STATES[1], STATES[2], EMPLOYEE])
          test(`the trial-used-up dialog, ${state.name}, ${theme}, ${width}px`, async () => {
            const page = await open("dialog", state, {
              width,
              theme,
              ready: "[role=dialog]",
            });
            try {
              await shot(page, `dialog-${state.name}-${theme}-${width}`);
              const dialog = page.getByRole("dialog");
              // The dialog at the end says it in one sentence (#2692), as the suite's
              // plan-free-trial.test.tsx reads it.
              await expectSettled(() => dialog.textContent()).toContain(
                "All 500 Bot runs in your free trial are used.",
              );
              const link = dialog.getByRole("link", { name: "Add a card" });
              if (state.admin)
                await expectSettled(() => link.getAttribute("href")).toBe(
                  ADD_CARD,
                );
              else await expectSettled(() => link.count()).toBe(0);
              expect(await sideways(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);

        /*
         * Everyone pays now: a plan read still marking a CopilotKit employee, as an older server
         * sent it, draws the Plan row exactly as for anybody whose free trial is used up.
         */
        test(`the Plan row for a plan read still marking a CopilotKit employee, ${theme}, ${width}px`, async () => {
          const page = await open("settings", EMPLOYEE, { width, theme });
          try {
            await page.keyboard.press("Escape");
            await expectSettled(() => page.getByRole("dialog").count()).toBe(0);
            await shot(page, `settings-${EMPLOYEE.name}-${theme}-${width}`);
            await expectSettled(() =>
              page.getByRole("progressbar").count(),
            ).toBe(0);
            await expectSettled(() =>
              page
                .getByRole("link", { name: "Add a card" })
                .last()
                .getAttribute("href"),
            ).toBe(ADD_CARD);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        // One of the app's own dialogs, from the same page, to hold the new one beside.
        test(`the app's Remove member dialog, for comparison, ${theme}, ${width}px`, async () => {
          const page = await open("settings", STATES[4], { width, theme });
          try {
            await page
              .getByRole("button", { name: "Remove Sam Okafor" })
              .click();
            await page.locator("[role=dialog]").waitFor();
            await restyle(page, `remove:${theme}:${width}`);
            await shot(page, `dialog-reference-remove-${theme}-${width}`);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
  },
);
