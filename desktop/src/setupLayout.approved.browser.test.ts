import { describe, expect } from "bun:test";
import { test } from "../../tests/support/browser-test";
import { expectSettled } from "../../tests/support/settled-read";
import {
  asked,
  browser,
  cloudBuilt,
  DOCKER_STARTING,
  emitProgress,
  measure,
  open,
  type Page,
  routeCalendar,
  settled,
  toTheAiStep,
  withSetupWindow,
} from "./setupLayout.browser.harness";

/**
 * The setup window's approved layouts, step by step, and the screens for an OpenBot this app is too
 * old for. Part of the setup window's browser tests (setupLayout.browser.test.ts), in a file of its
 * own so its job runs it beside the others.
 *
 *   OPENBOT_APP_BROWSER=1 bun test src/setupLayout.approved.browser.test.ts
 */
withSetupWindow();

/*
 * When this app is too old for its OpenBot (`client_version.rs`), the window says the shell's
 * sentence and offers its one way on, Update and restart, in view and uncovered, without outgrowing
 * the window. Beside them problems the screen always had, a sign-in that ended and a found-running
 * OpenBot that fails to show, for comparison. With `OPENBOT_SHOTS_DIR` set, each is
 * saved there in light and dark, at the window's default size.
 */
describe.concurrent.skipIf(!asked)("an OpenBot this app is too old for", () => {
  const shots = process.env.OPENBOT_SHOTS_DIR;
  const states: {
    name: string;
    at: string;
    said: string;
    way: { role: "button" | "link"; name: string };
    /** The window's heading, where the state's screen is OpenBot on this computer running. */
    heading?: string;
  }[] = [
    {
      name: "connected-app-too-old",
      at: "#connect-app-too-old",
      said: "needs a newer version of this app. Update OpenBot, then connect again.",
      way: { role: "button", name: "Update and restart" },
    },
    {
      name: "connected-app-too-old-with-offer",
      at: "?offer#connect-app-too-old",
      said: "needs a newer version of this app. Update OpenBot, then connect again.",
      way: { role: "button", name: "Update and restart" },
    },
    {
      name: "connected-app-too-old-security",
      at: "#connect-app-too-old-security",
      said: "This version of OpenBot has a security problem. Update to keep using it.",
      way: { role: "button", name: "Update and restart" },
    },
    {
      name: "local-app-too-old-security",
      at: "#local-app-too-old-security",
      said: "This version of OpenBot has a security problem. Update to keep using it.",
      way: { role: "button", name: "Update and restart" },
    },
    {
      name: "local-app-too-old",
      at: "#local-app-too-old",
      said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
      way: { role: "button", name: "Update and restart" },
      heading: "Update OpenBot",
    },
    // Found running by a launch that did not start it: the same screen as when Start finds it.
    {
      // Start refused: the release on this computer needs a newer launcher contract (launcherApi).
      name: "local-launcher-ahead",
      at: "#local-launcher-ahead",
      said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
      way: { role: "button", name: "Update and restart" },
    },
    {
      name: "local-launcher-ahead-with-offer",
      at: "?offer#local-launcher-ahead",
      said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
      way: { role: "button", name: "Update and restart" },
    },
    {
      name: "local-app-too-old-found-running",
      at: "?offer#local-app-too-old-running",
      said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
      way: { role: "button", name: "Update and restart" },
      heading: "Update OpenBot",
    },
    {
      name: "existing-found-running-fails",
      at: "#local-running-fails",
      said: "Part of OpenBot needs recovery. Try starting OpenBot once more.",
      way: { role: "button", name: "Install" },
    },
    {
      name: "existing-session-ended",
      at: "#connect-session-ended",
      said: "The OpenBot at openbot.example.com ended your sign-in.",
      way: { role: "button", name: "Sign in again" },
    },
    // A launch offline with a saved sign-in: still opening, saying why, and reconnecting by
    // itself, with the way to the first screen in view.
    {
      name: "connected-offline-reconnecting",
      at: "#connect-offline",
      said: "You're offline, or openbot.example.com isn't answering.",
      way: { role: "button", name: "Stop reconnecting" },
    },
    // The window signed in at OpenBot's own address, and its page couldn't trade the browser's
    // code for its session: the connect screen says which, with the way on.
    {
      name: "window-sign-in-expired",
      at: "#connect-window-expired",
      said: "Your sign-in at openbot.example.com didn't go through.",
      way: { role: "button", name: "Sign in again" },
    },
    {
      name: "window-sign-in-refused",
      at: "#connect-window-refused",
      said: "OpenBot couldn't sign you in at openbot.example.com.",
      way: { role: "button", name: "Sign in again" },
    },
    {
      name: "window-sign-in-unreachable",
      at: "#connect-window-unreachable",
      said: "OpenBot couldn't reach openbot.example.com.",
      way: { role: "button", name: "Try again" },
    },
  ];
  for (const state of states) {
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const) {
      test(`${state.name} at ${width}x${height}: the sentence and its way on are in view`, async () => {
        for (const colorScheme of ["light", "dark"] as const) {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          try {
            await open(page, state.at);
            await page.getByText(state.said, { exact: false }).waitFor();
            // The card's entrance, and the update offer's first answer, settled.
            await page.waitForTimeout(1200);
            // The card's own way on: the last of its name, under the offer at the top when there is one.
            const way = await page.evaluate(({ role, name }) => {
              const found = [
                ...document.querySelectorAll(role === "link" ? "a" : "button"),
              ].filter((element) => element.textContent?.trim() === name);
              const element = found.at(-1);
              if (!element) return null;
              // A step taller than the window scrolls inside its card: there, it is reached so.
              element.scrollIntoView({ block: "nearest" });
              const box = element.getBoundingClientRect();
              const top = document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              );
              return {
                y: box.top,
                bottom: box.bottom,
                covered: !(top && (top === element || element.contains(top))),
                enabled: !(element as HTMLButtonElement).disabled,
              };
            }, state.way);
            expect({ state: state.name, found: way !== null }).toEqual({
              state: state.name,
              found: true,
            });
            expect(way?.y ?? -1).toBeGreaterThanOrEqual(0);
            expect(way?.bottom ?? height + 1).toBeLessThanOrEqual(height);
            expect({ state: state.name, covered: way?.covered }).toEqual({
              state: state.name,
              covered: false,
            });
            expect(way?.enabled).toBe(true);
            // Running, so never "OpenBot is stopped" with a Start: Show OpenBot and Stop OpenBot.
            if (state.heading) {
              const screen = await page.evaluate(() => ({
                heading: document.querySelector("h1")?.textContent?.trim(),
                buttons: [...document.querySelectorAll("button")].map(
                  (button) => button.textContent?.trim(),
                ),
              }));
              expect(screen.heading).toBe(state.heading);
              expect(screen.buttons).not.toContain("Start OpenBot");
              expect(screen.buttons).toContain("Show OpenBot");
              expect(screen.buttons).toContain("Stop OpenBot");
            }
            // One Update and restart: the offer at the top stands back while the card says why.
            if (state.way.name === "Update and restart")
              expect(
                await page.evaluate(
                  () =>
                    [...document.querySelectorAll("button")].filter(
                      (button) =>
                        button.textContent?.trim() === "Update and restart",
                    ).length,
                ),
              ).toBe(1);
            const fits = await page.evaluate(() => ({
              page: document.documentElement.scrollHeight,
              window: window.innerHeight,
              wide: document.documentElement.scrollWidth,
              across: window.innerWidth,
            }));
            expect(fits.page).toBeLessThanOrEqual(fits.window);
            expect(fits.wide).toBeLessThanOrEqual(fits.across);
            if (shots && width === 1000)
              await page.screenshot({
                path: `${shots}/${state.name}-${colorScheme}.png`,
              });
          } finally {
            await page.close();
          }
        }
      }, 30_000);
    }
  }

  /*
   * On a build that never updates itself, the line that says so is part of the notice, in the
   * notice's type, on the connect screen as on the screen for the OpenBot on this computer. Seen on
   * a Mac: on the connect screen it sat under the notice in body type.
   */
  for (const state of [
    {
      name: "connected-app-too-old-internal",
      at: "?internal#connect-app-too-old",
      said: "needs a newer version of this app. Update OpenBot, then connect again.",
    },
    {
      name: "local-app-too-old-internal",
      at: "?internal#local-app-too-old",
      said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
    },
  ]) {
    test(`${state.name}: "doesn't update itself" is in the notice, in the notice's type`, async () => {
      for (const colorScheme of ["light", "dark"] as const) {
        const page = await browser.newPage({
          viewport: { width: 1000, height: 800 },
          colorScheme,
        });
        try {
          await open(page, state.at);
          await page.getByText(state.said, { exact: false }).waitFor();
          // The update's own line (Updates, folded under the buttons, says it too).
          await page
            .locator('p[role="status"]', { hasText: "doesn't update itself" })
            .waitFor();
          await page.waitForTimeout(1200);
          const placed = await page.evaluate((said) => {
            const notice = [...document.querySelectorAll(".local-alert")].find(
              (element) => element.textContent?.includes(said),
            );
            const sentence = [...(notice?.querySelectorAll("p") ?? [])].find(
              (element) => element.textContent?.includes(said),
            );
            const line = [
              ...document.querySelectorAll('p[role="status"]'),
            ].find((element) =>
              element.textContent?.includes("doesn't update itself"),
            );
            const size = (element: Element | undefined) =>
              element ? getComputedStyle(element).fontSize : null;
            return {
              inside: Boolean(notice && line && notice.contains(line)),
              line: size(line),
              notice: size(sentence),
              updates: [...document.querySelectorAll("button")].filter(
                (button) => button.textContent?.trim() === "Update and restart",
              ).length,
            };
          }, state.said);
          expect(placed.notice).not.toBeNull();
          expect(placed).toEqual({
            inside: true,
            line: placed.notice,
            notice: placed.notice,
            updates: 0,
          });
          if (shots)
            await page.screenshot({
              path: `${shots}/${state.name}-${colorScheme}.png`,
            });
        } finally {
          await page.close();
        }
      }
    }, 30_000);
  }
});

/** Approved account study: fixed heading, centered interaction and a top-safe scroll body. */
describe.concurrent.skipIf(!asked)("approved layout: account", () => {
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const) {
    for (const colorScheme of ["light", "dark"] as const) {
      test(`${width}x${height} ${colorScheme}: checking, code, engine wait and recovery remain reachable`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const shot = async (state: string) => {
          await settled(page);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/account-${state}-${width}x${height}-${colorScheme}.png`,
            });
        };
        const geometry = () =>
          page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".account-layout")!;
            const header = sheet
              .querySelector<HTMLElement>(".setup-header-block")!
              .getBoundingClientRect();
            const title = sheet
              .querySelector<HTMLElement>("h1")!
              .getBoundingClientRect();
            const body = sheet.querySelector<HTMLElement>(".setup-body")!;
            const content = sheet
              .querySelector<HTMLElement>(".setup-content")!
              .getBoundingClientRect();
            const box = body.getBoundingClientRect();
            const rail = document
              .querySelector<HTMLElement>(".rail-title")!
              .getBoundingClientRect();
            return {
              titleY: title.y,
              railY: rail.y,
              headerBottom: header.bottom,
              bodyTop: box.top,
              bodyBottom: box.bottom,
              bodyHeight: box.height,
              contentTop: content.top,
              contentBottom: content.bottom,
              contentHeight: content.height,
              centerOffset:
                (content.top + content.bottom - box.top - box.bottom) / 2,
              contentWidth: content.width,
              bodyScroll: body.scrollHeight,
              bodyClient: body.clientHeight,
              pageHeight: document.documentElement.scrollHeight,
              pageWidth: document.documentElement.scrollWidth,
              horizontalOverflow: [
                ...sheet.querySelectorAll<HTMLElement>(
                  ".setup-body, .setup-content, .setup-panel, .sign-in-wait, .sign-in-code-row",
                ),
              ].some(
                (element) => element.scrollWidth > element.clientWidth + 1,
              ),
            };
          });
        // Scroll through the real body and check each action's center is unobstructed and focusable.
        const reachable = async (selector: string) => {
          const action = await page.evaluate((selector) => {
            const element = document.querySelector<HTMLElement>(selector)!;
            element.scrollIntoView({ block: "nearest" });
            element.focus();
            const box = element.getBoundingClientRect();
            const body = element
              .closest(".setup-body")!
              .getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            return {
              focused: document.activeElement === element,
              hit: element === hit || element.contains(hit),
              top: box.top,
              bottom: box.bottom,
              left: box.left,
              right: box.right,
              bodyTop: body.top,
              bodyBottom: body.bottom,
            };
          }, selector);
          expect(action.focused).toBe(true);
          expect(action.hit).toBe(true);
          expect(action.top).toBeGreaterThanOrEqual(action.bodyTop - 1);
          expect(action.bottom).toBeLessThanOrEqual(action.bodyBottom + 1);
          expect(action.left).toBeGreaterThanOrEqual(0);
          expect(action.right).toBeLessThanOrEqual(width);
        };
        const check = async (titleY?: number) => {
          const now = await geometry();
          expect(now.pageHeight).toBeLessThanOrEqual(height);
          expect(now.pageWidth).toBeLessThanOrEqual(width);
          expect(now.horizontalOverflow).toBe(false);
          expect(Math.abs(now.titleY - now.railY)).toBeLessThanOrEqual(1);
          if (titleY !== undefined) expect(now.titleY).toBe(titleY);
          expect(now.bodyTop).toBeGreaterThanOrEqual(now.headerBottom - 1);
          expect(now.bodyBottom).toBeLessThanOrEqual(height);
          expect(now.contentWidth).toBeLessThanOrEqual(600);
          if (
            now.contentHeight + (width === 1000 ? 60 : 36) <=
            now.bodyHeight
          ) {
            if (width === 720) {
              expect(
                Math.abs(now.contentTop - now.bodyTop - 18),
              ).toBeLessThanOrEqual(1);
            } else {
              expect(Math.abs(now.centerOffset)).toBeLessThanOrEqual(1);
              expect(now.contentTop - now.headerBottom).toBeGreaterThan(29);
            }
          } else {
            expect(now.bodyScroll).toBeGreaterThan(now.bodyClient);
          }
          return now;
        };
        try {
          await open(page, "#signin");
          await page
            .getByRole("button", { name: "Install", exact: true })
            .waitFor();
          await page.evaluate(() => {
            globalThis.__workbench!.setAnswer("sign_in_to_copilotkit", {
              mode: "never",
            });
            globalThis.__workbench!.setAnswer("copilotkit_sign_in_page", {
              mode: "value",
              value: null,
            });
          });
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByText("Checking your OpenBot account…", { exact: true })
            .waitFor();
          await shot("checking");
          const initial = await check();
          await expectSettled(() =>
            page.locator(".sign-in-wait h3").count(),
          ).toBe(0);
          await expectSettled(() =>
            page.locator(".sign-in-wait .step-spinner").count(),
          ).toBe(1);
          await reachable(".sign-in-wait button");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("copilotkit_sign_in_page", {
              mode: "value",
              value: {
                url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
                userCode: "WXYZ-2345",
              },
            }),
          );
          await page.getByText("WXYZ-2345", { exact: true }).waitFor();
          await page.evaluate(() => {
            document.querySelector<HTMLElement>(".setup-body")!.scrollTop = 0;
          });
          await shot("code");
          await check(initial.titleY);
          const code = await page.evaluate(() => {
            const element =
              document.querySelector<HTMLElement>(".sign-in-code")!;
            const box = element.getBoundingClientRect();
            const row = element.parentElement!.getBoundingClientRect();
            const group = element.closest(".sign-in-wait")!;
            const instruction = group.querySelector<HTMLElement>("h3")!;
            const status = group.querySelector<HTMLElement>(".status-line")!;
            return {
              instruction: instruction.textContent,
              status: status.textContent,
              spinners: group.querySelectorAll(".step-spinner").length,
              instructionSize: Number.parseFloat(
                getComputedStyle(instruction).fontSize,
              ),
              statusSize: Number.parseFloat(getComputedStyle(status).fontSize),
              instructionBottom: instruction.getBoundingClientRect().bottom,
              statusTop: status.getBoundingClientRect().top,
              statusBottom: status.getBoundingClientRect().bottom,
              codeTop: row.top,
              left: box.left,
              right: box.right,
              rowLeft: row.left,
              rowRight: row.right,
              width: element.scrollWidth,
              client: element.clientWidth,
              help: group.textContent?.includes("open the sign-in page again"),
              actions: [...group.querySelectorAll("button, a")].map(
                (el) => el.textContent,
              ),
            };
          });
          expect(code.instruction).toBe(
            "Finish signing in to OpenBot in your browser…",
          );
          expect(code.status).toBe("Waiting for you to finish signing in…");
          expect(code.spinners).toBe(1);
          expect(code.instructionSize).toBeGreaterThan(code.statusSize);
          expect(code.instructionBottom).toBeLessThanOrEqual(code.statusTop);
          expect(code.statusBottom).toBeLessThanOrEqual(code.codeTop);
          expect(code.left).toBeGreaterThanOrEqual(code.rowLeft);
          expect(code.right).toBeLessThanOrEqual(code.rowRight);
          expect(code.width).toBeLessThanOrEqual(code.client + 1);
          expect(code.help).toBe(true);
          expect(code.actions).toEqual(["Open the sign-in page", "Cancel"]);
          await reachable(".sign-in-wait a");
          await page
            .getByRole("link", { name: "Open the sign-in page" })
            .click();
          expect(await page.evaluate(() => globalThis.__fake!.opened)).toEqual([
            "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
          ]);
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe("Cancel");
          await reachable(".sign-in-wait button");
          // A failed browser approval retains a reachable retry, then starts a fresh attempt.
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("sign_in_to_copilotkit", {
              mode: "fail",
              problem: { said: "Sign-in was interrupted." },
            }),
          );
          await page
            .getByText("Sign-in didn’t finish. Try again.", { exact: true })
            .waitFor();
          await shot("sign-in-failure");
          await check(initial.titleY);
          await reachable(".setup-panel .row button");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("sign_in_to_copilotkit", {
              mode: "never",
            }),
          );
          await page
            .getByRole("button", { name: "Try again", exact: true })
            .click();
          await page.getByText("WXYZ-2345", { exact: true }).waitFor();
          await page
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await page
            .getByRole("button", {
              name: "Sign in for a free local license key",
            })
            .waitFor();
          expect(
            await page.evaluate(() =>
              globalThis.__fake!.calls?.includes("cancel_local_eval"),
            ),
          ).toBe(true);
          await page
            .getByRole("button", {
              name: "Sign in for a free local license key",
            })
            .click();
          await page.getByText("WXYZ-2345", { exact: true }).waitFor();
          await page.evaluate(() => {
            globalThis.__workbench!.setAnswer("local_eval_terms", {
              mode: "value",
              value: { status: "engine-not-ready" },
            });
            globalThis.__workbench!.setAnswer("sign_in_to_copilotkit", {
              mode: "value",
              value: { signedIn: true },
            });
          });
          await page
            .getByRole("heading", { name: "Setting up this computer" })
            .waitFor();
          await shot("engine-wait");
          await check(initial.titleY);
          await expectSettled(() => page.locator(".sign-in-code").count()).toBe(
            0,
          );
          await page.evaluate(() => {
            globalThis.__workbench!.setAnswer("connect_copilotkit_apps", {
              mode: "fail",
              problem: {
                said:
                  "OpenBot couldn't set up your connectors. " +
                  "Check the internet connection and the organization's sign-in settings before trying again. ".repeat(
                    12,
                  ),
                detail: "The connection was reset while setting up connectors.",
              },
            });
            globalThis.__workbench!.setAnswer("local_eval_terms", {
              mode: "value",
              value: { status: "not-required" },
            });
          });
          await page
            .getByRole("heading", { name: "Set up your connectors" })
            .waitFor();
          await shot("long-failure");
          await check(initial.titleY);
          await reachable(".setup-panel .row button");
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe("Continue");
          await reachable(".setup-panel .row button.quiet");
          await shot("failure-recovery");
          await page
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  }
});

/** The approved agreement keeps the document, explanation, Read and Accept in one centered group. */
describe.concurrent.skipIf(!asked)("approved layout: agreement", () => {
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const) {
    for (const colorScheme of ["dark", "light"] as const) {
      test(`${width}x${height} ${colorScheme}: agreement is whole and centered`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        try {
          await open(page, "#licence-installing");
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Accept the license agreement" })
            .waitFor();
          await settled(page);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/license-${width}-${colorScheme}.png`,
            });
          const geometry = await page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".account-layout")!;
            const bodyElement =
              sheet.querySelector<HTMLElement>(".setup-body")!;
            const body = bodyElement.getBoundingClientRect();
            const panel = sheet.querySelector<HTMLElement>(".agreement-panel")!;
            const box = panel.getBoundingClientRect();
            const heading = sheet
              .querySelector<HTMLElement>("h1")!
              .getBoundingClientRect();
            const rail = document
              .querySelector<HTMLElement>(".rail-title")!
              .getBoundingClientRect();
            const link = panel
              .querySelector<HTMLAnchorElement>("a")!
              .parentElement!.getBoundingClientRect();
            const action = panel
              .querySelector<HTMLButtonElement>("button")!
              .getBoundingClientRect();
            const icon = panel
              .querySelector<SVGElement>("svg")
              ?.getBoundingClientRect();
            const explanation = panel
              .querySelector<HTMLElement>("p")!
              .getBoundingClientRect();
            const children = [
              ...panel.querySelectorAll<HTMLElement>("p, a, button, svg"),
            ].map((element) => element.getBoundingClientRect());
            return {
              narrowTopOffset:
                box.top -
                body.top -
                Number.parseFloat(getComputedStyle(bodyElement).paddingTop),
              panelWidth: box.width,
              horizontalCenterOffset:
                (box.left + box.right - body.left - body.right) / 2,
              contentWhole: children.every(
                (child) =>
                  child.left >= box.left &&
                  child.right <= box.right &&
                  child.top >= box.top &&
                  child.bottom <= box.bottom,
              ),
              iconWidth: icon?.width,
              iconHeight: icon?.height,
              iconDecorative: panel
                .querySelector<SVGElement>("svg")
                ?.getAttribute("aria-hidden"),
              iconVisibleBeforeExplanation:
                !!icon &&
                icon.width > 0 &&
                icon.height > 0 &&
                icon.bottom <= explanation.top,
              explanationBeforeRead: explanation.bottom <= link.top,
              pageWidth: document.documentElement.scrollWidth,
              pageHeight: document.documentElement.scrollHeight,
              headingOffset: heading.y - rail.y,
              centerOffset: (box.top + box.bottom - body.top - body.bottom) / 2,
              gap: action.top - link.bottom,
              whole: box.top >= body.top && box.bottom <= body.bottom,
              overflow: panel.scrollWidth > panel.clientWidth,
              documentIcons: panel.querySelectorAll("svg").length,
              explanationColor: getComputedStyle(
                panel.querySelector<HTMLElement>("p")!,
              ).color,
              headingColor: getComputedStyle(
                sheet.querySelector<HTMLElement>("h1")!,
              ).color,
            };
          });
          expect(geometry.pageWidth).toBeLessThanOrEqual(width);
          expect(geometry.pageHeight).toBeLessThanOrEqual(height);
          expect(Math.abs(geometry.headingOffset)).toBeLessThanOrEqual(1);
          if (width === 720)
            expect(Math.abs(geometry.narrowTopOffset)).toBeLessThanOrEqual(1);
          else expect(Math.abs(geometry.centerOffset)).toBeLessThanOrEqual(1);
          expect(geometry.gap).toBeCloseTo(24, 0);
          expect(geometry.whole).toBe(true);
          expect(geometry.overflow).toBe(false);
          expect(geometry.panelWidth).toBeLessThanOrEqual(600);
          expect(Math.abs(geometry.horizontalCenterOffset)).toBeLessThanOrEqual(
            1,
          );
          expect(geometry.contentWhole).toBe(true);
          expect(geometry.explanationBeforeRead).toBe(true);
          const acceptY = (await page
            .getByRole("button", { name: "Accept", exact: true })
            .boundingBox())!.y;
          for (const progress of [
            {
              step: "images",
              ok: true,
              running: true,
              detail: "Downloading OpenBot.",
              downloads: {
                done: 1,
                total: 5,
                bytes: 300_000_000,
                size: 1_100_000_000,
                bytesPerSecond: 9_000_000,
              },
            },
            {
              step: "engine",
              ok: true,
              running: true,
              elsewhere: true,
              detail: DOCKER_STARTING,
            },
          ]) {
            await emitProgress(page, progress);
            await settled(page);
            expect(
              (await page
                .getByRole("button", { name: "Accept", exact: true })
                .boundingBox())!.y,
            ).toBe(acceptY);
          }
          await page.evaluate(() =>
            (globalThis.__fake!.finishInstall as () => void)(),
          );
          await page
            .getByText(/The rest of the install starts after you accept/)
            .waitFor();
          await settled(page);
          expect(
            (await page
              .getByRole("button", { name: "Accept", exact: true })
              .boundingBox())!.y,
          ).toBe(acceptY);
          // Reading never consents: the native legal URL is opened and Accept keeps keyboard order.
          await page.evaluate(() =>
            document
              .querySelector<HTMLAnchorElement>(".agreement-panel a")!
              .focus(),
          );
          await page.keyboard.press("Enter");
          expect(await page.evaluate(() => globalThis.__fake!.opened)).toEqual([
            "https://copilotkit.ai/legal/developer-edition",
          ]);
          expect(
            await page.evaluate(() =>
              globalThis
                .__workbench!.calls()
                .some((call) => call.command === "connect_copilotkit_apps"),
            ),
          ).toBe(false);
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe("Accept");
          const reachable = async (selector: string) => {
            const seen = await page.evaluate((selector) => {
              const element = document.querySelector<HTMLElement>(selector)!;
              element.scrollIntoView({ block: "nearest" });
              element.focus();
              const box = element.getBoundingClientRect();
              const body = element
                .closest(".setup-body")!
                .getBoundingClientRect();
              const hit = document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              );
              return {
                focused: document.activeElement === element,
                hit: hit === element || element.contains(hit),
                whole:
                  box.top >= body.top - 1 &&
                  box.bottom <= body.bottom + 1 &&
                  box.left >= 0 &&
                  box.right <= innerWidth,
              };
            }, selector);
            expect(seen).toEqual({ focused: true, hit: true, whole: true });
          };
          await reachable(".agreement-panel button");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("connect_copilotkit_apps", {
              mode: "fail",
              problem: {
                said:
                  "Connection failed. " +
                  "Check your connection and organization settings before trying again. ".repeat(
                    40,
                  ),
                detail: "Connection reset.",
              },
            }),
          );
          await page.keyboard.press("Enter");
          await page
            .getByRole("heading", { name: "Set up your connectors" })
            .waitFor();
          await settled(page);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/license-error-${width}-${colorScheme}.png`,
            });
          const recovery = await page.evaluate(() => {
            const body = document.querySelector<HTMLElement>(
              ".account-layout .setup-body",
            )!;
            return {
              pageHeight: document.documentElement.scrollHeight,
              pageWidth: document.documentElement.scrollWidth,
              scrollable: body.scrollHeight > body.clientHeight,
              bodyOverflow: body.scrollWidth > body.clientWidth,
              headingY: document
                .querySelector<HTMLElement>(".account-layout h1")!
                .getBoundingClientRect().y,
              railY: document
                .querySelector<HTMLElement>(".rail-title")!
                .getBoundingClientRect().y,
            };
          });
          expect(recovery.pageHeight).toBeLessThanOrEqual(height);
          expect(recovery.pageWidth).toBeLessThanOrEqual(width);
          expect(recovery.bodyOverflow).toBe(false);
          expect(recovery.scrollable).toBe(true);
          expect(recovery.headingY).toBe(recovery.railY);
          await reachable(".setup-panel .row button");
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe("Continue");
          await reachable(".setup-panel .row button.quiet");
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/license-recovery-${width}-${colorScheme}.png`,
            });
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("connect_copilotkit_apps", {
              mode: "value",
              value: null,
            }),
          );
          await page
            .getByRole("button", { name: "Set up connectors", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
          expect(
            await page.evaluate(
              () =>
                globalThis
                  .__workbench!.calls()
                  .filter((call) => call.command === "connect_copilotkit_apps")
                  .length,
            ),
          ).toBe(2);
          // Preserve the reference's visible document hierarchy; do not relax these for missing source styling.
          expect(geometry.documentIcons).toBe(1);
          expect(geometry.iconVisibleBeforeExplanation).toBe(true);
          expect(geometry.iconWidth).toBe(28);
          expect(geometry.iconHeight).toBe(28);
          expect(geometry.iconDecorative).toBe("true");
          expect(geometry.explanationColor).toBe(geometry.headingColor);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  }
});

/** Authentication scrolls independently of the selected identity and Continue. */
describe.concurrent.skipIf(!asked)("approved layout: provider", () => {
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const) {
    for (const colorScheme of ["dark", "light"] as const) {
      test(`${width}x${height} ${colorScheme}: waiting, error, key, endpoint and signed frames`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const shot = async (state: string) => {
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/provider-${width}-${colorScheme}-${state}.png`,
            });
        };
        const geometry = () =>
          page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".provider-layout")!;
            const body = sheet.querySelector<HTMLElement>(".setup-body")!;
            const panel = body.querySelector<HTMLElement>(".chosen-provider")!;
            const identity = sheet.querySelector<HTMLElement>(
              ":scope > .setup-provider-identity",
            )!;
            const footer = sheet.querySelector<HTMLElement>(".setup-footer")!;
            const action =
              footer.querySelector<HTMLButtonElement>("button:last-child")!;
            const b = body.getBoundingClientRect(),
              p = panel.getBoundingClientRect(),
              i = identity.getBoundingClientRect(),
              f = footer.getBoundingClientRect(),
              a = action.getBoundingClientRect();
            const hit = document.elementFromPoint(
              a.x + a.width / 2,
              a.y + a.height / 2,
            );
            return {
              pageWidth: document.documentElement.scrollWidth,
              pageHeight: document.documentElement.scrollHeight,
              bodyBottom: b.bottom,
              footerTop: f.top,
              actionY: a.y,
              actionWhole: a.y >= 0 && a.bottom <= innerHeight,
              actionHit: !!hit && action.contains(hit),
              identity: { x: i.x, y: i.y, width: i.width, height: i.height },
              identityOutsideScroller: identity.parentElement === sheet,
              bodyOverflow: body.scrollWidth > body.clientWidth,
              panelWidth: p.width,
              leftOffset: p.left - b.left,
              topOffset:
                p.top -
                b.top -
                Number.parseFloat(getComputedStyle(body).paddingTop),
            };
          });
        let baseline: Awaited<ReturnType<typeof geometry>> | undefined;
        const check = async () => {
          const now = await geometry();
          expect(now.pageWidth).toBeLessThanOrEqual(width);
          expect(now.pageHeight).toBeLessThanOrEqual(height);
          expect(now.bodyBottom).toBeLessThanOrEqual(now.footerTop + 1);
          expect(now.actionWhole).toBe(true);
          expect(now.actionHit).toBe(true);
          expect(now.identityOutsideScroller).toBe(true);
          expect(now.bodyOverflow).toBe(false);
          expect(now.panelWidth).toBeLessThanOrEqual(600);
          expect(Math.abs(now.leftOffset)).toBeLessThanOrEqual(1);
          if (baseline) {
            expect(
              Math.abs(now.actionY - baseline.actionY),
            ).toBeLessThanOrEqual(1);
            expect(now.identity).toEqual(baseline.identity);
          }
          return now;
        };
        const reach = async (selector: string) => {
          expect(
            await page.evaluate((selector) => {
              const element = document.querySelector<HTMLElement>(selector)!;
              element.focus();
              element.scrollIntoView({ block: "nearest" });
              const b = element.getBoundingClientRect(),
                body = element
                  .closest<HTMLElement>(".setup-body")!
                  .getBoundingClientRect();
              // An inline link can wrap. Hit a real line box, rather than the empty center
              // of its enclosing bounding rectangle between two lines.
              const point = element.getClientRects()[0] ?? b;
              const hit = document.elementFromPoint(
                point.x + point.width / 2,
                point.y + point.height / 2,
              );
              return {
                focused: document.activeElement === element,
                whole: b.top >= body.top - 1 && b.bottom <= body.bottom + 1,
                hit: !!hit && element.contains(hit),
              };
            }, selector),
          ).toEqual({ focused: true, whole: true, hit: true });
          await check();
        };
        try {
          await open(page);
          await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
          await page.evaluate(async () => {
            const catalogue = (await globalThis.__workbench!.call(
              "providers",
            )) as { id: string; caution: unknown }[];
            globalThis.__workbench!.setAnswer("providers", {
              mode: "value",
              value: catalogue.map((row) =>
                row.id === "anthropic"
                  ? {
                      ...row,
                      caution: {
                        says: "A Claude plan carries a separate monthly pool of Agent SDK credits. When that pool is empty, Bots stop until it renews or you add API credits.",
                        reads_more_at: "https://openbot.test/plan-credits",
                      },
                    }
                  : row,
              ),
            });
            globalThis.__workbench!.setAnswer("begin_claude_sign_in", {
              mode: "value",
              value: "https://openbot.test/approve",
            });
            globalThis.__workbench!.setAnswer("finish_claude_sign_in", {
              mode: "never",
            });
          });
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
          await page.getByText("Anthropic", { exact: true }).click();
          await settled(page);
          baseline = await check();
          await shot("long-caution");
          await page
            .getByRole("button", {
              name: "Sign in with Anthropic",
              exact: true,
            })
            .click();
          await page
            .getByText("Waiting for you to approve it…", { exact: true })
            .waitFor();
          await settled(page);
          await page.evaluate(() => {
            document.querySelector<HTMLElement>(
              ".provider-layout .setup-body",
            )!.scrollTop = 0;
          });
          const waiting = await check();
          // Read from the top at every size, so the tab row stays where it is as the panel changes.
          expect(Math.abs(waiting.topOffset)).toBeLessThanOrEqual(1);
          await shot("waiting");
          // The initial narrow view must say what is happening before the fallback link.
          const waitingStatus = await page
            .getByText("Waiting for you to approve it…", { exact: true })
            .boundingBox();
          expect(waitingStatus).not.toBeNull();
          expect(waitingStatus!.y).toBeGreaterThanOrEqual(
            waiting.identity.y + waiting.identity.height,
          );
          expect(waitingStatus!.y + waitingStatus!.height).toBeLessThanOrEqual(
            waiting.bodyBottom + 1,
          );
          await reach(".chosen-provider .caution a");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("finish_claude_sign_in", {
              mode: "fail",
              problem: {
                said: "OpenBot could not finish signing in. Check your connection and try again.",
                detail:
                  "The sign-in service could not be reached. Try signing in again after the connection is restored.",
              },
            }),
          );
          await page
            .getByText(
              "OpenBot could not finish signing in. Check your connection and try again.",
              { exact: true },
            )
            .waitFor();
          await settled(page);
          await check();
          await shot("error");
          await page
            .getByRole("tab", { name: "Use an API key", exact: true })
            .click();
          await page
            .getByLabel("Anthropic API key", { exact: true })
            .fill("test-provider-key");
          await settled(page);
          await reach("#key");
          await shot("api-key");
          let continueFocused = false;
          for (let n = 0; n < 12 && !continueFocused; n++) {
            await page.keyboard.press("Tab");
            continueFocused = await page.evaluate(
              () =>
                document.activeElement ===
                document.querySelector<HTMLElement>(
                  ".setup-footer button:last-child",
                ),
            );
          }
          expect(continueFocused).toBe(true);
          await check();
          await page
            .getByRole("button", { name: "Choose a different provider" })
            .click();
          await page
            .getByText("Any OpenAI-compatible endpoint", { exact: true })
            .click();
          await page
            .getByLabel("Base URL", { exact: true })
            .fill("https://models.example.test/v1");
          await page
            .getByText("Advanced compatible endpoint options", { exact: true })
            .click();
          await page
            .getByLabel("Container Base URL, if different", { exact: true })
            .fill("http://model:11434/v1");
          await page
            .getByLabel("Model name", { exact: true })
            .fill("test-model");
          await settled(page);
          const endpoint = await geometry();
          expect(
            Math.abs(endpoint.actionY - baseline.actionY),
          ).toBeLessThanOrEqual(1);
          baseline = endpoint;
          for (const selector of [
            "#base",
            "#container-base",
            "#model",
            "#ekey",
          ])
            await reach(selector);
          await shot("endpoint");
          const beforeDownload = await measure(page);
          await page.evaluate(() => {
            globalThis.__fake!.download = {
              done: 400_000_000,
              total: 1_600_000_000,
            };
          });
          await page.getByText("400.0 MB of 1.6 GB").waitFor();
          expect(await measure(page)).toEqual(beforeDownload);
          await check();
          await page.evaluate(() => {
            globalThis.__fake!.download = null;
          });
          await page
            .getByText("400.0 MB of 1.6 GB")
            .waitFor({ state: "hidden" });
          expect(await measure(page)).toEqual(beforeDownload);
          await page.evaluate(() =>
            (
              globalThis.__fake as unknown as { finishSetUp(): void }
            ).finishSetUp(),
          );
          await page
            .getByText("OpenBot is installed", { exact: true })
            .waitFor();
          expect(await measure(page)).toEqual(beforeDownload);
          await check();
          await page
            .getByRole("button", { name: "Choose a different provider" })
            .click();
          await page.getByText("Anthropic", { exact: true }).click();
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("finish_claude_sign_in", {
              mode: "never",
            }),
          );
          await page
            .getByRole("button", {
              name: "Sign in with Anthropic",
              exact: true,
            })
            .click();
          await page
            .getByText("Waiting for you to approve it…", { exact: true })
            .waitFor();
          await settled(page);
          baseline = await geometry();
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("finish_claude_sign_in", {
              mode: "value",
              value: "test-provider-token",
            }),
          );
          await page
            .getByText("Signed in to Anthropic.", { exact: false })
            .waitFor();
          await check();
          await shot("signed");
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});
describe.concurrent.skipIf(!asked)("approved layout: install", () => {
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const) {
    for (const colorScheme of ["light", "dark"] as const) {
      test(`${width}x${height} ${colorScheme}: download, unpack, prompt, failure and completion`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const emit = (payload: Record<string, unknown>) =>
          page.evaluate(
            (payload) =>
              globalThis.__workbench!.emit("setup:progress", payload),
            payload,
          );
        const shot = async (state: string) => {
          await settled(page);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/install-${width}-${colorScheme}-${state}.png`,
            });
        };
        const geometry = () =>
          page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".install-layout")!;
            const body = sheet.querySelector<HTMLElement>(".setup-body")!;
            const content = body.querySelector<HTMLElement>(".setup-content")!;
            const footer = sheet.querySelector<HTMLElement>(".setup-footer")!;
            const header = sheet.querySelector<HTMLElement>(
              ".setup-header-block",
            )!;
            const b = body.getBoundingClientRect(),
              c = content.getBoundingClientRect(),
              f = footer.getBoundingClientRect(),
              h = header.getBoundingClientRect();
            const rows = [
              ...sheet.querySelectorAll<HTMLElement>(
                ".setup-progress-focus > .step",
              ),
            ];
            return {
              pageWidth: document.documentElement.scrollWidth,
              pageHeight: document.documentElement.scrollHeight,
              horizontalOverflow: [body, content, ...rows].some(
                (e) => e.scrollWidth > e.clientWidth + 1,
              ),
              headerBottom: h.bottom,
              bodyTop: b.top,
              bodyBottom: b.bottom,
              bodyHeight: b.height,
              footerTop: f.top,
              footerBottom: f.bottom,
              contentWidth: c.width,
              contentHeight: c.height,
              centerX: (c.left + c.right - b.left - b.right) / 2,
              centerY: (c.top + c.bottom - b.top - b.bottom) / 2,
              topOffset:
                c.top +
                body.scrollTop -
                b.top -
                Number.parseFloat(getComputedStyle(body).paddingTop),
              rows: rows.map((row) => ({
                label: row.getAttribute("aria-label"),
                top: row.getBoundingClientRect().top,
                current: !!row.querySelector(
                  ".mark.active, .mark.waiting, .mark.bad",
                ),
                labelSize: Number.parseFloat(
                  getComputedStyle(
                    row.querySelector<HTMLElement>(".step-label")!,
                  ).fontSize,
                ),
                background: getComputedStyle(row).backgroundColor,
                border: Number.parseFloat(
                  getComputedStyle(row).borderRightWidth,
                ),
              })),
            };
          });
        const check = async () => {
          await settled(page);
          const now = await geometry();
          expect(now.pageWidth).toBeLessThanOrEqual(width);
          expect(now.pageHeight).toBeLessThanOrEqual(height);
          expect(now.horizontalOverflow).toBe(false);
          expect(now.bodyTop).toBeGreaterThanOrEqual(now.headerBottom - 1);
          expect(now.bodyBottom).toBeLessThanOrEqual(now.footerTop + 1);
          expect(now.footerBottom).toBeLessThanOrEqual(height);
          expect(now.contentWidth).toBeLessThanOrEqual(600);
          expect(Math.abs(now.centerX)).toBeLessThanOrEqual(1);
          if (width === 1000 && now.contentHeight + 60 <= now.bodyHeight)
            expect(Math.abs(now.centerY)).toBeLessThanOrEqual(1);
          if (width === 720)
            expect(Math.abs(now.topOffset)).toBeLessThanOrEqual(1);
          const current = now.rows.findIndex((row) => row.current);
          if (current >= 0) expect(current).toBe(0);
          if (now.rows.length > 1 && now.rows[0]?.current) {
            expect(now.rows[0].labelSize).toBeGreaterThan(
              now.rows[1]!.labelSize,
            );
            expect(now.rows[0].border).toBe(0);
            expect(now.rows[1]!.border).toBe(0);
            expect(now.rows[1]!.top).toBeGreaterThan(now.rows[0].top);
          }
          return now;
        };
        const reach = async (label: string) => {
          // Use actual Tab navigation; programmatic focus alone does not establish keyboard reachability.
          let focused = false;
          for (let n = 0; n < 30 && !focused; n++) {
            await page.keyboard.press("Tab");
            focused = await page.evaluate(
              (label) => document.activeElement?.textContent?.trim() === label,
              label,
            );
          }
          expect(focused).toBe(true);
          expect(
            await page.evaluate((label) => {
              const element = [
                ...document.querySelectorAll<HTMLButtonElement>(
                  ".install-layout button",
                ),
              ].find((e) => e.textContent?.trim() === label)!;
              const r = element.getBoundingClientRect(),
                hit = document.elementFromPoint(
                  r.x + r.width / 2,
                  r.y + r.height / 2,
                );
              const container = element
                .closest<HTMLElement>(".setup-body, .setup-footer")!
                .getBoundingClientRect();
              return {
                hit: !!hit && element.contains(hit),
                visible:
                  r.top >= container.top - 1 &&
                  r.bottom <= container.bottom + 1 &&
                  r.bottom <= innerHeight &&
                  r.left >= 0 &&
                  r.right <= innerWidth,
                enabled: !element.disabled,
              };
            }, label),
          ).toEqual({ hit: true, visible: true, enabled: true });
        };
        try {
          await open(page, "#licence-installing");
          await page
            .getByRole("button", { name: "Install", exact: true })
            .waitFor();
          await page.evaluate(() => {
            globalThis.__workbench!.setAnswer("prepare_installation", {
              mode: "never",
            });
            globalThis.__workbench!.setAnswer("allow_podman_install", {
              mode: "value",
              value: true,
            });
            globalThis.__workbench!.setAnswer("set_up_local_eval", {
              mode: "never",
            });
          });
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Accept", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Installing OpenBot", exact: true })
            .waitFor();
          await emit({
            step: "engine",
            ok: true,
            running: false,
            detail: "The software OpenBot runs on is ready.",
          });
          await emit({
            step: "images",
            ok: true,
            running: true,
            detail: "Downloading local software.",
            downloads: {
              bytes: 568_900_000,
              size: 872_800_000,
              done: 2,
              total: 5,
              bytesPerSecond: 9_000_000,
            },
          });
          await page
            .getByText("568.9 MB of 872.8 MB", { exact: false })
            .waitFor();
          const download = await check();
          expect(download.rows[0]?.label).toBe("Downloading OpenBot");
          expect(download.rows[1]?.label).toBe("Preparing this computer");
          await expectSettled(() =>
            page.getByRole("button", { name: "Cancel", exact: true }).count(),
          ).toBe(0);
          await shot("download");
          await emit({
            step: "images",
            ok: true,
            running: true,
            detail: "Unpacking local software.",
            downloads: {
              bytes: 872_800_000,
              size: 872_800_000,
              done: 2,
              total: 5,
            },
          });
          await page
            .getByText("Unpacking OpenBot (3 of 5).", { exact: false })
            .waitFor();
          await check();
          await shot("unpack");
          // Before macOS's password prompt: why, and Continue, in reach at every size. The prompt
          // comes only on Continue.
          await emit({
            step: "install-engine",
            ok: true,
            running: true,
            asks: true,
            beforePrompt: true,
            detail:
              "OpenBot needs to install the software it runs on. Choose Continue, then enter your Mac password when your Mac asks for it.",
          });
          await page
            .getByRole("region", {
              name: "Your Mac will ask for your password",
            })
            .waitFor();
          await check();
          await reach("Continue");
          await shot("before-prompt");
          await page
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          expect(
            await page.evaluate(
              () =>
                globalThis
                  .__workbench!.calls()
                  .filter((c) => c.command === "allow_podman_install").length,
            ),
          ).toBe(1);
          const asking =
            "OpenBot needs your password to install what it needs to run. Try again to open the password prompt.";
          await emit({
            step: "install-engine",
            ok: true,
            running: true,
            asks: true,
            detail: asking,
          });
          await page
            .getByRole("region", { name: "Your password is needed" })
            .waitFor();
          await check();
          await reach("Try again");
          await shot("prompt");
          await page
            .getByRole("button", { name: "Try again", exact: true })
            .click();
          expect(
            await page.evaluate(
              () =>
                globalThis
                  .__workbench!.calls()
                  .filter((c) => c.command === "allow_podman_install").length,
            ),
          ).toBe(2);
          await emit({
            step: "install-engine",
            ok: true,
            running: false,
            detail: "Ready.",
          });
          await emit({
            step: "images",
            ok: false,
            running: false,
            detail: "The download was interrupted.",
          });
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("prepare_installation", {
              mode: "fail",
              problem: {
                said: "The download was interrupted. Check your internet connection and retry installation.",
                detail: "Connection reset while downloading OpenBot.",
              },
            }),
          );
          await page
            .getByRole("button", { name: "Retry installation", exact: true })
            .waitFor();
          await check();
          await reach("Back");
          await reach("Retry installation");
          await shot("failure");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("prepare_installation", {
              mode: "value",
              value: null,
            }),
          );
          await page
            .getByRole("button", { name: "Retry installation", exact: true })
            .click();
          // Successful installation advances automatically to AI, preserving the real flow.
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
          await shot("complete");
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});

describe.concurrent.skipIf(!asked)("approved layout: finishing", () => {
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const)
    for (const colorScheme of ["light", "dark"] as const)
      test(`${width}x${height} ${colorScheme}: current phases, cancellation and reachable recovery`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const shot = async (state: string) => {
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/finish-${width}-${colorScheme}-${state}.png`,
            });
        };
        const geometry = () =>
          page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".finishing-layout")!;
            const body = sheet.querySelector<HTMLElement>(".setup-body")!;
            const content = body.querySelector<HTMLElement>(".setup-content")!;
            const footer = sheet.querySelector<HTMLElement>(
              ":scope > .setup-footer",
            )!;
            const checkbox = footer.querySelector<HTMLInputElement>(
              'input[type="checkbox"]',
            )!;
            const b = body.getBoundingClientRect(),
              c = content.getBoundingClientRect(),
              f = footer.getBoundingClientRect(),
              a = checkbox.getBoundingClientRect();
            const hit = document.elementFromPoint(
              a.x + a.width / 2,
              a.y + a.height / 2,
            );
            const memory = globalThis as unknown as {
              finishingConsent?: Element;
            };
            memory.finishingConsent ??= checkbox;
            return {
              sameConsent: memory.finishingConsent === checkbox,
              settingsReads: globalThis
                .__workbench!.calls()
                .filter(
                  (call) =>
                    call.command === "plugin:openbot-desktop|usage_data",
                ).length,
              pageWidth: document.documentElement.scrollWidth,
              pageHeight: document.documentElement.scrollHeight,
              horizontalOverflow: body.scrollWidth > body.clientWidth,
              bodyBottom: b.bottom,
              footerTop: f.top,
              checkbox: { x: a.x, y: a.y },
              checkboxWhole: a.top >= 0 && a.bottom <= innerHeight,
              checkboxHit: hit === checkbox,
              contentWidth: c.width,
              centerX: (c.left + c.right - b.left - b.right) / 2,
              centerY: (c.top + c.bottom - b.top - b.bottom) / 2,
              topOffset:
                c.top -
                b.top +
                body.scrollTop -
                Number.parseFloat(getComputedStyle(body).paddingTop),
              fits: body.scrollHeight <= body.clientHeight + 1,
              spinners: sheet.querySelectorAll(".step-spinner").length,
              journey: sheet.querySelectorAll(".journey").length,
              milestones: [
                ...sheet.querySelectorAll(".setup-milestones > .step"),
              ].map((row) => ({
                running: row.querySelector(".step-spinner") !== null,
                text: row.textContent ?? "",
              })),
            };
          });
        let consent: { x: number; y: number } | undefined;
        let settingsReads: number | undefined;
        const check = async (journey: boolean, state: string) => {
          await settled(page);
          const now = await geometry();
          expect(now.sameConsent).toBe(true);
          if (settingsReads === undefined) settingsReads = now.settingsReads;
          expect(now.settingsReads).toBe(settingsReads);
          expect(now.settingsReads).toBeGreaterThan(0);
          expect(now.pageWidth).toBeLessThanOrEqual(width);
          expect(now.pageHeight).toBeLessThanOrEqual(height);
          expect(now.horizontalOverflow).toBe(false);
          expect(now.bodyBottom).toBeLessThanOrEqual(now.footerTop + 1);
          expect(now.checkboxWhole).toBe(true);
          expect(now.checkboxHit).toBe(true);
          expect(now.contentWidth).toBeLessThanOrEqual(600);
          expect(Math.abs(now.centerX)).toBeLessThanOrEqual(1);
          if (width === 720)
            expect(Math.abs(now.topOffset)).toBeLessThanOrEqual(1);
          else if (now.fits)
            expect(Math.abs(now.centerY)).toBeLessThanOrEqual(1);
          if (consent) expect(now.checkbox).toEqual(consent);
          else consent = now.checkbox;
          expect(now.journey).toBe(journey ? 1 : 0);
          expect(now.spinners).toBe(journey ? 1 : 0);
          if (journey)
            for (const row of now.milestones) {
              expect(row.running).toBe(false);
              expect(row.text).not.toMatch(/Failed|Waiting|Paused/);
              expect(row.text).toContain("Complete");
            }
          await page.evaluate(() => {
            document.querySelector<HTMLElement>(
              ".finishing-layout .setup-body",
            )!.scrollTop = 0;
          });
          await shot(state);
        };
        const reach = async (name: string) => {
          const button = page
            .locator(".finishing-layout")
            .getByRole("button", { name, exact: true });
          await button.waitFor();
          const result = await page.evaluate((name) => {
            const button = [
              ...document.querySelectorAll<HTMLButtonElement>(
                ".finishing-layout button",
              ),
            ].find((button) => button.textContent?.trim() === name)!;
            button.scrollIntoView({ block: "nearest" });
            button.focus();
            const a = button.getBoundingClientRect();
            const body = button
              .closest<HTMLElement>(".setup-body")!
              .getBoundingClientRect();
            const hit = document.elementFromPoint(
              a.x + a.width / 2,
              a.y + a.height / 2,
            );
            return {
              focused: document.activeElement === button,
              whole: a.top >= body.top - 1 && a.bottom <= body.bottom + 1,
              hit: hit !== null && button.contains(hit),
            };
          }, name);
          expect(result).toEqual({ focused: true, whole: true, hit: true });
        };
        const releaseSetup = async () =>
          page.evaluate(() => (globalThis.__fake!.finishSetUp as () => void)());
        const hold = async (command: string) =>
          page.evaluate(
            (command) =>
              globalThis.__workbench!.setAnswer(command, { mode: "never" }),
            command,
          );
        try {
          await toTheAiStep(page);
          await hold("connect_local_eval");
          await hold("run_local_eval");
          await hold("start_stack");
          await page.getByText("Anthropic", { exact: true }).click();
          await page
            .getByRole("tab", { name: "Use an API key", exact: true })
            .click();
          await page
            .getByLabel("Anthropic API key", { exact: true })
            .fill("a-key-for-this-test");
          await page
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Finishing setup" })
            .waitFor();
          await page.locator(".journey").waitFor();
          await check(true, "setup");
          await reach("Cancel");
          await page
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await reach("Retry");
          await check(false, "cancelled");
          expect(
            await page.evaluate(() =>
              globalThis
                .__workbench!.calls()
                .some((call) => call.command === "cancel_local_eval"),
            ),
          ).toBe(true);
          await page
            .getByRole("button", { name: "Retry", exact: true })
            .click();
          await page.locator(".journey").waitFor();
          await check(true, "setup-retry");
          await releaseSetup();
          await page
            .getByText("Connecting OpenBot to its services", { exact: true })
            .waitFor();
          await check(true, "connect");
          // Use recorded setup report instead of calling the paused run_local_eval command.
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("connect_local_eval", {
              mode: "value",
              value: {
                outcome: "completed",
                stack: { id: "local-abc123" },
                reason: null,
                conflicted: false,
              },
            }),
          );
          await page
            .getByRole("listitem", { name: "Connecting OpenBot", exact: true })
            .waitFor();
          await check(true, "wait");
          await reach("Cancel");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("run_local_eval", {
              mode: "value",
              value: {
                outcome: "completed",
                stack: {
                  id: "local-abc123",
                  installedRelease: "0.16.0-rc.10",
                  step: "ready",
                  urls: {
                    api: "http://127.0.0.1:64770",
                    dashboard: "http://127.0.0.1:64771",
                    gateway: "ws://127.0.0.1:64772",
                  },
                  hasFailedStep: false,
                  updateInProgress: false,
                  unfinishedUpdate: null,
                  observed: null,
                },
                reason: null,
                readiness: "ready",
                licence: "valid",
                licenceExpiresAt: null,
                checksPassed: false,
              },
            }),
          );
          await page.locator(".cannot-cancel").waitFor();
          await expectSettled(() =>
            page.getByRole("button", { name: "Cancel", exact: true }).count(),
          ).toBe(0);
          await expectSettled(() =>
            page.locator(".cannot-cancel").textContent(),
          ).toContain("half started");
          await check(true, "start");
          // Exercise a real failure and Retry from the native Start call.
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("start_stack", {
              mode: "fail",
              problem: {
                said: "OpenBot could not start. Retry, and copy the logs if it stops again.",
              },
            }),
          );
          await reach("Retry");
          const logActions = await page.evaluate(() =>
            [...document.querySelectorAll(".finishing-layout button")]
              .filter((button) =>
                ["Copy logs", "Save to a file"].includes(
                  button.textContent?.trim() ?? "",
                ),
              )
              .map((button) => button.textContent?.trim()),
          );
          // Check every offered log action before the exact-count assertion below.
          const logsReachable = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                ".finishing-layout button",
              ),
            ]
              .filter((button) =>
                ["Copy logs", "Save to a file"].includes(
                  button.textContent?.trim() ?? "",
                ),
              )
              .map((button) => {
                button.scrollIntoView({ block: "nearest" });
                button.focus();
                const a = button.getBoundingClientRect(),
                  b = button
                    .closest<HTMLElement>(".setup-body")!
                    .getBoundingClientRect();
                const hit = document.elementFromPoint(
                  a.x + a.width / 2,
                  a.y + a.height / 2,
                );
                return {
                  focused: document.activeElement === button,
                  whole: a.top >= b.top - 1 && a.bottom <= b.bottom + 1,
                  hit: !!hit && button.contains(hit),
                };
              }),
          );
          for (const reachable of logsReachable)
            expect(reachable).toEqual({
              focused: true,
              whole: true,
              hit: true,
            });
          await reach("Back");
          await check(false, "failure");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("start_stack", { mode: "never" }),
          );
          await page
            .getByRole("button", { name: "Retry", exact: true })
            .click();
          await page.locator(".journey").waitFor();
          await check(true, "retry");
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("start_stack", {
              mode: "fail",
              problem: {
                said: "OpenBot found data from a previous installation.",
                leftover_reset: [
                  "openbot_agent-profiles",
                  "openbot-workspace-general-assistant",
                ],
                leftover_containers: ["openbot-agent-computer-1"],
              },
            }),
          );
          await page
            .getByRole("heading", {
              name: "A previous OpenBot installation left data here",
            })
            .waitFor();
          await reach("Start fresh");
          await reach("Back");
          await expectSettled(() =>
            page.getByRole("button", { name: "Retry", exact: true }).count(),
          ).toBe(0);
          await check(false, "leftover");
          await page.evaluate(() =>
            document
              .querySelector<HTMLInputElement>(
                '.usage-choice input[type="checkbox"]',
              )!
              .focus(),
          );
          await page.keyboard.press("Space");
          await settled(page);
          expect(
            await page.evaluate(() =>
              globalThis
                .__workbench!.calls()
                .filter(
                  (call) =>
                    call.command === "plugin:openbot-desktop|set_usage_data",
                )
                .map((call) => call.args?.share),
            ),
          ).toEqual([false]);
          expect(
            await page.evaluate(
              () =>
                document.querySelector<HTMLInputElement>(
                  '.usage-choice input[type="checkbox"]',
                )!.checked,
            ),
          ).toBe(false);
          await check(false, "consent-changed");
          expect(logActions).toEqual(["Copy logs", "Save to a file"]);
        } finally {
          await page.close();
        }
      }, 60_000);
});

/*
 * Seen on a Mac with a 1024x768 screen: Start failed, and the window showed "Failed · OpenBot did
 * not start." at the top while what went wrong, its logs and Retry sat below the fold, with nothing
 * to say the window scrolls. The tester found them only with Page Down. What went wrong and Retry
 * are in view as the failure arrives, at every size the window can be.
 */
describe.concurrent.skipIf(!asked)("approved layout: failed start", () => {
  for (const [width, height] of [
    [1000, 800],
    [1024, 768],
    // The setup window on that 1024x768 screen, under the menu bar and above the Dock.
    [990, 620],
    [720, 560],
  ] as const)
    for (const colorScheme of ["light", "dark"] as const)
      test(`${width}x${height} ${colorScheme}: what went wrong and Retry are in view without scrolling`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        try {
          await toTheAiStep(page);
          await page.evaluate(() => {
            globalThis.__workbench!.setAnswer("connect_local_eval", {
              mode: "value",
              value: {
                outcome: "completed",
                stack: { id: "local-abc123" },
                reason: null,
                conflicted: false,
              },
            });
            globalThis.__workbench!.setAnswer("run_local_eval", {
              mode: "value",
              value: {
                outcome: "completed",
                stack: {
                  id: "local-abc123",
                  installedRelease: "0.16.0-rc.10",
                  step: "ready",
                  urls: {
                    api: "http://127.0.0.1:64770",
                    dashboard: "http://127.0.0.1:64771",
                    gateway: "ws://127.0.0.1:64772",
                  },
                  hasFailedStep: false,
                  updateInProgress: false,
                  unfinishedUpdate: null,
                  observed: null,
                },
                reason: null,
                readiness: "ready",
                licence: "valid",
                licenceExpiresAt: null,
                checksPassed: false,
              },
            });
            // The longest way forward Start says today, with the output behind it.
            globalThis.__workbench!.setAnswer("start_stack", {
              mode: "fail",
              problem: {
                said: "Docker Desktop isn't sharing your OpenBot folder, so OpenBot can't start. In Docker Desktop's Settings, open File sharing, add /Users/someone/OpenBot, and apply the change. Then try again.",
                detail:
                  "Error response from daemon: mounts denied: The path /Users/someone/OpenBot is not shared from the host and is not known to Docker.",
              },
            });
          });
          await page.getByText("Anthropic", { exact: true }).click();
          await page
            .getByRole("tab", { name: "Use an API key", exact: true })
            .click();
          await page
            .getByLabel("Anthropic API key", { exact: true })
            .fill("a-key-for-this-test");
          await page
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Finishing setup" })
            .waitFor();
          await page.evaluate(() =>
            (globalThis.__fake!.finishSetUp as () => void)(),
          );
          await page
            .locator(".finishing-layout")
            .getByRole("button", { name: "Retry", exact: true })
            .waitFor();
          await settled(page);
          // Measured as the failure arrived: nothing here scrolls the window.
          const seen = await page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".finishing-layout")!;
            const body = sheet.querySelector<HTMLElement>(".setup-body")!;
            const card = sheet.querySelector<HTMLElement>(
              '.blocker[role="alert"]',
            )!;
            const retry = [
              ...sheet.querySelectorAll<HTMLButtonElement>("button"),
            ].find((button) => button.textContent?.trim() === "Retry")!;
            const view = body.getBoundingClientRect();
            const inView = (element: Element) => {
              const box = element.getBoundingClientRect();
              const hit = document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              );
              return (
                box.height > 0 &&
                box.top >= Math.max(0, view.top) - 1 &&
                box.bottom <= Math.min(innerHeight, view.bottom) + 1 &&
                hit !== null &&
                element.contains(hit)
              );
            };
            return {
              heading: inView(card.querySelector("h2")!),
              said: inView(card.querySelector("p")!),
              retry: inView(retry),
              retries: [
                ...sheet.querySelectorAll<HTMLButtonElement>("button"),
              ].filter((button) => button.textContent?.trim() === "Retry")
                .length,
              pageWidth: document.documentElement.scrollWidth,
              pageHeight: document.documentElement.scrollHeight,
              horizontalOverflow: body.scrollWidth > body.clientWidth,
            };
          });
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/failed-start-${width}x${height}-${colorScheme}.png`,
            });
          expect(seen).toEqual({
            heading: true,
            said: true,
            retry: true,
            retries: 1,
            pageWidth: seen.pageWidth,
            pageHeight: seen.pageHeight,
            horizontalOverflow: false,
          });
          expect(seen.pageWidth).toBeLessThanOrEqual(width);
          expect(seen.pageHeight).toBeLessThanOrEqual(height);
          // Everything else the failure offers is still there, under it.
          for (const name of ["Copy logs", "Save to a file", "Back"])
            await expectSettled(() =>
              page
                .locator(".finishing-layout")
                .getByRole("button", { name, exact: true })
                .count(),
            ).toBe(1);
        } finally {
          await page.close();
        }
      }, 60_000);
});

describe.concurrent.skipIf(!asked)("approved layout: finishing", () => {
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const)
    for (const colorScheme of ["light", "dark"] as const)
      test(`${width}x${height} ${colorScheme}: held setup, lost backend and Start fresh`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const state = async () => {
          await settled(page);
          return page.evaluate(() => {
            const sheet =
              document.querySelector<HTMLElement>(".finishing-layout")!;
            const body = sheet.querySelector<HTMLElement>(".setup-body")!;
            const footer = sheet.querySelector<HTMLElement>(
              ":scope > .setup-footer",
            )!;
            const checkbox = footer.querySelector<HTMLInputElement>(
              'input[type="checkbox"]',
            )!;
            const b = body.getBoundingClientRect(),
              f = footer.getBoundingClientRect(),
              a = checkbox.getBoundingClientRect();
            const memory = globalThis as unknown as { heldConsent?: Element };
            memory.heldConsent ??= checkbox;
            return {
              sameConsent: memory.heldConsent === checkbox,
              settingsReads: globalThis
                .__workbench!.calls()
                .filter(
                  (call) =>
                    call.command === "plugin:openbot-desktop|usage_data",
                ).length,
              width: document.documentElement.scrollWidth,
              height: document.documentElement.scrollHeight,
              overflow: body.scrollWidth > body.clientWidth,
              overlap: b.bottom > f.top + 1,
              consent: { x: a.x, y: a.y },
              consentWhole: a.top >= 0 && a.bottom <= innerHeight,
              consentHit:
                document.elementFromPoint(
                  a.x + a.width / 2,
                  a.y + a.height / 2,
                ) === checkbox,
              spinners: sheet.querySelectorAll(".step-spinner").length,
              journeys: sheet.querySelectorAll(".journey").length,
            };
          });
        };
        const reach = async (name: string) => {
          expect(
            await page.evaluate((name) => {
              const button = [
                ...document.querySelectorAll<HTMLButtonElement>(
                  ".finishing-layout button",
                ),
              ].find((button) => button.textContent?.trim() === name)!;
              button.scrollIntoView({ block: "nearest" });
              button.focus();
              const b = button.getBoundingClientRect(),
                body = button
                  .closest<HTMLElement>(".setup-body")!
                  .getBoundingClientRect();
              const hit = document.elementFromPoint(
                b.x + b.width / 2,
                b.y + b.height / 2,
              );
              return {
                focused: document.activeElement === button,
                whole: b.top >= body.top - 1 && b.bottom <= body.bottom + 1,
                hit: hit !== null && button.contains(hit),
              };
            }, name),
          ).toEqual({ focused: true, whole: true, hit: true });
        };
        const shot = async (name: string) => {
          await page.evaluate(() => {
            document.querySelector<HTMLElement>(
              ".finishing-layout .setup-body",
            )!.scrollTop = 0;
          });
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/finish-${width}-${colorScheme}-${name}.png`,
            });
        };
        try {
          await open(page);
          await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
          await page.evaluate(() => {
            const shortfall = {
              podman: true,
              cpu: false,
              memory: false,
              disk: true,
              diskGb: "7.4",
              freeOnDrive: true,
              mac: true,
              neededGb: "13",
            };
            globalThis.__workbench!.setAnswer("set_up_local_eval", {
              mode: "value",
              value: {
                outcome: "blocked",
                stack: null,
                reason: "resources-short",
                readiness: "unknown",
                licence: "unknown",
                licenceExpiresAt: null,
                checksPassed: false,
                shortfall,
              },
            });
            globalThis.__workbench!.setAnswer("local_eval_room", {
              mode: "value",
              value: shortfall,
            });
          });
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
          await page.getByText("Anthropic", { exact: true }).click();
          await page
            .getByRole("tab", { name: "Use an API key", exact: true })
            .click();
          await page
            .getByLabel("Anthropic API key", { exact: true })
            .fill("a-key-for-this-test");
          await page
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Finishing setup" })
            .waitFor();
          await page
            .getByRole("button", { name: "Try again", exact: true })
            .waitFor();
          await reach("Try again");
          await reach("Cancel");
          const held = await state();
          expect(held.width).toBeLessThanOrEqual(width);
          expect(held.height).toBeLessThanOrEqual(height);
          expect(held.overflow).toBe(false);
          expect(held.overlap).toBe(false);
          expect(held.sameConsent).toBe(true);
          expect(held.settingsReads).toBeGreaterThan(0);
          expect(held.consentWhole).toBe(true);
          expect(held.consentHit).toBe(true);
          expect(held.spinners).toBe(0);
          expect(held.journeys).toBe(0);
          await shot("held");
          await page.evaluate(() => {
            globalThis.__workbench!.setAnswer("local_eval_room", {
              mode: "value",
              value: null,
            });
            globalThis.__workbench!.setAnswer("set_up_local_eval", {
              mode: "value",
              value: {
                outcome: "failed",
                stack: null,
                reason: "stack-lost",
                readiness: "unknown",
                licence: "unknown",
                licenceExpiresAt: null,
                checksPassed: false,
              },
            });
          });
          await page
            .getByRole("button", { name: "Try again", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Start fresh", exact: true })
            .waitFor();
          await reach("Start fresh");
          await reach("Back");
          await expectSettled(() =>
            page.getByRole("button", { name: "Retry", exact: true }).count(),
          ).toBe(0);
          const lost = await state();
          expect(lost).toEqual(held);
          await shot("stack-lost");
          // A real Tab traversal reaches diagnostics from the last recovery action.
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() =>
              document.activeElement?.matches(
                '.usage-choice input[type="checkbox"]',
              ),
            ),
          ).toBe(true);
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("set_up_local_eval", {
              mode: "never",
            }),
          );
          await page
            .getByRole("button", { name: "Start fresh", exact: true })
            .click();
          await page.locator(".finishing-layout .journey").waitFor();
          const resumed = await state();
          expect(resumed.journeys).toBe(1);
          expect(resumed.spinners).toBe(1);
          expect(resumed.consent).toEqual(held.consent);
          expect(resumed.sameConsent).toBe(true);
          expect(resumed.settingsReads).toBe(held.settingsReads);
          expect(resumed.overlap).toBe(false);
          expect(resumed.overflow).toBe(false);
          await shot("fresh-recovery");
        } finally {
          await page.close();
        }
      }, 60_000);
});

describe.concurrent.skipIf(!asked)("approved layout: first screen", () => {
  /*
   * Dogfooding (Sam, Dec 28): OpenBot Cloud's heading, paragraph and sign-in button floated apart
   * in large, uneven gaps. The page reads as one block: the paragraph follows the subline as its
   * next paragraph, and the button comes at the step the Connect page uses between its text and
   * its action.
   */
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const)
    for (const colorScheme of ["light", "dark"] as const) {
      test(`${width}x${height} ${colorScheme}: OpenBot Cloud reads as one block, spaced as Connect is`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const gaps = () =>
          page.evaluate(() => {
            const bottom = (element: Element) =>
              element.getBoundingClientRect().bottom;
            const top = (element: Element) =>
              element.getBoundingClientRect().top;
            const cloud = document.querySelector(".cloud-sign-in");
            if (cloud) {
              const subline = document.querySelector(".choice-head > p")!;
              const lede = cloud.querySelector(".lede")!;
              const row = cloud.querySelector(".row")!;
              return {
                text: top(lede) - bottom(subline),
                action: top(row) - bottom(lede),
                inView: bottom(row) <= window.innerHeight,
              };
            }
            const form = document.querySelector(".connect-to-openbot")!;
            const row = form.querySelector(":scope > .row")!;
            const before = row.previousElementSibling!;
            return { text: 0, action: top(row) - bottom(before), inView: true };
          });
        try {
          await open(page, "", cloudBuilt);
          await page.locator(".cloud-sign-in .row button").waitFor();
          await settled(page);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/first-screen-cloud-${width}x${height}-${colorScheme}.png`,
            });
          const cloud = await gaps();
          await page
            .getByRole("button", { name: "Connect to it", exact: true })
            .click();
          await page.locator(".connect-to-openbot > .row").waitFor();
          await settled(page);
          const connect = await gaps();
          expect(cloud.inView).toBe(true);
          expect(cloud.text).toBeLessThanOrEqual(24);
          expect(Math.abs(cloud.action - connect.action)).toBeLessThanOrEqual(1);
        } finally {
          await page.close();
        }
      });
    }
});

describe.concurrent.skipIf(!asked)("approved layout: booking", () => {
  const calendarMessage = async (
    page: Page,
    event: string,
    reportedHeight?: string,
  ) => {
    await page.evaluate(
      ({ event, reportedHeight }) =>
        // Settles only on the fixture's acknowledgement. A fixture that never answers meets the
        // test's own timeout, rather than a 5 s timer a loaded runner can lose to a slow frame.
        new Promise<void>((resolve) => {
          const frame = document.querySelector<HTMLIFrameElement>(
            'iframe[title="Booking calendar"]',
          )!;
          const send = () =>
            frame.contentWindow!.postMessage(
              { testCalendar: { event, payload: { height: reportedHeight } } },
              "*",
            );
          const receive = (message: MessageEvent) => {
            if (
              message.origin === "https://calendly.com" &&
              message.source === frame.contentWindow &&
              message.data?.testCalendarAck
            ) {
              clearInterval(retry);
              window.removeEventListener("message", receive);
              resolve();
            }
          };
          window.addEventListener("message", receive);
          // The frame may not be listening yet, so the message is sent again until it answers.
          const retry = setInterval(send, 25);
          send();
        }),
      { event, reportedHeight },
    );
    await settled(page);
  };
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const)
    for (const colorScheme of ["light", "dark"] as const) {
      test(`${width}x${height} ${colorScheme}: loading, ready and fallback reserve the same surface and Back`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const shot = async (state: string) => {
          await settled(page);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/booking-${state}-${width}x${height}-${colorScheme}.png`,
            });
        };
        const geometry = () =>
          page.evaluate(() => {
            const owner = document.querySelector<HTMLElement>(".booking-step")!;
            const body = owner.querySelector<HTMLElement>(".setup-body")!;
            const surface = owner.querySelector<HTMLElement>(
              ".setup-booking-surface",
            )!;
            const footer = owner.querySelector<HTMLElement>(".setup-footer")!;
            const back = footer.querySelector<HTMLElement>("button")!;
            const box = (element: HTMLElement) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return { x, y, width, height };
            };
            const b = back.getBoundingClientRect();
            const hit = document.elementFromPoint(
              b.x + b.width / 2,
              b.y + b.height / 2,
            );
            return {
              surface: box(surface),
              footer: box(footer),
              back: box(back),
              header: box(
                owner.querySelector<HTMLElement>(".setup-header-block")!,
              ),
              body: box(body),
              titleY: owner.querySelector("h2")!.getBoundingClientRect().y,
              railY: document
                .querySelector(".rail-title")!
                .getBoundingClientRect().y,
              pageHeight: document.documentElement.scrollHeight,
              pageWidth: document.documentElement.scrollWidth,
              sideways: [
                ...owner.querySelectorAll<HTMLElement>(
                  ".setup-body, .setup-booking-surface, .setup-footer",
                ),
              ].some(
                (element) => element.scrollWidth > element.clientWidth + 1,
              ),
              frame: owner.querySelector<HTMLIFrameElement>("iframe")
                ? box(owner.querySelector<HTMLIFrameElement>("iframe")!)
                : null,
              bodyScrolls: body.scrollHeight > body.clientHeight + 1,
              hit: hit === back || back.contains(hit),
            };
          });
        const check = async () => {
          const now = await geometry();
          expect(now.pageHeight).toBeLessThanOrEqual(height);
          expect(now.pageWidth).toBeLessThanOrEqual(width);
          expect(now.sideways).toBe(false);
          // The calendar fills the available body rather than a short fixed-height crop.
          expect(now.surface.height).toBeGreaterThan(
            width === 1000 ? 480 : 240,
          );
          expect(now.surface.y + now.surface.height).toBeLessThanOrEqual(
            now.footer.y + 1,
          );
          expect(now.bodyScrolls).toBe(false);
          if (now.frame) {
            expect(now.frame.y).toBeGreaterThanOrEqual(now.surface.y);
            expect(now.frame.y + now.frame.height).toBeLessThanOrEqual(
              now.surface.y + now.surface.height,
            );
          }
          expect(now.hit).toBe(true);
          expect(Math.abs(now.titleY - now.railY)).toBeLessThanOrEqual(1);
          expect(now.body.y).toBeGreaterThanOrEqual(
            now.header.y + now.header.height - 1,
          );
          expect(now.body.y + now.body.height).toBeLessThanOrEqual(
            now.footer.y + 1,
          );
          expect(now.back.y + now.back.height).toBeLessThanOrEqual(height);
          // The calendar and its footer both stay inside the window.
          return now;
        };
        try {
          await routeCalendar(page, false);
          await open(page, "", cloudBuilt);
          await page.locator('label:has(input[value="business"])').click();
          await page
            .getByRole("button", { name: "Book a demo", exact: true })
            .click();
          await page
            .getByText("Loading available times…", { exact: true })
            .waitFor();
          await shot("loading");
          const initial = await check();
          expect(await page.evaluate(() => document.activeElement?.id)).toBe(
            "book-a-demo-title",
          );
          // Parent-origin and wrong-source messages must not mark the calendar ready.
          await page.evaluate(() => {
            window.postMessage(
              { event: "calendly.page_height", payload: { height: "1000px" } },
              "*",
            );
            window.dispatchEvent(
              new MessageEvent("message", {
                origin: "https://calendly.com",
                source: window,
                data: {
                  event: "calendly.page_height",
                  payload: { height: "1000px" },
                },
              }),
            );
          });
          await settled(page);
          await expectSettled(() =>
            page.locator(".booking-calendar[data-ready]").count(),
          ).toBe(0);
          const protocol = await page.evaluate(() => {
            const frame = document.querySelector<HTMLIFrameElement>(
              'iframe[title="Booking calendar"]',
            )!;
            const url = new URL(frame.src);
            return {
              origin: url.origin,
              path: url.pathname,
              embed: url.searchParams.get("embed_type"),
              domain: url.searchParams.get("embed_domain"),
              details: url.searchParams.get("hide_event_type_details"),
              gdpr: url.searchParams.get("hide_gdpr_banner"),
              sandbox: frame.getAttribute("sandbox"),
              referrer: frame.referrerPolicy,
            };
          });
          expect(protocol.origin).toBe("https://calendly.com");
          expect(protocol.path).toBe("/d/dwfr-k64-8d2/openbot-for-business");
          expect(protocol.embed).toBe("Inline");
          expect(protocol.domain).toBe("openbot.test");
          expect(protocol.details).toBe("1");
          expect(protocol.gdpr).toBe("1");
          expect(protocol.sandbox).toBe(
            "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox",
          );
          expect(protocol.referrer).toBe("strict-origin-when-cross-origin");
          await calendarMessage(page, "calendly.page_height", "26px");
          await expectSettled(() =>
            page.locator(".booking-calendar[data-ready]").count(),
          ).toBe(0);
          await shot("first-height");
          const first = await check();
          await calendarMessage(page, "calendly.event_type_viewed");
          await page.locator(".booking-calendar[data-ready]").waitFor();
          const viewed = await check();
          await calendarMessage(page, "calendly.page_height", "660px");
          await page.locator(".booking-calendar[data-ready]").waitFor();
          await page
            .getByText("Loading available times…", { exact: true })
            .waitFor({ state: "hidden" });
          await shot("ready");
          const ready = await check();
          await calendarMessage(page, "calendly.page_height", "1200px");
          const tall = await check();
          await page.evaluate(() =>
            document
              .querySelector('iframe[title="Booking calendar"]')!
              .dispatchEvent(new Event("error")),
          );
          await page
            .getByText(
              "Couldn't load the calendar. Book a demo opens it in your browser.",
              { exact: true },
            )
            .waitFor();
          await shot("fallback");
          const failed = await check();
          for (const now of [first, viewed, ready, tall, failed])
            for (const key of ["surface", "footer", "back"] as const)
              for (const dimension of ["x", "y", "width", "height"] as const)
                expect(
                  Math.abs(now[key][dimension] - initial[key][dimension]),
                ).toBeLessThanOrEqual(1);
          await expectSettled(() =>
            page.locator('iframe[title="Booking calendar"]').count(),
          ).toBe(0);
          expect(await page.evaluate(() => document.activeElement?.id)).toBe(
            "book-a-demo-title",
          );
          // Reach fallback and Back through the keyboard, starting from the focused heading.
          let reachedBack = false;
          let reachedFallback = false;
          for (let index = 0; index < 12; index++) {
            await page.keyboard.press("Tab");
            const focus = await page.evaluate(() => ({
              back: document.activeElement?.classList.contains("booking-back"),
              fallback:
                document.activeElement?.closest(".book-a-demo-fallback") !==
                null,
            }));
            if (focus.fallback) {
              reachedFallback = true;
              const link = await page.evaluate(() => {
                const element = document.activeElement as HTMLAnchorElement;
                const box = element.getBoundingClientRect();
                const hit = document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2,
                );
                return {
                  href: element.href,
                  hit: element === hit || element.contains(hit),
                };
              });
              expect(link).toEqual({
                href: "https://open.bot/business",
                hit: true,
              });
              await page.keyboard.press("Enter");
              expect(
                await page.evaluate(() => globalThis.__fake!.opened),
              ).toEqual(["https://open.bot/business"]);
            }
            if (focus.back) {
              reachedBack = true;
              break;
            }
          }
          expect(reachedFallback).toBe(true);
          expect(reachedBack).toBe(true);
          await check();
          await page.keyboard.press("Enter");
          await page.locator(".business-features").waitFor();
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe("Book a demo");
        } finally {
          await page.close();
        }
      }, 30_000);

      test(`${width}x${height} ${colorScheme}: card embed retains reported height`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        try {
          await routeCalendar(page, false);
          await open(page, "#move-choice", cloudBuilt);
          await page.locator('label:has(input[value="business"])').click();
          await page.locator('iframe[title="Booking calendar"]').waitFor();
          const size = () =>
            page.evaluate(() => ({
              height: document
                .querySelector('iframe[title="Booking calendar"]')!
                .getBoundingClientRect().height,
              reserved: document.querySelectorAll(".setup-booking-surface")
                .length,
              pageHeight: document.documentElement.scrollHeight,
              pageWidth: document.documentElement.scrollWidth,
            }));
          expect((await size()).height).toBe(700);
          for (const reported of [660, 1100]) {
            await calendarMessage(
              page,
              "calendly.page_height",
              `${reported}px`,
            );
            await page.locator(".booking-calendar[data-ready]").waitFor();
            await settled(page);
            const now = await size();
            expect(now.height).toBe(reported);
            expect(now.reserved).toBe(0);
            expect(now.pageHeight).toBeLessThanOrEqual(height);
            expect(now.pageWidth).toBeLessThanOrEqual(width);
          }
        } finally {
          await page.close();
        }
      }, 30_000);
    }
});
