import { describe, expect } from "bun:test";
import { ownBrowsersAsked } from "./browser-engines";
import {
  ADD_CARD,
  BILLING_STATES,
  DEFAULT_WIDTH,
  ENDING,
  NARROWEST_WIDTH,
  RUNNING,
  SCENES,
  SENT_BACK,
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
 * Where an organization's plan shows, drawn by a real Chromium with the app's stylesheet: the bar
 * over every page, the Plan row on the organization's settings, and the chat when a run is refused
 * for want of a plan, each in the states a person meets: on the free trial with runs left, the
 * trial used up for an admin and for a member, a failed payment, on the plan, and an OpenBot that
 * needs no plan. And OpenBot Cloud's sign-in, wide and on a phone, light and dark. The trial's
 * dialog and Plan row are in plan-notices-trial-layout.test.tsx (plan-notices-layout.harness.ts
 * says why two files).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/plan-notices-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each scene and state as plan-<scene>-<state>.png, and
 * the sign-in in light and dark, wide and on a phone.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
/** The moment each page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const { open, restyle } = await withPlanBrowser(
  asked,
  "plan-notices-layout.fixture.tsx",
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  (page) => page.clock.setFixedTime(DRAWN_AT),
);

// Side by side: each test opens and closes its own page (renderer-crash.ts, `test`).
describe.concurrent.skipIf(!asked)(
  "an organization's plan, where people see it",
  () => {
    endWaitsAfterAll();
    // The card and the billing address, and what inviting costs, wide and on a phone.
    for (const state of BILLING_STATES)
      for (const width of [DEFAULT_WIDTH, NARROWEST_WIDTH])
        test(`the card on the settings, ${state.name}, ${width}px`, async () => {
          const page = await open("settings", state, { width });
          try {
            await shot(page, `billing-${state.name}-${width}`);
            const links = page.locator("a[href*='hosted/billing']");
            await expectSettled(() => links.count()).toBe(
              state.billing === "address" ? 2 : 1,
            );
            expect(await sideways(page)).toBe(false);
            await page.getByRole("button", { name: /^Invite/ }).click();
            const cost = page.locator("[data-slot=invite-seat-cost]");
            await expectSettled(() => cost.textContent()).toContain("$12.50");
            await restyle(page, `invite:${state.name}`);
            await shot(page, `billing-invite-${state.name}-${width}`);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);
    // Back with no payment page opened, for each reason there is.
    for (const [scene, state] of SENT_BACK)
      for (const width of [DEFAULT_WIDTH, NARROWEST_WIDTH])
        for (const theme of THEMES)
          test(`sent back from the payment page: ${scene}, ${state.name}, ${theme}, ${width}px`, async () => {
            const page = await open(scene, state, { width, theme });
            try {
              await shot(page, `back-${scene}-${state.name}-${theme}-${width}`);
              const sales = page.getByRole("link", { name: "Contact Sales" });
              await expectSettled(() => sales.count()).toBe(
                state.cameBack === "contact-sales" ? 1 : 0,
              );
              const mail = page.getByRole("link", { name: /@/ });
              await expectSettled(() => mail.count()).toBe(
                state.cameBack === "refused" ? 1 : 0,
              );
              expect(await sideways(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);
    // Ending the plan: its rows on the settings, the screens they open, and the plan canceled.
    for (const width of [DEFAULT_WIDTH, NARROWEST_WIDTH])
      for (const theme of THEMES)
        for (const [scene, state, ready] of [
          ["settings", RUNNING, "a[href$='/cancel-plan']"],
          ["settings", ENDING, "button:has-text('Keep plan')"],
          ["cancel", RUNNING, "button:has-text('Cancel plan')"],
          ["cancel", ENDING, "[data-slot=empty]"],
          ["invoices", RUNNING, "a[href*='invoice.example']"],
        ] as const)
          test(`ending the plan: ${scene}, ${state.name}, ${theme}, ${width}px`, async () => {
            const page = await open(scene, state, { width, theme, ready });
            try {
              await shot(
                page,
                `ending-${scene}-${state.name}-${theme}-${width}`,
              );
              expect(await sideways(page)).toBe(false);
              // Every row's words are whole, and beside its button, never under it.
              expect(
                await page.evaluate(() =>
                  [...document.querySelectorAll("[data-slot=item]")]
                    .filter((row) => {
                      const words = row
                        .querySelector("[data-slot=item-content]")
                        ?.getBoundingClientRect();
                      const act = row
                        .querySelector("[data-slot=item-actions]")
                        ?.getBoundingClientRect();
                      const said = row.querySelector(
                        "[data-slot=item-description]",
                      );
                      const cut =
                        !!said && said.scrollHeight > said.clientHeight + 1;
                      const over =
                        !!words &&
                        !!act &&
                        words.right > act.left + 0.5 &&
                        words.bottom > act.top + 0.5 &&
                        act.bottom > words.top + 0.5;
                      return cut || over;
                    })
                    .map((row) => row.textContent),
                ),
              ).toEqual([]);
            } finally {
              await page.close();
            }
          }, 60_000);
    for (const scene of SCENES)
      for (const state of STATES)
        test(`${scene}, ${state.name}`, async () => {
          const page = await open(scene, state);
          try {
            await shot(page, `${scene}-${state.name}`);
            const bar = page.getByRole("complementary", { name: "Plan" });
            const blocked = state.plan === "none" || state.plan === "past_due";
            if (scene === "shell") {
              // Nothing over the page while Bots run: on the free trial, on the plan, or no plan needed.
              if (!blocked) {
                await expectSettled(() => bar.count()).toBe(0);
                return;
              }
              const box = await bar.boundingBox();
              // One line, as tall as its button, at the default window.
              expect(box?.height ?? 0).toBeLessThanOrEqual(42);
              const link = bar.getByRole("link");
              if (state.admin)
                await expectSettled(() => link.getAttribute("href")).toBe(
                  ADD_CARD,
                );
              else await expectSettled(() => link.count()).toBe(0);
            }
            if (scene === "settings") {
              const row = page.getByText("Plan", { exact: true });
              await expectSettled(() => row.count()).toBe(
                state.plan === "not_required" ? 0 : 1,
              );
              const progress = page.getByRole("progressbar");
              if (state.plan === "free") {
                await expectSettled(() =>
                  progress.getAttribute("aria-valuenow"),
                ).toBe("42");
                await expectSettled(() => progress.textContent()).toContain(
                  "42% used",
                );
              } else await expectSettled(() => progress.count()).toBe(0);
            }
            if (scene === "chat") {
              const stopped = page.getByTestId("transcript-stopped");
              const link = stopped.getByRole("link");
              if (blocked && state.admin)
                await expectSettled(() => link.getAttribute("href")).toBe(
                  ADD_CARD,
                );
              else await expectSettled(() => link.count()).toBe(0);
            }
          } finally {
            await page.close();
          }
        }, 60_000);

    test("the bar fits the narrowest window without running off it", async () => {
      const page = await open("shell", STATES[1], { width: NARROWEST_WIDTH });
      try {
        await shot(page, "shell-none-admin-narrow");
        const overflow = await page.evaluate(() => {
          const bar = document.querySelector('[aria-label="Plan"]');
          return bar ? bar.scrollWidth - bar.clientWidth : -1;
        });
        expect(overflow).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);
  },
);

// Side by side: each test opens and closes its own page (renderer-crash.ts, `test`).
describe.concurrent.skipIf(!asked)(
  "OpenBot Cloud's sign-in, wide and on a phone, light and dark",
  () => {
    endWaitsAfterAll();
    for (const theme of THEMES)
      for (const width of WINDOWS) {
        /*
         * The heading stands alone on one line, the button has one line, and only the "or" sits
         * between the button and Self-hosted: no line about the trial.
         */
        test(`OpenBot Cloud's sign-in keeps its heading and button to a line each, ${theme}, ${width}px`, async () => {
          const page = await open("signin", STATES[5], {
            width,
            theme,
            ready: "[data-testid=self-hosted-marks]",
          });
          try {
            await shot(page, `signin-${theme}-${width}`);
            const laid = await page.evaluate(() => {
              const lines = (element: Element | null) => {
                if (!element) return -1;
                const height = Number.parseFloat(
                  getComputedStyle(element).lineHeight,
                );
                return Math.round(
                  element.getBoundingClientRect().height / height,
                );
              };
              const heading = document.querySelector("h1");
              const signIn = document.querySelector(
                "a[href*='hosted/sign-in']",
              );
              const selfHosted = document
                .querySelector("[data-testid=self-hosted-marks]")
                ?.closest("button");
              return {
                heading: lines(heading),
                says: heading?.textContent,
                button: signIn?.textContent,
                between: signIn?.nextElementSibling?.textContent,
                selfHostedAfterIt:
                  signIn?.nextElementSibling?.nextElementSibling === selfHosted,
              };
            });
            expect(laid).toEqual({
              heading: 1,
              says: "Sign in to OpenBot™",
              button: "Sign in or start a free trial",
              between: "or",
              selfHostedAfterIt: true,
            });
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        /*
         * The Self-hosted choice in the sign-in column: a button the size of the one above, its
         * name and the four marks on one line, the marks inside it.
         */
        test(`OpenBot Cloud's sign-in draws Self-hosted like the button above it, ${theme}, ${width}px`, async () => {
          const page = await open("signin", STATES[5], {
            width,
            theme,
            ready: "[data-testid=self-hosted-marks]",
          });
          try {
            const laid = await page.evaluate(() => {
              const button = document
                .querySelector("[data-testid=self-hosted-marks]")
                ?.closest("button");
              const signIn = document.querySelector(
                "a[href*='hosted/sign-in']",
              );
              const marks = [
                ...(button?.querySelectorAll("svg[role=img]") ?? []),
              ];
              const box = button?.getBoundingClientRect();
              const above = signIn?.getBoundingClientRect();
              const within = (element: Element) => {
                const r = element.getBoundingClientRect();
                return (
                  !!box &&
                  r.left >= box.left &&
                  r.right <= box.right &&
                  r.top >= box.top &&
                  r.bottom <= box.bottom
                );
              };
              const middle = (r: DOMRect | undefined) =>
                r ? r.top + r.height / 2 : Number.NaN;
              return {
                says: button?.textContent,
                sameSize:
                  !!box &&
                  !!above &&
                  Math.abs(box.height - above.height) < 1 &&
                  Math.abs(box.width - above.width) < 1,
                oneLine: marks.every(
                  (mark) =>
                    Math.abs(
                      middle(mark.getBoundingClientRect()) - middle(box),
                    ) < 2,
                ),
                marks: marks.map((mark) => mark.getAttribute("aria-label")),
                allInside: marks.every(within),
              };
            });
            expect(laid).toEqual({
              says: "Self-hosted",
              sameSize: true,
              oneLine: true,
              marks: ["AWS", "Azure", "Google Cloud", "Kubernetes"],
              allInside: true,
            });
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        /*
         * OpenBot for Business under the ways in: its name and its line a line each, Book a demo on
         * the same row, the name at the column's left edge and the button at its right, as wide as
         * the buttons above, and well apart from the ways in above it.
         */
        test(`OpenBot Cloud's sign-in sets OpenBot for Business and Book a demo on one row, well under the ways in, ${theme}, ${width}px`, async () => {
          const page = await open("signin", STATES[5], {
            width,
            theme,
            ready: "#sign-in-business",
          });
          try {
            const laid = await page.evaluate(() => {
              const heading = document.querySelector("#sign-in-business");
              const line = heading?.nextElementSibling;
              const button = heading
                ?.closest("section")
                ?.querySelector("button");
              const signIn = document
                .querySelector("a[href*='hosted/sign-in']")
                ?.getBoundingClientRect();
              const goToIt = [...document.querySelectorAll("p")]
                .find((p) => p.textContent?.startsWith("Already have OpenBot"))
                ?.getBoundingClientRect();
              const block = heading?.parentElement?.getBoundingClientRect();
              const name = heading?.getBoundingClientRect();
              const book = button?.getBoundingClientRect();
              const oneLine = (element: Element | null | undefined) => {
                if (!element) return false;
                const height = Number.parseFloat(
                  getComputedStyle(element).lineHeight,
                );
                return (
                  Math.round(
                    element.getBoundingClientRect().height / height,
                  ) === 1
                );
              };
              const middle = (r: DOMRect | undefined) =>
                r ? r.top + r.height / 2 : Number.NaN;
              return {
                says: [
                  heading?.textContent,
                  line?.textContent,
                  button?.textContent,
                ],
                nameOneLine: oneLine(heading),
                lineOneLine: oneLine(line),
                oneRow: Math.abs(middle(block) - middle(book)) < 2,
                apart: !!goToIt && !!name && name.top - goToIt.bottom >= 96,
                leftEdge:
                  !!name && !!signIn && Math.abs(name.left - signIn.left) < 1,
                rightEdge:
                  !!book && !!signIn && Math.abs(book.right - signIn.right) < 1,
              };
            });
            expect(laid).toEqual({
              says: [
                "OpenBot™ for Business",
                "Our cloud or self-hosted.",
                "Book a demo",
              ],
              nameOneLine: true,
              lineOneLine: true,
              oneRow: true,
              apart: true,
              leftEdge: true,
              rightEdge: true,
            });
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
  },
);
