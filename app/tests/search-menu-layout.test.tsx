import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { drawnBox, style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * The new design's search menu holds the design's frame (scenes `search` and `filterSearch`), in
 * light and dark, on a desktop and on a phone: the glass desk 564 wide and 14% of the screen down,
 * the 58px lookup, the rows at their heights, the filters under the lookup, and on a phone the whole
 * screen.
 *
 * Drawn in a real browser (search-menu-layout.fixture.tsx), mounted as the app mounts it and opened
 * as a person opens it: ⌘K or Ctrl+K, then the Search button at the end of the page's head. The
 * stylesheet is the production build's: Tailwind's build of styles.css run through the optimiser the
 * app's build runs. Built without that step this passed while staging drew the desk half its size up
 * and left, its search box above the top of the screen (css-transform-fold.test.ts).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/search-menu-layout.test.tsx
 *
 * Then Back from a result it opened brings the search back as it was left, and opened from a Bot's
 * conversation it starts narrowed to that Bot.
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * scene is saved as <scene>-<engine>-<theme>-<width>.png. OPENBOT_APP_CSS=<file> draws it with a
 * stylesheet the app's build wrote instead (app/dist/assets/main-*.css), the one a server serves.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const builtCss = process.env.OPENBOT_APP_CSS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

/*
 * The design's measures (geometry.js; prototype.html CSS for the rows):
 * - scene search, desktop: `#desk` 438,126 564 wide; filterSearch: the same, 720 tall at most (80dvh).
 * - scenes search and filterSearch, phone: `#desk` 0,0 390x844.
 * - `.lookup` 58 tall; `#desk .wRow` 38 at least (two lines: 9 + 20.25 + 2 + 18 + 9 = 58);
 *   on a phone `.wRow` 48 at least.
 */
const DESK = { x: 438, y: 126, width: 564, maxHeight: 720 };
const LOOKUP = 58;
const ROW = 38;
const TWO_LINE_ROW = 58;
const PHONE_ROW = 48;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "search-menu-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: Theme,
  window: Window,
  path = "/",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: window === PHONE,
    isMobile: window === PHONE && engine === "chromium",
  });
  // The fixture's results are dated off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // A built stylesheet's fonts and pictures, beside it in the build.
    const asset = builtCss
      ? join(dirname(builtCss), at.split("/").pop() ?? "")
      : "";
    if (at.startsWith("/assets/") && asset && existsSync(asset))
      return route.fulfill({ path: asset });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page.locator("[data-head-search]").waitFor();
  // The production build's stylesheet (page-style.ts), or one a build already wrote.
  if (builtCss)
    await page.addStyleTag({ content: readFileSync(builtCss, "utf8") });
  else await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Open the search as a person does: ⌘K or Ctrl+K, or the head's Search button. */
async function openSearch(page: Page, by: "keys" | "button") {
  if (by === "keys") await page.keyboard.press("ControlOrMeta+k");
  else await page.locator("[data-head-search]").click();
  await page.locator("[data-search-menu] [role=option]").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

const box = async (page: Page, selector: string) => {
  const found = await drawnBox(page.locator(selector).first());
  if (!found) throw new Error(`${selector} is not drawn`);
  return found;
};

const heights = (page: Page, selector: string) =>
  page
    .locator(selector)
    .evaluateAll((all) =>
      all.map((one) => Math.round(one.getBoundingClientRect().height)),
    );

/**
 * The desk where the design puts it, and its search box on the screen: on a desktop 564 wide, centred
 * and 14% down; on a phone the whole screen. Its lookup is returned.
 */
async function holdsTheFrame(page: Page, phone: boolean) {
  const desk = await box(page, "[data-search-menu]");
  if (phone) {
    expect(desk).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  } else {
    expect(Math.round(desk.x)).toBe(DESK.x);
    expect(Math.round(desk.y)).toBe(DESK.y);
    expect(Math.round(desk.width)).toBe(DESK.width);
    expect(Math.round(desk.x + desk.width / 2)).toBe(WIDE.width / 2);
    expect(desk.height).toBeLessThanOrEqual(DESK.maxHeight);
  }
  const lookup = await box(page, ".search-menu-lookup");
  expect(Math.round(lookup.height)).toBe(LOOKUP);
  // The box a person types in, whole and on the screen, at the desk's top.
  const field = await box(page, "[data-search-menu] input[role=combobox]");
  const view = page.viewportSize() ?? WIDE;
  expect(field.y).toBeGreaterThanOrEqual(0);
  expect(field.x).toBeGreaterThanOrEqual(0);
  expect(field.y + field.height).toBeLessThanOrEqual(view.height);
  expect(field.x + field.width).toBeLessThanOrEqual(view.width);
  // The lookup is the desk's first row, inside its 1px edge.
  expect(lookup.y - desk.y).toBeGreaterThanOrEqual(0);
  expect(lookup.y - desk.y).toBeLessThanOrEqual(1);
  return lookup;
}

describe.skipIf(!asked)("the new design's search menu", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        test(`in ${engine}, ${theme}, ${size.width}px`, async () => {
          const page = await open(engine, theme, size);
          const phone = size === PHONE;
          try {
            // Scene search, from ⌘K or Ctrl+K: the four recent conversations, then the actions.
            await openSearch(page, "keys");
            await expectSettled(() =>
              page.locator("[data-search-menu] [role=option]").count(),
            ).toBeGreaterThan(8);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `search-${engine}-${theme}-${size.width}.png`,
                ),
              });
            }
            const lookup = await holdsTheFrame(page, phone);
            // The hint in an empty field must fit beside the search icon and both buttons.
            const overflow = await page
              .locator("[data-search-menu] input[role=combobox]")
              .evaluate((element) => {
                const input = element as HTMLInputElement;
                const style = getComputedStyle(input);
                const hint = document.createElement("span");
                Object.assign(hint.style, {
                  fontFamily: style.fontFamily,
                  fontSize: style.fontSize,
                  fontWeight: style.fontWeight,
                  letterSpacing: style.letterSpacing,
                  whiteSpace: "pre",
                  position: "absolute",
                  visibility: "hidden",
                });
                hint.textContent = input.placeholder;
                document.body.append(hint);
                const width = hint.getBoundingClientRect().width;
                hint.remove();
                return (
                  width +
                  parseFloat(style.paddingLeft) +
                  parseFloat(style.paddingRight) -
                  input.clientWidth
                );
              });
            expect(overflow).toBeLessThanOrEqual(1);
            const rows = await heights(page, ".search-menu-row");
            const least = phone ? PHONE_ROW : ROW;
            for (const height of rows)
              expect(height).toBeGreaterThanOrEqual(least);
            // A conversation's row has two lines, its name and its Bot.
            if (!phone) expect(rows[0]).toBe(TWO_LINE_ROW);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);

            // Scene filterSearch: the filters open right under the lookup.
            await page
              .getByRole("button", { name: "Filter conversations" })
              .click();
            await still(page);
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `filterSearch-${engine}-${theme}-${size.width}.png`,
                ),
              });
            const facets = await box(page, ".search-menu-facets");
            expect(Math.round(facets.y)).toBe(
              Math.round(lookup.y + lookup.height),
            );
            // The desk stays put, its search box still on the screen above the filters.
            await holdsTheFrame(page, phone);
            const opened = await box(page, "[data-search-menu]");
            // Every choice inside the desk, none cut off at its edge.
            const cut = await page
              .locator(".search-menu-facets :is(button, label)")
              .evaluateAll(
                (all, edge) =>
                  all
                    .filter((one) => {
                      const rect = one.getBoundingClientRect();
                      return rect.right > edge + 0.5 || rect.left < -0.5;
                    })
                    .map((one) => one.textContent),
                opened.x + opened.width,
              );
            expect(cut).toEqual([]);

            // Closed (Esc closes the filters, then the menu), and opened again from the head's Search.
            await page.keyboard.press("Escape");
            await page.keyboard.press("Escape");
            await expectSettled(() =>
              page.locator("[data-search-menu]").count(),
            ).toBe(0);
            await openSearch(page, "button");
            await holdsTheFrame(page, phone);
          } finally {
            await page.close();
          }
        }, 60_000);

  /*
   * A FOUND MESSAGE OPENS WHERE IT WAS. The server names the message a search found in a
   * conversation's first words or its last message (`matchedMessage`): the result quotes it, and
   * Enter opens the conversation at it, its place in the address's hash (`conversationAt`), as Slack
   * opens a search hit at the message. Before, every result opened at the conversation's end, the
   * words nowhere in sight. One found by what it is called names no message: it quotes nothing and
   * opens as it always has. Landing the message in view from that hash is the conversation's own
   * (`useShowAddressedMessage`), held by its own tests.
   */
  test("a conversation found by a message opens at it; one found by its title opens as before", async () => {
    // Each from Home: a search opened in a conversation is narrowed to its Bot.
    const search = async (words: string, title: RegExp) => {
      const page = await open(engines[0] ?? "chromium", "light", WIDE);
      await openSearch(page, "keys");
      const box = page.getByRole("combobox", { name: "Search OpenBot" });
      await box.fill(words);
      const row = page.getByRole("option", { name: title });
      await expectSettled(() => row.getAttribute("aria-selected")).toBe("true");
      return { page, box, row };
    };
    const address = (page: Page) =>
      page.evaluate(() => ({ path: location.pathname, hash: location.hash }));

    const byMessage = await search(
      "cohort",
      /Signups after the pricing launch/,
    );
    try {
      await expectSettled(() => byMessage.row.innerText()).toContain(
        "Growth Analyst · Last message · The cohort numbers are in",
      );
      await byMessage.box.press("Enter");
      await expectSettled(() => address(byMessage.page)).toEqual({
        path: "/channel/c2",
        hash: "#message-m-c2",
      });
    } finally {
      await byMessage.page.close();
    }

    const byTitle = await search("pipeline", /Quarterly pipeline review/);
    try {
      // Its Bot's name alone: nothing quoted.
      await expectSettled(async () =>
        (await byTitle.row.innerText()).trim(),
      ).toBe("Quarterly pipeline review\nSales");
      await byTitle.box.press("Enter");
      await expectSettled(() => address(byTitle.page)).toEqual({
        path: "/channel/c3",
        hash: "",
      });
    } finally {
      await byTitle.page.close();
    }
    // Past a read's own minute, so a read that never holds fails with what it read.
  }, 150_000);
});

const highlighted = (page: Page) =>
  page
    .locator("[data-search-menu] [role=option][aria-selected=true]")
    .textContent();
const optionTexts = (page: Page) =>
  page.locator("[data-search-menu] [role=option]").allTextContents();
/** The title each found conversation is shown by, in its order. */
const conversationTitles = (page: Page) =>
  page
    .locator(
      '[data-search-menu] [role=group][aria-label="Conversations"] [role=option] .search-menu-words > b',
    )
    .allTextContents();

/*
 * FOUND ON STAGING (1.5): a subthread's exact title from the sidebar found nothing ("No matches"), and
 * a Bot's chip listed its main chat under an old summary. The search reads the sidebar's own set
 * (listConversations `subthreads`, where getDeployment says so) and shows each row by the title the
 * sidebar shows, from a server that lists subthreads only when asked for them.
 */
describe.skipIf(!asked)("the search finds what the sidebar lists", () => {
  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, "light", size);
        try {
          await openSearch(page, "keys");
          await page.keyboard.type("e2e canvas s9r8b");
          await expectSettled(() => conversationTitles(page)).toEqual([
            "e2e canvas s9r8b",
          ]);
          await still(page);
          await holdsTheFrame(page, size === PHONE);
          if (shots)
            await page.screenshot({
              path: join(shots, `searchSubthread-${engine}-${size.width}.png`),
            });
          // It opens where the sidebar's row does.
          await page.getByRole("option", { name: /e2e canvas s9r8b/ }).click();
          await page.waitForURL(`${ORIGIN}/channel/s-canvas`);
        } finally {
          await page.close();
        }
      }, 60_000);
});

/*
 * WORDS SEARCH EVERYTHING THE SIDEBAR LISTS, WHOEVER LEADS IT. The design opens its filters at "Led
 * by: You", the sidebar's own default; typed words no longer keep it, as ChatGPT's and Gmail's
 * search reach past the view they are typed from. Before, a thread its
 * Bot leads, listed in the sidebar, was not found by its exact title. A Led by the person picks still
 * narrows what the words find.
 */
describe.skipIf(!asked)("words find every leader's conversations", () => {
  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, "light", size);
        try {
          await openSearch(page, "keys");
          const box = page.getByRole("combobox", { name: "Search OpenBot" });
          /*
           * Found end to end (1.5), typed exactly as the sidebar titles them: work a Bot handed out
           * and a thread its routine began, both its to drive, said "No matches", with its chip or
           * without.
           */
          const botDriven = [
            "Rename the launch planning channel",
            "E2E routine psct9: summarise yesterday's leads",
          ];
          for (const title of botDriven) {
            await box.fill(title);
            await expectSettled(() => conversationTitles(page)).toContain(
              title,
            );
          }
          await page
            .getByRole("button", { name: "Filter conversations" })
            .click();
          const bot = page.getByRole("combobox", {
            name: "Conversations with a Bot",
          });
          const choose = async (name: string) => {
            await bot.click();
            await page
              .locator('[data-slot="select-content"]')
              .getByRole("option", { name, exact: true })
              .click();
            await expectSettled(() => bot.innerText()).toBe(name);
          };
          await choose("Growth Analyst");
          for (const title of botDriven) {
            await box.fill(title);
            await expectSettled(() => conversationTitles(page)).toContain(
              title,
            );
          }
          await choose("All Bots");

          await box.fill("venues");
          // The thread its Bot leads, by its title, and one the person leads, by its last message.
          await expectSettled(async () =>
            (await conversationTitles(page)).sort(),
          ).toEqual(["Compare the venues", "New subthread"]);
          // Led by shows no choice: the default is not what the words searched.
          const ledBy = page.getByRole("group", { name: "Led by" });
          const leader = (name: string) =>
            ledBy.getByRole("radio", { name, exact: true });
          // at once: the filters are drawn with the words already settled above.
          expect(
            await Promise.all(
              ["All", "You", "Bot"].map((name) => leader(name).isChecked()),
            ),
          ).toEqual([false, false, false]);
          await still(page);
          await holdsTheFrame(page, size === PHONE);
          if (shots)
            await page.screenshot({
              path: join(
                shots,
                `searchEveryLeader-${engine}-${size.width}.png`,
              ),
            });

          // The person picks who leads: the words find only those.
          await leader("Bot").check();
          await expectSettled(() => conversationTitles(page)).toEqual([
            "Compare the venues",
          ]);
          await leader("You").check();
          await expectSettled(() => conversationTitles(page)).toEqual([
            "New subthread",
          ]);
          await expectSettled(() => leader("You").isChecked()).toBe(true);
        } finally {
          await page.close();
        }
        // Past a read's own minute, so a read that never holds fails with what it read.
      }, 150_000);
});

/*
 * Back to the page a result was opened from brings its search back as it was left: the words, the
 * filters and the highlighted row. Opened from a Bot's conversation, the search starts narrowed to
 * that Bot, with its chip one press from every Bot. In the browser's own history, as a person's Back.
 */
describe.skipIf(!asked)("the search through Back", () => {
  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, "light", size);
        try {
          await openSearch(page, "keys");
          await page.keyboard.type("accounts");
          await expectSettled(() => optionTexts(page)).toEqual(
            expect.arrayContaining([
              expect.stringContaining("At-risk accounts"),
              expect.stringContaining("West Coast accounts"),
            ]),
          );
          // The highlight moved off the first row, to West Coast accounts.
          const west = (await optionTexts(page)).findIndex((one) =>
            one.includes("West Coast accounts"),
          );
          for (let step = 0; step < west; step++)
            await page.keyboard.press("ArrowDown");
          await expectSettled(() => highlighted(page)).toContain(
            "West Coast accounts",
          );
          await page.keyboard.press("Enter");
          await page.waitForURL(`${ORIGIN}/channel/c5`);
          await expectSettled(() =>
            page.locator("[data-search-menu]").count(),
          ).toBe(0);

          // Back: Home, with the search as it was left.
          await page.goBack();
          await page.waitForURL(`${ORIGIN}/`);
          await expectSettled(() =>
            page
              .locator("[data-search-menu] input[role=combobox]")
              .inputValue(),
          ).toBe("accounts");
          await expectSettled(() => highlighted(page)).toContain(
            "West Coast accounts",
          );
          await still(page);
          await holdsTheFrame(page, size === PHONE);
          if (shots)
            await page.screenshot({
              path: join(shots, `searchBack-${engine}-${size.width}.png`),
            });
        } finally {
          await page.close();
        }
      }, 60_000);
});

describe.skipIf(!asked)("the search from a Bot's conversation", () => {
  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`in ${engine}, ${size.width}px`, async () => {
        // A Sales conversation: Sales's conversations, under its chip.
        const page = await open(engine, "light", size, "/channel/c3");
        try {
          await openSearch(page, "button");
          const chip = page.getByRole("button", {
            name: "Remove filter, Sales",
          });
          await chip.waitFor();
          // Sales's list as the sidebar lists it, by the sidebar's titles: its subthreads, the work it
          // handed out, one nobody named as "New subthread"; never its main chat under an old summary.
          await expectSettled(() => conversationTitles(page)).toEqual([
            "Quarterly pipeline review",
            "West Coast accounts",
            "Write the launch note",
            "New subthread",
          ]);
          await still(page);
          await holdsTheFrame(page, size === PHONE);
          if (shots)
            await page.screenshot({
              path: join(shots, `searchFromBot-${engine}-${size.width}.png`),
            });
          // One press broadens it to every Bot.
          await chip.click();
          await expectSettled(() => chip.count()).toBe(0);
          await expectSettled(() => optionTexts(page)).toContainEqual(
            expect.stringContaining("Integration test results"),
          );
        } finally {
          await page.close();
        }
      }, 60_000);
});

// DOM focus stays on the combobox. Its active descendant must be a real, fully visible option.
const activeChoice = (page: Page) =>
  page.evaluate(() => {
    const input = document.activeElement;
    const id = input?.getAttribute("aria-activedescendant");
    const choice = id ? document.getElementById(id) : null;
    const list = choice?.closest("[role=listbox]");
    if (!choice || !list || list.id !== input?.getAttribute("aria-controls"))
      return null;
    const row = choice.getBoundingClientRect();
    const view = (
      list.closest(".search-menu-matches") ?? list
    ).getBoundingClientRect();
    if (row.top < view.top - 1 || row.bottom > view.bottom + 1) return null;
    return choice.querySelector("b")?.textContent ?? choice.textContent;
  });

describe.skipIf(!asked)("large searches", () => {
  for (const engine of engines)
    for (const size of [WIDE, PHONE]) {
      const where = `${engine}, ${size.width}px`;
      test(`the Bot filter reaches the end of the roster in ${where}`, async () => {
        const page = await open(engine, "light", size, "/?large");
        try {
          await openSearch(page, "button");
          await page
            .getByRole("button", { name: "Filter conversations" })
            .click();
          const trigger = page.locator(".search-menu-bot button");
          await trigger.press("Enter");
          const roster = page.locator(
            "[role=listbox]:not([aria-label=Results])",
          );
          const options = roster.getByRole("option");
          await options.first().waitFor();
          await still(page);
          // at once: the visible window of the menu before moving the highlight.
          expect(await options.count()).toBeLessThan(60);
          await expectSettled(() =>
            options.first().getAttribute("aria-setsize"),
          ).toBe("261");
          await page.keyboard.press("End");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast desk 256",
          );
          await page.keyboard.press("ArrowUp");
          await expectSettled(() => activeChoice(page)).toContain(
            "Forecast desk 255",
          );
          await page.keyboard.press("ArrowDown");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast desk 256",
          );
          await page.keyboard.press("Enter");
          await expectSettled(() => trigger.innerText()).toBe(
            "Forecast desk 256",
          );
          await expectSettled(() => conversationTitles(page)).toEqual([
            "Forecast review 256",
          ]);
          // Use the focus the picker returns on close. Pressing the trigger by
          // locator would force it open in the middle of its exit transition.
          await expectSettled(() =>
            trigger.evaluate((button) => document.activeElement === button),
          ).toBe(true);
          await page.keyboard.press("Enter");
          const filter = page.getByRole("combobox", { name: "Search Bots" });
          await filter.fill("desk 25");
          await expectSettled(() => options.count()).toBe(7);
          await filter.press("Escape");
          await filter.press("Home");
          await expectSettled(() => activeChoice(page)).toBe("All Bots");
          await filter.press("Enter");
          await expectSettled(() => trigger.innerText()).toBe("All Bots");
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`more Bots above the highlight keep Enter on its conversation in ${where}`, async () => {
        const page = await open(engine, "light", size, "/?large");
        try {
          await openSearch(page, "keys");
          const input = page.getByRole("combobox", { name: "Search OpenBot" });
          await input.fill("forecast");
          const bots = page
            .getByRole("group", { name: "Bots", exact: true })
            .getByRole("option");
          await expectSettled(() => bots.count()).toBe(8);
          // at once: each visible Bot already has its name once, so its orb is decorative.
          expect(await bots.first().getByRole("img").count()).toBe(0);
          await expectSettled(() => conversationTitles(page)).toHaveLength(11);
          await input.press("End");
          await input.press("ArrowUp");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 010",
          );
          const more = page.getByRole("button", { name: "More Bots" });
          if (size === PHONE) {
            const target = await drawnBox(more);
            expect(target?.height).toBeGreaterThanOrEqual(44);
          }
          await more.press("Enter");
          await expectSettled(() => bots.count()).toBe(16);
          await still(page);
          const retained = await more.evaluate((button) => {
            const viewport = button.closest(".search-menu-matches");
            if (!viewport || document.activeElement !== button) return false;
            const row = button.getBoundingClientRect();
            const view = viewport.getBoundingClientRect();
            return row.top >= view.top && row.bottom <= view.bottom;
          });
          expect(retained).toBe(true);
          await input.focus();
          await still(page);
          const active = await activeChoice(page);
          expect(active).toBe("Forecast review 010");
          // More pages grow only the first group. Focus must follow the conversation below it.
          await more.focus();
          for (let count = 16; count < 256; count += 8) {
            await page.keyboard.press("Enter");
            await still(page);
            if (count + 8 < 256) {
              const focused = await more.evaluate(
                (button) => document.activeElement === button,
              );
              expect(focused).toBe(true);
            }
          }
          // The last page removes More Bots. The active conversation below the growing
          // group must still be visible when focus returns to the search field.
          await expectSettled(() => more.count()).toBe(0);
          await still(page);
          const afterLast = await activeChoice(page);
          expect(afterLast).toBe("Forecast review 010");
          await expectSettled(() =>
            bots.first().getAttribute("aria-setsize"),
          ).toBe("256");
          // at once: all 256 Bots are available, but only one screenful should be mounted.
          expect(await bots.count()).toBeLessThan(60);
          await input.press("ArrowDown");
          await input.press("ArrowUp");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 010",
          );
          await input.press("Enter");
          await page.waitForURL(`${ORIGIN}/channel/review-010`);
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`450 conversations stay reachable through Show more and Back in ${where}`, async () => {
        const page = await open(engine, "light", size, "/?large");
        try {
          await openSearch(page, "keys");
          const input = page.getByRole("combobox", { name: "Search OpenBot" });
          await input.fill("forecast");
          const list = page.getByRole("listbox", { name: "Results" });
          const group = list.getByRole("group", { name: "Conversations" });
          const options = group.getByRole("option");
          await expectSettled(() => options.count()).toBe(11);
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast desk 001",
          );
          const more = group.getByRole("option", {
            name: "Show more conversations",
            selected: true,
          });
          // Show more gives its place to the first new result, even across server pages.
          for (let count = 10; count < 450; count += 15) {
            await input.press("End");
            await more.waitFor();
            await input.press("Enter");
            // Some of these rows were already cached. Wait for the rest of this page too.
            await still(page);
            await expectSettled(() => activeChoice(page)).toBe(
              `Forecast review ${String(count + 1).padStart(3, "0")}`,
            );
          }
          await input.press("End");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 450",
          );
          await still(page);
          // at once: the mounted part of the full 450 conversations.
          expect(await options.count()).toBeLessThan(60);
          await expectSettled(() =>
            options.last().getAttribute("aria-posinset"),
          ).toBe("450");
          await expectSettled(() =>
            options.last().getAttribute("aria-setsize"),
          ).toBe("450");
          // A width change alters the text metrics of every row, including the unmounted ones.
          await page.setViewportSize(
            size === WIDE ? { width: 320, height: 660 } : WIDE,
          );
          await still(page);
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 450",
          );
          await page.setViewportSize(size);
          await still(page);
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 450",
          );
          await page.locator(".search-menu-matches").evaluate((view) => {
            view.scrollTop = view.scrollHeight / 2;
          });
          await group
            .getByRole("option", { name: /Forecast review 22[0-9]/ })
            .first()
            .waitFor();
          await expectSettled(() => highlighted(page)).toContain(
            "Forecast review 450",
          );
          await input.press("ArrowUp");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 449",
          );
          await input.press("Home");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast desk 001",
          );
          await input.press("ArrowUp");
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 450",
          );
          await input.press("Enter");
          await page.waitForURL(`${ORIGIN}/channel/review-450`);
          await page.goBack();
          await expectSettled(() => activeChoice(page)).toBe(
            "Forecast review 450",
          );
          await input.fill("accounts");
          await expectSettled(() => conversationTitles(page)).toEqual([
            "At-risk accounts",
            "West Coast accounts",
          ]);
          await expectSettled(() => activeChoice(page)).toBe(
            "At-risk accounts",
          );
        } finally {
          await page.close();
        }
      }, 150_000);
    }
});
describe.skipIf(!asked)("search continuation pages", () => {
  for (const engine of engines) {
    const reads = (page: Page) =>
      page.evaluate(
        () => (window as typeof window & { searchReads: string[] }).searchReads,
      );
    test(`typing another word never pages the old search in ${engine}`, async () => {
      const page = await open(engine, "light", WIDE, "/?large");
      try {
        await openSearch(page, "keys");
        const input = page.getByRole("combobox", { name: "Search OpenBot" });
        await input.fill("forecast review");
        await expectSettled(() => conversationTitles(page)).toHaveLength(11);
        await input.fill("accounts");
        await expectSettled(() => conversationTitles(page)).toHaveLength(2);
        await still(page);
        const requests = await reads(page);
        expect(requests).toEqual([":0", "forecast review:0", "accounts:0"]);
      } finally {
        await page.close();
      }
    }, 120_000);
    test(`a failed continuation waits for Retry and a repeated cursor stops in ${engine}`, async () => {
      const page = await open(engine, "light", WIDE, "/?large&fault");
      try {
        await openSearch(page, "keys");
        const input = page.getByRole("combobox", { name: "Search OpenBot" });
        await input.fill("forecast review");
        await expectSettled(() => conversationTitles(page)).toHaveLength(11);
        const show = async () => {
          await input.press("End");
          await input.press("Enter");
        };
        await show();
        await expectSettled(() => conversationTitles(page)).toHaveLength(26);
        await show();
        await expectSettled(() => reads(page)).toContain("forecast review:25");
        await still(page);
        const attempts = async () =>
          (await reads(page)).filter((read) =>
            read.startsWith("forecast review"),
          );
        const failed = await attempts();
        expect(failed).toEqual(["forecast review:0", "forecast review:25"]);
        await page.getByRole("button", { name: "Retry" }).press("Enter");
        const count = () =>
          page
            .getByRole("group", { name: "Conversations", exact: true })
            .getByRole("option")
            .first()
            .getAttribute("aria-setsize");
        await expectSettled(count).toBe("41");
        await expectSettled(() =>
          input.evaluate((field) => document.activeElement === field),
        ).toBe(true);
        await show();
        await still(page);
        const final = await attempts();
        expect(final).toEqual([...failed, "forecast review:25"]);
        await expectSettled(count).toBe("50");
        await input.press("End");
        await expectSettled(() => activeChoice(page)).toBe(
          "Forecast review 050",
        );
      } finally {
        await page.close();
      }
    }, 120_000);
  }
});
