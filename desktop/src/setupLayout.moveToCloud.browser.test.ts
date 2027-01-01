import { describe, expect } from "bun:test";
import { test } from "../../tests/support/browser-test";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import {
  asked,
  browser,
  calls,
  cloudBuilt,
  open,
  type Page,
  routeCalendar,
  withSetupWindow,
} from "./setupLayout.browser.harness";

/**
 * The setup window's move to OpenBot Cloud: each of its screens at the window's size, and the move
 * due at a relaunch that would update OpenBot. Part of the setup window's browser tests
 * (setupLayout.browser.test.ts), in a file of its own so its job runs it beside the others.
 *
 *   OPENBOT_APP_BROWSER=1 bun test src/setupLayout.moveToCloud.browser.test.ts
 */
withSetupWindow();

/*
 * The move to OpenBot Cloud, each of its screens in the first screen's card, at the window's
 * default size (1000x800, tauri.conf.json), that less a title bar (1000x760), and its smallest
 * (720x560). The page never scrolls, and every one of a screen's buttons is whole in the window and
 * in the card's view, not under anything, as the screen opens. At 1000x760 every common case fits
 * with nothing scrolled inside the card; what is taller scrolls inside the card above its buttons.
 *
 * Seen on 1.2.0-rc.2: a move that failed showed its technical details, the screen ran past the
 * card's foot, and Try again and Keep OpenBot on this computer were out of view. The person quit
 * and reopened OpenBot to get past it. `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each,
 * light and dark, taken before anything is asserted.
 */
describe.concurrent.skipIf(!asked)(
  "the move to OpenBot Cloud at the window's size",
  () => {
    endWaitsAfterAll();
    const shots = process.env.OPENBOT_APP_SHOTS;
    const engine = process.env.OPENBOT_APP_ENGINE ?? "chromium";
    const SIZES = [
      [1000, 760],
      [1000, 800],
      [720, 560],
    ] as const;
    const SCREENS: {
      hash: string;
      /** The test's and the screenshot's name, when one hash shows two ways. */
      name?: string;
      heading: string;
      /** Pressed on the confirm screen, once what moves has loaded. */
      move?: boolean;
      /** Technical details opened, as the person would. */
      openDetail?: boolean;
      /** Scrolls inside the card at 1000x760. */
      scrolls?: boolean;
      /** Nothing to press: sending, past signing in, has no Cancel. */
      noButtons?: boolean;
    }[] = [
      { hash: "#move-choice", heading: "Move to OpenBot Cloud?" },
      { hash: "#move-confirm", heading: "Move to OpenBot Cloud" },
      { hash: "#move-confirm-loading", heading: "Move to OpenBot Cloud" },
      {
        hash: "#move-confirm-many",
        heading: "Move to OpenBot Cloud",
        scrolls: true,
      },
      { hash: "#move-signin", heading: "Moving to OpenBot Cloud", move: true },
      {
        hash: "#move-midway",
        heading: "Moving to OpenBot Cloud",
        move: true,
        noButtons: true,
      },
      { hash: "#move-failed", heading: "The move didn't finish", move: true },
      // In more than one organization on OpenBot Cloud: where the Bots go, one of them held.
      {
        hash: "#move-where",
        heading: "Where should your Bots go?",
        move: true,
      },
      {
        hash: "#move-not-allowed",
        heading: "Your Bots can't move there",
        move: true,
      },
      {
        hash: "#move-failed-detail",
        heading: "The move didn't finish",
        move: true,
        scrolls: true,
      },
      {
        hash: "#move-failed-detail",
        name: "move-failed-detail-open",
        heading: "The move didn't finish",
        move: true,
        openDetail: true,
        scrolls: true,
      },
      // OpenBot Cloud's own three-line sentence: a few pixels past the card, the buttons in view.
      {
        hash: "#move-stopped",
        heading: "The move didn't finish",
        move: true,
        scrolls: true,
      },
      { hash: "#move-done", heading: "You're on OpenBot Cloud", move: true },
      {
        hash: "#move-done-held",
        heading: "You're on OpenBot Cloud",
        move: true,
      },
      {
        hash: "#move-done-left",
        heading: "You're on OpenBot Cloud",
        move: true,
      },
      { hash: "#move-done-ai", heading: "You're on OpenBot Cloud", move: true },
      // Apps connected with a key come across connected, apart from those signed in to again: two
      // lists, which scroll inside the card above its buttons, as many apps do.
      {
        hash: "#move-confirm-carried",
        heading: "Move to OpenBot Cloud",
        scrolls: true,
      },
      {
        hash: "#move-done-carried",
        heading: "You're on OpenBot Cloud",
        move: true,
        scrolls: true,
      },
      {
        hash: "#move-done-ai-carried",
        heading: "You're on OpenBot Cloud",
        move: true,
        scrolls: true,
      },
    ];
    /*
     * The move screen's choices: OpenBot Cloud, then OpenBot for Business as the first screen draws
     * it, then OpenBot (Self-Contained), one above the other at one width. Business's four clouds
     * are drawn, on one line, inside its row past its words.
     */
    const MOVE_CHOICE_ROWS = {
      names: [
        "OpenBot Cloud Recommended",
        "OpenBot for Business",
        "OpenBot (Self-Contained)",
      ],
      stacked: true,
      drawn: [
        ["aws", true],
        ["azure", true],
        ["google-cloud", true],
        ["kubernetes", true],
      ],
      marks: true,
    };
    const moveChoiceRows = async (page: Page) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      return page.evaluate(() => {
        const rows = [
          ...document.querySelectorAll("fieldset.picker.hosting > .tile"),
        ];
        const boxes = rows.map((row) => row.getBoundingClientRect());
        const business = document.querySelector(
          "fieldset.picker.hosting > .tile.with-marks",
        );
        const box = business?.getBoundingClientRect();
        const words = business
          ?.querySelector(".tile-summary")
          ?.getBoundingClientRect();
        const marks = [
          ...(business?.querySelectorAll(".cloud-mark") ?? []),
        ].map((mark) => mark.getBoundingClientRect());
        return {
          names: rows.map(
            (row) => row.querySelector(".tile-name")?.textContent ?? "",
          ),
          stacked: boxes.every(
            (row, at) =>
              row.width === boxes[0]?.width &&
              (at === 0 || row.top >= (boxes[at - 1]?.bottom ?? 0)),
          ),
          drawn: [
            ...(business?.querySelectorAll<HTMLImageElement>(
              ".cloud-mark img",
            ) ?? []),
          ].map((image) => [
            image.dataset.mark,
            image.complete && image.naturalWidth > 0,
          ]),
          marks:
            marks.length === 4 &&
            !!box &&
            !!words &&
            marks.every(
              (mark) =>
                mark.top >= box.top &&
                mark.bottom <= box.bottom &&
                mark.right <= box.right &&
                mark.left >= words.right &&
                mark.top === marks[0]?.top,
            ),
        };
      });
    };
    for (const [width, height] of SIZES)
      for (const colorScheme of ["light", "dark"] as const) {
        for (const screen of SCREENS) {
          const name = screen.name ?? screen.hash.slice(1);
          test(`at ${width}x${height}, ${name} fits the window, its buttons in view (${colorScheme})`, async () => {
            const page = await browser.newPage({
              viewport: { width, height },
              colorScheme,
            });
            try {
              await open(page, screen.hash, cloudBuilt);
              if (screen.move) {
                await page.getByRole("list", { name: "What moves" }).waitFor();
                await page
                  .getByRole("button", { name: "Move to OpenBot Cloud" })
                  .click();
              }
              await page
                .getByRole("heading", { name: screen.heading, exact: true })
                .waitFor();
              if (
                screen.hash === "#move-confirm" ||
                screen.hash === "#move-confirm-carried"
              )
                await page.getByRole("list", { name: "What moves" }).waitFor();
              if (screen.openDetail) {
                await page
                  .getByText("Technical details", { exact: true })
                  .click();
                await page.waitForTimeout(100);
                // Opened, they show: whole, in the card's view, clear of its pinned foot.
                const shown = await page.evaluate(() => {
                  const sheet = document.querySelector("main > .sheet");
                  const said = document.querySelector("main details pre");
                  const foot = document.querySelector(
                    "main > .sheet > .step-footer",
                  );
                  const box = said?.getBoundingClientRect();
                  return {
                    top: box?.top ?? 0,
                    bottom: box?.bottom ?? 0,
                    ceiling: sheet?.getBoundingClientRect().top ?? 0,
                    floor: Math.min(
                      foot?.getBoundingClientRect().top ??
                        Number.POSITIVE_INFINITY,
                      sheet?.getBoundingClientRect().bottom ?? 0,
                    ),
                  };
                });
                expect(shown.bottom).toBeGreaterThan(shown.top);
                expect(shown.top).toBeGreaterThanOrEqual(shown.ceiling);
                // Within the pixel the card's scroll snaps to.
                expect(shown.bottom).toBeLessThanOrEqual(shown.floor + 1);
              }
              // The card's entrance over, and the pointer off whatever it pressed.
              await page.mouse.move(0, 0);
              await page.waitForTimeout(600);
              if (shots)
                await page.screenshot({
                  path: `${shots}/${name}-${width}x${height}-${colorScheme}-${engine}.png`,
                });
              // What scrolls inside the card, scrolled to its end for a look, then back.
              if (shots && screen.scrolls) {
                await page.evaluate(() => {
                  const sheet = document.querySelector("main > .sheet");
                  if (sheet) sheet.scrollTop = sheet.scrollHeight;
                });
                await page.waitForTimeout(200);
                await page.screenshot({
                  path: `${shots}/${name}-scrolled-${width}x${height}-${colorScheme}-${engine}.png`,
                });
                await page.evaluate(() => {
                  const sheet = document.querySelector("main > .sheet");
                  if (sheet) sheet.scrollTop = 0;
                });
              }
              const fit = await page.evaluate(() => {
                const sheet = document.querySelector("main > .sheet");
                const card = sheet?.getBoundingClientRect();
                const style = sheet ? getComputedStyle(sheet) : null;
                // The card's view: inside its border, and inside the window.
                const top = Math.max(
                  0,
                  (card?.top ?? 0) +
                    (Number.parseFloat(style?.borderTopWidth ?? "") || 0),
                );
                const bottom = Math.min(
                  window.innerHeight,
                  (card?.bottom ?? 0) -
                    (Number.parseFloat(style?.borderBottomWidth ?? "") || 0),
                );
                // The screen's own buttons, not those in a list inside it.
                const buttons = [
                  ...document.querySelectorAll(
                    "main > .sheet > .row button, main > .sheet > .step-footer button",
                  ),
                ];
                return {
                  cardScrolls: sheet
                    ? sheet.scrollHeight > sheet.clientHeight + 1
                    : true,
                  pageScrolls:
                    document.documentElement.scrollHeight >
                      window.innerHeight ||
                    document.documentElement.scrollWidth > window.innerWidth,
                  buttons: buttons.length,
                  outOfView: buttons
                    .filter((button) => {
                      const box = button.getBoundingClientRect();
                      const hit = document.elementFromPoint(
                        box.left + box.width / 2,
                        box.top + box.height / 2,
                      );
                      return !(
                        box.top >= top &&
                        box.bottom <= bottom &&
                        box.left >= 0 &&
                        box.right <= window.innerWidth &&
                        hit !== null &&
                        button.contains(hit)
                      );
                    })
                    .map((button) => button.textContent),
                };
              });
              if (screen.noButtons) expect(fit.buttons).toBe(0);
              else expect(fit.buttons).toBeGreaterThan(0);
              expect({
                pageScrolls: fit.pageScrolls,
                outOfView: fit.outOfView,
              }).toEqual({ pageScrolls: false, outOfView: [] });
              if (height === 760)
                expect(fit.cardScrolls).toBe(screen.scrolls === true);
              // The result says the figure the move screens said, counted the same way.
              const said = await page.evaluate(
                () => document.querySelector("main")?.textContent ?? "",
              );
              if (screen.hash === "#move-choice") {
                expect(said).toContain(
                  "This removes about 20.2 GB of OpenBot files from this computer.",
                );
                expect(await moveChoiceRows(page)).toEqual(MOVE_CHOICE_ROWS);
              }
              if (screen.hash === "#move-confirm")
                expect(said).toContain(
                  "Removes about 20.2 GB of OpenBot files.",
                );
              if (screen.hash.startsWith("#move-done"))
                expect(said).toContain("20.2 GB of OpenBot files removed");
              // Their own organization first and picked, then the others; one held, saying why.
              if (screen.hash === "#move-where")
                expect(
                  await page.evaluate(() =>
                    [
                      ...document.querySelectorAll<HTMLInputElement>(
                        "fieldset.picker > .tile > .tile-input",
                      ),
                    ].map((input) => [
                      input.closest(".tile")?.querySelector(".tile-name")
                        ?.textContent,
                      input.checked,
                      input.disabled,
                      input.closest(".tile")?.querySelector(".tile-summary")
                        ?.textContent,
                    ]),
                  ),
                ).toEqual([
                  ["Sam's organization", true, false, "Your own organization."],
                  [
                    "Northwind Traders",
                    false,
                    false,
                    "An organization you belong to.",
                  ],
                  [
                    "Research Lab",
                    false,
                    true,
                    "An admin of this organization hasn't let you use Bots here.",
                  ],
                ]);
              if (screen.hash === "#move-not-allowed")
                expect(said).toContain(
                  "Nothing was removed from this computer.",
                );
              expect(said.includes("of that is free space on your disk")).toBe(
                screen.hash === "#move-done-held",
              );
              // Still needing an AI: Connect your AI leads, and no Reconnect skips it.
              if (screen.hash === "#move-done-ai") {
                expect(said).toContain("Connect your AI first");
                await page
                  .getByRole("heading", {
                    name: "Then reconnect your accounts",
                  })
                  .waitFor();
                const buttons = await page.evaluate(() =>
                  [...document.querySelectorAll("main button")].map(
                    (button) => button.textContent,
                  ),
                );
                expect(buttons).toEqual(["Connect your AI"]);
              }
            } finally {
              await page.close();
            }
          }, 30_000);
        }
      }

    /*
     * Seen on a Mac (1000x632 on a 1024x768 screen): right after the move, "Before your earlier
     * OpenBot is removed" showed its notes squeezed to a line and Save a copy and Remove earlier
     * OpenBot below the window, and the wheel scrolled nothing. Its foot says more here than after
     * a relaunch (the skills lines), and the move's own page frames it. Scrolled with the wheel as
     * a person would, both buttons come whole into view, uncovered.
     */
    for (const [width, height] of [
      [1000, 800],
      [1000, 760],
      [1000, 632],
      [720, 560],
    ] as const)
      test(`at ${width}x${height}, the screen before the removal reaches Save a copy and Remove with the wheel`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page, "#move-done-confirm", cloudBuilt);
          await page.getByRole("list", { name: "What moves" }).waitFor();
          await page
            .getByRole("button", { name: "Move to OpenBot Cloud" })
            .click();
          await page
            .getByRole("heading", {
              name: "Before your earlier OpenBot is removed",
            })
            .waitFor();
          await page.getByRole("checkbox").waitFor();
          for (const at of [0.3, 0.6, 0.9]) {
            await page.mouse.move(width / 2, height * at);
            for (let turn = 0; turn < 10; turn++)
              await page.mouse.wheel(0, 300);
          }
          await page.waitForTimeout(300);
          const reached = await page.evaluate(() =>
            ["Save a copy", "Remove earlier OpenBot"].filter((name) => {
              const button = [...document.querySelectorAll("button")].find(
                (each) => each.textContent === name,
              );
              const box = button?.getBoundingClientRect();
              if (!button || !box) return false;
              const hit = document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              );
              return (
                box.top >= 0 &&
                box.bottom <= window.innerHeight &&
                hit !== null &&
                button.contains(hit)
              );
            }),
          );
          expect(reached).toEqual(["Save a copy", "Remove earlier OpenBot"]);
        } finally {
          await page.close();
        }
      }, 30_000);

    /*
     * The screen before Remove, where the move will remove the earlier OpenBot: Remove earlier
     * OpenBot, with the box that agrees to what it goes without, and no word that it stays.
     */
    test("the screen before Remove, where the earlier OpenBot goes, offers Remove and its box", async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
      });
      try {
        await open(page, "#move-done-confirm", cloudBuilt);
        await page.getByRole("list", { name: "What moves" }).waitFor();
        await page
          .getByRole("button", { name: "Move to OpenBot Cloud" })
          .click();
        await page
          .getByRole("heading", {
            name: "Before your earlier OpenBot is removed",
          })
          .waitFor();
        await expectSettled(() =>
          page.getByRole("button", { name: "Remove earlier OpenBot" }).count(),
        ).toBe(1);
        await expectSettled(() =>
          page.getByRole("button", { name: "Finish the move" }).count(),
        ).toBe(0);
        await expectSettled(() => page.getByRole("checkbox").count()).toBe(1);
        const said = await page.evaluate(
          () => document.querySelector("main")?.textContent ?? "",
        );
        expect(said).not.toContain("You can remove it later in Settings");
      } finally {
        await page.close();
      }
    }, 30_000);

    /*
     * Where finishing keeps the earlier OpenBot (`sourceStays`), as this release does for every move
     * from Regular: the screen before it says so, offers Finish the move with no box to agree to a
     * removal, and keeps Save a copy. The result says why it stayed, that it stays stopped with its
     * routines off, and where to remove it. Never that no move was waiting.
     */
    test("where the earlier OpenBot stays, the screen says so, offers Finish the move, and the result says how to remove it", async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
      });
      try {
        await open(page, "#move-done-kept", cloudBuilt);
        await page.getByRole("list", { name: "What moves" }).waitFor();
        await page
          .getByRole("button", { name: "Move to OpenBot Cloud" })
          .click();
        await page
          .getByRole("heading", { name: "Before your move finishes" })
          .waitFor();
        const before = await page.evaluate(
          () => document.querySelector("main")?.textContent ?? "",
        );
        expect(before).toContain(
          "Your earlier OpenBot isn't removed: it stays stopped on this computer, with its conversations and saved keys, and its routines are off. You can remove it later in Settings > Computer > Earlier OpenBot on this computer.",
        );
        expect(before).not.toContain("can't be recovered");
        await expectSettled(() => page.getByRole("checkbox").count()).toBe(0);
        await expectSettled(() =>
          page.getByRole("button", { name: "Remove earlier OpenBot" }).count(),
        ).toBe(0);
        await expectSettled(() =>
          page.getByRole("button", { name: "Save a copy" }).count(),
        ).toBe(1);
        await page.getByRole("button", { name: "Finish the move" }).click();
        // Whichever the finish came to: the result, or that no move was waiting.
        let said = "";
        for (let turn = 0; turn < 50; turn++) {
          said = await page.evaluate(
            () => document.querySelector("main")?.textContent ?? "",
          );
          if (/No move is waiting|You're on OpenBot Cloud/.test(said)) break;
          await page.waitForTimeout(100);
        }
        expect(said).not.toContain(
          "No move is waiting to finish on this computer",
        );
        // Nothing was removed, whatever the move counted before the person was asked.
        expect(said).not.toContain("of OpenBot files removed");
        // Never a way back to OpenBot here, which stays stopped: only OpenBot Cloud.
        for (const name of [
          "Keep OpenBot on this computer",
          "Use OpenBot on this computer",
        ])
          await expectSettled(() =>
            page.getByRole("button", { name }).count(),
          ).toBe(0);
        await expectSettled(() =>
          page.getByRole("button", { name: "Open OpenBot" }).count(),
        ).toBe(1);
        for (const line of [
          "You're on OpenBot Cloud",
          "OpenBot stays on this computer: this version keeps the earlier OpenBot and doesn't remove it. Your routines now run in OpenBot Cloud.",
          "Your earlier OpenBot stays stopped on this computer, with its conversations and saved keys. Its routines are off.",
          "Before you remove it, open your important files in OpenBot Cloud and check that each one is complete. Then choose Remove earlier OpenBot in Settings > Computer > Earlier OpenBot on this computer.",
        ])
          expect(said).toContain(line);
      } finally {
        await page.close();
      }
    }, 30_000);

    // Keep, pressed where it shows with nothing scrolled first, leaves the move for OpenBot here.
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const)
      test(`at ${width}x${height}, Keep on a failed move with its technical details open opens OpenBot here`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page, "#move-failed-detail", cloudBuilt);
          await page.getByRole("list", { name: "What moves" }).waitFor();
          await page
            .getByRole("button", { name: "Move to OpenBot Cloud" })
            .click();
          await page
            .getByRole("heading", {
              name: "The move didn't finish",
              exact: true,
            })
            .waitFor();
          await page.getByText("Technical details", { exact: true }).click();
          await page.evaluate(() => {
            const sheet = document.querySelector("main > .sheet");
            if (sheet) sheet.scrollTop = 0;
          });
          await page.waitForTimeout(600);
          const keep = await steadyBox(
            page.getByRole("button", { name: "Keep OpenBot on this computer" }),
          );
          expect(keep).not.toBeNull();
          if (!keep) return;
          expect(keep.y + keep.height).toBeLessThanOrEqual(height);
          // The mouse, not a locator's click, which would scroll the button into view first.
          await page.mouse.click(
            keep.x + keep.width / 2,
            keep.y + keep.height / 2,
          );
          for (let i = 0; i < 50; i += 1) {
            if ((await calls(page)).includes("show_openbot")) break;
            await page.waitForTimeout(100);
          }
          const made = await calls(page);
          expect(made).toContain("keep_self_contained");
          expect(made).toContain("show_openbot");
          expect(made.indexOf("show_openbot")).toBeGreaterThan(
            made.indexOf("keep_self_contained"),
          );
          await page
            .getByRole("heading", {
              name: "The move didn't finish",
              exact: true,
            })
            .waitFor({ state: "hidden" });
        } finally {
          await page.close();
        }
      }, 30_000);

    /*
     * OpenBot for Business, picked on the move screen: the first screen's booker under the rows,
     * Book a demo in view at once, and nothing that moves or keeps. Taller than the window, it
     * scrolls in the card as it does on the first screen; the page never does, and nothing runs off
     * the card's side. OpenBot Cloud again brings back Continue and its promise, fitting as before.
     */
    for (const [width, height] of [
      [1000, 760],
      [720, 560],
    ] as const)
      for (const colorScheme of ["light", "dark"] as const)
        test(`at ${width}x${height}, OpenBot for Business on the move screen books a demo in the card and moves nothing (${colorScheme})`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          try {
            await routeCalendar(page);
            await open(page, "#move-choice", cloudBuilt);
            await page
              .getByRole("heading", {
                name: "Move to OpenBot Cloud?",
                exact: true,
              })
              .waitFor();
            await page
              .getByText("Your own cloud or on-prem. Book a demo.")
              .click();
            await page
              .locator(
                '.booking-calendar[data-ready] iframe[title="Booking calendar"]',
              )
              .waitFor();
            await page.mouse.move(0, 0);
            await page.waitForTimeout(600);
            if (shots)
              await page.screenshot({
                path: `${shots}/move-choice-business-${width}x${height}-${colorScheme}-${engine}.png`,
              });
            expect(await moveChoiceRows(page)).toEqual(MOVE_CHOICE_ROWS);
            const shape = await page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              const view = card.getBoundingClientRect();
              const rows = [
                ...document.querySelectorAll("fieldset.picker.hosting > .tile"),
              ];
              const last = rows[rows.length - 1]?.getBoundingClientRect();
              const booker = document
                .querySelector(".business-booker")
                ?.getBoundingClientRect();
              const book = [...document.querySelectorAll("button")]
                .find((button) => button.textContent === "Book a demo")
                ?.getBoundingClientRect();
              const wider = [...card.querySelectorAll("*")].filter(
                (element) =>
                  element.getBoundingClientRect().right > view.right + 0.5,
              );
              return {
                page:
                  document.documentElement.scrollHeight <= window.innerHeight &&
                  document.documentElement.scrollWidth <= window.innerWidth,
                cardScrolls: card.scrollHeight > card.clientHeight + 1,
                sideways: card.scrollWidth - card.clientWidth <= 0,
                wider: wider.map((element) => element.className),
                chosen: document.querySelector(".tile.chosen .tile-name")
                  ?.textContent,
                underRows: !!booker && !!last && booker.top >= last.bottom,
                // Its first line shows under the rows without a scroll, at every size.
                bookerShows: !!booker && booker.top + 24 <= view.bottom,
                bookInView:
                  !!book && book.top >= view.top && book.bottom <= view.bottom,
                // The screen's own buttons: none moves and none keeps.
                own: [
                  ...document.querySelectorAll(
                    "main > .sheet > .row button, main > .sheet > .step-footer button",
                  ),
                ].map((button) => button.textContent),
                footnote: document.querySelector("main > .sheet > .footnote")
                  ?.textContent,
              };
            });
            const { bookInView, ...laid } = shape;
            expect(laid).toEqual({
              page: true,
              cardScrolls: true,
              sideways: true,
              wider: [],
              chosen: "OpenBot for Business",
              underRows: true,
              bookerShows: true,
              own: [],
              footnote: undefined,
            });
            // At the window's default size Book a demo is in view at once; in the smallest window
            // the card scrolls to it, as it does to anything below the rows.
            if (height === 760) expect(bookInView).toBe(true);
            const scrolled = await page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              const button = [...document.querySelectorAll("button")].find(
                (each) => each.textContent === "Book a demo",
              );
              button?.scrollIntoView({ block: "nearest" });
              const view = card.getBoundingClientRect();
              const box = button?.getBoundingClientRect();
              return (
                !!box &&
                box.top >= view.top &&
                box.bottom <= Math.min(window.innerHeight, view.bottom)
              );
            });
            expect(scrolled).toBe(true);
            const made = await calls(page);
            expect(made).not.toContain("move_preview");
            expect(made).not.toContain("move_to_cloud");
            expect(made).not.toContain("keep_self_contained");
            // OpenBot Cloud again: Continue and the promise, in view, the calendar gone.
            await page.getByText(/move to your OpenBot Cloud account/).click();
            await page
              .getByRole("button", { name: "Continue", exact: true })
              .waitFor();
            await page.mouse.move(0, 0);
            await page.waitForTimeout(300);
            const back = await page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              const view = card.getBoundingClientRect();
              const go = [...document.querySelectorAll("button")]
                .find((button) => button.textContent === "Continue")
                ?.getBoundingClientRect();
              return {
                calendar: document.querySelectorAll(
                  'iframe[title="Booking calendar"]',
                ).length,
                continueInView:
                  !!go &&
                  go.top >= Math.max(0, view.top) &&
                  go.bottom <= Math.min(window.innerHeight, view.bottom),
                footnote: document.querySelector("main > .sheet > .footnote")
                  ?.textContent,
              };
            });
            expect(back).toEqual({
              calendar: 0,
              continueInView: true,
              footnote:
                "Nothing is removed from this computer until everything has arrived in OpenBot Cloud and been checked.",
            });
          } finally {
            await page.close();
          }
        }, 30_000);
  },
);

/** The commands that start or update OpenBot or its backend on this computer. */
const STARTS_OR_UPDATES = [
  "wake_engine",
  "run_local_eval",
  "set_up_local_eval",
  "connect_local_eval",
  "upgrade_and_start",
  "start_stack",
];

/** Every heading the window shows from now on, kept as it shows. */
const watchHeadings = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    (globalThis as unknown as { __headings: string[] }).__headings = seen;
    const note = () => {
      const heading = document.querySelector("main h1")?.textContent ?? "";
      if (heading && seen[seen.length - 1] !== heading) seen.push(heading);
    };
    note();
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });

const headingsSeen = (page: Page) =>
  page.evaluate(
    () => (globalThis as unknown as { __headings: string[] }).__headings,
  );

/*
 * A dogfooding report on 1.2.0-rc.1: installed over OpenBot (Self-Contained) on a Mac, the window
 * showed "Updating OpenBot" for about three minutes, and only then asked "Move to
 * OpenBot Cloud?". OpenBot Cloud is the default, so the question comes first now, before anything
 * starts or updates. Picking OpenBot Cloud updates and starts OpenBot under the move's own screen,
 * which fills in what moves once it can read it; Keep runs the update as it always has. In
 * Chromium, and with `OPENBOT_APP_ENGINE=webkit` in the engine the Mac window draws with.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each screen.
 */
describe.concurrent.skipIf(!asked)(
  "the move to OpenBot Cloud, due at a relaunch that would update OpenBot",
  () => {
    endWaitsAfterAll();
    const shots = process.env.OPENBOT_APP_SHOTS;
    const engine = process.env.OPENBOT_APP_ENGINE ?? "chromium";
    const shoot = async (page: Page, name: string) => {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(500);
      if (shots)
        await page.screenshot({
          path: `${shots}/move-first-${name}-${engine}.png`,
        });
    };

    test("OpenBot Cloud: asked before any update, then no Self-Contained update screen, and the move completes", async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 760 },
      });
      try {
        await open(page, "#move-first", cloudBuilt);
        await page
          .getByRole("heading", { name: "Move to OpenBot Cloud?", exact: true })
          .waitFor();
        await watchHeadings(page);
        await shoot(page, "choice");
        // Nothing started or updated before the question.
        expect(
          (await calls(page)).filter((call) =>
            STARTS_OR_UPDATES.includes(call),
          ),
        ).toEqual([]);

        await page.getByRole("button", { name: "Continue" }).click();
        await page
          .getByText(
            "Getting your Bots ready to move. This can take a few minutes.",
          )
          .waitFor();
        // OpenBot updates behind the move's screen.
        for (let i = 0; i < 50; i += 1) {
          if ((await calls(page)).includes("upgrade_and_start")) break;
          await page.waitForTimeout(100);
        }
        expect(await calls(page)).toContain("upgrade_and_start");
        await shoot(page, "getting-ready");
        expect(
          await page.evaluate(
            () => document.querySelector("main h1")?.textContent,
          ),
        ).toBe("Move to OpenBot Cloud");

        await page.evaluate(() =>
          (
            globalThis as unknown as { __fake: { finishUpdate: () => void } }
          ).__fake.finishUpdate(),
        );
        await page.getByRole("list", { name: "What moves" }).waitFor();
        await shoot(page, "confirm");
        await page
          .getByRole("button", { name: "Move to OpenBot Cloud" })
          .click();
        await page
          .getByRole("heading", { name: "You're on OpenBot Cloud" })
          .waitFor();
        await shoot(page, "done");

        const made = await calls(page);
        expect(made).toContain("move_preview");
        expect(made).toContain("move_to_cloud");
        expect(made).not.toContain("show_openbot");
        expect(made).not.toContain("keep_self_contained");
        // What moves was read only once OpenBot was up.
        expect(made.indexOf("move_preview")).toBeGreaterThan(
          made.indexOf("upgrade_and_start"),
        );
        const headings = await headingsSeen(page);
        expect(headings).not.toContain("Updating OpenBot");
        expect(headings).not.toContain("Starting OpenBot");
        // Only the move's own screens, from the question to the end.
        expect(
          headings.filter(
            (heading) =>
              ![
                "Move to OpenBot Cloud?",
                "Move to OpenBot Cloud",
                "Moving to OpenBot Cloud",
                "You're on OpenBot Cloud",
              ].includes(heading),
          ),
        ).toEqual([]);
      } finally {
        await page.close();
      }
    }, 40_000);

    /*
     * FOUND IN A MAC UPGRADE CHECK of 1.2: the choice said the move removes about 23.1 GB and the
     * next screen 26.6 GB, measured after the update added the new release's files. The choice says
     * no figure while the update is still to come, and the next screen says the updated one only.
     */
    for (const colorScheme of ["light", "dark"] as const)
      test(`one size for what the move removes, from the updated OpenBot (${colorScheme})`, async () => {
        const page = await browser.newPage({
          viewport: { width: 1000, height: 760 },
          colorScheme,
        });
        const sized = async (name: string) => {
          await page.mouse.move(0, 0);
          await page.waitForTimeout(500);
          if (shots)
            await page.screenshot({
              path: `${shots}/move-first-size-${name}-${colorScheme}-${engine}.png`,
            });
          return page.evaluate(() => document.body.innerText);
        };
        try {
          await open(page, "#move-first", cloudBuilt);
          await page
            .getByRole("heading", {
              name: "Move to OpenBot Cloud?",
              exact: true,
            })
            .waitFor();
          const choice = await sized("choice");
          await page.getByRole("button", { name: "Continue" }).click();
          await page
            .getByText(
              "Getting your Bots ready to move. This can take a few minutes.",
            )
            .waitFor();
          const ready = await sized("getting-ready");
          await page.evaluate(() =>
            (
              globalThis as unknown as {
                __fake: { finishUpdate: () => void };
              }
            ).__fake.finishUpdate(),
          );
          await page.getByRole("list", { name: "What moves" }).waitFor();
          const confirm = await sized("confirm");
          expect(choice).toContain("move to your OpenBot Cloud account.");
          expect(choice).not.toContain("GB");
          expect(ready).not.toContain("GB");
          expect(confirm).toContain("Removes about 26.6 GB of OpenBot files.");
          expect(confirm).not.toContain("23.1 GB");
        } finally {
          await page.close();
        }
      }, 40_000);

    test("Keep: asked before any update, then the update runs as before and OpenBot opens", async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 760 },
      });
      try {
        await open(page, "#move-first", cloudBuilt);
        await page
          .getByRole("heading", { name: "Move to OpenBot Cloud?", exact: true })
          .waitFor();
        expect(
          (await calls(page)).filter((call) =>
            STARTS_OR_UPDATES.includes(call),
          ),
        ).toEqual([]);
        await page
          .getByText("Everything stays on this computer, as it is now.")
          .click();
        await shoot(page, "keep-picked");
        await page
          .getByRole("button", { name: "Keep OpenBot on this computer" })
          .click();
        await page.getByRole("heading", { name: "Updating OpenBot" }).waitFor();
        await shoot(page, "keep-updating");
        const made = await calls(page);
        expect(made.indexOf("keep_self_contained")).toBeGreaterThan(-1);
        expect(made.indexOf("upgrade_and_start")).toBeGreaterThan(
          made.indexOf("keep_self_contained"),
        );

        await page.evaluate(() =>
          (
            globalThis as unknown as { __fake: { finishUpdate: () => void } }
          ).__fake.finishUpdate(),
        );
        for (let i = 0; i < 50; i += 1) {
          if ((await calls(page)).includes("show_openbot")) break;
          await page.waitForTimeout(100);
        }
        const after = await calls(page);
        expect(after).toContain("show_openbot");
        expect(after).not.toContain("move_preview");
      } finally {
        await page.close();
      }
    }, 40_000);
  },
);
