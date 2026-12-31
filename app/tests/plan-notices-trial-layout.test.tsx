import { describe, expect } from "bun:test";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { ownBrowsersAsked } from "./browser-engines";
import {
  ADD_CARD,
  CARD_DECLINED,
  EMPLOYEE,
  EMPLOYEE_LINE,
  SENTRY_ALT,
  STATES,
  sentryDrawn,
  shot,
  sideways,
  TAXED,
  THEMES,
  WINDOWS,
  withPlanBrowser,
} from "./plan-notices-layout.harness";
import { test } from "./renderer-crash";

/**
 * The free trial's screens, drawn by a real Chromium with the app's stylesheet, wide and on a
 * phone, light and dark: the Plan row's bar, the dialog once the trial is used up for an admin and
 * for a member, a CopilotKit employee's dialog and Plan row, beside one of the app's own dialogs.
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

        for (const state of [STATES[1], STATES[2], TAXED, CARD_DECLINED])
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
                state === CARD_DECLINED
                  ? "Your Bots are paused until another card is added."
                  : state === TAXED
                    ? "You've used all 500 of your own free Bot runs."
                    : "All 500 Bot runs in your free trial are used.",
              );
              const link = dialog.getByRole("link", { name: "Add a card" });
              if (state.admin)
                await expectSettled(() => link.getAttribute("href")).toBe(
                  ADD_CARD,
                );
              else await expectSettled(() => link.count()).toBe(0);
              expect(await sideways(page)).toBe(false);
              // The price names the tax only where it is added, and stays inside its card without
              // squeezing the title beside it.
              const price = dialog.locator("[data-plan-card]");
              const taxed = state === TAXED || state === CARD_DECLINED;
              if (state.admin) {
                await expectSettled(() => price.textContent()).toContain("$");
                await expectSettled(async () =>
                  ((await price.textContent()) ?? "").includes("before tax"),
                ).toBe(taxed);
                expect(
                  await price.evaluate(
                    (card) => card.scrollWidth - card.clientWidth,
                  ),
                ).toBe(0);
                expect(
                  await price
                    .locator("[data-slot=item-title]")
                    .evaluate((title) =>
                      Math.round(
                        title.getBoundingClientRect().height /
                          Number.parseFloat(getComputedStyle(title).lineHeight),
                      ),
                    ),
                ).toBeLessThanOrEqual(taxed ? 1 : 2);
              }
            } finally {
              await page.close();
            }
          }, 60_000);

        test(`a CopilotKit employee's trial-used-up dialog, ${theme}, ${width}px`, async () => {
          const page = await open("dialog", EMPLOYEE, {
            width,
            theme,
            ready: "[role=dialog]",
          });
          try {
            const dialog = page.getByRole("dialog");
            const said = (await dialog.textContent()) ?? "";
            expect(said).toContain("Your free trial was 500 Bot runs");
            expect(said).toContain(EMPLOYEE_LINE);
            expect(said).toContain("Sentry loves you too.");
            // Sentry's photo, drawn, as wide as the dialog's text and no wider.
            const photo = dialog.getByAltText(SENTRY_ALT);
            await sentryDrawn(page);
            await shot(page, `dialog-employee-${theme}-${width}`);
            const laid = await photo.evaluate((img) => {
              const box = img.getBoundingClientRect();
              const body = img.parentElement?.getBoundingClientRect();
              const line = img.previousElementSibling?.getBoundingClientRect();
              return {
                drawn: (img as HTMLImageElement).naturalWidth > 0,
                fits:
                  !!body &&
                  box.left >= body.left - 0.5 &&
                  box.right <= body.right + 0.5,
                full: !!line && Math.abs(box.width - line.width) < 1,
              };
            });
            expect(laid).toEqual({ drawn: true, fits: true, full: true });
            expect(said).not.toContain("Ask an admin");
            // Only a way to close, and nothing over the page.
            await expectSettled(() => dialog.getByRole("link").count()).toBe(0);
            await expectSettled(() =>
              page.getByRole("complementary", { name: "Plan" }).count(),
            ).toBe(0);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        /*
         * On a short window the photo takes the dialog past the screen: the dialog stays on it and
         * its body scrolls, down to Sentry's line.
         */
        test(`a CopilotKit employee's dialog on a short window scrolls, ${theme}, ${width}px`, async () => {
          const page = await open("dialog", EMPLOYEE, {
            width,
            theme,
            ready: "[role=dialog]",
          });
          try {
            await page.setViewportSize({ width, height: 520 });
            await sentryDrawn(page);
            const before = await page.evaluate(() => {
              const dialog = document.querySelector("[role=dialog]");
              const body = document.querySelector("[data-slot=dialog-body]");
              const box = dialog?.getBoundingClientRect();
              return {
                onScreen: !!box && box.top >= 0 && box.bottom <= innerHeight,
                scrolls: !!body && body.scrollHeight > body.clientHeight,
              };
            });
            expect(before).toEqual({ onScreen: true, scrolls: true });
            await page
              .locator("[data-slot=dialog-body]")
              .evaluate((body) => body.scrollTo({ top: body.scrollHeight }));
            await expectSettled(() =>
              page.getByText("Sentry loves you too.").isVisible(),
            ).toBe(true);
            await shot(page, `dialog-employee-short-${theme}-${width}`);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`a CopilotKit employee admin's Plan row with Add a card for the others, ${theme}, ${width}px`, async () => {
          const page = await open(
            "settings",
            { ...EMPLOYEE, name: "employee-pays", pays: true },
            { width, theme, ready: "[role=progressbar]" },
          );
          try {
            await shot(page, `settings-employee-pays-${theme}-${width}`);
            await expectSettled(() =>
              page
                .getByRole("link", { name: "Add a card" })
                .getAttribute("href"),
            ).toBe(ADD_CARD);
            await expectSettled(() =>
              page
                .getByText(
                  "Everyone else in this organization needs a card added to keep their Bots running.",
                  { exact: false },
                )
                .count(),
            ).toBe(1);
            // Found on the first run: at 390px the line was cut off after two lines. It's whole.
            const cut = await page
              .getByText("Everyone else in this organization", { exact: false })
              .evaluate((line) => line.scrollHeight > line.clientHeight + 1);
            expect(cut).toBe(false);
            // The bar keeps its width with the button under it.
            const track = await page
              .locator("[data-slot=progress-track]")
              .boundingBox();
            expect(track?.width ?? 0).toBeGreaterThan(width < 600 ? 200 : 400);
            await expectSettled(() =>
              page.getByRole("complementary", { name: "Plan" }).count(),
            ).toBe(0);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`a CopilotKit employee's Plan row, ${theme}, ${width}px`, async () => {
          const page = await open("settings", EMPLOYEE, {
            width,
            theme,
            ready: "[role=progressbar]",
          });
          try {
            await shot(page, `settings-employee-${theme}-${width}`);
            await expectSettled(() =>
              page.getByRole("progressbar").getAttribute("aria-valuenow"),
            ).toBe("100");
            await expectSettled(() =>
              page.getByText(EMPLOYEE_LINE).count(),
            ).toBe(1);
            await expectSettled(() =>
              page.getByRole("link", { name: "Add a card" }).count(),
            ).toBe(0);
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
