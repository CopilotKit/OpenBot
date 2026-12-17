import { describe, expect } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { AGENT_ORB_CSS } from "../../shared/agent-orb";
import { BOOKING_CALENDAR_ORIGIN } from "../../shared/openbot-for-business";
import {
  closedWithItsTest,
  setDefaultTimeout,
  test,
} from "../../tests/support/browser-test";
import { expectSettled } from "../../tests/support/settled-read";
import { sharedChromium } from "../../tests/support/shared-browser";
import { steadyBox } from "../../tests/support/steady-box";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import {
  asked,
  type Box,
  browser,
  built,
  calls,
  chromium,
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

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * The AI step's form holds still while the install behind it comes and goes.
 *
 * Seen on Windows: on "Connect your AI", the back end's download card appeared above the endpoint
 * form while the person typed in it, and went when the download ended. Base URL and Model jumped
 * about 100px each time, a click meant for a field landed on "Advanced compatible endpoint options",
 * and the window grew taller and moved to fit. The install's row is in the setup window's sidebar
 * now (`SetupRail`), at its foot, its height held, and never in the step.
 *
 * The real window (`main.tsx` and `styles.css`), bundled as the app is, in a real Chromium, because
 * where a field lands is the browser's layout to decide. Only the native side is scripted, by the
 * fake in `src/fakeNative/` (`states.ts`), as it answers on a first run: install done, the account
 * passed, the rest of OpenBot setting up behind the step, its download arriving and ending.
 *
 *   OPENBOT_APP_BROWSER=1 bun test src/setupLayout.browser.test.ts
 *
 * The window's longest describes are in files of their own beside this one, so the desktop setup
 * window's job runs them side by side: setupLayout.moveToCloud.browser.test.ts and
 * setupLayout.approved.browser.test.ts. What they share is setupLayout.browser.harness.ts.
 */
withSetupWindow();

/*
 * Seen on Windows F: the window opened at 1016x839, grew to 853 when the sign-in card appeared,
 * then jumped 54 px up and to 992 tall on "Connect your AI". The window keeps its size and place
 * now: the page is never taller than it, the window is never asked to grow, and a step taller than
 * the room it has scrolls inside its card.
 */
/**
 * The longest lines the background row is given, as the native side says them, and whether each
 * sends the person to another window. Kept in step with `docker_desktop_update.rs`,
 * `docker_desktop.rs`, `install.rs` and `engine.rs`.
 */
const LONGEST_ROW_LINES: [string, boolean][] = [
  [
    "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating it. Windows will ask for your approval.",
    true,
  ],
  [
    "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating it. Your Mac will ask for your password.",
    true,
  ],
  [
    "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating it. About 25 minutes left.",
    false,
  ],
  [
    "The Podman on this computer is too old for OpenBot, so OpenBot is updating it. Your Mac will ask for your password.",
    true,
  ],
  [
    "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in, do that there. OpenBot comes back when Docker is ready.",
    true,
  ],
  [
    "Docker Desktop hasn't started yet. It may be waiting for you in its own window. Accept its terms or sign in there, and OpenBot carries on by itself.",
    true,
  ],
  [
    "Preparing this computer to run OpenBot. If a window asks to install a Windows feature OpenBot needs, allow it. Windows then asks for your approval and a restart.",
    true,
  ],
];

describe.concurrent.skipIf(!asked)("the window through a first run", () => {
  endWaitsAfterAll();
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const) {
    test(`at ${width}x${height}, the window is the sidebar and the page, never outgrown, and a tall step scrolls in the page`, async () => {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        await open(page);
        const fits = () =>
          page.evaluate(() => ({
            page: document.documentElement.scrollHeight,
            window: window.innerHeight,
            asked: (
              globalThis as unknown as { __fake: { calls: string[] } }
            ).__fake.calls.filter((call) => call === "fit_setup_window").length,
            // The app's own shell: the sidebar, then the step as the page beside it.
            shell: [...(document.querySelector("main")?.children ?? [])].map(
              (child) => child.className,
            ),
            // Only the page scrolls, if anything does.
            scrolling: [...document.querySelectorAll("*")]
              .filter(
                (element) =>
                  /auto|scroll/.test(getComputedStyle(element).overflowY) &&
                  element.scrollHeight > element.clientHeight + 1,
              )
              .map((element) => element.className),
          }));
        const check = async () => {
          const now = await fits();
          expect(now.page).toBeLessThanOrEqual(now.window);
          expect(now.asked).toBe(0);
          expect(now.shell[0]).toMatch(/^rail\b/);
          expect(now.shell[1]).toMatch(/^sheet\b/);
          expect(now.shell.length).toBe(2);
          expect(
            now.scrolling.every(
              (name) => /^sheet\b/.test(name) || name === "setup-body",
            ),
          ).toBe(true);
        };
        await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
        await check();
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
        await page.waitForTimeout(600);
        await check();
        await page.getByText("Any OpenAI-compatible endpoint").click();
        await page.getByLabel("Base URL", { exact: true }).waitFor();
        await page.waitForTimeout(600);
        await check();
        // Taller than the room it has at the smaller size: the page scrolls, the window does not.
        const card = await page.evaluate(() => {
          const sheet = document.querySelector(
            "main > .rail + .sheet > .setup-body",
          ) as HTMLElement;
          return { scroll: sheet.scrollHeight, client: sheet.clientHeight };
        });
        if (height < 600) expect(card.scroll).toBeGreaterThan(card.client);
        expect(card.client).toBeLessThanOrEqual(height);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});

/*
 * Seen on Windows F (a 1016x839 window): "Connect your AI" was taller than the window and scrolled
 * in its card. First the "Installing OpenBot in the background" row sat below the fold; then, with
 * only that row pinned, Continue sat under it with a grey sliver showing until the person
 * scrolled. A step's foot is pinned now, its action in view with the step scrolling above it, and
 * the background row is in view in the sidebar's foot.
 */
describe.concurrent.skipIf(!asked)("a setup step's foot", () => {
  endWaitsAfterAll();
  for (const [width, height] of [
    [1016, 839],
    [720, 560],
  ] as const) {
    test(`at ${width}x${height}, its action and the background row are in view and uncovered on Account, Licence and AI`, async () => {
      const inView = async (_page: Page, box: Box, what: string) => {
        expect({ what, found: box !== null }).toEqual({ what, found: true });
        expect({ what, top: (box?.y ?? -1) >= 0 }).toEqual({ what, top: true });
        expect({
          what,
          bottom: (box?.y ?? 0) + (box?.height ?? 0) <= height,
        }).toEqual({ what, bottom: true });
      };
      const background = async (page: Page) =>
        inView(
          page,
          await steadyBox(
            page.getByRole("listitem", {
              name: "Preparing OpenBot",
            }),
          ),
          "the background row",
        );
      /** The button is in view, and what is at its middle is the button: nothing covers it. */
      const pressable = async (page: Page, name: string) => {
        const button = page.getByRole("button", { name, exact: true });
        await inView(page, await steadyBox(button), name);
        const covered = await page.evaluate((label) => {
          const found = [...document.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === label,
          );
          if (!found) return "missing";
          const box = found.getBoundingClientRect();
          const top = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return top && (top === found || found.contains(top))
            ? null
            : (top?.textContent ?? "nothing").slice(0, 60);
        }, name);
        expect({ name, coveredBy: covered }).toEqual({ name, coveredBy: null });
      };
      const account = await browser.newPage({ viewport: { width, height } });
      try {
        await open(account, "#signin");
        await account
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await account
          .getByRole("heading", { name: "Get your free license key" })
          .waitFor();
        await account.waitForTimeout(600);
        await background(account);
      } finally {
        await account.close();
      }
      const licence = await browser.newPage({ viewport: { width, height } });
      try {
        await open(licence, "#licence");
        await licence
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await licence
          .getByRole("heading", { name: "Accept the license agreement" })
          .waitFor();
        await licence.waitForTimeout(600);
        await pressable(licence, "Accept");
        await background(licence);
      } finally {
        await licence.close();
      }
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        await open(page);
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
        await page.waitForTimeout(600);
        // Before a choice, and after it, with its form open and the step scrolling above.
        await pressable(page, "Continue");
        await background(page);
        await page.getByText("Any OpenAI-compatible endpoint").click();
        await page.getByLabel("Base URL", { exact: true }).waitFor();
        await page.waitForTimeout(600);
        await pressable(page, "Continue");
        await background(page);
      } finally {
        await page.close();
      }
    }, 40_000);
  }
});

/*
 * Seen on Windows F: on "Connect your AI", Continue moved up 14 px and back down with no input. It
 * shared the pinned foot with the background row, which was 118 px as a plain line and 132 px with
 * a download's bar and bytes. The row is in the sidebar's foot now, never in the step, so nothing
 * the step's buttons sit on changes as it does.
 *
 * Seen in the workbench (install-mac, 7 to 9 layout warnings a frame): the row's own name and badge
 * moved up 20 px as its line wrapped, up 20 px more as a download's bar came, and down 60 px as the
 * download ended. The foot sat at the sidebar's bottom and grew upward with what the row said. It
 * holds its height now, the row hung from its top, so the row's name stays where it is.
 */
describe.concurrent.skipIf(!asked)(
  "the background row in the sidebar's foot as it changes",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1016, 839],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, Accept and Continue never move, nor the row's name, through every state of the row`, async () => {
        const top = async (page: Page, name: string) =>
          (await steadyBox(page.getByRole("button", { name, exact: true })))?.y;
        /** Where the row's name and the foot's top are, and whether its line is whole and in view. */
        const row = (page: Page) =>
          page.evaluate(() => {
            const foot = document.querySelector(
              "main > .rail > .rail-foot",
            ) as HTMLElement | null;
            const name = foot?.querySelector(".step-label");
            const detail = foot?.querySelector(".step .detail") as
              | HTMLElement
              | null
              | undefined;
            const last = foot?.querySelector(".step")?.getBoundingClientRect();
            return {
              foot: foot?.getBoundingClientRect().top,
              name: name?.getBoundingClientRect().top,
              cut: detail
                ? detail.scrollHeight > detail.clientHeight + 1
                : null,
              inView: !!last && last.bottom <= window.innerHeight,
              inPage: document.querySelector("main > .sheet .step-label")
                ?.textContent,
            };
          });
        const emit = (page: Page, payload: Record<string, unknown>) =>
          page.evaluate(
            (sent) =>
              (
                globalThis as unknown as {
                  __fake: { emit: (name: string, payload: unknown) => void };
                }
              ).__fake.emit("setup:progress", sent),
            payload,
          );
        /*
         * Minutes into the install, as on F ("Step 3 of 4 · 3m 26s elapsed"): the wider badge is
         * what pushed the row's name onto a second line there.
         */
        const minutesIn = (page: Page) =>
          page.evaluate(() => {
            const real = Date.now;
            Date.now = () => real() + 10 * 60 * 1000;
            // Wider type than this browser sets: on Windows F the row's name or its line took a
            // second line. A little letter spacing does the same here.
            const wider = document.createElement("style");
            wider.textContent = ".rail-foot { letter-spacing: 0.12em; }";
            document.head.append(wider);
          });
        const licence = await browser.newPage({ viewport: { width, height } });
        try {
          await open(licence, "#licence-installing");
          await licence
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await licence
            .getByRole("heading", { name: "Accept the license agreement" })
            .waitFor();
          await minutesIn(licence);
          await licence.waitForTimeout(1200);
          const accept: (number | undefined)[] = [];
          const held: Array<[string, Awaited<ReturnType<typeof row>>]> = [];
          // The longest lines that reach this row, each read whole and in view: an engine update
          // with its prompt (on Windows G cut at "...so OpenBo…"), and Docker Desktop's own window
          // ("...when Docker is…"). The step's button stays where it was.
          for (const [detail, elsewhere] of LONGEST_ROW_LINES) {
            await emit(licence, {
              step: "engine",
              ok: true,
              running: true,
              elsewhere,
              detail,
            });
            await licence
              .locator(".rail-foot .step .detail", { hasText: detail })
              .waitFor();
            const now = await row(licence);
            expect({ detail, cut: now.cut, inView: now.inView }).toEqual({
              detail,
              cut: false,
              inView: true,
            });
            accept.push(await top(licence, "Accept"));
          }
          // A plain line.
          await emit(licence, {
            step: "images",
            ok: true,
            running: true,
            detail: "Checking what OpenBot needs to download.",
          });
          await licence
            .getByText("Checking what OpenBot needs to download.")
            .waitFor();
          accept.push(await top(licence, "Accept"));
          held.push(["plain", await row(licence)]);
          // Downloading, with its bar and bytes.
          await emit(licence, {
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
          });
          await licence
            .getByText("300.0 MB of 1.1 GB", { exact: false })
            .waitFor();
          accept.push(await top(licence, "Accept"));
          held.push(["downloading", await row(licence)]);
          // Unpacking.
          await emit(licence, {
            step: "images",
            ok: true,
            running: true,
            detail: "Downloading OpenBot.",
            downloads: {
              done: 3,
              total: 5,
              bytes: 1_100_000_000,
              size: 1_100_000_000,
            },
          });
          await licence.getByText(/Unpacking OpenBot/).waitFor();
          accept.push(await top(licence, "Accept"));
          held.push(["unpacking", await row(licence)]);
          // Installed, and the rest waiting for the person.
          await licence.evaluate(() =>
            (
              globalThis as unknown as { __fake: { finishInstall: () => void } }
            ).__fake.finishInstall(),
          );
          await licence.getByText(/Waiting for you/).waitFor();
          accept.push(await top(licence, "Accept"));
          held.push(["waiting", await row(licence)]);
          expect(accept.every((y) => y !== undefined && y === accept[0])).toBe(
            true,
          );
          // Never in the step, and its name and the foot's top where they were in every usual form.
          const first = held[0]?.[1];
          expect(first?.name).toBeGreaterThan(0);
          expect(
            held.map(([state, at]) => [state, at.inPage, at.foot, at.name]),
          ).toEqual(
            held.map(([state]) => [state, undefined, first?.foot, first?.name]),
          );
        } finally {
          await licence.close();
        }

        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page);
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
          await minutesIn(page);
          await page.waitForTimeout(1200);
          const seen: Array<[string, number | undefined, number | undefined]> =
            [];
          const look = async (state: string) =>
            seen.push([
              state,
              await top(page, "Continue"),
              (await row(page)).name,
            ]);
          // A plain line: setting up, with nothing downloading.
          await page.getByText(/Setting up OpenBot on this computer/).waitFor();
          await look("plain");
          // Downloading the rest, with its bar and bytes.
          await page.evaluate(() => {
            (
              globalThis as unknown as { __fake: { download: unknown } }
            ).__fake.download = { done: 400_000_000, total: 1_600_000_000 };
          });
          await page.getByText("400.0 MB of 1.6 GB").waitFor();
          await look("downloading");
          // Installed.
          await page.evaluate(() =>
            (
              globalThis as unknown as { __fake: { finishSetUp: () => void } }
            ).__fake.finishSetUp(),
          );
          await page.getByText("OpenBot is installed").waitFor();
          await look("installed");
          const [, continueAt, nameAt] = seen[0] ?? [];
          expect(continueAt).toBeGreaterThan(0);
          expect(nameAt).toBeGreaterThan(0);
          expect(seen).toEqual(
            seen.map(([state]) => [state, continueAt, nameAt]),
          );
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);

/*
 * Seen on the Account step while the person signs in: the background row sat flush against Cancel
 * with no gap at all, and on every step it was a second spinner beside the step's own. The row is
 * in the sidebar's foot now, on every step that has it, and never in the step: the page holds the
 * step and nothing else, and the row is in view without a scroll.
 */
describe.concurrent.skipIf(!asked)("the background row on every step", () => {
  endWaitsAfterAll();
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const) {
    test(`at ${width}x${height}, is in the sidebar's foot and never in the page, beside Cancel, Accept and Continue`, async () => {
      const where = (page: Page) =>
        page.evaluate(() => {
          const named = (root: Element | null) =>
            [...(root?.querySelectorAll(".step") ?? [])].filter(
              (step) => step.getAttribute("aria-label") === "Preparing OpenBot",
            );
          const rail = document.querySelector("main > .rail");
          const sheet = document.querySelector("main > .rail + .sheet");
          const row = named(
            rail?.querySelector(":scope > .rail-foot") ?? null,
          )[0];
          const box = row?.getBoundingClientRect();
          return {
            shell: !!rail && !!sheet,
            inFoot: !!row,
            inPage:
              named(sheet).length +
              (sheet?.querySelectorAll(".behind-slot").length ?? 0),
            inView: !!box && box.top >= 0 && box.bottom <= window.innerHeight,
            // It never spins: the step's own wait is the one that does.
            spins: !!row?.querySelector(".step-spinner"),
          };
        });
      const scenes: Array<[string, string, string]> = [
        ["#signin", "Get your free license key", "Cancel"],
        ["#licence", "Accept the license agreement", "Accept"],
        ["", "Connect your AI", "Continue"],
      ];
      for (const [hash, heading, button] of scenes) {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page, hash);
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page.getByRole("heading", { name: heading }).waitFor();
          await page
            .getByRole("button", { name: button, exact: true })
            .waitFor();
          await settled(page);
          expect({ heading, ...(await where(page)) }).toEqual({
            heading,
            shell: true,
            inFoot: true,
            inPage: 0,
            inView: true,
            spins: false,
          });
        } finally {
          await page.close();
        }
      }
    }, 40_000);
  }
});

/*
 * Seen on Windows F: on the first screen the download line shrank about 40px when the download
 * finished ("Downloading OpenBot." with its bar and bytes, then a line saying it was downloaded),
 * and the text under it moved up. The line holds its tallest height in every state, and before it
 * says anything, so the card's bottom edge stays where it is.
 */
describe.concurrent.skipIf(!asked)(
  "the first screen at the window's default size",
  () => {
    endWaitsAfterAll();
    // The window opens at 1000x800 (tauri.conf.json); a title bar takes some of that. Seen on
    // Windows: once the first screen listed where OpenBot runs and what this computer needs, the card
    // showed a scrollbar for a few pixels at that size. Everything on it has to show without one.
    for (const theme of ["light", "dark"] as const) {
      test(`at 1000x760 (${theme}), everything on it shows without a scroll, OpenBot for Business's two ways stacked`, async () => {
        const page = await browser.newPage({
          viewport: { width: 1000, height: 760 },
          colorScheme: theme,
        });
        const shots = process.env.OPENBOT_APP_SHOTS;
        try {
          await open(page);
          await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
          await page.waitForTimeout(400);
          // A build without OpenBot Cloud (VITE_OPENBOT_CLOUD_ENABLED unset) offers no Cloud row.
          await expectSettled(() =>
            page.getByText("OpenBot Cloud").count(),
          ).toBe(0);
          if (shots)
            await page.screenshot({
              path: `${shots}/welcome-off-${theme}.png`,
            });
          const shape = await page.evaluate(() => {
            const card = document.querySelector(
              "main > .rail + .sheet",
            ) as HTMLElement;
            const rail = document.querySelector("main > .rail") as HTMLElement;
            const group = document.querySelector(".tile-group") as HTMLElement;
            const [cloud, own] = [
              ...document.querySelectorAll(".tile-option"),
            ].map((option) => option.getBoundingClientRect());
            const marks = [...document.querySelectorAll(".cloud-mark")].map(
              (mark) => mark.getBoundingClientRect(),
            );
            const box = group.getBoundingClientRect();
            return {
              // Neither the page nor the sidebar scrolls.
              overflow: Math.max(
                card.scrollHeight - card.clientHeight,
                rail.scrollHeight - rail.clientHeight,
                document.documentElement.scrollHeight - window.innerHeight,
              ),
              // One above the other, the same width, inside the Business row.
              stacked:
                !!cloud &&
                !!own &&
                own.top >= cloud.bottom &&
                cloud.width === own.width &&
                own.right <= box.right &&
                own.bottom <= box.bottom,
              // The four clouds' marks on Self-Hosted's own line, inside its row.
              marks:
                marks.length === 4 &&
                !!own &&
                marks.every(
                  (mark) =>
                    mark.top >= own.top &&
                    mark.bottom <= own.bottom &&
                    mark.right <= own.right &&
                    mark.top === marks[0]?.top,
                ),
              // The artifact's descriptions and real radio controls are visible.
              descriptions: [
                ...document.querySelectorAll(".tile-option-summary"),
              ].every((text) => text.getBoundingClientRect().height > 0),
              radios: [
                ...document.querySelectorAll<HTMLElement>(
                  ".hosting .tile-input",
                ),
              ].every(
                (input) =>
                  getComputedStyle(input).opacity === "1" &&
                  input.getBoundingClientRect().width > 0 &&
                  input.getBoundingClientRect().height > 0,
              ),
            };
          });
          const { overflow, ...laid } = shape;
          expect(overflow).toBeLessThanOrEqual(0);
          expect(laid).toEqual({
            stacked: true,
            marks: true,
            descriptions: true,
            radios: true,
          });
          // And connecting to a company's own OpenBot, by the link under the rows: the address and Connect.
          await page.getByRole("button", { name: "Connect to it" }).click();
          await page
            .getByLabel("Your company's OpenBot address", { exact: true })
            .waitFor();
          await page.waitForTimeout(400);
          expect(
            await page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              return card.scrollHeight - card.clientHeight;
            }),
          ).toBeLessThanOrEqual(0);
          await expectSettled(() =>
            page.getByRole("button", { name: "Connect" }).count(),
          ).toBe(1);
        } finally {
          await page.close();
        }
      });

      /*
       * A build with OpenBot Cloud on: OpenBot Cloud and OpenBot for Business as the sidebar's two
       * rows, Cloud picked with its sign-in in the page, and OpenBot (Self-Contained) a line in the
       * sidebar's foot. All of it fits, and so does Self-Contained opened, with Install, and the
       * address.
       */
      test(`at 1000x760 (${theme}), a build with OpenBot Cloud on offers all three hosting choices and keeps the selected page in view`, async () => {
        const page = await browser.newPage({
          viewport: { width: 1000, height: 760 },
          colorScheme: theme,
        });
        const shots = process.env.OPENBOT_APP_SHOTS;
        try {
          await routeCalendar(page);
          await open(page, "", cloudBuilt);
          await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
          await page
            .getByRole("button", { name: "Sign in to OpenBot Cloud" })
            .waitFor();
          // Measured in the window's own face, at rest: a line set in the fallback, before Inter
          // has loaded, can wrap where Inter's doesn't, and the card's entrance moves every box.
          await settled(page);
          const shape = await page.evaluate(() => {
            const rail = document.querySelector("main > .rail") as HTMLElement;
            const sheet = document.querySelector(
              "main > .rail + .sheet",
            ) as HTMLElement;
            const rows = [
              ...rail.querySelectorAll("fieldset.picker.hosting > .tile"),
            ];
            const boxes = rows.map((row) => row.getBoundingClientRect());
            const business = rail.querySelector(
              ".tile.with-marks",
            ) as HTMLElement;
            const box = business.getBoundingClientRect();
            const marks = [...business.querySelectorAll(".cloud-mark")].map(
              (mark) => mark.getBoundingClientRect(),
            );
            return {
              // Neither the page nor the sidebar scrolls.
              overflow: Math.max(
                sheet.scrollHeight - sheet.clientHeight,
                rail.scrollHeight - rail.clientHeight,
                document.documentElement.scrollHeight - window.innerHeight,
              ),
              // Each cloud's own mark, drawn: an empty tile is a mark that didn't load.
              drawn: [
                ...business.querySelectorAll<HTMLImageElement>(
                  ".cloud-mark img",
                ),
              ].map((image) => [
                image.dataset.mark,
                image.complete && image.naturalWidth > 0,
              ]),
              // Cloud and Business, in that order, one above the other in the sidebar, the same
              // width, Cloud picked.
              rows: rows.map(
                (row) => row.querySelector(".tile-name")?.textContent ?? "",
              ),
              stacked: boxes.every(
                (row, at) =>
                  row.width === boxes[0]?.width &&
                  (at === 0 || row.top >= (boxes[at - 1]?.bottom ?? 0)),
              ),
              picked: rail.querySelector(".tile.chosen .tile-name")
                ?.textContent,
              // Cloud's sign-in is the page, under its own name.
              page: sheet.querySelector(".choice-head h2")?.textContent,
              signIn: [...sheet.querySelectorAll("button")].some(
                (button) => button.textContent === "Sign in to OpenBot Cloud",
              ),
              localChoice:
                rows[2]?.querySelector<HTMLInputElement>("input")?.value ===
                "this-computer",
              // The four clouds' marks inside OpenBot for Business's row, on one line.
              marks:
                marks.length === 4 &&
                marks.every(
                  (mark) =>
                    mark.top >= box.top &&
                    mark.bottom <= box.bottom &&
                    mark.right <= box.right &&
                    mark.top === marks[0]?.top,
                ),
              // No row's name or line is cut.
              whole: [
                ...rail.querySelectorAll(
                  "fieldset.picker.hosting .tile-name, fieldset.picker.hosting .tile-summary",
                ),
              ].every((text) => text.scrollWidth <= text.clientWidth),
            };
          });
          const { overflow, ...laid } = shape;
          expect(overflow).toBeLessThanOrEqual(0);
          expect(laid).toEqual({
            drawn: [
              ["aws", true],
              ["azure", true],
              ["google-cloud", true],
              ["kubernetes", true],
            ],
            rows: [
              "OpenBot Cloud",
              "OpenBot for Business",
              "OpenBot (Self-Contained)",
            ],
            stacked: true,
            picked: "OpenBot Cloud",
            page: "OpenBot Cloud",
            signIn: true,
            localChoice: true,
            marks: true,
            whole: true,
          });
          if (shots) {
            await page.screenshot({ path: `${shots}/welcome-on-${theme}.png` });
          }
          /*
           * OpenBot for Business picked: its page, the way it runs, Book a demo and what it adds, all
           * of it inside the page with no scrollbar. Book a demo opens the booking step, its heading
           * at the top and focused, and the calendar held to the room left, still with no scrollbar.
           */
          await page
            .getByText("Your own cloud or on-prem. Book a demo.")
            .click();
          await page
            .getByRole("button", { name: "Book a demo", exact: true })
            .waitFor();
          await page.waitForTimeout(200);
          if (shots)
            await page.screenshot({
              path: `${shots}/welcome-on-business-${theme}.png`,
            });
          const business = await page.evaluate(() => {
            const card = document.querySelector("main > .sheet") as HTMLElement;
            const view = card.getBoundingClientRect();
            const book = [...card.querySelectorAll("button")]
              .find((button) => button.textContent === "Book a demo")
              ?.getBoundingClientRect();
            const more = card
              .querySelector(".business-all")
              ?.getBoundingClientRect();
            return {
              overflow: card.scrollHeight - card.clientHeight <= 0,
              book: !!book && book.bottom <= view.bottom,
              more: !!more && more.bottom <= view.bottom,
              marks: card.querySelectorAll(".cloud-mark").length,
              calendar: !!card.querySelector(
                'iframe[title="Booking calendar"]',
              ),
            };
          });
          // Wider artifact radio rows leave a narrower detail column. Features may scroll;
          // the primary booking action stays visible and all feature copy remains present.
          expect(business.book).toBe(true);
          expect(business.marks).toBe(4);
          expect(business.calendar).toBe(false);
          await expectSettled(() =>
            page.getByText("And tons more…", { exact: true }).count(),
          ).toBe(1);
          await page
            .getByRole("button", { name: "Book a demo", exact: true })
            .click();
          await page
            .locator(
              '.booking-calendar[data-ready] iframe[title="Booking calendar"]',
            )
            .waitFor();
          await page.waitForTimeout(200);
          if (shots)
            await page.screenshot({
              path: `${shots}/welcome-on-business-booker-${theme}.png`,
            });
          const booker = await page.evaluate(() => {
            const card = document.querySelector(
              "main > .rail + .sheet",
            ) as HTMLElement;
            const rail = document.querySelector("main > .rail") as HTMLElement;
            const view = card.getBoundingClientRect();
            const frame = document
              .querySelector('iframe[title="Booking calendar"]')
              ?.getBoundingClientRect();
            const heading = document
              .querySelector("#book-a-demo-title")
              ?.getBoundingClientRect();
            return {
              page: document.documentElement.scrollHeight <= window.innerHeight,
              overflow: card.scrollHeight - card.clientHeight <= 0,
              sideways: card.scrollWidth - card.clientWidth <= 0,
              focused: document.activeElement?.id === "book-a-demo-title",
              heading: !!heading && heading.top >= view.top,
              // The calendar fills its reserved surface below the heading.
              calendar:
                !!frame &&
                !!heading &&
                frame.top >= heading.bottom &&
                frame.bottom <= view.bottom &&
                frame.height > 400,
              features: !!document.querySelector(".business-features"),
              // The sidebar never scrolls: only the page does, when anything does.
              railScrolls: rail.scrollHeight > rail.clientHeight + 1,
            };
          });
          expect(booker).toEqual({
            page: true,
            overflow: true,
            sideways: true,
            focused: true,
            heading: true,
            calendar: true,
            features: false,
            railScrolls: false,
          });
          // Back: the features again.
          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page.locator(".business-features").waitFor();
          await expectSettled(() =>
            page.locator('iframe[title="Booking calendar"]').count(),
          ).toBe(0);
          // Self-Contained opened at the foot: what this computer needs and Install, still without a
          // scrollbar.
          await page
            .getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ })
            .click();
          await page
            .getByRole("button", { name: "Install", exact: true })
            .waitFor();
          await page.waitForTimeout(200);
          expect(
            await page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              return card.scrollHeight - card.clientHeight;
            }),
          ).toBeLessThanOrEqual(0);
          if (shots)
            await page.screenshot({
              path: `${shots}/welcome-on-self-contained-${theme}.png`,
            });
          // Connect to it: the address and Connect, still without a scrollbar.
          await page.getByRole("button", { name: "Connect to it" }).click();
          await page
            .getByLabel("Your company's OpenBot address", { exact: true })
            .waitFor();
          // The pointer off the card, as a person's is once they type: nothing shows hovered.
          await page.mouse.move(2, 2);
          await page.waitForTimeout(200);
          expect(
            await page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              return {
                overflow: card.scrollHeight - card.clientHeight <= 0,
                // Nothing looks picked: no row, and no shaded Self-Contained.
                chosen: document.querySelectorAll(".chosen").length,
              };
            }),
          ).toEqual({ overflow: true, chosen: 0 });
          if (shots)
            await page.screenshot({
              path: `${shots}/welcome-on-connect-${theme}.png`,
            });
        } finally {
          await page.close();
        }
      });
    }

    /*
     * OpenBot for Business books a call: either of its two ways to run, picked, is its own page, what
     * that way means, Book a demo and what it adds, where it used to show an address field. All of it
     * fits the window at 1000x760, the default size less a title bar, and the booking step does too:
     * the calendar fills a reserved surface below its heading. At the
     * window's least size, 720x560, the body may scroll while Back remains in its footer.
     */
    for (const [width, height] of [
      [1000, 760],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, OpenBot for Business shows each way's page and books a demo as its own step, and no address field`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        const roomy = width === 1000;
        try {
          await routeCalendar(page);
          await open(page);
          await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
          const pick = async (way: "own-cloud" | "cloud") => {
            await page
              .locator(`label:has(input[value="business-${way}"])`)
              .click();
            await page.locator(".tile-option.chosen").waitFor();
            await settled(page);
          };
          const shape = () =>
            page.evaluate(() => {
              const card = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              const view = card.getBoundingClientRect();
              const book = [...card.querySelectorAll("button")]
                .find((button) => button.textContent === "Book a demo")
                ?.getBoundingClientRect();
              const wider = [...card.querySelectorAll("*")].filter(
                (element) =>
                  element.getBoundingClientRect().right > view.right + 0.5,
              );
              return {
                page:
                  document.documentElement.scrollHeight <= window.innerHeight,
                cardScrolls: card.scrollHeight > card.clientHeight + 1,
                sideways: card.scrollWidth - card.clientWidth,
                wider: wider.map((element) => element.className),
                book: !!book && book.bottom <= view.bottom,
                marks: card.querySelectorAll(".cloud-mark").length,
                way: card.querySelector("#business-way")?.textContent,
                rows: card.querySelectorAll(".business-row").length,
                // From the rows' top hairline to the full list's last line, and whether that is in view.
                ...(() => {
                  const rows = card
                    .querySelector(".business-features")
                    ?.getBoundingClientRect();
                  const all = card
                    .querySelector(".business-all")
                    ?.getBoundingClientRect();
                  return {
                    features:
                      rows && all ? Math.round(all.bottom - rows.top) : 0,
                    inView: !!all && all.bottom <= view.bottom,
                  };
                })(),
              };
            });
          await pick("own-cloud");
          const selfHosted = await shape();
          await pick("cloud");
          const cloud = await shape();
          for (const [seen, way, marks] of [
            [
              selfHosted,
              "Run it in your own VPC on AWS, Azure or GCP, or on-prem.",
              4,
            ],
            [cloud, "We run OpenBot for you on OpenBot Cloud.", 0],
          ] as const) {
            expect(seen.page).toBe(true);
            if (!roomy) expect(seen.cardScrolls).toBe(true);
            expect(seen.sideways).toBeLessThanOrEqual(0);
            expect(seen.wider).toEqual([]);
            expect(seen.book).toBe(true);
            expect(seen.way).toBe(way);
            expect(seen.marks).toBe(marks);
            expect(seen.rows).toBe(3);
          }
          // The artifact's wider radio column gives the feature copy a narrower, scrollable pane.
          // Its primary action remains immediately reachable, and the last feature stays reachable.
          await page.evaluate(() =>
            document
              .querySelector(".business-all")
              ?.lastElementChild?.scrollIntoView({ block: "nearest" }),
          );
          expect(
            await page.evaluate(() => {
              const last = document
                .querySelector(".business-all")
                ?.lastElementChild?.getBoundingClientRect();
              const card = document
                .querySelector("main > .sheet")!
                .getBoundingClientRect();
              return (
                !!last && last.top >= card.top && last.bottom <= card.bottom
              );
            }),
          ).toBe(true);
          await expectSettled(() =>
            page
              .getByLabel("Your company's OpenBot address", { exact: true })
              .count(),
          ).toBe(0);
          await expectSettled(() =>
            page.getByRole("button", { name: "Connect", exact: true }).count(),
          ).toBe(0);
          await expectSettled(() =>
            page.getByText("A full audit trail, with export").count(),
          ).toBe(1);
          await expectSettled(() =>
            page.locator('iframe[title="Booking calendar"]').count(),
          ).toBe(0);
          // The booking step.
          await page
            .getByRole("button", { name: "Book a demo", exact: true })
            .click();
          await page
            .locator(
              '.booking-calendar[data-ready] iframe[title="Booking calendar"]',
            )
            .waitFor();
          await settled(page);
          const booking = await page.evaluate(() => {
            const card = document.querySelector("main > .sheet") as HTMLElement;
            const frame = document.querySelector(
              'iframe[title="Booking calendar"]',
            ) as HTMLElement;
            return {
              page: document.documentElement.scrollHeight <= window.innerHeight,
              cardScrolls: card.scrollHeight > card.clientHeight + 1,
              sideways: card.scrollWidth - card.clientWidth,
              frame: frame.getBoundingClientRect().height,
              focused: document.activeElement?.id === "book-a-demo-title",
            };
          });
          expect(booking.page).toBe(true);
          expect(booking.sideways).toBeLessThanOrEqual(0);
          expect(booking.focused).toBe(true);
          // The full reported frame is scaled into the remaining height; no outer scroll.
          expect(booking.cardScrolls).toBe(false);
          expect(booking.frame).toBeGreaterThan(roomy ? 400 : 220);
          expect(booking.frame).toBeLessThan(height);
          // Back to the features, and the way to connect is still under the rows.
          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page.locator(".business-features").waitFor();
          await page.getByRole("button", { name: "Connect to it" }).click();
          await page
            .getByLabel("Your company's OpenBot address", { exact: true })
            .waitFor();
          await expectSettled(() =>
            page.locator('iframe[title="Booking calendar"]').count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      });
    }
  },
);

describe.concurrent.skipIf(!asked)(
  "approved layout: Cloud hosting narrow",
  () => {
    endWaitsAfterAll();
    for (const colorScheme of ["light", "dark"] as const)
      test(`720x560 ${colorScheme}: all three choices, local install, connect and calendar stay reachable`, async () => {
        const page = await browser.newPage({
          viewport: { width: 720, height: 560 },
          colorScheme,
        });
        const check = async (selector: string) => {
          const seen = await page.evaluate((selector) => {
            const action = document.querySelector<HTMLElement>(selector)!;
            action.scrollIntoView({ block: "nearest" });
            action.focus();
            const r = action.getBoundingClientRect(),
              hit = document.elementFromPoint(
                r.x + r.width / 2,
                r.y + r.height / 2,
              );
            const rail = document.querySelector<HTMLElement>("main > .rail")!;
            return {
              page: document.documentElement.scrollHeight <= innerHeight,
              sideways: document.documentElement.scrollWidth <= innerWidth,
              rail: rail.scrollHeight <= rail.clientHeight + 1,
              action: r.top >= 0 && r.bottom <= innerHeight,
              hit: !!hit && action.contains(hit),
            };
          }, selector);
          expect(seen).toEqual({
            page: true,
            sideways: true,
            rail: true,
            action: true,
            hit: true,
          });
        };
        try {
          await routeCalendar(page);
          // Settling the startup animation does not mean the saved connection has answered.
          // Hold it until that state is drawn, as on a busy native shell.
          await page.addInitScript(`
          let control;
          Object.defineProperty(globalThis, "__workbench", {
            configurable: true,
            get: () => control,
            set: (next) => {
              control = next;
              next.setAnswer("connection", { mode: "never" });
            },
          });
        `);
          await open(page, "", cloudBuilt);
          await page
            .getByText("Checking your saved setup…", { exact: true })
            .waitFor();
          await settled(page);
          await expectSettled(() =>
            page.locator(".hosting input").count(),
          ).toBe(0);
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("connection", {
              mode: "value",
              value: null,
            }),
          );
          await page
            .getByRole("heading", { name: "Set up OpenBot", exact: true })
            .waitFor();
          await page.getByRole("radio", { name: /^OpenBot Cloud/ }).waitFor();
          await settled(page);
          expect(
            await page.evaluate(() =>
              [
                ...document.querySelectorAll<HTMLInputElement>(
                  ".hosting input",
                ),
              ].map((x) => x.value),
            ),
          ).toEqual(["cloud", "business", "this-computer"]);
          await check(".cloud-sign-in button");
          await page
            .getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ })
            .click();
          await check(".welcome .row button");
          await page.getByRole("button", { name: "Connect to it" }).click();
          await page
            .getByLabel("Your company's OpenBot address", { exact: true })
            .waitFor();
          await check(".connect-to-openbot input");
          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page
            .getByRole("radio", { name: /^OpenBot for Business/ })
            .click();
          await page
            .getByRole("button", { name: "Book a demo", exact: true })
            .click();
          await page.locator('iframe[title="Booking calendar"]').waitFor();
          await check(".booking-back");
          expect(
            await page.evaluate(() => {
              const frame = document
                .querySelector<HTMLIFrameElement>(
                  'iframe[title="Booking calendar"]',
                )!
                .getBoundingClientRect();
              return (
                frame.top >= 0 &&
                frame.bottom <= innerHeight &&
                frame.height > 180
              );
            }),
          ).toBe(true);
        } finally {
          await page.close();
        }
      }, 30000);
  },
);

describe.concurrent.skipIf(!asked)(
  "the first screen while its downloads run",
  () => {
    endWaitsAfterAll();
    const platforms = [
      {
        platform: "macos",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      },
      { platform: "linux", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" },
    ];
    const sizes = [
      [1000, 800],
      [1000, 760],
      [720, 560],
    ] as const;
    const windows = sizes.flatMap(([width, height]) =>
      platforms.map((platform) => ({ width, height, ...platform })),
    );
    for (const { width, height, platform, userAgent } of windows) {
      for (const colorScheme of ["light", "dark"] as const)
        test(`at ${width}x${height}, downloads stay in the sidebar foot and Install holds its place (${platform}, ${colorScheme})`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
            userAgent,
          });
          try {
            await open(page);
            await page
              .getByRole("heading", { name: "Set up OpenBot" })
              .waitFor();
            await page.waitForTimeout(400);
            // The card's bottom edge: nothing under the line moves, and the card does not shrink.
            const usage = async () => {
              return page.evaluate(() => {
                const sheet = document.querySelector(
                  "main > .rail + .sheet",
                ) as HTMLElement;
                const foot = document.querySelector(
                  ".rail-foot",
                ) as HTMLElement;
                const download = foot.querySelector(
                  ".early-downloads",
                ) as HTMLElement;
                const button = [...sheet.querySelectorAll("button")].find(
                  (button) => button.textContent === "Install",
                );
                const children = [...foot.children].filter(
                  (child) => child.getBoundingClientRect().height > 0,
                );
                const boxes = children.map((child) =>
                  child.getBoundingClientRect(),
                );
                return {
                  sheetBottom: Math.round(sheet.getBoundingClientRect().bottom),
                  installTop: Math.round(
                    button?.getBoundingClientRect().top ?? -1,
                  ),
                  inFoot: Boolean(download),
                  inSheet: Boolean(sheet.querySelector(".early-downloads")),
                  overlap: boxes.some(
                    (box, index) =>
                      index > 0 && box.top < boxes[index - 1]!.bottom - 1,
                  ),
                  cut: download.scrollWidth > download.clientWidth,
                  footBottom: foot.getBoundingClientRect().bottom,
                  pageHeight: document.documentElement.scrollHeight,
                };
              });
            };
            const say = async (payload: Record<string, unknown>) => {
              await page.evaluate((sent) => {
                (
                  globalThis as unknown as {
                    __fake: { emit: (name: string, payload: unknown) => void };
                  }
                ).__fake.emit("setup:downloads", sent);
              }, payload);
              await page.waitForTimeout(300);
            };
            const GB = 1_000_000_000;
            const seen: Array<[string, Awaited<ReturnType<typeof usage>>]> = [
              ["nothing yet", await usage()],
            ];
            for (const [state, payload] of [
              ["starting", { state: "downloading", bytes: 0 }],
              [
                "downloading",
                {
                  state: "downloading",
                  bytes: 0.15 * GB,
                  size: 0.31 * GB,
                  bytesPerSecond: 9_000_000,
                },
              ],
              ["done", { state: "done", bytes: 0.31 * GB, size: 0.31 * GB }],
              ["failed", { state: "failed", bytes: 0.2 * GB, size: 0.31 * GB }],
              [
                "short of disk",
                {
                  state: "short",
                  bytes: 0,
                  free: 14.6 * GB,
                  needed: 44.3 * GB,
                  moveTo: "F:",
                },
              ],
            ] as const) {
              await say(payload);
              seen.push([state, await usage()]);
              if (state === "downloading" && process.env.OPENBOT_APP_SHOTS)
                await page.screenshot({
                  path: `${process.env.OPENBOT_APP_SHOTS}/welcome-download-${width}x${height}-${platform}-${colorScheme}.png`,
                });
            }
            const first = seen[0]?.[1];
            expect(first?.installTop).toBeGreaterThan(0);
            for (const [state, current] of seen) {
              expect(current.sheetBottom).toBe(first?.sheetBottom);
              expect(current.installTop).toBe(first?.installTop);
              expect(current.inFoot).toBe(true);
              expect(current.inSheet).toBe(false);
              expect(current.overlap).toBe(false);
              expect(current.cut).toBe(false);
              // A short disk adds its move action and warning; the sidebar scrolls to read them.
              if (state !== "short of disk")
                expect(current.footBottom).toBeLessThanOrEqual(height);
              expect(current.pageHeight).toBeLessThanOrEqual(height);
            }
            const move = page.getByRole("button", {
              name: "Move OpenBot's storage to F:",
            });
            await page.evaluate(() => {
              const button = [
                ...document.querySelectorAll(".rail-foot button"),
              ].find((button) =>
                button.textContent?.includes("Move OpenBot's storage"),
              );
              button?.scrollIntoView({ block: "center" });
            });
            const moveBox = await steadyBox(move);
            expect(moveBox).not.toBeNull();
            if (moveBox) {
              expect(moveBox.x).toBeGreaterThanOrEqual(0);
              expect(moveBox.y).toBeGreaterThanOrEqual(0);
              expect(moveBox.y + moveBox.height).toBeLessThanOrEqual(height);
              const railBox = await steadyBox(page.locator("main > .rail"));
              expect(moveBox.x + moveBox.width).toBeLessThanOrEqual(
                (railBox?.x ?? 0) + (railBox?.width ?? 0),
              );
            }
            if (process.env.OPENBOT_APP_SHOTS)
              await page.screenshot({
                path: `${process.env.OPENBOT_APP_SHOTS}/welcome-move-${width}x${height}-${platform}-${colorScheme}.png`,
              });
            await move.click();
            await page
              .getByText(
                "OpenBot's storage is on F: now. OpenBot checks the free space again.",
              )
              .waitFor();
          } finally {
            await page.close();
          }
        }, 30_000);
    }
  },
);

describe.concurrent.skipIf(!asked)(
  "the AI step while OpenBot installs behind it",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, the form does not move and the page does not grow as the download comes and goes`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page);
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Connect your AI" })
            .waitFor();
          await page.getByText("Any OpenAI-compatible endpoint").click();
          await page.getByLabel("Base URL", { exact: true }).waitFor();
          // The entrance animation settles before anything is measured.
          await page.waitForTimeout(600);
          const before = await measure(page);
          expect(before.field).toBeGreaterThan(0);

          // The rest of OpenBot starts downloading, while the person types in the form.
          await page.evaluate(() => {
            (
              globalThis as unknown as { __fake: { download: unknown } }
            ).__fake.download = { done: 400_000_000, total: 1_600_000_000 };
          });
          await page.getByText("400.0 MB of 1.6 GB").waitFor();
          expect(await measure(page)).toEqual(before);

          // The download ends.
          await page.evaluate(() => {
            (
              globalThis as unknown as { __fake: { download: unknown } }
            ).__fake.download = null;
          });
          await page
            .getByText("400.0 MB of 1.6 GB")
            .waitFor({ state: "hidden" });
          expect(await measure(page)).toEqual(before);

          // Everything is installed, and the row says so.
          await page.evaluate(() =>
            (
              globalThis as unknown as { __fake: { finishSetUp: () => void } }
            ).__fake.finishSetUp(),
          );
          await page.getByText("OpenBot is installed").waitFor();
          expect(await measure(page)).toEqual(before);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  },
);

/** Where the step's heading and its first row are: what a person is reading. */
async function anchors(page: Page) {
  const heading = await steadyBox(
    page
      // Only the Start that updates OpenBot (`#start`) asks.
      .getByRole("heading", { name: "Updating OpenBot" }),
  );
  const first = await steadyBox(
    page.getByRole("listitem", { name: "Setting up OpenBot" }),
  );
  const journey = await steadyBox(page.locator(".journey"));
  const bar = await steadyBox(page.locator(".journey progress"));
  const time = await steadyBox(page.locator(".journey-time"));
  expect(first).not.toBeNull();
  expect(journey).not.toBeNull();
  expect(bar).not.toBeNull();
  expect(time).not.toBeNull();
  return {
    heading: heading?.y,
    first: first?.y,
    journey,
    bar,
    timeHeight: time?.height,
  };
}

/*
 * Seen on Windows: Start's card re-centred as rows came and went while OpenBot updated, so the
 * heading and the rows jumped up 31px when the update's row appeared, up 20px when its download
 * bar did, and down 20px when the bar went. The card is held from the top now, and the update is
 * the Start journey's: its download's measure sits on the journey's time line, so neither the
 * heading nor the rows move as it comes and goes.
 */
describe.concurrent.skipIf(!asked)(
  "the Start screen while OpenBot updates",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, nothing on screen moves as the update and its download come and go`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page, "#start");
          await page.locator(".cannot-cancel").waitFor();
          await page.locator(".journey").waitFor();
          await page.waitForTimeout(600);
          const before = await anchors(page);
          expect(before.heading).toBeGreaterThan(0);
          const said = page.locator(".journey-said");
          const time = page.locator(".journey-time");

          const emit = (payload: Record<string, unknown>) =>
            page.evaluate(
              (sent) =>
                (
                  globalThis as unknown as {
                    __fake: { emit: (name: string, payload: unknown) => void };
                  }
                ).__fake.emit("setup:progress", sent),
              payload,
            );
          // The update begins: the journey says so.
          await emit({
            step: "release",
            ok: true,
            running: true,
            detail: "Downloading the update.",
          });
          await page
            .locator(".journey-said", { hasText: "Downloading the update" })
            .waitFor();
          expect(await anchors(page)).toEqual(before);
          const lines = await steadyBox(time);
          // Its download, measured on the journey's time line, and one bar on the screen.
          await emit({
            step: "images",
            ok: true,
            running: true,
            detail: "Downloading local software.",
            downloads: {
              done: 1,
              total: 5,
              bytes: 100_000_000,
              size: 944_200_000,
            },
          });
          await page
            .getByText("100.0 MB of 944.2 MB", { exact: false })
            .waitFor();
          expect(await anchors(page)).toEqual(before);
          expect((await steadyBox(time))?.height).toBe(lines?.height);
          await expectSettled(() => page.getByRole("progressbar").count()).toBe(
            1,
          );
          // The download ends, and its measure goes.
          await emit({
            step: "images",
            ok: true,
            running: false,
            detail: "Local software is downloaded (5/5).",
          });
          await page
            .getByText("100.0 MB of 944.2 MB", { exact: false })
            .waitFor({ state: "hidden" });
          expect(await anchors(page)).toEqual(before);
          // Its download done, the update is on to installing what it downloaded.
          await expectSettled(() => said.textContent()).toBe(
            "Installing the update",
          );
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  },
);

/*
 * David's decision for 1.0.2: on a Mac whose own Podman OpenBot can't use, the account step says
 * OpenBot needs its own and offers to pause theirs, with one button. The card, its button and the
 * background row are all in the window at the setup window's sizes, without the page growing.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each size for a look.
 */
describe.concurrent.skipIf(!asked)(
  "the offer to pause the person's Podman",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1016, 839],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, the offer and its button are in the window`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await open(page, "#pause-podman");
          await page
            .getByRole("button", { name: "Install", exact: true })
            .click();
          await page
            .getByRole("heading", { name: "Setting up this computer" })
            .waitFor();
          const card = page.getByRole("region", {
            name: "OpenBot needs its own Podman",
          });
          await card.waitFor();
          await page.waitForTimeout(400);
          const button = page.getByRole("button", { name: "Pause my Podman" });
          const box = await steadyBox(button);
          const behind = page.getByRole("listitem", {
            name: "Preparing OpenBot",
          });
          const foot = await steadyBox(
            page.locator(".account-layout .setup-body"),
          );
          expect(box).not.toBeNull();
          expect(foot).not.toBeNull();
          if (box && foot) {
            // In the window, and inside the account step's scrollable body: seen at 720x560, cut in half.
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(box.y + box.height).toBeLessThanOrEqual(
              foot.y + foot.height,
            );
            expect(box.x + box.width).toBeLessThanOrEqual(width);
          }
          await expectSettled(() => behind.textContent()).toContain(
            "Waiting for you to pause your Podman.",
          );
          expect(
            await page.evaluate(() => ({
              page: document.documentElement.scrollHeight,
              window: window.innerHeight,
            })),
          ).toEqual({ page: height, window: height });
          const shots = process.env.OPENBOT_APP_SHOTS;
          if (shots)
            await page.screenshot({
              path: `${shots}/pause-podman-${width}x${height}.png`,
            });
          expect(
            await page.evaluate(() => {
              const button = [
                ...document.querySelectorAll<HTMLButtonElement>("button"),
              ].find(
                (button) => button.textContent?.trim() === "Pause my Podman",
              )!;
              button.focus();
              const b = button.getBoundingClientRect();
              const hit = document.elementFromPoint(
                b.x + b.width / 2,
                b.y + b.height / 2,
              );
              return (
                document.activeElement === button &&
                !!hit &&
                button.contains(hit)
              );
            }),
          ).toBe(true);
          if (width === 720) await page.keyboard.press("Enter");
          else await button.click();
          expect(
            await page.evaluate(() =>
              (
                globalThis as unknown as { __fake: { calls: string[] } }
              ).__fake.calls.filter((call) => call === "allow_pause_podman"),
            ),
          ).toEqual(["allow_pause_podman"]);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  },
);

describe.concurrent.skipIf(!asked)("restored provider focus", () => {
  endWaitsAfterAll();
  test("at 720x560, Change and Escape reveal the whole previous provider and reselection reveals the form start", async () => {
    const page = await browser.newPage({
      viewport: { width: 720, height: 560 },
    });
    try {
      await toTheAiStep(page);
      const heading = await steadyBox(
        page.getByRole("heading", { name: "Connect your AI" }),
      );
      await page.getByText("Any OpenAI-compatible endpoint").click();
      await page.getByLabel("Base URL", { exact: true }).waitFor();
      for (const key of ["Enter", "Escape", "Enter", "Escape"]) {
        // Reading the first field leaves the form at the top before returning to the list.
        await page.evaluate(() => {
          document.querySelector<HTMLElement>(
            ".provider-layout .setup-body",
          )!.scrollTop = 0;
          document
            .querySelector<HTMLButtonElement>(".change-provider")!
            .focus();
        });
        await page.keyboard.press(key);
        await settled(page);
        const restored = await page.evaluate(() => {
          const body = document.querySelector<HTMLElement>(
            ".provider-layout .setup-body",
          )!;
          const focused = document.activeElement as HTMLInputElement;
          const tile = focused.closest(".tile")!;
          const bounds = body.getBoundingClientRect();
          const box = tile.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return {
            provider: focused.value,
            whole:
              box.top >= bounds.top &&
              box.bottom <= bounds.bottom &&
              box.left >= bounds.left &&
              box.right <= bounds.right,
            hit: !!hit && tile.contains(hit),
            overflow:
              document.documentElement.scrollHeight > innerHeight ||
              document.documentElement.scrollWidth > innerWidth,
          };
        });
        expect(restored).toEqual({
          provider: "openai-compatible",
          whole: true,
          hit: true,
          overflow: false,
        });
        expect(
          await steadyBox(
            page.getByRole("heading", { name: "Connect your AI" }),
          ),
        ).toEqual(heading);
        // Space activates the restored radio without a pointer scrolling it for us.
        await page.keyboard.press("Space");
        await page.getByLabel("Base URL", { exact: true }).waitFor();
        await settled(page);
        expect(
          await page.evaluate(() => {
            const body = document.querySelector<HTMLElement>(
              ".provider-layout .setup-body",
            )!;
            const bounds = body.getBoundingClientRect();
            const field = body.querySelector<HTMLInputElement>("#base")!;
            const box = field.getBoundingClientRect();
            return {
              atStart: body.scrollTop === 0,
              firstFieldWhole:
                box.top >= bounds.top && box.bottom <= bounds.bottom,
            };
          }),
        ).toEqual({ atStart: true, firstFieldWhole: true });
        expect(
          await steadyBox(
            page.getByRole("heading", { name: "Connect your AI" }),
          ),
        ).toEqual(heading);
      }
    } finally {
      await page.close();
    }
  }, 30_000);
});

/** The rows shown first, in order. */
const PROVIDERS_FIRST = [
  "OpenAI",
  "Anthropic",
  "Google Gemini",
  "Grok",
  "OpenRouter",
  "Any OpenAI-compatible endpoint",
];
/** The rows behind Show more, in the catalogue's order. */
const PROVIDERS_AFTER_MORE = [
  "LiteLLM",
  "TrustedRouter",
  "Privatemode AI",
  "Amazon Bedrock",
];
/** Named alone: their owners give no mark a product may use (shared/ai-provider-brands.ts). */
const NAMED_ALONE = ["Google Gemini", "Grok", "Amazon Bedrock"];
const PROVIDERS = [...PROVIDERS_FIRST, ...PROVIDERS_AFTER_MORE];

/*
 * Seen on Windows G (the default 1000x800 window): on "Connect your AI" the last providers sat under
 * the step's pinned foot, Continue and the background row, with a sliver of one tile's edge
 * showing, and nothing said the list went on. The flexible body now scrolls independently of
 * Continue, and each provider scrolls into view. At 1000x800 the six shown first show at once;
 * scrolling just the body's bottom padding is harmless. The rest come after Show more, and scroll
 * into view the same way.
 */
describe.concurrent.skipIf(!asked)(
  "Connect your AI with every provider",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [1000, 600],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, the authentication body is the one scroll area, and every provider is in view or plainly scrolls into view`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await toTheAiStep(page);
          const look = () =>
            page.evaluate(() => {
              const sheet = document.querySelector(
                "main > .sheet",
              ) as HTMLElement;
              const foot = sheet.querySelector(".step-footer") as HTMLElement;
              const top = sheet.getBoundingClientRect().top;
              const footTop = foot.getBoundingClientRect().top;
              const scrolling = [...document.querySelectorAll("*")]
                .filter((element) => {
                  const { overflowY } = getComputedStyle(element);
                  return (
                    /auto|scroll/.test(overflowY) &&
                    element.scrollHeight > element.clientHeight + 1
                  );
                })
                .map((element) => element.className);
              const body = sheet.querySelector<HTMLElement>(".setup-body")!;
              const tiles = [
                ...sheet.querySelectorAll("fieldset.providers .tile"),
              ].map((tile) => {
                const box = tile.getBoundingClientRect();
                const at = document.elementFromPoint(
                  box.left + box.width / 2,
                  box.top + box.height / 2,
                );
                return {
                  name: tile.querySelector(".tile-name")?.textContent ?? "",
                  // Whole, above the foot, and nothing over it.
                  shown:
                    box.top >= top - 1 &&
                    box.bottom <= footTop + 1 &&
                    Boolean(at && tile.contains(at)),
                };
              });
              return {
                scrolling,
                goesOn:
                  body.scrollHeight - body.scrollTop > body.clientHeight + 1,
                tiles,
              };
            });
          const first = await look();
          expect(first.tiles.map((tile) => tile.name)).toEqual(PROVIDERS_FIRST);
          if (height >= 800) {
            // The flexible body may scroll its bottom padding; the six first still show whole.
            expect(first.tiles).toEqual(
              PROVIDERS_FIRST.map((name) => ({ name, shown: true })),
            );
            expect(first.scrolling.every((name) => name === "setup-body")).toBe(
              true,
            );
          }
          // Show more adds the rest after the six. From the top of the list, a wheel over it scrolls
          // the body, and brings every provider into view.
          await page
            .getByRole("button", { name: "Show more", exact: true })
            .click();
          await settled(page);
          await page.evaluate(() => {
            document.querySelector<HTMLElement>(
              ".provider-layout .setup-body",
            )!.scrollTop = 0;
          });
          await settled(page);
          let now = await look();
          expect(now.tiles.map((tile) => tile.name)).toEqual(PROVIDERS);
          expect(now.scrolling.every((name) => name === "setup-body")).toBe(
            true,
          );
          const seen = new Set(
            now.tiles.filter((tile) => tile.shown).map((tile) => tile.name),
          );
          await page.mouse.move(width / 2, height / 3);
          for (let turn = 0; turn < 16 && now.goesOn; turn += 1) {
            await page.mouse.wheel(0, 90);
            await page.waitForTimeout(150);
            now = await look();
            for (const tile of now.tiles) if (tile.shown) seen.add(tile.name);
            expect(now.scrolling).toEqual(["setup-body"]);
          }
          expect([...seen].sort()).toEqual([...PROVIDERS].sort());
          // At the end of the body, the last provider is whole and no further content remains.
          expect(now.goesOn).toBe(false);
          expect(now.tiles[now.tiles.length - 1]?.shown).toBe(true);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  },
);

/*
 * David's decision of 2026-12-09: "Connect your AI" lists OpenAI, Anthropic, Google Gemini, xAI,
 * OpenRouter and any OpenAI-compatible endpoint, then Show more for LiteLLM, TrustedRouter and
 * Privatemode AI. Every row's mark is drawn (its picture loaded, not an empty tile), the rows Show
 * more reveals come into view, OpenRouter asks for its key alone and LiteLLM for its proxy's address
 * and a model. Light and dark, at the window's default size and its smallest. Run with
 * `OPENBOT_APP_ENGINE=webkit` too, the engine the Mac window draws with.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each state.
 */
describe.concurrent.skipIf(!asked)(
  "Connect your AI: the six first, then Show more",
  () => {
    endWaitsAfterAll();
    const engine = process.env.OPENBOT_APP_ENGINE ?? "chromium";
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const) {
      for (const colorScheme of ["light", "dark"] as const) {
        test(`${width}x${height} ${colorScheme}: the six, Show more, every mark drawn, OpenRouter and LiteLLM`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          const shot = async (state: string) => {
            const shots = process.env.OPENBOT_APP_SHOTS;
            if (shots)
              await page.screenshot({
                path: `${shots}/providers-${state}-${width}x${height}-${colorScheme}-${engine}.png`,
              });
          };
          /** The rows shown, each mark's state, and whether the window overflows. */
          const look = () =>
            page.evaluate(() => {
              const body = document.querySelector<HTMLElement>(
                ".provider-layout .setup-body",
              );
              const bounds = body?.getBoundingClientRect();
              const rows = [
                ...document.querySelectorAll<HTMLElement>(
                  "fieldset.providers .tile",
                ),
              ].map((tile) => {
                const image =
                  tile.querySelector<HTMLImageElement>(".mark-tile img");
                const box = tile.getBoundingClientRect();
                return {
                  name: tile.querySelector(".tile-name")?.textContent ?? "",
                  // A vendored picture that loaded, or the endpoint row's own drawn icon.
                  mark: image
                    ? image.complete && image.naturalWidth > 0
                      ? "drawn"
                      : "empty"
                    : tile.querySelector(".mark-tile svg")
                      ? "icon"
                      : "none",
                  inBody:
                    !!bounds &&
                    box.top >= bounds.top - 1 &&
                    box.bottom <= bounds.bottom + 1,
                };
              });
              const more = document.querySelector<HTMLButtonElement>(
                "button.show-more-providers",
              );
              const moreBox = more?.getBoundingClientRect();
              return {
                rows,
                more: more
                  ? {
                      label: more.textContent,
                      expanded: more.getAttribute("aria-expanded"),
                    }
                  : null,
                moreInBody:
                  !!bounds &&
                  !!moreBox &&
                  moreBox.top >= bounds.top - 1 &&
                  moreBox.bottom <= bounds.bottom + 1,
                overflow:
                  document.documentElement.scrollHeight > innerHeight ||
                  document.documentElement.scrollWidth > innerWidth,
              };
            });
          const markOf = (name: string) =>
            name === "Any OpenAI-compatible endpoint"
              ? "icon"
              : NAMED_ALONE.includes(name)
                ? "none"
                : "drawn";
          try {
            await toTheAiStep(page);
            await settled(page);
            await shot("list");
            const collapsed = await look();
            expect(
              collapsed.rows.map(({ name, mark }) => ({ name, mark })),
            ).toEqual(
              PROVIDERS_FIRST.map((name) => ({ name, mark: markOf(name) })),
            );
            expect(collapsed.more).toEqual({
              label: "Show more",
              expanded: "false",
            });
            expect(collapsed.overflow).toBe(false);

            await page
              .getByRole("button", { name: "Show more", exact: true })
              .click();
            await settled(page);
            await shot("list-more");
            const expanded = await look();
            expect(
              expanded.rows.map(({ name, mark }) => ({ name, mark })),
            ).toEqual(PROVIDERS.map((name) => ({ name, mark: markOf(name) })));
            expect(expanded.more).toEqual({
              label: "Show less",
              expanded: "true",
            });
            // The first row Show more revealed is in view: the press shows what it did. Where the
            // window has the room, every revealed row and Show less under them are too.
            expect(
              expanded.rows.find((row) => row.name === PROVIDERS_AFTER_MORE[0])
                ?.inBody,
            ).toBe(true);
            if (height >= 800) {
              expect(
                expanded.rows
                  .filter((row) => PROVIDERS_AFTER_MORE.includes(row.name))
                  .every((row) => row.inBody),
              ).toBe(true);
              expect(expanded.moreInBody).toBe(true);
            }
            expect(expanded.overflow).toBe(false);

            await page.getByText("OpenRouter", { exact: true }).click();
            await page
              .getByLabel("OpenRouter API key", { exact: true })
              .waitFor();
            await settled(page);
            await shot("openrouter");
            await expectSettled(() =>
              page.getByLabel("Base URL", { exact: true }).count(),
            ).toBe(0);
            await expectSettled(() =>
              page
                .getByRole("link", { name: "Get an OpenRouter API key" })
                .count(),
            ).toBe(1);
            const chosen = await look();
            expect(
              chosen.rows.map(({ name, mark }) => ({ name, mark })),
            ).toEqual([{ name: "OpenRouter", mark: "drawn" }]);
            expect(chosen.overflow).toBe(false);

            await page
              .getByRole("button", { name: "Choose a different provider" })
              .click();
            await settled(page);
            await page.getByText("LiteLLM", { exact: true }).click();
            await page.getByLabel("Model name", { exact: true }).waitFor();
            await settled(page);
            await shot("litellm");
            expect(
              await page.evaluate(() => ({
                address:
                  document.querySelector<HTMLInputElement>("#base")?.value,
                model:
                  document.querySelector<HTMLInputElement>("#model")?.value,
              })),
            ).toEqual({ address: "http://localhost:4000/v1", model: "" });
            await expectSettled(() =>
              page
                .getByLabel("LiteLLM API key, if it needs one", { exact: true })
                .count(),
            ).toBe(1);
            const litellm = await look();
            expect(
              litellm.rows.map(({ name, mark }) => ({ name, mark })),
            ).toEqual([{ name: "LiteLLM", mark: "drawn" }]);
            expect(litellm.overflow).toBe(false);

            // Amazon Bedrock: its AWS Region and a Bedrock API key, no address and no model.
            await page
              .getByRole("button", { name: "Choose a different provider" })
              .click();
            await settled(page);
            const moreAgain = page.getByRole("button", {
              name: "Show more",
              exact: true,
            });
            if (await moreAgain.count()) await moreAgain.click();
            await page.getByText("Amazon Bedrock", { exact: true }).click();
            const region = page.getByLabel("Region", { exact: true });
            await region.waitFor();
            await region.selectOption("eu-central-1");
            await page
              .getByLabel("Amazon Bedrock API key", { exact: true })
              .fill("ABSK-synthetic-bedrock-key");
            await settled(page);
            await shot("bedrock");
            await expectSettled(() =>
              page.getByLabel("Base URL", { exact: true }).count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByLabel("Model name", { exact: true }).count(),
            ).toBe(0);
            await expectSettled(() =>
              page
                .getByRole("link", { name: "Get an Amazon Bedrock API key" })
                .count(),
            ).toBe(1);
            const bedrock = await look();
            expect(
              bedrock.rows.map(({ name, mark }) => ({ name, mark })),
            ).toEqual([{ name: "Amazon Bedrock", mark: "none" }]);
            expect(bedrock.overflow).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
    }
  },
);

/*
 * A ChatGPT plan signed in to by an earlier version went through Codex's sign-in, which OpenBot
 * can't use: it reaches the plan with OpenAI's Sign in with ChatGPT. The AI step says so above the
 * one button that fixes it, and the saved sign-in is not offered. A saved sign-in from Sign in with
 * ChatGPT is, and the step says nothing about the Bot, which the plan never changes.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each, light and dark.
 */
describe.concurrent.skipIf(!asked)("Connect your AI on a ChatGPT plan", () => {
  endWaitsAfterAll();
  for (const colorScheme of ["light", "dark"] as const) {
    test(`an earlier version's ChatGPT sign-in is asked for again, with one press (${colorScheme})`, async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
        colorScheme,
      });
      try {
        // The plan it was on stays chosen, so the step opens on it. The screenshot is taken before
        // anything is asserted, so a run against an earlier window keeps one too.
        await toTheAiStep(page, "#chatgpt-changed");
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/chatgpt-sign-in-changed-${colorScheme}.png`,
          });
        await page
          .getByText(
            "ChatGPT's sign-in has changed. Sign in to ChatGPT again to keep using your plan.",
          )
          .waitFor({ state: "visible" });
        // One press: the sign-in itself. Nothing offers the saved one, and nothing says it will be
        // checked at Start.
        await expectSettled(() =>
          page.getByRole("button", { name: "Sign in with OpenAI" }).count(),
        ).toBe(1);
        await expectSettled(() =>
          page
            .getByRole("button", { name: "Use a saved ChatGPT sign-in" })
            .count(),
        ).toBe(0);
        await expectSettled(() =>
          page.getByText("will be checked when you start").count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`a saved ChatGPT sign-in is offered and leaves the Bot as it is (${colorScheme})`, async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
        colorScheme,
      });
      try {
        await toTheAiStep(page, "#chatgpt-saved");
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/chatgpt-saved-sign-in-${colorScheme}.png`,
          });
        await page
          .getByText("will be checked when you start", { exact: false })
          .waitFor();
        await expectSettled(() =>
          page.getByText("Your Bot will use", { exact: false }).count(),
        ).toBe(0);
        await expectSettled(() =>
          page
            .getByText("ChatGPT's sign-in has changed", { exact: false })
            .count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});

/*
 * Seen on Windows in release gate D, on "Connect your AI" with Anthropic chosen:
 *
 * - The tab row ("Sign in with my plan", "Use an API key") sat 27px lower on the API key tab than on
 *   the plan tab. The chosen provider's body centred its panel, and the panel is a different height
 *   on each tab, while a sign-in waits and when one fails, so the row moved with it. The body reads
 *   from the top now, as the catalogue does.
 * - The key's dots ran under the eye WebView2 draws inside a password field, which the field had
 *   left no room for. The key fields are the app's `InputGroup` now: the text stops short of one
 *   show/hide button of OpenBot's own at the field's end, and WebView2's eye is hidden.
 *
 * Chromium draws Edge's eye with `--enable-blink-features=PasswordReveal`, so the field is measured
 * with it there. Run with `OPENBOT_APP_ENGINE=webkit` too, the engine the Mac window draws with: CI
 * does. `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each tab, light and dark.
 */
describe.concurrent.skipIf(!asked)(
  "Connect your AI: the key field and the tab row",
  () => {
    endWaitsAfterAll();
    const engine = process.env.OPENBOT_APP_ENGINE ?? "chromium";
    const KEY = `sk-ant-api03-${"x".repeat(96)}`;
    const FAILED =
      "OpenBot could not finish signing in. Check your connection and try again.";

    /** Anthropic chosen, on its plan tab with the plan's caution under it, its sign-in held open. */
    async function toAnthropic(page: Page) {
      await open(page);
      await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
      await page.evaluate(async () => {
        const catalogue = (await globalThis.__workbench!.call("providers")) as {
          id: string;
          caution: unknown;
        }[];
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
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      await page.getByText("Anthropic", { exact: true }).click();
      await settled(page);
    }

    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const) {
      for (const colorScheme of ["light", "dark"] as const) {
        test(`${width}x${height} ${colorScheme}: the tab row holds its place on either tab, with a key typed, while a sign-in waits and when it fails`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          const shot = async (state: string) => {
            const shots = process.env.OPENBOT_APP_SHOTS;
            if (shots)
              await page.screenshot({
                path: `${shots}/connect-your-ai-${state}-${width}x${height}-${colorScheme}-${engine}.png`,
              });
          };
          const row = async () => {
            await settled(page);
            return steadyBox(page.locator(".chosen-provider > .segmented"));
          };
          try {
            await toAnthropic(page);
            const plan = await row();
            expect(plan).not.toBeNull();
            await shot("plan-tab");
            const seen: Record<string, Box> = {};
            await page
              .getByRole("tab", { name: "Use an API key", exact: true })
              .click();
            seen["the API key tab"] = await row();
            await shot("api-key-tab-empty");
            await page
              .getByLabel("Anthropic API key", { exact: true })
              .fill(KEY);
            seen["a key typed"] = await row();
            await shot("api-key-tab-filled");
            await page
              .getByRole("tab", { name: "Sign in with my plan", exact: true })
              .click();
            seen["the plan tab again"] = await row();
            await page
              .getByRole("button", {
                name: "Sign in with Anthropic",
                exact: true,
              })
              .click();
            await page
              .getByText("Waiting for you to approve it…", { exact: true })
              .waitFor();
            seen["a sign-in waiting"] = await row();
            await page.evaluate(
              (said) =>
                globalThis.__workbench!.setAnswer("finish_claude_sign_in", {
                  mode: "fail",
                  problem: {
                    said,
                    detail:
                      "The sign-in service could not be reached. Try signing in again after the connection is restored.",
                  },
                }),
              FAILED,
            );
            await page.getByText(FAILED, { exact: true }).waitFor();
            seen["the sign-in failed"] = await row();
            expect(seen).toEqual(
              Object.fromEntries(
                Object.keys(seen).map((state) => [state, plan]),
              ),
            );
          } finally {
            await page.close();
          }
        }, 60_000);
      }
    }

    for (const colorScheme of ["light", "dark"] as const) {
      test(`1000x800 ${colorScheme}: a key's text stops short of the field's one show/hide button, which shows and hides it`, async () => {
        // WebView2 draws Edge's eye inside a password field on Windows. Chromium draws it with this.
        const drawn =
          engine === "webkit"
            ? browser
            : await sharedChromium(
                async () =>
                  closedWithItsTest(
                    await chromium.launch({
                      channel: "chromium",
                      args: ["--enable-blink-features=PasswordReveal"],
                    }),
                  ),
                "chromium-password-reveal",
              );
        const page = await drawn.newPage({
          viewport: { width: 1000, height: 800 },
          colorScheme,
        });
        const shot = async (state: string) => {
          const shots = process.env.OPENBOT_APP_SHOTS;
          if (shots)
            await page.screenshot({
              path: `${shots}/key-field-${state}-1000x800-${colorScheme}-${engine === "webkit" ? "webkit" : "chromium-edge-eye"}.png`,
            });
        };
        /** The field's own box, its text's end, and the buttons and eyes inside it. */
        const look = (id: string) =>
          page.evaluate((id) => {
            const input = document.getElementById(id) as HTMLInputElement;
            const field = input.closest(".field")!;
            const toggles = [...field.querySelectorAll("button")].filter(
              (button) =>
                /^(Show|Hide) API key$/.test(
                  button.getAttribute("aria-label") ?? "",
                ),
            );
            const style = getComputedStyle(input);
            const box = input.getBoundingClientRect();
            const textEnds =
              box.right -
              Number.parseFloat(style.paddingRight) -
              Number.parseFloat(style.borderRightWidth);
            const frame = input.parentElement!.getBoundingClientRect();
            const toggle = toggles[0]?.getBoundingClientRect();
            const hit =
              toggle &&
              document.elementFromPoint(
                toggle.x + toggle.width / 2,
                toggle.y + toggle.height / 2,
              );
            return {
              toggles: toggles.length,
              eyes: field.querySelectorAll("svg.icon-eye, svg.icon-eye-off")
                .length,
              // The input's box holds its text, and Edge's eye wherever one is drawn.
              inputEndsBeforeToggle: !!toggle && box.right <= toggle.left,
              textEndsBeforeToggle: !!toggle && textEnds <= toggle.left,
              toggleInsideField:
                !!toggle &&
                toggle.left >= frame.left &&
                toggle.right <= frame.right &&
                toggle.top >= frame.top &&
                toggle.bottom <= frame.bottom,
              toggleReached: !!hit && toggles[0]!.contains(hit),
              // Nothing of the field sticks out past it, giving the step a sideways scroll.
              sideways: (() => {
                const body = input.closest<HTMLElement>(".setup-body")!;
                return body.scrollWidth > body.clientWidth;
              })(),
            };
          }, id);
        const whole = {
          toggles: 1,
          eyes: 1,
          inputEndsBeforeToggle: true,
          textEndsBeforeToggle: true,
          toggleInsideField: true,
          toggleReached: true,
          sideways: false,
        };
        try {
          await toAnthropic(page);
          await page
            .getByRole("tab", { name: "Use an API key", exact: true })
            .click();
          const field = page.getByLabel("Anthropic API key", { exact: true });
          // Typed key by key: Edge shows its eye only once something is typed into an empty field.
          await field.click();
          await page.keyboard.type(KEY);
          await settled(page);
          await shot("typed");
          expect(await look("key")).toEqual(whole);
          // WebView2 hides its own eye for a field the page hides it on. Chromium and WebKit don't
          // read that rule, so it is read from the window's stylesheet, as WebView2 gets it.
          expect(built.style).toMatch(
            /\.input-group>input::-ms-reveal\{display:none\}|\.input-group > input::-ms-reveal\s*\{\s*display:\s*none;?\s*\}/,
          );

          // Reached from the field with Tab, and pressed with the keyboard: the key shows, then hides.
          // On a Mac, Tab reaches buttons only with Keyboard navigation turned on, and Option-Tab always.
          await page.keyboard.press(
            engine === "webkit" && process.platform === "darwin"
              ? "Alt+Tab"
              : "Tab",
          );
          expect(
            await page.evaluate(() =>
              document.activeElement?.getAttribute("aria-label"),
            ),
          ).toBe("Show API key");
          await page.keyboard.press("Enter");
          const shown = page.getByRole("button", {
            name: "Hide API key",
            exact: true,
          });
          await shown.waitFor();
          expect(
            await page.evaluate(() => {
              const input = document.getElementById("key") as HTMLInputElement;
              return { type: input.type, value: input.value };
            }),
          ).toEqual({ type: "text", value: KEY });
          await settled(page);
          await shot("shown");
          expect(await look("key")).toEqual(whole);
          await page.keyboard.press(" ");
          await page
            .getByRole("button", { name: "Show API key", exact: true })
            .waitFor();
          expect(
            await page.evaluate(
              () => (document.getElementById("key") as HTMLInputElement).type,
            ),
          ).toBe("password");

          // A provider whose key goes with its endpoint has the same field.
          await page
            .getByRole("button", { name: "Choose a different provider" })
            .click();
          await page.getByText("Grok", { exact: true }).click();
          await page.getByLabel("Grok API key", { exact: true }).click();
          await page.keyboard.type(KEY);
          await settled(page);
          expect(await look("ekey")).toEqual(whole);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);

/*
 * Seen on Windows G: the background row read "Installing OpenBot in the backgr..." beside its
 * "Step 3 of 4 · 4m 18s elapsed" badge. Its name is whole now, the badge on a line of its own, and
 * the row fits the height the sidebar's foot holds in every state, the foot where it was.
 */
describe.concurrent.skipIf(!asked)(
  "the background row's name beside minutes of install",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1016, 839],
      [1000, 800],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, is read whole in Windows-wide type, and the row fits the sidebar's foot`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await toTheAiStep(page);
          await page.evaluate(() => {
            const real = Date.now;
            Date.now = () => real() + 258_000;
            // Wider type than this browser sets, as the foot's own test does: Windows' is.
            const wider = document.createElement("style");
            wider.textContent = ".rail-foot { letter-spacing: 0.12em; }";
            document.head.append(wider);
          });
          const read = () =>
            page.evaluate(() => {
              const foot = document.querySelector(
                "main > .rail > .rail-foot",
              ) as HTMLElement;
              const name = foot.querySelector(".step-label") as HTMLElement;
              const row = foot
                .querySelector(":scope > .steps")
                ?.getBoundingClientRect();
              const held = foot.getBoundingClientRect();
              return {
                name: name.textContent,
                cut: name.scrollWidth > name.clientWidth,
                badge: foot.querySelector(".step-status")?.textContent ?? "",
                fits:
                  (row?.bottom ?? 1e9) <= held.bottom + 0.5 &&
                  held.bottom <= window.innerHeight,
                foot: held.top,
              };
            });
          // Setting up, then downloading the rest with its bar and bytes, then installed.
          await page.getByText(/Setting up OpenBot on this computer/).waitFor();
          await page.waitForTimeout(1100);
          const plain = await read();
          expect(plain).toEqual({
            name: "Preparing OpenBot",
            cut: false,
            badge: expect.stringMatching(/^Step 3 of 4 · 4m \d+s elapsed$/),
            fits: true,
            foot: expect.any(Number),
          });
          await page.evaluate(() => {
            (
              globalThis as unknown as { __fake: { download: unknown } }
            ).__fake.download = { done: 481_800_000, total: 605_200_000 };
          });
          await page.getByText("481.8 MB of 605.2 MB").waitFor();
          expect(await read()).toEqual({ ...plain, badge: expect.any(String) });
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  },
);

/*
 * Seen on Windows G: the background row moved about 15 px sideways when a provider was chosen, as
 * the card stopped scrolling and its scrollbar went. With the scrollbars Windows draws, which
 * take room, the row and the step's providers must stay where they were. At1000x700 the
 * catalogue scrolls while the selected authentication panel fits, exercising scrollbar removal.
 */
describe.concurrent.skipIf(!asked)(
  "with scrollbars that take room, as Windows draws them",
  () => {
    endWaitsAfterAll();
    test("at 1000x700, the background row and the providers hold still as the page's scrollbar comes and goes", async () => {
      // Its own browser for the scrollbars, launched once and never closed (see sharedChromium).
      const drawn = await sharedChromium(
        async () =>
          closedWithItsTest(
            await chromium.launch({
              channel: "chromium",
              ignoreDefaultArgs: ["--hide-scrollbars"],
            }),
          ),
        "chromium-scrollbars",
      );
      const page = await drawn.newPage({
        viewport: { width: 1000, height: 700 },
      });
      try {
        await toTheAiStep(page);
        // Make classic scrollbars deterministic on hosts that otherwise use overlays.
        await page.evaluate(() => {
          const style = document.createElement("style");
          style.textContent =
            ".provider-layout ::-webkit-scrollbar { width: 16px; }";
          document.head.append(style);
        });
        const where = () =>
          page.evaluate(() => {
            const sheet = document.querySelector(
              "main > .sheet",
            ) as HTMLElement;
            const row = document
              .querySelector("main > .rail > .rail-foot > .steps")
              ?.getBoundingClientRect();
            const tile = document
              .querySelector("fieldset.providers .tile")
              ?.getBoundingClientRect();
            const footer = sheet
              .querySelector<HTMLElement>(".setup-footer")!
              .getBoundingClientRect();
            return {
              footer: {
                left: footer.left,
                top: footer.top,
                width: footer.width,
              },
              scrolls:
                sheet.querySelector<HTMLElement>(".setup-body")!.scrollHeight >
                sheet.querySelector<HTMLElement>(".setup-body")!.clientHeight +
                  1,
              scrollbar: (() => {
                const body = sheet.querySelector<HTMLElement>(".setup-body")!;
                return body.offsetWidth - body.clientWidth > 2;
              })(),
              row: row && { left: row.left, width: row.width },
              tile: tile && { left: tile.left, width: tile.width },
            };
          });
        await settled(page);
        const listing = await where();
        expect(listing.scrolls).toBe(true);
        expect(listing.scrollbar).toBe(true);
        expect(listing.row?.width).toBeGreaterThan(0);
        // A provider chosen, the step fits, and the card has no scrollbar to draw.
        await page.getByText("Anthropic", { exact: true }).click();
        await page
          .getByRole("button", { name: "Choose a different provider" })
          .waitFor();
        await settled(page);
        const chosen = await where();
        expect(chosen.scrolls).toBe(false);
        expect(chosen.row).toEqual(listing.row);
        expect(chosen.tile).toEqual(listing.tile);
        expect(chosen.footer).toEqual(listing.footer);
        expect(chosen.tile?.left).toBe(chosen.footer.left);
      } finally {
        await page.close();
      }
    }, 30_000);
  },
);

/*
 * Seen on Windows K: on "Finishing setup" the usage data checkbox sat under the step's rows, and the
 * rows come one at a time. It was on screen and could be clicked from the step's first moment, and
 * then moved down 49 px three times in about three seconds as the second, third and fourth rows
 * arrived, 147 px in all. A click aimed at it landed on nothing, and the box stayed ticked. The
 * choice sits in its own footer now and holds its place for the whole step.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of the step's first and last moments at each size.
 */
describe.concurrent.skipIf(!asked)(
  "Finishing setup's usage data choice",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const) {
      test(`at ${width}x${height}, holds its place from the step's first row to its last, and unticks where it was`, async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await toTheAiStep(page);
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
          const box = page.getByRole("checkbox");
          await box.waitFor();
          // The entrance animation settles before anything is measured.
          await page.waitForTimeout(600);
          /** Where the checkbox is in the window, and whether a click at its middle reaches it. */
          const where = async () => {
            const at = await steadyBox(box);
            const reached = await page.evaluate(() => {
              const found = document.querySelector(
                '.usage-choice input[type="checkbox"]',
              ) as HTMLInputElement;
              const rect = found.getBoundingClientRect();
              return (
                document.elementFromPoint(
                  rect.left + rect.width / 2,
                  rect.top + rect.height / 2,
                ) === found
              );
            });
            return { x: at?.x, y: at?.y, reached };
          };
          const rows = () =>
            page.locator(".finishing-layout .steps > .step").count();
          const shots = process.env.OPENBOT_APP_SHOTS;
          const keep = async (moment: string) => {
            if (shots)
              await page.screenshot({
                path: `${shots}/finishing-setup-${moment}-${width}x${height}.png`,
              });
          };

          // The step's first moment: one current journey, setting up, and the choice already there to click.
          await page.locator(".journey").waitFor();
          const first = await where();
          expect(await rows()).toBe(0);
          expect(first.y).toBeGreaterThan(0);
          expect(first.reached).toBe(true);
          await keep("first-row");

          // Setting up ends, and the rest of the rows arrive one after another.
          await page.evaluate(() =>
            (
              globalThis as unknown as { __fake: { finishSetUp: () => void } }
            ).__fake.finishSetUp(),
          );
          await page.locator(".cannot-cancel").waitFor();
          await page.waitForTimeout(600);
          expect(await rows()).toBe(3);
          await keep("last-row");
          expect(await where()).toEqual(first);

          // A click where the box was at the step's first moment unticks it.
          await page.mouse.click((first.x ?? 0) + 6, (first.y ?? 0) + 6);
          await page.waitForTimeout(200);
          expect(
            await page.evaluate(() =>
              (
                globalThis as unknown as { __fake: { calls: string[] } }
              ).__fake.calls.filter(
                (call) => call === "plugin:openbot-desktop|set_usage_data",
              ),
            ),
          ).toEqual(["plugin:openbot-desktop|set_usage_data"]);
        } finally {
          await page.close();
        }
      }, 40_000);
    }
  },
);

/*
 * Seen on a clean Mac's first install: Finishing setup, with its usage-data checkbox, was on screen
 * for about 10 seconds before OpenBot opened by itself, too short to read the choice or untick it.
 * Once OpenBot is up it stays now, saying OpenBot is ready, with Open OpenBot under the choice, in
 * view at both window sizes, light and dark. `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of it.
 */
describe.concurrent.skipIf(!asked)(
  "Finishing setup once OpenBot is ready",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const)
      for (const colorScheme of ["light", "dark"] as const)
        test(`at ${width}x${height} (${colorScheme}), waits for Open OpenBot under the choice, which an untick before it keeps`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          try {
            await toTheAiStep(page);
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
              (
                globalThis as unknown as { __fake: { finishSetUp: () => void } }
              ).__fake.finishSetUp(),
            );
            await page.locator(".cannot-cancel").waitFor();
            const working = await page.locator(".lede").textContent();
            expect(working).toBe(
              "OpenBot is setting up on this computer. This can take a few minutes.",
            );
            await settled(page);
            const before = await steadyBox(page.getByRole("checkbox"));
            // OpenBot comes up: the screen stays, and says so.
            await page.evaluate(() =>
              (
                globalThis as unknown as { __fake: { finishStart: () => void } }
              ).__fake.finishStart(),
            );
            const open = page.getByRole("button", {
              name: "Open OpenBot",
              exact: true,
            });
            await open.waitFor();
            await settled(page);
            await page.waitForTimeout(400);
            const shots = process.env.OPENBOT_APP_SHOTS;
            if (shots)
              await page.screenshot({
                path: `${shots}/finishing-setup-ready-${width}x${height}-${colorScheme}-${process.env.OPENBOT_APP_ENGINE ?? "chromium"}.png`,
              });
            const calls = () =>
              page.evaluate(
                () =>
                  (globalThis as unknown as { __fake: { calls: string[] } })
                    .__fake.calls,
              );
            expect(await calls()).not.toContain("show_openbot");
            await expectSettled(() => page.locator(".lede").textContent()).toBe(
              "OpenBot is ready on this computer.",
            );
            await expectSettled(() =>
              page.locator(".cannot-cancel").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.locator(".step-spinner").count(),
            ).toBe(0);
            // The choice, then the button, both in the window as it is, nothing to scroll to.
            const box = await steadyBox(page.getByRole("checkbox"));
            const button = await steadyBox(open);
            expect(box).not.toBeNull();
            expect(button).not.toBeNull();
            // The button arriving never moves the choice a click may be aimed at.
            expect(box).toEqual(before);
            expect(button?.y ?? 0).toBeGreaterThan(box?.y ?? 0);
            expect(
              (button?.y ?? 0) + (button?.height ?? 0),
            ).toBeLessThanOrEqual(height);
            expect(
              await page.evaluate(
                () =>
                  document.documentElement.scrollWidth <=
                  document.documentElement.clientWidth,
              ),
            ).toBe(true);

            // Untick, then Open OpenBot: the untick is saved before OpenBot opens.
            await page.getByRole("checkbox").click();
            await page.waitForTimeout(200);
            await open.click();
            await page.waitForTimeout(400);
            const made = await calls();
            const untick = made.lastIndexOf(
              "plugin:openbot-desktop|set_usage_data",
            );
            expect(untick).toBeGreaterThan(-1);
            expect(made.indexOf("show_openbot")).toBeGreaterThan(untick);
          } finally {
            await page.close();
          }
        }, 40_000);
  },
);

/*
 * Seen on a Mac's first install: on Finishing setup, "Connecting OpenBot" stopped with "Setup
 * stopped partway through with an error. Retry. If it stops again, copy the logs below.", and the
 * card had nothing below it but Retry. The logs it names are in the card now, and in view.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of the stopped card.
 */
describe.concurrent.skipIf(!asked)("Finishing setup when a step stops", () => {
  endWaitsAfterAll();
  test("offers the logs its sentence names, in view", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
    });
    try {
      await toTheAiStep(page, "#connect-fails");
      await page.getByText("Anthropic", { exact: true }).click();
      await page
        .getByRole("tab", { name: "Use an API key", exact: true })
        .click();
      await page
        .getByLabel("Anthropic API key", { exact: true })
        .fill("a-key-for-this-test");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByRole("heading", { name: "Finishing setup" }).waitFor();
      await page.evaluate(() =>
        (
          globalThis as unknown as { __fake: { finishSetUp: () => void } }
        ).__fake.finishSetUp(),
      );
      await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
      await page.waitForTimeout(600);
      const shots = process.env.OPENBOT_APP_SHOTS;
      if (shots)
        await page.screenshot({
          path: `${shots}/finishing-setup-stopped-${process.env.OPENBOT_APP_ENGINE ?? "chromium"}.png`,
        });
      const connect = await page
        .getByRole("listitem", { name: "Connecting OpenBot" })
        .textContent();
      expect(connect).toContain("copy the logs below");
      const copy = page.getByRole("button", { name: "Copy logs", exact: true });
      await expectSettled(() => copy.count()).toBe(1);
      await expectSettled(() =>
        page
          .getByRole("button", { name: "Save to a file", exact: true })
          .count(),
      ).toBe(1);
      // In the window as it opens, under the row that names it: nothing to scroll to.
      const [row, button] = await Promise.all([
        steadyBox(page.getByRole("listitem", { name: "Connecting OpenBot" })),
        steadyBox(copy),
      ]);
      expect(button).not.toBeNull();
      expect(button?.y ?? 0).toBeGreaterThan(row?.y ?? 0);
      expect((button?.y ?? 0) + (button?.height ?? 0)).toBeLessThanOrEqual(800);
    } finally {
      await page.close();
    }
  }, 40_000);
});

/*
 * An update this computer has no room for. On Windows the sentence with the figures sat at the foot
 * of the window, in a "That didn't finish" box under "OpenBot is stopped / ready to reopen", a row
 * that said "OpenBot did not start." and a second copy of the logs. What it needs is the heading and
 * the sentence under it, with Retry beside it, in the window as it opens; the row that stopped says
 * why; the logs are offered once. For OpenBot's own update, and for the back end's, which the window
 * runs first. `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each, light and dark.
 */
describe.concurrent.skipIf(!asked)(
  "an update this computer has no room for",
  () => {
    endWaitsAfterAll();
    const cases = [
      {
        hash: "#update-short",
        said: "This computer has 7.4 GB of free space on drive C:, and OpenBot needs about 13 GB to update. Free up some space, then Retry.",
      },
      {
        hash: "#backend-short",
        said: "This Mac has 8.2 GB of free space, and OpenBot needs about 13 GB to update. Free up some space, then Retry.",
      },
    ];
    for (const { hash, said } of cases)
      for (const colorScheme of ["light", "dark"] as const)
        test(`says what it needs first, with Retry beside it (${hash.slice(1)}, ${colorScheme})`, async () => {
          const page = await browser.newPage({
            viewport: { width: 1000, height: 800 },
            colorScheme,
          });
          try {
            await open(page, hash);
            // Stopped, whatever it is headed.
            await page
              .getByRole("button", { name: "Retry", exact: true })
              .waitFor();
            await page.waitForTimeout(600);
            const shots = process.env.OPENBOT_APP_SHOTS;
            if (shots)
              await page.screenshot({
                path: `${shots}/no-room-${hash.slice(1)}-${colorScheme}-${process.env.OPENBOT_APP_ENGINE ?? "chromium"}.png`,
              });
            const seen = await page.evaluate(() => {
              const box = (element: Element | null | undefined) => {
                const rect = element?.getBoundingClientRect();
                return rect ? { top: rect.top, bottom: rect.bottom } : null;
              };
              const lede = document.querySelector("main .lede");
              const retry = [
                ...document.querySelectorAll("main button"),
              ].filter((button) => button.textContent === "Retry");
              // The page, not the sidebar, whose stages name the failed one without its reason.
              const failed = [
                ...document.querySelectorAll("main > .sheet li"),
              ].filter((row) => row.textContent?.includes("Failed"));
              const named = (label: string) =>
                [...document.querySelectorAll("main button")].filter(
                  (button) => button.textContent === label,
                ).length;
              const ledeBox = box(lede);
              const retryBox = box(retry[0]);
              const rowsBox = box(document.querySelector("main > .sheet li"));
              const text = document.querySelector("main")?.textContent ?? "";
              return {
                heading: document.querySelector("main h1")?.textContent,
                lede: lede?.textContent,
                retries: retry.length,
                // Retry under the sentence and above the rows, in the window as it opens.
                retryUnderSentence:
                  (retryBox?.top ?? 0) > (ledeBox?.bottom ?? 0),
                retryAboveRows: (retryBox?.bottom ?? 0) < (rowsBox?.top ?? 0),
                retryInView: (retryBox?.bottom ?? 900) <= 800,
                failedRows: failed.length,
                failedRowSaysWhy: failed.some((row) =>
                  row.textContent?.includes("Not enough free space to update."),
                ),
                saysDidNotStart: text.includes("did not start"),
                saysDidNotFinish: text.includes("That didn’t finish"),
                saysReadyToReopen: text.includes("ready to reopen"),
                copyLogs: named("Copy logs"),
                saveToAFile: named("Save to a file"),
              };
            });
            expect(seen).toEqual({
              heading: "OpenBot needs more free space to update",
              lede: said,
              retries: 1,
              retryUnderSentence: true,
              retryAboveRows: true,
              retryInView: true,
              failedRows: 1,
              failedRowSaysWhy: true,
              saysDidNotStart: false,
              saysDidNotFinish: false,
              saysReadyToReopen: false,
              copyLogs: 1,
              saveToAFile: 1,
            });
          } finally {
            await page.close();
          }
        }, 40_000);
  },
);

/*
 * A Start that stopped on the returning screen and says why, drawn as the window draws it. Each said
 * its reason twice: a row with its own Retry and the logs, then a card with the logs again, under
 * "ready to reopen". A database that keeps crashing (`#database-crashing`) is a screen of its own,
 * Repair its one action, and repairing runs the update. Any other failure (`#start-failed`) is one
 * card with one Retry. Each with the logs once, and no Failed row on the page.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each, light and dark.
 */
describe.concurrent.skipIf(!asked)(
  "a Start that stopped on the returning screen",
  () => {
    endWaitsAfterAll();
    const cases = [
      {
        hash: "#database-crashing",
        expected: {
          repairDatabase: 1,
          retries: 0,
          repairInstallation: 0,
          alerts: 0,
          copyLogs: 1,
          saveToAFile: 1,
          failedRowsOnPage: 0,
          actionInView: true,
        },
        action: "Repair database",
      },
      {
        hash: "#start-failed",
        expected: {
          repairDatabase: 0,
          retries: 1,
          repairInstallation: 1,
          alerts: 1,
          copyLogs: 1,
          saveToAFile: 1,
          failedRowsOnPage: 0,
          actionInView: true,
        },
        action: "Retry",
      },
    ];
    for (const { hash, expected, action } of cases)
      for (const colorScheme of ["light", "dark"] as const)
        test(`says why once, with one action and the logs once (${hash.slice(1)}, ${colorScheme})`, async () => {
          const page = await browser.newPage({
            viewport: { width: 1000, height: 800 },
            colorScheme,
          });
          try {
            await open(page, hash);
            await page
              .getByRole("button", { name: action, exact: true })
              .waitFor();
            await page.waitForTimeout(600);
            const shots = process.env.OPENBOT_APP_SHOTS;
            if (shots)
              await page.screenshot({
                path: `${shots}/stopped-${hash.slice(1)}-${colorScheme}-${process.env.OPENBOT_APP_ENGINE ?? "chromium"}.png`,
              });
            const seen = await page.evaluate((action) => {
              const named = (label: string) =>
                [...document.querySelectorAll("main button")].filter(
                  (button) => button.textContent === label,
                );
              const bottom =
                named(action)[0]?.getBoundingClientRect().bottom ?? 900;
              return {
                repairDatabase: named("Repair database").length,
                retries: named("Retry").length,
                repairInstallation: named("Repair installation").length,
                alerts: document.querySelectorAll("main [role=alert]").length,
                copyLogs: named("Copy logs").length,
                saveToAFile: named("Save to a file").length,
                failedRowsOnPage: document.querySelectorAll(
                  "main > .sheet .step-status.bad",
                ).length,
                actionInView: bottom <= 800,
              };
            }, action);
            expect(seen).toEqual(expected);
            // The sidebar's title and the page's heading say one thing: both name the failure.
            const titles = await page.evaluate(() => ({
              rail: document.querySelector(".rail-title")?.textContent,
              heading: document.querySelector("main h1")?.textContent,
            }));
            expect(titles.rail).not.toBe("OpenBot is stopped");
            expect(titles.heading).not.toBe("OpenBot is stopped");
            if (hash === "#database-crashing") {
              // Repaired, it starts again, which runs the update it held back.
              await page
                .getByRole("button", { name: "Repair database", exact: true })
                .click();
              const updates = () =>
                page.evaluate(() =>
                  (
                    globalThis as unknown as { __fake: { calls: string[] } }
                  ).__fake.calls.filter((call) =>
                    ["repair_database", "upgrade_and_start"].includes(call),
                  ),
                );
              let calls = await updates();
              for (let i = 0; i < 100 && calls.length < 3; i++) {
                await page.waitForTimeout(100);
                calls = await updates();
              }
              expect(
                calls.filter((call) =>
                  ["repair_database", "upgrade_and_start"].includes(call),
                ),
              ).toEqual([
                "upgrade_and_start",
                "repair_database",
                "upgrade_and_start",
              ]);
            }
          } finally {
            await page.close();
          }
        }, 40_000);
  },
);

/*
 * An image list something outside OpenBot deleted. Start used to say "This version of OpenBot does
 * not include the Bot you picked. Go back and choose another, or update OpenBot.", and every Retry
 * failed the same way. Start says it is an unfinished install now, so the window runs Install by
 * itself (which downloads only the list again) before it starts. Offline here, so that install
 * fails: the window is on Installing OpenBot with the download row failed and Retry installation,
 * and says nothing about the Bot. `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot, light and dark.
 */
describe.concurrent.skipIf(!asked)("a Start whose image list is gone", () => {
  endWaitsAfterAll();
  for (const colorScheme of ["light", "dark"] as const)
    test(`installs again by itself, and offline says the download failed, not the Bot (${colorScheme})`, async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
        colorScheme,
      });
      try {
        await open(page, "#image-list-gone");
        await page
          .getByRole("button", { name: "Retry installation", exact: true })
          .waitFor();
        await page.waitForTimeout(600);
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/image-list-gone-${colorScheme}-${process.env.OPENBOT_APP_ENGINE ?? "chromium"}.png`,
          });
        const seen = await page.evaluate(() => {
          const calls = (
            globalThis as unknown as { __fake: { calls: string[] } }
          ).__fake.calls;
          const text = document.querySelector("main")?.textContent ?? "";
          const failed = [...document.querySelectorAll("main li")].filter(
            (row) => row.textContent?.includes("Failed"),
          );
          return {
            heading: document.querySelector("main h1")?.textContent,
            failedRows: failed.length,
            failedDownload: failed.some((row) =>
              row.textContent?.includes("Downloading OpenBot"),
            ),
            blamesTheBot: text.includes("does not include"),
            saysDidNotStart: text.includes("did not start"),
            starts: calls.filter((call) => call === "start_stack").length,
            installs: calls.filter((call) => call === "prepare_installation")
              .length,
          };
        });
        expect(seen).toEqual({
          heading: "Installing OpenBot",
          failedRows: 1,
          failedDownload: true,
          blamesTheBot: false,
          saysDidNotStart: false,
          starts: 1,
          installs: 1,
        });
      } finally {
        await page.close();
      }
    }, 40_000);
});

/** Opens a relaunch whose Start updates OpenBot, at its last step, OpenBot opening. */
async function toStart(page: Page) {
  await open(page, "#start");
  await page.locator(".cannot-cancel").waitFor();
  await page.locator(".journey").waitFor();
  await page.waitForTimeout(600);
}

describe.concurrent.skipIf(!asked)("the Start screen's words and card", () => {
  endWaitsAfterAll();
  /*
   * Seen on Windows G: "Starting OpenBot" said "This usually takes a minute or two" over a card
   * that said "About 3 minutes left", and the start took four. The card's time comes from how long
   * each part takes; the heading gives none of its own.
   */
  test("the time is said once, by the card", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
    });
    try {
      await toStart(page);
      const said = await page.evaluate(() => ({
        heading: document.querySelector("main h1")?.textContent,
        lede: document.querySelector(".journey-description")?.textContent ?? "",
        card: document.querySelector(".journey-time")?.textContent ?? "",
      }));
      // This Start updates OpenBot, and its heading says so.
      expect(said.heading).toBe("Updating OpenBot");
      expect(said.lede).toBe("OpenBot opens by itself when it's ready.");
      expect(said.lede).not.toMatch(/minute|second|hour/i);
      expect(said.card).toMatch(/left/);
    } finally {
      await page.close();
    }
  }, 30_000);

  /*
   * Seen on Windows G: the card grew a line and shrank again as what it said changed, and moved the
   * rows under it. Held at one fixed 130 px instead, its usual one-line form had an empty band under
   * the bar. It is as tall as what it says, in its own padding, and what changes is said in place:
   * "Taking longer than usual, still working" takes the time line's place and adds no line.
   * Docker Desktop's hand-off holds its full directions while it shows.
   */
  test("the card fits what it says, and nothing moves as its time line changes", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
    });
    try {
      await toStart(page);
      const measure = () =>
        page.evaluate(() => {
          const card = document
            .querySelector(".journey")
            ?.getBoundingClientRect();
          const words = document
            .querySelector(".journey-said")
            ?.getBoundingClientRect();
          const bar = document
            .querySelector(".journey progress")
            ?.getBoundingClientRect();
          const time = document.querySelector(".journey-time") as HTMLElement;
          return {
            card: card?.height ?? 0,
            row: document
              .querySelector('[aria-label="Setting up OpenBot"]')
              ?.getBoundingClientRect().top,
            // The padding above what it says, and under the bar.
            above: (words?.top ?? 0) - (card?.top ?? 0),
            below: (card?.bottom ?? 0) - (bar?.bottom ?? 0),
            time: time.textContent ?? "",
            said: document.querySelector(".journey-said")?.textContent ?? "",
            cut: time.scrollWidth > time.clientWidth,
          };
        });
      const emit = (downloads: Record<string, number>) =>
        emitProgress(page, {
          step: "images",
          ok: true,
          running: true,
          detail: "Downloading local software.",
          downloads,
        });
      // OpenBot updating itself, its download under way, as on Windows G.
      await emitProgress(page, {
        step: "release",
        ok: true,
        running: true,
        detail: "Downloading the update.",
      });
      await emit({
        done: 1,
        total: 5,
        bytes: 190_900_000,
        size: 944_400_000,
        bytesPerSecond: 12_000_000,
      });
      await page.getByText(/190\.9 MB of 944\.4 MB/).waitFor();
      await page.waitForTimeout(600);
      const usual = await measure();
      expect(Math.abs(usual.below - usual.above)).toBeLessThanOrEqual(2);
      // The bytes are said with the download they count; the time line is the bar's, the whole
      // Start's (Windows K: "304.0 MB of 317.0 MB" read as the measure of a bar a third full).
      expect(usual.time).toMatch(/left · \d+s so far$/);
      expect(usual.time).not.toContain("MB");
      expect(usual.said).toBe("Downloading the update · 190.9 MB of 944.4 MB");
      expect(usual.cut).toBe(false);
      // Every byte in, its last part unpacking, and fifteen minutes on: taking longer than usual.
      await emit({
        done: 4,
        total: 5,
        bytes: 944_400_000,
        size: 944_400_000,
        bytesPerSecond: 0,
      });
      await page.waitForTimeout(1500);
      await page.evaluate(() => {
        const real = Date.now;
        Date.now = () => real() + 900_000;
      });
      await page.getByText(/Taking longer than usual/).waitFor();
      const slow = await measure();
      expect(slow.time).toBe("Taking longer than usual, still working");
      expect(slow.said).toBe(
        "Unpacking the update (5 of 5) · 944.4 MB downloaded",
      );
      expect(slow.cut).toBe(false);
      expect({ card: slow.card, row: slow.row }).toEqual({
        card: usual.card,
        row: usual.row,
      });
    } finally {
      await page.close();
    }
  }, 30_000);

  for (const { width, height } of [
    { width: 1000, height: 800 },
    { width: 720, height: 560 },
  ]) {
    test(`Docker Desktop's hand-off keeps its full directions and height at ${width}x${height}`, async () => {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        await toStart(page);
        await settled(page);
        const measure = () =>
          page.evaluate(() => {
            const said = document.querySelector<HTMLElement>(".journey-said")!;
            const words = document.createRange();
            words.selectNodeContents(said);
            const text = words.getBoundingClientRect();
            const title = said.getBoundingClientRect();
            const card = document
              .querySelector(".journey")!
              .getBoundingClientRect();
            const natural = said.cloneNode(true) as HTMLElement;
            natural.style.cssText = `position: absolute; width: ${title.width}px; min-height: 0; height: auto; -webkit-line-clamp: unset;`;
            said.parentElement!.append(natural);
            const naturalHeight = natural.getBoundingClientRect().height;
            natural.remove();
            return {
              card: card.height,
              title: title.height,
              naturalHeight,
              fullText:
                text.top >= title.top - 1 &&
                text.bottom <= title.bottom + 1 &&
                text.left >= title.left - 1 &&
                text.right <= title.right + 1,
              insideCard: text.bottom <= card.bottom && text.top >= card.top,
              progress: document
                .querySelector(".journey progress")!
                .getBoundingClientRect().top,
              rows: document
                .querySelector('[aria-label="Setting up OpenBot"]')!
                .getBoundingClientRect().top,
            };
          });
        const usual = await measure();
        const handOff = async (detail: string) => {
          await emitProgress(page, {
            step: "engine",
            ok: true,
            running: true,
            elsewhere: true,
            detail,
          });
          await page
            .locator(".journey-said", { hasText: detail.slice(0, 30) })
            .waitFor();
          await settled(page);
          return measure();
        };
        const starting = await handOff(
          "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in, do that there. OpenBot comes back when Docker is ready.",
        );
        const waiting = await handOff(
          "Docker Desktop hasn't started yet. It may be waiting for you. Accept its terms there.",
        );
        expect(starting.naturalHeight).toBeGreaterThan(waiting.naturalHeight);
        for (const state of [starting, waiting]) {
          expect(state.fullText).toBe(true);
          expect(state.insideCard).toBe(true);
          expect(state.title).toBeGreaterThanOrEqual(state.naturalHeight);
        }
        expect(starting.card).toBeCloseTo(
          usual.card + starting.naturalHeight - usual.title,
          3,
        );
        expect({
          card: waiting.card,
          progress: waiting.progress,
          rows: waiting.rows,
        }).toEqual({
          card: starting.card,
          progress: starting.progress,
          rows: starting.rows,
        });
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  /*
   * Seen on Windows G: Cancel went at step 4 and the card shrank. Cancel stops the setup's own
   * steps; the last, OpenBot starting or updating, can't be stopped partway. Its place says so, in
   * a button's height.
   */
  test("at its last step, the place of Cancel says why it can't be cancelled", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
    });
    try {
      await toStart(page);
      await expectSettled(() =>
        page.getByRole("button", { name: "Cancel" }).count(),
      ).toBe(0);
      const note = page.locator(".cannot-cancel");
      // This Start updates OpenBot (`upgrade_due` answers a move), so it is said as the update.
      await expectSettled(() => note.textContent()).toBe(
        "You can't cancel this last step. Stopping it partway could leave the update half done.",
      );
      expect((await steadyBox(note))?.height).toBe(40);
      // OpenBot updating itself, as on Windows G.
      await emitProgress(page, {
        step: "release",
        ok: true,
        running: true,
        detail: "Downloading the update.",
      });
      await page
        .locator(".cannot-cancel", { hasText: "the update half done" })
        .waitFor();
      expect((await steadyBox(note))?.height).toBe(40);
    } finally {
      await page.close();
    }
  }, 30_000);
});

/*
 * A dogfooding report: the screen OpenBot Desktop shows while it updates OpenBot is a strange one
 * for an app, and said nothing of why. It is headed as the self-contained OpenBot's update now, and
 * under its progress says that everything runs on this computer, then offers OpenBot for Business
 * with a link to book a demo. In light and dark, progress comes first and the note follows in the
 * shared scrolling body. The note can be read whole without moving the fixed heading.
 * Docker Desktop's hand-off makes the journey taller, which previously scrolled the card by
 * 12px: while it shows, the note keeps its heading and the pitch and leaves out the sentence between.
 * Run with `OPENBOT_APP_ENGINE=webkit` too, the engine the Mac window draws with.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each, taken before anything is asserted.
 */

/** The update screen as a person sees it: its words, and where the progress and the note sit. */
describe.concurrent.skipIf(!asked)(
  "approved layout: shutdown Progress rail",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const)
      for (const colorScheme of ["light", "dark"] as const)
        test(`${width}x${height} ${colorScheme}: native stages, optional cleanup and failure stay reachable`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          type QuitRow = {
            step: string;
            ok: boolean;
            running: boolean;
            detail: string;
          };
          let seq = 0;
          const emit = async (steps: QuitRow[]) => {
            await page.evaluate(
              ({ seq, steps }) =>
                globalThis.__workbench!.emit("quit:progress", { seq, steps }),
              { seq: ++seq, steps },
            );
            await page
              .getByRole("heading", {
                name: "Shutting down OpenBot",
                exact: true,
              })
              .waitFor();
            await settled(page);
          };
          const done = (step: string): QuitRow => ({
            step,
            ok: true,
            running: false,
            detail: "",
          });
          const current = (step: string): QuitRow => ({
            step,
            ok: true,
            running: true,
            detail: "Waiting for this shutdown operation to finish.",
          });
          let headingTop: number | undefined,
            footerTop: number | undefined,
            fraction = 0;
          const check = async (operation: string, count: number) => {
            const seen = await page.evaluate(() => {
              const sheet =
                document.querySelector<HTMLElement>(".quit-layout")!;
              const rail =
                document.querySelector<HTMLElement>("main > .quit-rail")!;
              const current =
                sheet.querySelector<HTMLElement>(".quit-current")!;
              const body = sheet.querySelector<HTMLElement>(".setup-body")!;
              const footer = sheet.querySelector<HTMLElement>(".setup-footer")!;
              const r = rail.getBoundingClientRect(),
                c = current.getBoundingClientRect(),
                b = body.getBoundingClientRect(),
                f = footer.getBoundingClientRect();
              const active = rail.querySelector<HTMLElement>(
                ".step:has(.mark.active)",
              );
              const detail = active?.querySelector<HTMLElement>(".detail");
              return {
                pageFits:
                  document.documentElement.scrollHeight <= innerHeight &&
                  document.documentElement.scrollWidth <= innerWidth,
                horizontal: [sheet, rail, current, body].some(
                  (el) => el.scrollWidth > el.clientWidth + 1,
                ),
                columns:
                  r.right <= c.left && r.left >= 0 && c.right <= innerWidth,
                insetPanel:
                  sheet.getBoundingClientRect().top >= 9 &&
                  sheet.getBoundingClientRect().right <= innerWidth - 9 &&
                  getComputedStyle(sheet).borderTopWidth === "1px" &&
                  Number.parseFloat(getComputedStyle(sheet).borderRadius) > 0,
                footerFits: b.bottom <= f.top + 1 && f.bottom <= innerHeight,
                headingTop: rail.querySelector("h1")!.getBoundingClientRect()
                  .top,
                footerTop: f.top,
                stages: rail.querySelectorAll(".step").length,
                operation: current.querySelector(".journey-said")?.textContent,
                bars: sheet.querySelectorAll("progress").length,
                fraction: Number(
                  sheet.querySelector("progress")?.getAttribute("value"),
                ),
                spinners: sheet.querySelectorAll(".step-spinner").length,
                railSpinners: rail.querySelectorAll(".step-spinner").length,
                buttons: sheet.querySelectorAll("button").length,
                activeDetailVisible: !!detail && detail.offsetHeight > 0,
                explanation: footer.textContent,
              };
            });
            expect(seen.pageFits).toBe(true);
            expect(seen.horizontal).toBe(false);
            expect(seen.columns).toBe(true);
            expect(seen.insetPanel).toBe(true);
            expect(seen.footerFits).toBe(true);
            if (headingTop === undefined) headingTop = seen.headingTop;
            else expect(seen.headingTop).toBe(headingTop);
            if (footerTop === undefined) footerTop = seen.footerTop;
            else expect(seen.footerTop).toBe(footerTop);
            expect(seen.stages).toBe(count);
            expect(seen.operation).toBe(operation);
            expect(seen.bars).toBe(1);
            expect(seen.fraction).toBeGreaterThanOrEqual(fraction);
            fraction = seen.fraction;
            expect(seen.spinners).toBe(1);
            expect(seen.railSpinners).toBe(0);
            expect(seen.buttons).toBe(0);
            expect(seen.activeDetailVisible).toBe(false);
            expect(seen.explanation).toBe(
              "OpenBot is stopping everything it runs on this computer. Then it closes.",
            );
          };
          try {
            await open(page);
            await page
              .getByRole("heading", { name: "Set up OpenBot", exact: true })
              .waitFor();
            await emit([current("finish-update")]);
            await check("Finishing the update so nothing is left half done", 1);
            await expectSettled(() =>
              page
                .getByText("Starting your Podman again", { exact: true })
                .count(),
            ).toBe(0);
            await expectSettled(() =>
              page
                .getByText("Stopping the software OpenBot runs on", {
                  exact: true,
                })
                .count(),
            ).toBe(0);
            await emit([done("finish-update"), current("stop-openbot")]);
            await check("Closing OpenBot's apps", 2);
            await emit([
              done("finish-update"),
              done("stop-openbot"),
              current("stop-intelligence"),
            ]);
            await check("Closing OpenBot's services", 3);
            await emit([
              done("finish-update"),
              done("stop-openbot"),
              done("stop-intelligence"),
              current("stop-engine"),
            ]);
            await check("Stopping the software OpenBot runs on", 4);
            await emit([
              done("finish-update"),
              done("stop-openbot"),
              done("stop-intelligence"),
              done("stop-engine"),
              current("start-your-podman"),
            ]);
            await check("Starting your Podman again", 5);
            // A stale native packet must not replace the newest phase.
            await page.evaluate(() =>
              globalThis.__workbench!.emit("quit:progress", {
                seq: 1,
                steps: [],
              }),
            );
            await check("Starting your Podman again", 5);
            if (process.env.OPENBOT_APP_SHOTS)
              await page.screenshot({
                path: `${process.env.OPENBOT_APP_SHOTS}/shutdown-rail-${width}x${height}-${colorScheme}.png`,
              });
            const failureDetail =
              "Your Podman did not start again. Its machine still needs attention. ".repeat(
                12,
              );
            await emit([
              done("finish-update"),
              done("stop-openbot"),
              done("stop-intelligence"),
              done("stop-engine"),
              {
                step: "start-your-podman",
                ok: false,
                running: false,
                detail: failureDetail,
              },
            ]);
            await expectSettled(() =>
              page.getByRole("region", { name: "How far along" }).count(),
            ).toBe(0);
            await expectSettled(() =>
              page
                .getByText(
                  "Part of it couldn't be stopped. OpenBot will tell you what happened the next time it opens.",
                  { exact: true },
                )
                .count(),
            ).toBe(1);
            const failed = await page.evaluate(() => {
              const sheet =
                document.querySelector<HTMLElement>(".quit-layout")!;
              const rail =
                document.querySelector<HTMLElement>("main > .quit-rail")!;
              const detail = rail.querySelector<HTMLElement>(
                ".step:has(.mark.bad) .detail",
              )!;
              detail.scrollIntoView({ block: "end" });
              const d = detail.getBoundingClientRect(),
                r = rail.getBoundingClientRect();
              return {
                detail: detail.textContent,
                visible: detail.offsetHeight > 0,
                reachable: d.bottom <= r.bottom + 1,
                spinners: sheet.querySelectorAll(".step-spinner").length,
                buttons: sheet.querySelectorAll("button").length,
                fits:
                  document.documentElement.scrollHeight <= innerHeight &&
                  document.documentElement.scrollWidth <= innerWidth,
              };
            });
            expect(failed).toEqual({
              detail: failureDetail,
              visible: true,
              reachable: true,
              spinners: 0,
              buttons: 0,
              fits: true,
            });
            if (process.env.OPENBOT_APP_SHOTS)
              await page.screenshot({
                path: `${process.env.OPENBOT_APP_SHOTS}/shutdown-rail-${width}x${height}-${colorScheme}-failure.png`,
              });
          } finally {
            await page.close();
          }
        }, 30000);
  },
);

function updateScreen(page: Page) {
  return page.evaluate(() => {
    const sheet = document.querySelector<HTMLElement>(".sheet.update-layout")!;
    const body = sheet.querySelector<HTMLElement>(".setup-body")!;
    const rail = document.querySelector<HTMLElement>("main > .update-history")!;
    const heading = rail.querySelector("h1");
    const box = (element: Element | null) => {
      const r = element?.getBoundingClientRect();
      return r
        ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
        : null;
    };
    return {
      insetPanel:
        sheet.getBoundingClientRect().top >= 9 &&
        sheet.getBoundingClientRect().right <= innerWidth - 9 &&
        getComputedStyle(sheet).borderTopWidth === "1px" &&
        Number.parseFloat(getComputedStyle(sheet).borderRadius) > 0,
      heading: heading?.textContent,
      headingBox: box(heading),
      rightHeadings: sheet.querySelectorAll("h1").length,
      pageHeadings: document.querySelectorAll("h1").length,
      railBox: box(rail),
      currentBox: box(sheet),
      bodyBox: box(body),
      operation: box(sheet.querySelector(".journey")),
      reassurance: box(sheet.querySelector(".update-data-reassurance")),
      stages: [...rail.querySelectorAll(".steps > .step")].map((row) => ({
        name: row.getAttribute("aria-label"),
        box: box(row),
      })),
      promo: sheet.querySelectorAll(".self-contained").length,
      sidebars: document.querySelectorAll("main > .rail").length,
      bars: sheet.querySelectorAll("progress").length,
      sideways: [body, rail, sheet].some(
        (el) => el.scrollWidth > el.clientWidth + 1,
      ),
      bytes: sheet.querySelector(".journey-bytes")?.textContent,
      timing: sheet.querySelector(".journey-time")?.textContent,
      spinners: document.querySelectorAll(".step-spinner").length,
      overflow: document.documentElement.scrollHeight > window.innerHeight,
      reassuranceCopy: sheet.querySelector(".update-data-reassurance")
        ?.textContent,
      safety: sheet.querySelector(".cannot-cancel")?.textContent,
    };
  });
}

describe.concurrent.skipIf(!asked)(
  "approved layout: update Progress rail",
  () => {
    endWaitsAfterAll();
    for (const [width, height] of [
      [1000, 800],
      [720, 560],
    ] as const)
      for (const colorScheme of ["light", "dark"] as const)
        test(`${width}x${height} ${colorScheme}: real stages, one operation and data reassurance fit`, async () => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme,
          });
          try {
            await toStart(page);
            await emitProgress(page, {
              step: "release",
              ok: true,
              running: true,
              detail: "Downloading the update.",
            });
            await page
              .locator(".journey-said", { hasText: "Downloading the update" })
              .waitFor();
            const seen = await updateScreen(page);
            expect(seen.heading).toBe("Updating OpenBot");
            expect(seen.insetPanel).toBe(true);
            expect(seen.sidebars).toBe(1);
            expect(seen.pageHeadings).toBe(1);
            expect(seen.rightHeadings).toBe(0);
            expect(seen.railBox!.right).toBeLessThanOrEqual(
              seen.currentBox!.left,
            );
            expect(seen.promo).toBe(0);
            expect(seen.bars).toBe(1);
            expect(seen.sideways).toBe(false);
            expect(seen.overflow).toBe(false);
            expect(seen.reassuranceCopy).toContain(
              "Your Bots, sign-ins and data stay as they are.",
            );
            expect(seen.safety).toContain("You can't cancel this last step");
            expect(seen.stages.map((row) => row.name)).toEqual([
              "Setting up OpenBot",
              "Connecting OpenBot",
              "Getting OpenBot ready",
              "Opening OpenBot",
            ]);
            const stages = seen.stages.map((row) => row.box!);
            expect(
              stages.every((row) => Math.abs(row.left - stages[0].left) < 1),
            ).toBe(true);
            expect(
              stages.every(
                (row, i) => i === 0 || row.top >= stages[i - 1].bottom,
              ),
            ).toBe(true);
            expect(seen.spinners).toBe(1);
            expect(seen.timing).toMatch(/left.*so far/);
            expect(seen.operation!.top).toBeGreaterThanOrEqual(
              seen.bodyBox!.top,
            );
            expect(seen.reassurance!.bottom).toBeLessThanOrEqual(
              seen.bodyBox!.bottom + 1,
            );
            await emitProgress(page, {
              step: "images",
              ok: true,
              running: true,
              detail: "Downloading local software.",
              downloads: {
                done: 2,
                total: 5,
                bytes: 600_000_000,
                size: 1_200_000_000,
              },
            });
            const downloading = await updateScreen(page);
            expect(downloading.bytes).toContain("600.0 MB of 1.2 GB");
            expect(downloading.timing).not.toMatch(/MB|GB/);
            await emitProgress(page, {
              step: "images",
              ok: true,
              running: false,
              detail: "Downloaded.",
            });
            await emitProgress(page, {
              step: "engine",
              ok: true,
              running: true,
              elsewhere: true,
              detail: DOCKER_STARTING,
            });
            await page.locator(".journey.handing-off").waitFor();
            const handoff = await updateScreen(page);
            expect(handoff.headingBox).toEqual(seen.headingBox);
            expect(handoff.reassurance!.bottom).toBeLessThanOrEqual(
              handoff.bodyBox!.bottom + 1,
            );
            if (process.env.OPENBOT_APP_SHOTS)
              await page.screenshot({
                path: `${process.env.OPENBOT_APP_SHOTS}/update-progress-rail-${width}x${height}-${colorScheme}.png`,
              });
          } finally {
            await page.close();
          }
        }, 30000);
  },
);

describe.concurrent.skipIf(!asked)(
  "the account step for a person already signed in",
  () => {
    endWaitsAfterAll();
    /*
     * Seen on Windows G: for two seconds before the license agreement, a signed-in person saw the
     * signed-out pitch ("It requires a free license key", "does NOT send traffic data") over
     * "Checking your OpenBot account". The step says only that it is checking, until it knows.
     */
    test("while the sign-in is checked, the screen says so and nothing about signing in", async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
      });
      try {
        await open(page, "#licence-slow");
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("heading", { name: "Your OpenBot account" })
          .waitFor();
        const text = await page.evaluate(
          () =>
            (document.querySelector("main > .sheet") as HTMLElement).innerText,
        );
        expect(text).toContain("Checking your OpenBot account");
        expect(text).not.toMatch(
          /license key|traffic data|Self-contained|sign in/i,
        );
        await page
          .getByRole("heading", { name: "Accept the license agreement" })
          .waitFor();
      } finally {
        await page.close();
      }
    }, 30_000);

    /*
     * Seen on Windows G: signed in already, the license screen's background row still said "The rest
     * of the install starts after you sign in and accept the license agreement".
     */
    test("the background row waits on the agreement only", async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
      });
      try {
        await open(page, "#licence");
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("heading", { name: "Accept the license agreement" })
          .waitFor();
        const row = page.getByRole("listitem", {
          name: "Preparing OpenBot",
        });
        await page.getByText(/The rest of the install starts/).waitFor();
        const said = (await row.textContent()) ?? "";
        expect(said).toContain(
          "The rest of the install starts after you accept the license agreement.",
        );
        expect(said).not.toMatch(/sign in/i);
      } finally {
        await page.close();
      }
    }, 30_000);
  },
);

/*
 * After Stop, the Status window's App row said Stopped and offered nothing, while the services row
 * under it offered Start. The App row offers Start now, laid out as the services row's: the same
 * button, as far under its heading, at the same left edge. In the window's own size, light and dark.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of the window, stopped and running.
 */
describe.concurrent.skipIf(!asked)("the Status window after Stop", () => {
  endWaitsAfterAll();
  for (const colorScheme of ["light", "dark"] as const)
    test(`the App row offers Start as the services row does (${colorScheme})`, async () => {
      const shots = process.env.OPENBOT_APP_SHOTS;
      const engine = process.env.OPENBOT_APP_ENGINE ?? "chromium";
      for (const state of ["running", "stopped"] as const) {
        const page = await browser.newPage({
          viewport: { width: 640, height: 720 },
          colorScheme,
        });
        try {
          await open(page, state === "stopped" ? "?stopped#status" : "#status");
          await page.getByRole("region", { name: "App" }).waitFor();
          await page.waitForTimeout(400);
          if (shots)
            await page.screenshot({
              path: `${shots}/status-${state}-${colorScheme}-${engine}.png`,
            });
          if (state === "running") continue;
          const seen = await page.evaluate(() => {
            const part = (name: string) => {
              const section = document.querySelector(
                `section[aria-label="${name}"]`,
              );
              const head = section?.querySelector(".status-head");
              const buttons = [...(section?.querySelectorAll("button") ?? [])];
              const button = buttons[0]?.getBoundingClientRect();
              const top = head?.getBoundingClientRect();
              // Whole pixels: Chromium on Linux lays a 40 px button out at 39.99998.
              const px = (value: number | undefined) =>
                value === undefined ? null : Math.round(value);
              return {
                said: buttons.map((one) => one.textContent),
                left: px(button?.left),
                width: px(button?.width),
                height: px(button?.height),
                underHead:
                  button && top ? Math.round(button.top - top.bottom) : null,
                className: buttons[0]?.className,
              };
            };
            return { app: part("App"), services: part("OpenBot's services") };
          });
          expect(seen.app.said).toEqual(["Start"]);
          expect(seen.services.said).toEqual(["Start"]);
          expect(seen.app.className).toBe(seen.services.className);
          expect(seen.app.left).toBe(seen.services.left);
          expect(seen.app.width).toBe(seen.services.width);
          expect(seen.app.height).toBe(seen.services.height);
          expect(seen.app.underHead).toBe(seen.services.underHead);
        } finally {
          await page.close();
        }
      }
    }, 30_000);
});

/*
 * Two states the Mac and Windows pass found. Opened while OpenBot updated itself, the App row said
 * Stopped and offered Start: it says Updating now, with nothing to press. And after the App row's
 * Start brought everything up in the main window, the services row still said Stopped, with Start,
 * until Refresh: told the Start finished (`status:refresh`), it reads its readiness again. Each
 * screenshot is taken before anything is asserted, so a run against the earlier window keeps its
 * look too. `OPENBOT_APP_SHOTS=<folder>` keeps them, light and dark.
 */
describe.concurrent.skipIf(!asked)(
  "the Status window through an update and a start",
  () => {
    endWaitsAfterAll();
    const shots = process.env.OPENBOT_APP_SHOTS;
    const engine = process.env.OPENBOT_APP_ENGINE ?? "chromium";
    const shoot = (page: Page, name: string, colorScheme: string) =>
      shots
        ? page.screenshot({
            path: `${shots}/status-${name}-${colorScheme}-${engine}.png`,
          })
        : null;
    const appRow = (page: Page) =>
      page.evaluate(() => {
        const section = document.querySelector('section[aria-label="App"]');
        return {
          state: section?.querySelector(".status-state")?.textContent ?? null,
          buttons: [...(section?.querySelectorAll("button") ?? [])].map(
            (button) => button.textContent,
          ),
        };
      });
    const servicesRow = (page: Page) =>
      page.evaluate(() => {
        const section = document.querySelector(
          `section[aria-label="OpenBot's services"]`,
        );
        return {
          state: section?.querySelector(".status-state")?.textContent ?? null,
          buttons: [...(section?.querySelectorAll("button") ?? [])].map(
            (button) => button.textContent,
          ),
        };
      });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`while OpenBot updates, the App row says Updating and nothing offers Start (${colorScheme})`, async () => {
        const page = await browser.newPage({
          viewport: { width: 640, height: 720 },
          colorScheme,
        });
        try {
          await open(page, "?updating#status");
          await page.getByRole("region", { name: "App" }).waitFor();
          await page.waitForTimeout(400);
          await shoot(page, "updating", colorScheme);
          expect(await appRow(page)).toEqual({
            state: "Updating",
            buttons: [],
          });
          // Nor the services row: the update starts what it needs.
          expect(await servicesRow(page)).toEqual({
            state: "Stopped",
            buttons: [],
          });
        } finally {
          await page.close();
        }
      }, 30_000);

      test(`once a start finishes, the services row follows without Refresh (${colorScheme})`, async () => {
        const page = await browser.newPage({
          viewport: { width: 640, height: 720 },
          colorScheme,
        });
        try {
          await open(page, "?started#status");
          await page.getByRole("region", { name: "App" }).waitFor();
          await page.waitForTimeout(400);
          // The main window's Start brings everything up, and the shell tells this window so
          // (`status_changed`). The window reads every 30 s now, so it is the shell's word that
          // brings the parts in, not a timer: waiting on the timer took the locator's whole 30 s
          // and failed on a slow run.
          await page.evaluate(() => {
            const fake = (
              globalThis as unknown as {
                __fake: {
                  up: boolean;
                  emit: (name: string, payload: unknown) => void;
                };
              }
            ).__fake;
            fake.up = true;
            fake.emit("status:refresh", null);
          });
          // The window's own reading comes every 30 seconds (READ_EVERY_MS), so waiting for it
          // needs longer than Playwright's own 30-second wait, which it raced and sometimes lost.
          await page
            .locator('section[aria-label="App"] .status-state', {
              hasText: "Running",
            })
            .waitFor({ timeout: 45_000 });
          await page.waitForTimeout(400);
          // Told the Start finished, as the native side tells it.
          await page.evaluate(() =>
            (
              globalThis as unknown as {
                __fake: { emit: (name: string, payload: unknown) => void };
              }
            ).__fake.emit("status:refresh", null),
          );
          await page.waitForTimeout(1500);
          await shoot(page, "started", colorScheme);
          expect((await appRow(page)).buttons).toEqual(["Restart", "Stop"]);
          expect(await servicesRow(page)).toEqual({
            state: "Ready · 2.4 GB",
            buttons: ["Restart", "Stop"],
          });
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);

/*
 * FOUND ON 1.2.0-rc.3, a Mac, after an update: the setup window stayed a plain ground with nothing
 * on it, across two launches, while its page's code still ran. A screen that failed to draw took
 * every screen with it, leaving only the ground behind them. Now it shows "OpenBot hit a problem"
 * on the setup window's own failure box, with Reload and the logs, readable in light and dark.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each.
 */
describe.concurrent.skipIf(!asked)("a screen that fails to draw", () => {
  endWaitsAfterAll();
  for (const colorScheme of ["light", "dark"] as const)
    test(`shows OpenBot hit a problem, never the bare ground (${colorScheme})`, async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
        colorScheme,
      });
      try {
        await open(page, "?throws");
        await page
          .getByRole("heading", { name: "OpenBot hit a problem" })
          .waitFor();
        await page.waitForTimeout(300);
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/page-problem-${colorScheme}-${process.env.OPENBOT_APP_ENGINE ?? "chromium"}.png`,
          });
        const seen = await page.evaluate(() => {
          const shown = (selector: string) => {
            const element = document.querySelector(selector);
            const rect = element?.getBoundingClientRect();
            const style = element ? getComputedStyle(element) : null;
            return Boolean(
              rect &&
                rect.width > 0 &&
                rect.height > 0 &&
                rect.bottom <= window.innerHeight &&
                style?.visibility !== "hidden" &&
                style?.color !== style?.backgroundColor,
            );
          };
          const buttons = [...document.querySelectorAll("main button")].map(
            (button) => button.textContent,
          );
          return {
            // What a person reads, as the browser lays it out: not the bare ground.
            text: (document.getElementById("root") as HTMLElement).innerText,
            sheet: shown("main .sheet"),
            heading: shown("main h1"),
            box: shown("main .blocker"),
            buttons,
          };
        });
        expect(seen.text).toContain("OpenBot hit a problem");
        expect(seen.text).toContain(
          "This window stopped working. Reload it to carry on.",
        );
        expect(seen.sheet).toBe(true);
        expect(seen.heading).toBe(true);
        expect(seen.box).toBe(true);
        expect(seen.buttons).toEqual(["Reload", "Copy logs", "Save to a file"]);
        // The error reached the shell, for the Desktop log.
        expect(await calls(page)).toContain("page_error");
      } finally {
        await page.close();
      }
    });
});

/**
 * The Content Security Policy the shell serves the bundled window with (`app.security.csp`), as
 * directive name to sources. Tauri adds its own scripts' hashes to `script-src` when it serves the
 * page, so what is written here is the floor the window draws under.
 */
function bundledPolicy(): { text: string; directives: Map<string, string[]> } {
  const config = JSON.parse(
    readFileSync(
      new URL("../src-tauri/tauri.conf.json", import.meta.url),
      "utf8",
    ),
  ) as { app: { security: { csp: unknown } } };
  const text = config.app.security.csp;
  if (typeof text !== "string")
    throw new Error(
      `tauri.conf.json serves the window with no Content Security Policy (app.security.csp is ${JSON.stringify(text)})`,
    );
  const directives = new Map<string, string[]>();
  for (const part of text.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives.set(name, sources);
  }
  return { text, directives };
}

/*
 * Gemini takes an API key only. An installation whose saved connection is a Google sign-in opens on
 * the AI step, never Start: the step says the sign-in ended, and its one button opens Google
 * Gemini's API key, with no way to sign in to Google left on the row. In light and dark, wide and
 * at the window's smallest, the notice and its button are whole and in view.
 * `OPENBOT_APP_SHOTS=<folder>` keeps a screenshot of each.
 */
describe.concurrent.skipIf(!asked)("a saved Google sign-in for Gemini", () => {
  endWaitsAfterAll();
  for (const colorScheme of ["light", "dark"] as const)
    for (const [width, height] of [
      [1000, 760],
      [760, 640],
    ] as const)
      test(`at ${width}x${height} (${colorScheme}), says it ended, and its button opens Gemini's API key`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        const shots = process.env.OPENBOT_APP_SHOTS;
        const shot = (name: string) =>
          shots
            ? page.screenshot({
                path: `${shots}/google-sign-in-ended-${name}-${colorScheme}-${width}.png`,
              })
            : Promise.resolve();
        try {
          await open(page, "#google-sign-in-ended");
          const notice = page.locator(".blocker", {
            hasText: "Google sign-in for Gemini has ended",
          });
          await notice.waitFor();
          await page.waitForTimeout(300);
          await shot("notice");
          await expectSettled(() => notice.textContent()).toContain(
            "Add a Gemini API key to keep your Bots running on Gemini.",
          );
          const add = page.getByRole("button", {
            name: "Add a Gemini API key",
            exact: true,
          });
          const box = await steadyBox(add);
          expect(box).not.toBeNull();
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
          expect(box!.y + box!.height).toBeLessThanOrEqual(height);
          // Nothing started: the saved sign-in is never handed to Start.
          expect(await calls(page)).not.toContain("start_stack");
          await add.click();
          await page
            .getByLabel("Google Gemini API key", { exact: true })
            .waitFor();
          await page.waitForTimeout(300);
          await shot("key");
          await expectSettled(() => notice.count()).toBe(0);
          await expectSettled(() =>
            page.getByRole("tab", { name: "Sign in", exact: true }).count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      });
});

describe.concurrent("the bundled window's Content Security Policy", () => {
  endWaitsAfterAll();
  test("loads only the window's own files, its images, the IPC and the booking calendar", () => {
    const { directives } = bundledPolicy();
    expect(directives.get("default-src")).toEqual(["'self'"]);
    // Nothing inline and nothing evaluated: Tauri adds its own scripts by hash.
    expect(directives.get("script-src")).toEqual(["'self'"]);
    // The shared orb is React's one inline stylesheet; allow only its exact contents.
    const orbHash = createHash("sha256").update(AGENT_ORB_CSS).digest("base64");
    expect(directives.get("style-src")).toEqual([
      "'self'",
      `'sha256-${orbHash}'`,
    ]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    // The one page the window frames is OpenBot for Business's booking calendar.
    expect(directives.get("frame-src")).toEqual([BOOKING_CALENDAR_ORIGIN]);
    // The window reaches the shell over Tauri's IPC only: `ipc:` on macOS and Linux, and
    // http://ipc.localhost on Windows.
    expect(directives.get("connect-src")).toEqual([
      "'self'",
      "ipc:",
      "http://ipc.localhost",
    ]);
  });
});

/**
 * The window served with that policy, as the shell serves it, collecting every violation the page
 * reports. A screen that needs something the policy refuses shows here as a violation.
 */
describe.concurrent.skipIf(!asked)(
  "the window under its Content Security Policy",
  () => {
    endWaitsAfterAll();
    const RECORD_VIOLATIONS = `
    globalThis.__violations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      globalThis.__violations.push(event.violatedDirective + " " + event.blockedURI);
    });
  `;
    const violations = (page: Page) =>
      page.evaluate(
        () => (globalThis as { __violations?: string[] }).__violations ?? [],
      );

    test("the first screen and OpenBot for Business's booking calendar draw with nothing refused", async () => {
      const { text } = bundledPolicy();
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
      });
      try {
        await page.addInitScript(RECORD_VIOLATIONS);
        await routeCalendar(page);
        // An app's icon, as the move to OpenBot Cloud shows one from the app directory.
        await page.route("https://icons.openbot.test/**", (route) =>
          route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>',
          }),
        );
        await open(page, "", built, { "Content-Security-Policy": text });
        await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
        await page
          .locator('label:has(input[value="business-own-cloud"])')
          .click();
        await page.locator(".tile-option.chosen").waitFor();
        await page.locator('label:has(input[value="business-cloud"])').click();
        await page
          .getByRole("button", { name: "Book a demo", exact: true })
          .click();
        await page
          .locator(
            '.booking-calendar[data-ready] iframe[title="Booking calendar"]',
          )
          .waitFor();
        const icon = await page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const image = new Image();
              image.onload = () => resolve(true);
              image.onerror = () => resolve(false);
              image.src = "https://icons.openbot.test/gmail.svg";
            }),
        );
        expect(icon).toBe(true);
        expect(await violations(page)).toEqual([]);
      } finally {
        await page.close();
      }
    });

    test("a script put into the page is refused", async () => {
      const { text } = bundledPolicy();
      const page = await browser.newPage({
        viewport: { width: 1000, height: 800 },
      });
      try {
        await page.addInitScript(RECORD_VIOLATIONS);
        await open(page, "", built, { "Content-Security-Policy": text });
        await page.getByRole("heading", { name: "Set up OpenBot" }).waitFor();
        const ran = await page.evaluate(() => {
          const script = document.createElement("script");
          script.textContent = "globalThis.__injected = true;";
          document.head.append(script);
          return (globalThis as { __injected?: boolean }).__injected === true;
        });
        expect(ran).toBe(false);
        await page.waitForTimeout(100);
        expect(await violations(page)).toContain("script-src-elem inline");
      } finally {
        await page.close();
      }
    });
  },
);

/** Hold both startup phases so a one-frame legacy card cannot hide between them. */
describe.concurrent.skipIf(!asked)("Cloud startup panel", () => {
  endWaitsAfterAll();
  for (const [width, height] of [
    [1000, 800],
    [720, 560],
  ] as const)
    for (const colorScheme of ["light", "dark"] as const)
      test(`${width}x${height} ${colorScheme}: checking and opening retain the inset panel`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
        });
        try {
          await page.addInitScript(`
            let control;
            Object.defineProperty(globalThis, "__workbench", {
              configurable: true,
              get: () => control,
              set: (next) => {
                control = next;
                next.setAnswer("connection", { mode: "never" });
                next.setAnswer("show_connected", { mode: "never" });
              },
            });
          `);
          await open(page);
          await page
            .getByText("Checking your saved setup…", { exact: true })
            .waitFor();
          const geometry = () =>
            page.evaluate(() => {
              const pane = document.querySelector<HTMLElement>(
                "main > .rail + .launch-layout",
              )!;
              const box = pane.getBoundingClientRect();
              return {
                top: box.top,
                left: box.left,
                right: box.right,
                bottom: box.bottom,
                inset:
                  box.top >= 9 &&
                  box.right <= innerWidth - 9 &&
                  getComputedStyle(pane).borderTopWidth === "1px" &&
                  Number.parseFloat(getComputedStyle(pane).borderRadius) > 0,
                fits:
                  document.documentElement.scrollHeight <= innerHeight &&
                  document.documentElement.scrollWidth <= innerWidth,
                headings: document.querySelectorAll("h1").length,
              };
            });
          await settled(page);
          const checking = await geometry();
          expect(checking.inset).toBe(true);
          expect(checking.fits).toBe(true);
          expect(checking.headings).toBe(1);
          await page.evaluate(() =>
            globalThis.__workbench!.setAnswer("connection", {
              mode: "value",
              value: {
                mode: "connected",
                address: "https://api.open.bot",
                signedIn: true,
              },
            }),
          );
          await page.getByText("Opening OpenBot…", { exact: true }).waitFor();
          await settled(page);
          expect(await geometry()).toEqual(checking);
          if (process.env.OPENBOT_APP_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_APP_SHOTS}/cloud-startup-${width}x${height}-${colorScheme}.png`,
            });
        } finally {
          await page.close();
        }
      });
});
