import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { COLUMNS } from "./cards-fit-the-chat.data";
import { still } from "./page-still";
import { engines, shoot, style } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * AN APPROVAL CARD'S ANSWERS ARE ALWAYS IN VIEW, HOWEVER LONG WHAT IT ASKS.
 *
 * FOUND BY THE CONNECTOR PERMISSIONS JOURNEY (31 Dec 2026). A card waiting on an approval folded what
 * it asks and its answers together, to fit the chat (`ChatFold`). A change to 26 of a connector's
 * actions has a long body, and at a phone's width it took the fold's whole height: only "Allow once"
 * was in view, and Deny sat under Show all. Opening Review 26 changes then showed three rows over a
 * second Show all.
 *
 * Done as the leaders do it (cited in the pull request): a card's actions sit at its foot, always in
 * view (OpenAI's Apps SDK: at most two actions, "placed at bottom of card"), and what is long is
 * disclosed in place (Microsoft's "Show more/Show less"). So only the body folds; the answers never
 * fold with it. And a press that discloses more in place (Review 26 changes) shows all of it.
 *
 * Here, in each column a conversation is read in (`COLUMNS`), in Chromium and WebKit: every answer of
 * both cards is outside any fold and on top where it is drawn; Review 26 changes, pressed once, shows
 * every row with nothing folded and no Show all under it, and the answers are still all there.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/approval-choices-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const ORIGIN = "http://openbot.test";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("approval-choices.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  column: (typeof COLUMNS)[number],
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: column.width, height: column.visible + 200 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) =>
    new URL(route.request().url()).pathname === "/screens.js"
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        }),
  );
  await page.goto(`${ORIGIN}/?width=${column.width}&height=${column.visible}`);
  await page.getByRole("region", { name: "An app's action" }).waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Whether the person can see and press `locator`: scrolled to, and what the browser hits at its centre. */
async function reachable(locator: Locator): Promise<boolean> {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return hit !== null && (element === hit || element.contains(hit));
  });
}

/** Each answer of the card in `region`, by its name, and whether it is out of every fold and reachable. */
async function answers(region: Locator) {
  const out: { answer: string; folded: boolean; reachable: boolean }[] = [];
  for (const radio of await region.getByRole("radio").all()) {
    const row = radio.locator("xpath=ancestor::label[1]");
    out.push({
      answer: (await radio.getAttribute("aria-label")) ?? "",
      folded: await radio.evaluate(
        (element) => element.closest("[data-folded]") !== null,
      ),
      reachable: await reachable(row),
    });
  }
  return out;
}

const shown = (names: string[]) =>
  names.map((answer) => ({ answer, folded: false, reachable: true }));

describe.skipIf(!asked)("an approval card's answers", () => {
  for (const engine of engines)
    for (const column of COLUMNS)
      test(`always in view, and Review shows every row with one press, in ${engine}, ${column.name}`, async () => {
        const page = await open(engine, column);
        try {
          const change = page.getByRole("region", {
            name: "A change to many actions",
          });
          const app = page.getByRole("region", { name: "An app's action" });
          await shoot(page, `approval-choices-${engine}-${column.name}`);
          expect(await answers(change)).toEqual(shown(["Allow once", "Deny"]));
          const appAnswers = await answers(app);
          expect(appAnswers.length).toBe(4);
          expect(
            appAnswers.filter((one) => one.folded || !one.reachable),
          ).toEqual([]);

          // One press shows every row: nothing folded, no second Show all.
          await change
            .getByRole("button", { name: "Review 26 changes" })
            .click();
          await expectSettled(() =>
            change.locator("[data-testid=before-after]").count(),
          ).toBe(26);
          await style(page);
          await still(page);
          await expectSettled(() =>
            change.locator("[data-folded]").count(),
          ).toBe(0);
          await expectSettled(() =>
            change.getByRole("button", { name: "Show all" }).count(),
          ).toBe(0);
          expect(
            await reachable(
              change.locator("[data-testid=before-after]").last(),
            ),
          ).toBe(true);
          expect(await answers(change)).toEqual(shown(["Allow once", "Deny"]));
          await shoot(page, `approval-choices-${engine}-${column.name}-open`);
        } finally {
          await page.close();
        }
      }, 60_000);
});
