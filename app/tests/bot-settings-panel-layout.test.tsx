import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import geometry from "./bot-settings-geometry.json";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { measure as measured, styler } from "./page-style";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

const style = styler({ settle: "still" });

/**
 * Bot settings in the new design's side panel, in a real Chromium and WebKit, light and dark, on a
 * computer's screen and a phone's: the title, the intro and the rows held to the design's
 * measurements (bot-settings-geometry.json), the rule between the groups, and Pin beside Close.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-settings-panel-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the panel in each case.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-settings-panel.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // A stated moment, so every time the panel draws (a key's age, a routine's next run) reads the
  // same at any hour (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  page.on("pageerror", (error) => console.error(error));
  // The fixture's times are made off the page's clock (its computer's sign-ins and retention) and
  // stated (conversations, changes, activity): pinned to a stated midday, the words each draws
  // ("Yesterday", "in 3 days") are the same whenever the test runs (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(NOW);
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

/** The moment the page's clock is pinned to: midday the day after the fixture's newest change. */
const NOW = new Date("2026-12-31T12:00:00Z");

/**
 * Activity's conversations, newest first, as the fixture's server gives them: one in each state
 * (approval, input, working, done, idle), as the design's activity scene lists them; then how the
 * person answered an approval in two (approved, declined), one of them archived; and one unread. With
 * them, what the sidebar lists of the Bot's that the old list left out: two subthreads whose
 * approvals were answered (approved, declined) and the person's main chat. Each row: its address, its
 * state, the decision it shows, archived, unread.
 */
const CONVERSATION_ROWS = [
  ["/channel/enterprise", "working", null, false, false],
  ["/channel/signups", "input", null, false, false],
  ["/channel/activation", "approval", null, false, false],
  ["/channel/venues", "done", "approved", false, false],
  ["/channel/trial", "idle", null, false, false],
  ["/channel/unnamed", "done", "declined", false, false],
  ["/channel/funnel", "done", null, false, true],
  ["/channel/pricing", "done", "approved", false, false],
  ["/channel/churn", "done", "declined", true, false],
  ["/channel/main-growth", "idle", null, false, false],
];

/**
 * Each of Activity's rows by the title it shows, as the sidebar and its search title it: a main chat
 * "Chat with {Bot}", any other its name, else "New subthread", never a message.
 */
const CONVERSATION_TITLES = [
  "Enterprise pipeline impact",
  "Signups after the pricing launch",
  "Activation by channel",
  "Venue shortlist",
  "Trial conversion by cohort",
  "New subthread",
  "Weekly funnel report",
  "Pricing page review",
  "Churn by plan",
  "Chat with Growth Analyst",
];

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/**
 * An element's box and the computed values the design measures, read through page-style.ts's
 * `measure`: it styles the page first and throws, naming the element, on an empty box (a 16px radio
 * once measured 0x0 here, read before its styles).
 */
function measure(page: Page, selector: string) {
  return measured(page.locator(selector).first(), (element) => {
    const box = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    return {
      x: box.x,
      y: box.y,
      w: box.width,
      h: box.height,
      size: Number.parseFloat(css.fontSize),
      weight: Number(css.fontWeight),
      padTop: Number.parseFloat(css.paddingTop),
      padLeft: Number.parseFloat(css.paddingLeft),
      padBottom: Number.parseFloat(css.paddingBottom),
      gap: Number.parseFloat(css.columnGap),
      radius: Number.parseFloat(css.borderTopLeftRadius),
      ruleTop: Number.parseFloat(css.borderTopWidth),
    };
  });
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("Bot settings in the side panel", () => {
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of ["light", "dark"] as const)
      for (const [device, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const) {
        test(`${device}: the title, intro, rows and groups hold the design's values, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme, viewport);
          try {
            await page.locator("#open-bot-settings").waitFor();
            await style(page);
            await page.locator("#open-bot-settings").click();
            await page.getByRole("button", { name: /^Explore Bots/ }).waitFor();
            await style(page);
            const want = geometry[device];

            const title = await measure(page, "#side-panel-title");
            near(title.size, want.title.size);
            expect(title.weight).toBe(want.title.weight);

            // Whose the Bot is, a line today's Bot page has and the design doesn't draw, is kept
            // under the name: the design's measurements are of the intro without it.
            const whose = page.locator('[data-testid="bot-whose"]');
            await whose.waitFor();
            await whose.evaluate((line) => {
              (line as HTMLElement).style.display = "none";
            });
            const intro = await measure(page, ".bot-settings-intro");
            await whose.evaluate((line) => {
              (line as HTMLElement).style.display = "";
            });
            near(intro.h, want.intro.h);
            near(intro.padTop, want.intro.padTop);
            near(intro.padLeft, want.intro.padLeft);
            near(intro.padBottom, want.intro.padBottom);
            near(intro.gap, want.intro.gap);

            // The Active switch comes straight after the intro.
            const active = await measure(
              page,
              '.bot-settings-row[role="switch"]',
            );
            const drawn = await measure(page, ".bot-settings-intro");
            near(active.y, drawn.y + drawn.h);
            for (const row of [
              active,
              await measure(page, ".bot-settings-group .bot-settings-row"),
            ]) {
              near(row.h, want.row.h);
              near(row.padTop, want.row.padTop);
              near(row.padLeft, want.row.padLeft);
              near(row.gap, want.row.gap);
              near(row.size, want.row.size);
              near(row.radius, want.row.radius);
            }
            expect((await measure(page, ".bot-settings-group")).ruleTop).toBe(
              1,
            );

            // Pin comes just before Close in the header.
            const labels = await page
              .locator(".side-panel-head button")
              .evaluateAll((buttons) =>
                buttons.map((b) => b.getAttribute("aria-label")),
              );
            expect(labels.indexOf("Pin Bot")).toBe(
              labels.indexOf("Close panel") - 1,
            );
            await save(page, `bot-settings-${device}-${theme}-${engine}`);

            // Setup, in the panel.
            await page.getByRole("button", { name: /^Setup/ }).click();
            await page.locator('.bot-settings[data-page="setup"]').waitFor();
            await style(page);
            await save(page, `bot-setup-${device}-${theme}-${engine}`);

            // Setup's end: Reset Bot and Delete Bot, each a row of the design's size, drawn as a
            // change that can't be undone, and each opening its question page in the panel.
            const reset = page.getByRole("button", { name: /^Reset Bot/ });
            await reset.scrollIntoViewIfNeeded();
            await style(page);
            for (const name of ["Reset Bot", "Delete Bot"]) {
              const row = await measure(
                page,
                `.bot-settings-row[data-tone="danger"]:has-text("${name}")`,
              );
              near(row.padTop, want.row.padTop);
              near(row.padLeft, want.row.padLeft);
              near(row.radius, want.row.radius);
            }
            await save(page, `bot-setup-end-${device}-${theme}-${engine}`);
            await reset.click();
            await page
              .getByRole("button", { name: "Delete and reset" })
              .waitFor();
            await page.locator(".bot-settings-list li").first().waitFor();
            await style(page);
            await save(page, `bot-reset-${device}-${theme}-${engine}`);
            await page.getByRole("button", { name: "Cancel" }).click();
            await page.getByRole("button", { name: /^Delete Bot/ }).click();
            await page.locator(".bot-settings-actions [data-danger]").waitFor();
            await style(page);
            // The design's danger button: 15px each side, on its red.
            near(
              (await measure(page, ".bot-settings-actions [data-danger]"))
                .padLeft,
              15,
            );
            await save(page, `bot-delete-${device}-${theme}-${engine}`);
            await page.getByRole("button", { name: "Cancel" }).click();

            // Bots it can ask, and Allowed models under Default model, each a page of the panel.
            await page
              .getByRole("button", { name: /^Bots it can ask/ })
              .click();
            await page
              .getByRole("switch", { name: "Let this Bot ask Sales" })
              .waitFor();
            await style(page);
            await save(page, `bot-handoffs-${device}-${theme}-${engine}`);
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Default model/ }).click();
            await page.getByRole("button", { name: /^Allowed models/ }).click();
            await page
              .locator("[data-bot-allowed-models]")
              .getByText("All accessible models")
              .waitFor();
            await style(page);
            await save(page, `bot-allowed-models-${device}-${theme}-${engine}`);
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: "Back" }).click();

            // Skills, in the panel: today's section of the Bot's page in the design's rows.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Skills/ }).click();
            await page.getByText("Churn check").waitFor();
            await style(page);
            const skill = await measure(
              page,
              '.bot-settings[data-page="skills"] .bot-settings-section [data-slot="item"]',
            );
            // A title with a line under it: at least the design's 60px, padded and cornered as every row.
            expect(skill.h).toBeGreaterThanOrEqual(60);
            near(skill.padTop, want.row.padTop);
            near(skill.padLeft, want.row.padLeft);
            near(skill.gap, want.row.gap);
            near(skill.radius, want.row.radius);
            expect(skill.ruleTop).toBe(0);
            const label = await measure(
              page,
              '.bot-settings[data-page="skills"] [data-slot="page-section-title"]',
            );
            near(label.size, 13);
            expect(label.weight).toBe(530);
            await save(page, `bot-skills-${device}-${theme}-${engine}`);

            // Notifications, in the panel.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Notifications/ }).click();
            await page
              .locator('.bot-settings[data-page="reach"] select')
              .waitFor();
            await style(page);
            // #wsNotify: the label over a menu the page's width.
            const notify = await measure(
              page,
              '.bot-settings[data-page="reach"] .bot-settings-select',
            );
            const menu = await measure(
              page,
              '.bot-settings[data-page="reach"] .bot-settings-select select',
            );
            near(menu.w, notify.w);
            near(notify.gap, 8);
            near(notify.padTop, 5);
            await save(page, `bot-notifications-${device}-${theme}-${engine}`);

            // Sharing (botscope): three rows as every row, the chosen one ticked, the others not.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Sharing/ }).click();
            await page.locator('[data-choice][aria-pressed="true"]').waitFor();
            await style(page);
            const chosen = await measure(
              page,
              '[data-choice][aria-pressed="true"]',
            );
            near(chosen.h, want.twoLine.h);
            near(chosen.padTop, want.row.padTop);
            near(chosen.padLeft, want.row.padLeft);
            near(chosen.gap, want.row.gap);
            near(chosen.radius, want.row.radius);
            const ticks = await page
              .locator("[data-choice] > .bot-settings-chevron")
              .evaluateAll((marks) =>
                marks.map((mark) => getComputedStyle(mark).visibility),
              );
            expect(ticks).toEqual(["visible", "hidden"]);
            // Today's Published and Publish sections are not on the design's page.
            await expectSettled(() =>
              page
                .locator('.bot-settings[data-page="sharing"]')
                .getByRole("heading", { name: "Published" })
                .count(),
            ).toBe(0);
            await save(page, `bot-sharing-${device}-${theme}-${engine}`);

            // Share conversations (Bot Admin, on): its switch a row as every row, then who can
            // see them, the label over a menu the page's width, as Notifications' menu.
            const shareSwitch = page.getByRole("switch", {
              name: "Share conversations",
            });
            await shareSwitch.scrollIntoViewIfNeeded();
            await page
              .getByRole("combobox", { name: "Level for everyone with access" })
              .waitFor();
            await style(page);
            await expectSettled(() =>
              shareSwitch.getAttribute("aria-checked"),
            ).toBe("true");
            const shareRow = await measure(
              page,
              '.bot-settings[data-page="sharing"] .bot-settings-row[role="switch"]',
            );
            near(shareRow.padTop, want.row.padTop);
            near(shareRow.padLeft, want.row.padLeft);
            near(shareRow.gap, want.row.gap);
            near(shareRow.radius, want.row.radius);
            expect(shareRow.h).toBeGreaterThanOrEqual(want.row.h - 1);
            const who = await measure(
              page,
              '.bot-settings[data-page="sharing"] .bot-settings-select',
            );
            const whoMenu = await measure(
              page,
              '.bot-settings[data-page="sharing"] .bot-settings-select select',
            );
            near(whoMenu.w, who.w);
            // The menu starts where the switch's words do, as Notifications' menu does.
            near(who.x, shareRow.x + shareRow.padLeft);
            near(who.gap, 8);
            near(who.padTop, 5);
            await save(
              page,
              `bot-share-conversations-${device}-${theme}-${engine}`,
            );

            // Shared with, its owner and Check someone's access (Bot Admin), in the panel's width:
            // every control keeps today's place on the page, in one row pattern. Each starts at the
            // edge the choices' glyphs start at, the owner's role and Change owner go under the
            // owner's name so the name keeps the row's width, and nothing runs past the panel.
            const sharingPage = page.locator(
              '.bot-settings[data-page="sharing"]',
            );
            const checkHeading = sharingPage.getByRole("heading", {
              name: "Check someone's access",
            });
            await checkHeading.scrollIntoViewIfNeeded();
            await sharingPage
              .getByRole("button", { name: "Change owner" })
              .waitFor();
            await style(page);
            for (const control of [
              sharingPage.getByRole("heading", { name: "Shared with" }),
              sharingPage.getByRole("combobox", {
                name: "Add people or teams",
              }),
              sharingPage.getByRole("combobox", { name: "Share as" }),
              checkHeading,
              sharingPage.getByRole("combobox", { name: "Name or email" }),
            ])
              await expectSettled(() => control.count()).toBe(1);
            const shared = await sharingPage.evaluate((root) => {
              const at = (element: Element | null | undefined) =>
                element ? element.getBoundingClientRect() : null;
              const field = (name: string) =>
                at(
                  root
                    .querySelector(`[role="combobox"][aria-label="${name}"]`)
                    ?.closest('[data-slot="input-group"]'),
                );
              const heading = (name: string) =>
                at(
                  [...root.querySelectorAll("h2")].find(
                    (one) => one.textContent === name,
                  ),
                );
              const owner = root.querySelector('[data-row="owner"]');
              const title = owner?.querySelector('[data-slot="item-title"]');
              const body = at(root.closest("#side-panel-body"));
              return {
                lefts: {
                  choice: at(root.querySelector("[data-choice] > svg"))?.x,
                  copy: at(root.querySelector(":scope > .bot-settings-copy"))
                    ?.x,
                  shareConversations: at(
                    root.querySelector(
                      '[data-conversation-sharing] [role="switch"] .bot-settings-text',
                    ),
                  )?.x,
                  sharedWith: heading("Shared with")?.x,
                  addPeople: field("Add people or teams")?.x,
                  owner: at(owner?.querySelector('[data-slot="item-media"]'))
                    ?.x,
                  checkAccess: heading("Check someone's access")?.x,
                  checkField: field("Name or email")?.x,
                },
                ownerWords: at(
                  owner?.querySelector('[data-slot="item-content"]'),
                ),
                ownerActions: at(
                  owner?.querySelector('[data-slot="item-actions"]'),
                ),
                ownerLines: title
                  ? Math.round(
                      title.getBoundingClientRect().height /
                        Number.parseFloat(getComputedStyle(title).lineHeight),
                    )
                  : 0,
                body: body ? { left: body.left, right: body.right } : null,
                overflowing: body
                  ? [...root.querySelectorAll("*")]
                      .map((one) => ({
                        one,
                        box: one.getBoundingClientRect(),
                      }))
                      // What is drawn: not a picker's hidden form input or a screen reader's
                      // line, which are clipped to nothing wherever their box sits.
                      .filter(
                        ({ one, box }) =>
                          box.width > 0 &&
                          getComputedStyle(one).clipPath === "none" &&
                          getComputedStyle(one).clip === "auto" &&
                          (box.left < body.left - 1 ||
                            box.right > body.right + 1),
                      )
                      .map(({ one }) => one.outerHTML.slice(0, 120))
                  : ["no panel body"],
              };
            });
            const edge = shared.lefts.choice ?? Number.NaN;
            for (const [name, left] of Object.entries(shared.lefts))
              expect({
                name,
                off: Math.abs((left ?? Number.NaN) - edge) < 1,
              }).toEqual({
                name,
                off: true,
              });
            // The owner's name on at most two lines, its role and Change owner under it, from where
            // its words start.
            expect(shared.ownerLines).toBeGreaterThan(0);
            expect(shared.ownerLines).toBeLessThanOrEqual(2);
            if (!shared.ownerWords || !shared.ownerActions)
              throw new Error("the owner's row has no words or no actions");
            near(shared.ownerActions.x, shared.ownerWords.x);
            expect(shared.ownerActions.top).toBeGreaterThanOrEqual(
              shared.ownerWords.bottom - 1,
            );
            expect(shared.overflowing).toEqual([]);
            await save(page, `bot-shared-with-${device}-${theme}-${engine}`);

            // People and teams: who it is published to, the menu at the form's width.
            await page
              .getByRole("button", { name: /^People and teams/ })
              .click();
            await page
              .getByRole("combobox", { name: "Published to" })
              .waitFor();
            await style(page);
            const to = await measure(
              page,
              '.bot-settings[data-page="grants"] .bot-settings-select',
            );
            const form = await measure(
              page,
              '.bot-settings[data-page="grants"] .bot-settings-form',
            );
            near(to.x, form.x);
            near(to.w, form.w);
            // The organization's teams load, offered to tick; nothing on the page failed.
            await page.getByRole("checkbox", { name: /Sales/ }).waitFor();
            await expectSettled(() =>
              page
                .locator('.bot-settings[data-page="grants"] [role="alert"]')
                .count(),
            ).toBe(0);
            await save(page, `bot-grants-${device}-${theme}-${engine}`);
            await page.getByRole("button", { name: "Cancel" }).click();
            await page.locator('[data-choice][aria-pressed="true"]').waitFor();

            // Activity: the Bot's conversations, padded 12/10 with a 22px clock.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Activity/ }).click();
            await page
              .locator("[data-conversations] .bot-settings-row")
              .first()
              .waitFor();
            await style(page);
            const talk = await measure(
              page,
              "[data-conversations] .bot-settings-row",
            );
            near(talk.padTop, 12);
            near(talk.padLeft, 10);
            near(talk.h, want.conversation.h);
            near(
              (await measure(page, "[data-conversations] .bot-settings-glyph"))
                .w,
              22,
            );
            // Each row, found by what carries it on the row that opens it: where it stands
            // (`data-conversation-state`, the server's `state`), the decision it shows in its place
            // (`data-conversation-decision`), its archived mark (`data-archived`) and its unread dot
            // (`data-unread`, named Unread to a screen reader).
            const rows = await page
              .locator("[data-conversations] .bot-settings-row")
              .evaluateAll((found) =>
                found.map((row) => [
                  row.getAttribute("href"),
                  row
                    .querySelector("[data-conversation-state]")
                    ?.getAttribute("data-conversation-state") ?? null,
                  row
                    .querySelector("[data-conversation-decision]")
                    ?.getAttribute("data-conversation-decision") ?? null,
                  row.querySelector("[data-archived]") !== null,
                  row.querySelector('[data-unread][role="img"][aria-label]') !==
                    null,
                ]),
              );
            expect(rows).toEqual(CONVERSATION_ROWS);
            // Every row's line is the row's own line under its title (the activity scene's `.wRow
            // em`: 12px, 13px on a phone), 2px under it, one line inside the row, nothing spilling
            // out; the unread dot sits inside the row, the design's 7px.
            const lines = await page
              .locator("[data-conversations] .bot-settings-row")
              .evaluateAll((found) =>
                found.map((row) => {
                  const line = row.querySelector(".bot-settings-text em");
                  const words = line?.querySelector(
                    "[data-conversation-state]",
                  );
                  const title = row.querySelector(".bot-settings-text b");
                  const dot = row.querySelector("[data-unread]");
                  if (!line || !words || !title) return null;
                  const box = line.getBoundingClientRect();
                  const rowBox = row.getBoundingClientRect();
                  const css = getComputedStyle(line);
                  return {
                    size: Number.parseFloat(getComputedStyle(words).fontSize),
                    gap: box.top - title.getBoundingClientRect().bottom,
                    inside:
                      box.left >= rowBox.left && box.right <= rowBox.right,
                    oneLine:
                      box.height < Number.parseFloat(css.lineHeight) * 1.5,
                    spills: line.scrollWidth > line.clientWidth,
                    dot: dot
                      ? {
                          w: dot.getBoundingClientRect().width,
                          inside:
                            dot.getBoundingClientRect().right <= rowBox.right,
                        }
                      : null,
                  };
                }),
              );
            for (const line of lines) {
              expect(line).not.toBeNull();
              near(line?.size ?? 0, device === "desktop" ? 12 : 13);
              near(line?.gap ?? -1, 2);
              expect(line?.inside).toBe(true);
              expect(line?.oneLine).toBe(true);
              expect(line?.spills).toBe(false);
              if (line?.dot) {
                near(line.dot.w, 7);
                expect(line.dot.inside).toBe(true);
              }
            }
            await save(page, `bot-activity-${device}-${theme}-${engine}`);

            // Changes, from the audit log: each a row of two lines, padded and cornered as every
            // row, under its subhead. Each entry is found by what carries it (`data-entry`, the
            // entry's event), and its row inside it however the entry nests it.
            const entries = page.locator("[data-changes] [data-entry]");
            await entries.first().scrollIntoViewIfNeeded();
            await style(page);
            await expectSettled(() => entries.count()).toBe(2);
            const changeRow = await measure(
              page,
              "[data-changes] [data-entry] .bot-settings-row",
            );
            near(changeRow.h, want.twoLine.h);
            near(changeRow.padTop, want.row.padTop);
            near(changeRow.padLeft, want.row.padLeft);
            near(changeRow.gap, want.row.gap);
            near(changeRow.radius, want.row.radius);
            // Lined up with Conversations above it, subhead and rows alike.
            near(changeRow.x, talk.x);
            near(changeRow.w, talk.w);
            near(
              (await measure(page, "[data-changes] .bot-settings-subhead")).x,
              (
                await measure(
                  page,
                  "[data-conversations] .bot-settings-subhead",
                )
              ).x,
            );
            await save(page, `bot-changes-${device}-${theme}-${engine}`);

            // Its usage, today's sections under it: read, not "couldn't load".
            const usage = page.getByText("Monday signups digest");
            await usage.scrollIntoViewIfNeeded();
            await style(page);
            await expectSettled(() =>
              page
                .locator('.bot-settings[data-page="activity"] [role="alert"]')
                .count(),
            ).toBe(0);
            await save(page, `bot-activity-usage-${device}-${theme}-${engine}`);

            // Its tasks: each task's words keep a readable width (240px). In the panel a row's
            // actions go under its words, from where the words start, once there is no room for
            // both side by side: the waiting task's Open, Stop and Mark done always do here. FOUND
            // ON STAGING: they stood beside the words and squeezed them to 140px.
            const waiting = page.locator('[data-task-state]:has-text("doors")');
            await waiting.scrollIntoViewIfNeeded();
            await style(page);
            const taskRows = () =>
              page
                .locator(
                  '.bot-settings[data-page="activity"] [data-task-state]',
                )
                .evaluateAll((found) =>
                  found.map((row) => {
                    const part = (slot: string) =>
                      row
                        .querySelector(`:scope > [data-slot="${slot}"]`)
                        ?.getBoundingClientRect() ?? null;
                    const words = part("item-content");
                    const actions = part("item-actions");
                    const box = row.getBoundingClientRect();
                    if (!words || !actions) return null;
                    return {
                      title:
                        row.querySelector('[data-slot="item-title"]')
                          ?.textContent ?? "",
                      controls: row.querySelectorAll(
                        ':scope > [data-slot="item-actions"] > *',
                      ).length,
                      words: words.width,
                      under:
                        actions.top >= words.bottom - 1 &&
                        Math.abs(actions.left - words.left) < 1,
                      beside:
                        actions.left >= words.right - 1 &&
                        actions.top < words.bottom,
                      inside:
                        words.right <= box.right + 1 &&
                        actions.right <= box.right + 1,
                    };
                  }),
                );
            await expectSettled(async () => (await taskRows()).length).toBe(3);
            const narrow = await taskRows();
            for (const row of narrow) {
              expect(row).not.toBeNull();
              expect(row?.words ?? 0).toBeGreaterThanOrEqual(240);
              expect(row?.inside).toBe(true);
              expect(row?.under || row?.beside).toBe(true);
            }
            expect(
              narrow.find((row) => row?.title === "Check tonight's doors time"),
            ).toMatchObject({ controls: 3, under: true });
            await save(page, `bot-activity-tasks-${device}-${theme}-${engine}`);
            // A wide panel (its grip, as a person widens it) has room: the same actions go beside
            // the words, which still keep their width.
            if (device === "desktop") {
              await page
                .getByRole("button", { name: "Toggle wider panel" })
                .click();
              await expectSettled(async () =>
                (await taskRows()).every((row) => row?.beside),
              ).toBe(true);
              for (const row of await taskRows())
                expect(row?.words ?? 0).toBeGreaterThanOrEqual(240);
              await save(
                page,
                `bot-activity-tasks-wide-${device}-${theme}-${engine}`,
              );
              await page
                .getByRole("button", { name: "Toggle wider panel" })
                .click();
            }

            // Memory: the Bot's facts, one line each, then Add fact.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Memory/ }).click();
            await page
              .getByText("Weekly reports compare equal periods.")
              .waitFor();
            await style(page);
            const fact = await measure(
              page,
              '.bot-settings[data-page="memory"] .bot-settings-row:has-text("Weekly reports compare equal periods.")',
            );
            near(fact.h, want.row.h);
            near(fact.padLeft, want.row.padLeft);
            await save(page, `bot-memory-${device}-${theme}-${engine}`);

            // Add fact, in the panel.
            await page.getByRole("button", { name: /^Add fact/ }).click();
            await page
              .locator('.bot-settings[data-page="fact"] textarea')
              .waitFor();
            await style(page);
            await save(page, `bot-fact-${device}-${theme}-${engine}`);

            // Artifacts (botLibrary): what was made with this Bot, then All artifacts.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Artifacts/ }).click();
            await page.getByText("Weekly funnel brief").waitFor();
            await style(page);
            // The artifacts panel's own list (artifacts-panel-layout.test.tsx holds it to the design):
            // a list entry is 63px on a computer (the artifacts scene's `.wRow`), the phone's two lines.
            const made = await measure(
              page,
              '.bot-settings[data-page="library"] .artifact-entry > .artifact-row',
            );
            near(made.h, device === "desktop" ? 63 : want.twoLine.h);
            near(made.padTop, want.row.padTop);
            await save(page, `bot-library-${device}-${theme}-${engine}`);

            // Explore Bots, in the panel: the design's `bots` list on a desktop (rows padded 11/10,
            // gap 12, 13.5px, a 24px orb, a 12px line under the name); the phone's Bots list on a phone.
            await page.getByRole("button", { name: "Back" }).click();
            await page.getByRole("button", { name: /^Explore Bots/ }).click();
            await page
              .locator('.bot-settings[data-page="bots"]')
              .getByText("Engineering")
              .waitFor();
            await style(page);
            if (device === "desktop") {
              const bot = await measure(
                page,
                "[data-explore-bots] section > button",
              );
              near(bot.padTop, 11);
              near(bot.padLeft, 10);
              near(bot.gap, 12);
              near(bot.size, 13.5);
              near(bot.radius, want.row.radius);
              near(bot.h, 62.25);
              const orb = await measure(
                page,
                "[data-explore-bots] section > button > span:first-child",
              );
              near(orb.w, 24);
              const line = await measure(page, "[data-explore-bots] em");
              near(line.size, 12);
              expect(line.weight).toBe(420);
            } else {
              await page.locator(".phone-bots").waitFor();
            }
            await save(page, `bot-explore-${device}-${theme}-${engine}`);

            // Computer settings, from a conversation, as the design draws it: the title beside Back,
            // Open computer with how it stands, the sites signed in to, and Files and links.
            await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
            await page.locator("#open-bot-settings-in-chat").waitFor();
            await style(page);
            await page.locator("#open-bot-settings-in-chat").click();
            await page.getByRole("button", { name: /^Explore Bots/ }).waitFor();
            await style(page);
            await page.getByRole("button", { name: /^Computer/ }).click();
            await page
              .getByRole("button", { name: /^folio\.example/ })
              .waitFor();
            await page
              .getByRole("button", { name: /^Open computer/ })
              .waitFor();
            await page
              .getByRole("button", { name: /^Pause computer/ })
              .waitFor();
            await page
              .getByRole("button", { name: /^ledger\.example/ })
              .waitFor();
            await style(page);
            const computerWant = geometry.computer[device];
            const computerTitle = await measure(page, "#side-panel-title");
            near(computerTitle.size, computerWant.title.size);
            expect(computerTitle.weight).toBe(computerWant.title.weight);
            const openRow = await measure(
              page,
              '.bot-settings[data-page="computer"] .bot-settings-row:has-text("Open computer")',
            );
            near(openRow.h, computerWant.row.h);
            near(openRow.padTop, want.row.padTop);
            near(openRow.padLeft, want.row.padLeft);
            near(openRow.gap, want.row.gap);
            near(openRow.size, want.row.size);
            near(openRow.radius, want.row.radius);
            expect(
              (
                await measure(
                  page,
                  '.bot-settings[data-page="computer"] > .bot-settings-group',
                )
              ).ruleTop,
            ).toBe(1);
            await save(page, `computer-settings-${device}-${theme}-${engine}`);

            // Sign out asks in place of the row, padded on the inset fill, then the site is gone.
            await page.getByRole("button", { name: /^folio\.example/ }).click();
            const question = page.getByRole("group", {
              name: "Sign out of folio.example?",
            });
            await question.waitFor();
            await style(page);
            const inset = await measure(page, ".computer-settings-confirm");
            near(inset.padTop, 14);
            near(inset.padLeft, 14);
            await save(page, `computer-signout-${device}-${theme}-${engine}`);
            await question.getByRole("button", { name: "Sign out" }).click();
            await page.getByText("No sites signed in.").waitFor();
            await style(page);
            await save(
              page,
              `computer-signed-out-${device}-${theme}-${engine}`,
            );

            // What today's Computer page has beyond the design's frame, in the design's patterns: the
            // notice on the inset card, a section's label, its hint lines, and its rows.
            await page
              .getByRole("switch", { name: "Work on your Windows computer" })
              .waitFor();
            await page.getByRole("button", { name: /^Reports/ }).waitFor();
            await page.getByRole("link", { name: /^Growth Analyst/ }).waitFor();
            await style(page);
            const notice = await measure(page, ".computer-settings-notice");
            near(notice.padTop, 14);
            near(notice.padLeft, 14);
            expect(notice.ruleTop).toBe(0);
            const subhead = await measure(
              page,
              '.bot-settings[data-page="computer"] > .bot-settings-subhead',
            );
            near(subhead.size, 12);
            const hint = await measure(page, ".bot-settings-hint");
            // `.pcSettings>p`: 13px on a phone too.
            near(hint.size, 13);
            near(hint.padLeft, 10);
            for (const row of [
              await measure(page, '.bot-settings-row[role="switch"]'),
              await measure(page, '.bot-settings-row[href^="/admin/"]'),
            ]) {
              near(row.padTop, want.row.padTop);
              near(row.padLeft, want.row.padLeft);
              near(row.size, want.row.size);
              near(row.radius, want.row.radius);
            }
            await page
              .locator("#side-panel-body")
              .evaluate((body) => body.scrollTo(0, body.scrollHeight));
            await still(page);
            await save(page, `computer-more-${device}-${theme}-${engine}`);

            // Files and links opens the conversation's list in the panel, with Back.
            await page
              .getByRole("button", { name: /^Files and links/ })
              .click();
            // Empty, read by role, not by its words: once the list has loaded, its rows after the
            // list (All artifacts) are drawn, and the panel lists nothing.
            const files = page.locator("#side-panel-body");
            await files.getByRole("link", { name: "All artifacts" }).waitFor();
            await expectSettled(() => files.getByRole("listitem").count()).toBe(
              0,
            );
            await style(page);
            await save(page, `computer-files-${device}-${theme}-${engine}`);
            await page.getByRole("button", { name: "Back" }).click();
            await page
              .getByRole("button", { name: /^Open computer/ })
              .waitFor();
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});

/*
 * FOUND ON STAGING (1.5): a Bot's Activity read the old list, which leaves every subthread out, so a
 * subthread whose approval the person answered never showed there with Approved or Declined. Activity
 * lists the sidebar's set (listConversations `subthreads` with `mainChats`, where getDeployment says
 * `subthreadSearch`), each row by the sidebar's title, from a server that lists subthreads only when
 * asked for them.
 */
describe.skipIf(!asked)("a Bot's Activity lists what the sidebar lists", () => {
  for (const [device, viewport] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
  ] as const)
    test(`${device}, in chromium`, async () => {
      const page = await open("chromium", "light", viewport);
      try {
        // Opened as the test above opens it, styled before a press, as a person sees it.
        await page.locator("#open-bot-settings").waitFor();
        await style(page);
        await page.locator("#open-bot-settings").click();
        await page.getByRole("button", { name: /^Explore Bots/ }).waitFor();
        await style(page);
        await page.getByRole("button", { name: /^Activity/ }).click();
        const rows = page.locator("[data-conversations] .bot-settings-row");
        await expectSettled(() =>
          rows.evaluateAll((found) =>
            found.map((row) => row.getAttribute("href")),
          ),
        ).toEqual(CONVERSATION_ROWS.map(([href]) => href));
        // Where each stands, with the decision a subthread's approval got.
        const read = await rows.evaluateAll((found) =>
          found.map((row) => [
            row.getAttribute("href"),
            row
              .querySelector("[data-conversation-state]")
              ?.getAttribute("data-conversation-state") ?? null,
            row
              .querySelector("[data-conversation-decision]")
              ?.getAttribute("data-conversation-decision") ?? null,
            row.querySelector("[data-archived]") !== null,
            row.querySelector('[data-unread][role="img"][aria-label]') !== null,
          ]),
        );
        expect(read).toEqual(CONVERSATION_ROWS);
        await expectSettled(() =>
          rows.evaluateAll((found) =>
            found.map(
              (row) =>
                row.querySelector(".bot-settings-text b")?.textContent ?? null,
            ),
          ),
        ).toEqual(CONVERSATION_TITLES);
        await style(page);
        await save(page, `bot-activity-sidebar-set-${device}-chromium`);
      } finally {
        await page.close();
      }
    }, 60_000);
});
