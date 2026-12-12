import { describe, expect } from "bun:test";
import { ownBrowsersAsked } from "./browser-engines";
import {
  ADD_CARD,
  NARROWEST_WIDTH,
  SCENES,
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
const { open } = await withPlanBrowser(
  asked,
  "plan-notices-layout.fixture.tsx",
);

// Side by side: each test opens and closes its own page (renderer-crash.ts, `test`).
describe.concurrent.skipIf(!asked)(
  "an organization's plan, where people see it",
  () => {
    endWaitsAfterAll();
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
