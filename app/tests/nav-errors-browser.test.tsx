import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { PLAN_ID } from "./artifacts-api";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  appOnSlowServer,
  framesDrawn,
  framesLog,
  go,
  ORIGIN,
  oldDesignSeen,
  refused,
} from "./nav-errors-page";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * Going about the new design on a slow server raises no error: no uncaught error or rejection in the
 * page, nothing logged as an error, and no request the server refuses.
 *
 * FOUND BY THE END-TO-END RUN ON STAGING, 1 JAN 2027, in ordinary use of the new design:
 * - "Transition was aborted because of timeout in DOM update", thrown into the page as a new Bot
 *   opened. Its view transition's update waited for the Bot's first view with animation frames,
 *   which don't run while the update does, so the browser timed the transition out, and nothing
 *   handled its rejected `ready`. Every transition now starts through `changeView`
 *   (lib/view-transition.ts; view-transition-guard.test.ts holds every file to it).
 * - "Failed to load resource: 409" at a new chat's first message: whether a Bot was working was asked
 *   by making a join token, which a conversation nobody had run in yet refused. It is asked with a
 *   read now, which answers that as no run (getConversationRunStatus).
 *
 * The stand-in server (nav-errors.fixture.tsx) answers everything late, as a loaded server does,
 * so each page's data arrives after its transition has begun.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/nav-errors-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit.
 */
const asked = ownBrowsersAsked();
/** Later than a view transition's update may wait for its new view, as a loaded server is. */
const SLOW_MS = 700;

const app = appOnSlowServer();
const open = app.open;

// Bundling the whole app takes longer than a hook's default 5 s on a loaded machine.
beforeAll(async () => {
  if (!asked) return;
  await app.build();
}, 120_000);

afterAll(async () => {
  await app.close();
}, BROWSER_TEARDOWN_MS);

/** The new design's main pages, and what each shows once its data has come. */
const PAGES = [
  { to: "/inbox", ready: ".shell-main h1, .shell-main h2" },
  { to: "/channel/main-ledger", ready: "[data-slot=main-chat-heading]" },
  { to: "/channel/sub-ledger", ready: "[data-slot=subthread-heading]" },
  // The new design opens Bots as Explore Bots, in the side panel.
  { to: "/bots", ready: "text=Included with OpenBot" },
  { to: "/skills", ready: "[data-slot=page-title]" },
  { to: "/routines", ready: ".shell-main h1" },
  { to: "/settings", ready: "[data-slot=page-title]" },
  { to: "/", ready: ".shell-main [data-slot=composer], .shell-main h1" },
];

/** Settings pages left mid-load on staging, where WebKit raised a cancelled read as an error. */
const LEFT_LOADING = [{ to: "/settings/teams" }, { to: "/settings" }];

describe.skipIf(!asked)("the new design on a slow server", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    test(`every main page opens with no error and nothing refused, in ${engine}`, async () => {
      const { page, errors } = await open(engine, `/?slow=${SLOW_MS}`);
      try {
        await page
          .locator(".shell-main [data-slot=composer], .shell-main h1")
          .first()
          .waitFor({ timeout: 30_000 });
        for (const one of PAGES) {
          await go(page, one.to);
          await page
            .locator(one.ready)
            .first()
            .waitFor({ timeout: 30_000 })
            .catch(async (error: unknown) => {
              // Which page never drew, and what it showed instead, for whoever reads the failure.
              const shown = await page.locator("body").innerText();
              throw new Error(`${one.to} never drew: ${shown.slice(0, 600)}`, {
                cause: error,
              });
            });
        }
        // at once: every page has drawn; what the app raised and asked is the whole record.
        expect(await refused(page)).toEqual({
          refused: [],
          joinTokens: [],
          twice: [],
        });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 180_000);

    test(`leaving every page while it loads raises no error, in ${engine}`, async () => {
      const { page, errors } = await open(engine, `/?slow=${SLOW_MS}`);
      try {
        await page
          .locator(".shell-main [data-slot=composer], .shell-main h1")
          .first()
          .waitFor({ timeout: 30_000 });
        // Each page left as soon as it is opened, its reads still on their way (each answer comes
        // SLOW_MS late), as a person clicking through does: what it asked is given up, never an error.
        for (const one of [...LEFT_LOADING, ...PAGES]) await go(page, one.to);
        const last = PAGES[PAGES.length - 1];
        await page.locator(last.ready).first().waitFor({ timeout: 30_000 });
        // Every read asked, the given-up ones included, has been answered or dropped.
        await expectSettled(() =>
          page.evaluate(
            () => (window as unknown as { inFlight: number }).inFlight,
          ),
        ).toBe(0);
        // at once: everything the pages asked has settled; what they raised is the whole record.
        expect(await refused(page)).toEqual({
          refused: [],
          joinTokens: [],
          twice: [],
        });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 180_000);

    /*
     * FOUND BY THE END-TO-END RUN ON BUILD 269, in WebKit: "useSidePanel is used inside the new
     * design's frame only." on the way from a Bot's chat to its artifact. A part drawn in both designs
     * asked for the frame's side panel where the page was drawn without the frame. The frame's
     * handles (`useSidePanel`, `useShell`) now answer outside it, opening nothing.
     */
    for (const design of ["new", "old"] as const) {
      test(`Artifacts and an artifact open with no error in the ${design} design, in ${engine}`, async () => {
        const { page, errors } = await open(
          engine,
          `/channel/main-ledger?slow=${SLOW_MS}&design=${design}`,
        );
        try {
          await page
            .locator("[data-slot=composer]")
            .first()
            .waitFor({ timeout: 30_000 });
          await go(page, "/artifacts");
          await page
            .locator("[data-artifact-id]")
            .first()
            .waitFor({ timeout: 30_000 });
          await go(page, "/artifacts", { artifact: PLAN_ID });
          await page
            .locator(
              "[data-slot=artifact-full-page] h1, [data-slot=artifact-full-page] h2",
            )
            .first()
            .waitFor({ timeout: 30_000 });
          // at once: both pages have drawn; what they raised and asked is the whole record.
          expect(await refused(page)).toEqual({
            refused: [],
            joinTokens: [],
            twice: [],
          });
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 180_000);
    }

    /*
     * A RETURNING PERSON IS DRAWN IN THEIR DESIGN FROM THE FIRST FRAME. Each load asked the server
     * which design to draw and drew neither until it said: on a slow server a returning person in the
     * new design saw today's frame's placeholder, then nothing, then the new design. The answer is now
     * kept in this browser for the person in the organization (lib/deployment/remembered-design.ts)
     * and drawn at once, and the server's, read behind it, wins. Each page below is first opened as
     * the app itself keeps the answer: loaded once, in the same browser.
     */
    test(`a returning person's page is drawn in their design at once, and the server's answer wins, in ${engine}`, async () => {
      const { page } = await open(engine, `${CHAT}?slow=${SLOW_MS}`);
      try {
        await drawn(page);
        // The same answer again: the new design from the first frame, drawn once.
        await reopen(page, `${CHAT}?slow=${SLOW_MS}`);
        await drawn(page);
        expect(await framesDrawn(page)).toEqual({ today: 0, newDesign: 1 });
        // The server says otherwise now: one redraw, to today's design, and never back.
        // Hold the organization's deployment read itself. Other reads can now
        // finish on the same shared response before the first page has drawn.
        await reopen(page, `${CHAT}?hold=design&design=old`);
        await whileHeld(
          page,
          ".redesign-shell [data-slot=composer]",
          `${engine}-before-design-change`,
        );
        expect(await framesDrawn(page)).toEqual({ today: 0, newDesign: 1 });
        await letGo(page);
        await drawn(page, ".app-frame");
        expect(await frameOrder(page)).toEqual(["new", "today"]);
        // That answer is kept in its place: the next load never draws the new design.
        await reopen(page, `${CHAT}?slow=${SLOW_MS}&design=old`);
        await drawn(page, ".app-frame");
        expect((await framesDrawn(page)).newDesign).toBe(0);
        // And on to the new design again: today's frame until the server says, then the new one, once.
        await reopen(page, `${CHAT}?slow=${SLOW_MS}`);
        await drawn(page);
        const order = await frameOrder(page);
        expect(order.filter((one) => one === "new")).toEqual(["new"]);
        expect(order.at(-1)).toBe("new");
      } finally {
        await page.close();
      }
    }, 180_000);

    test(`another person, or another organization, never draws from the first one's answer, in ${engine}`, async () => {
      for (const elsewhere of ["person=lee", "org=org_beta"]) {
        const { page } = await open(engine, `${CHAT}?slow=${SLOW_MS}`);
        try {
          await drawn(page);
          // Same browser, the new design kept for Dana in Acme; the server offers the other one none.
          await reopen(page, `${CHAT}?slow=${SLOW_MS}&design=old&${elsewhere}`);
          await drawn(page, ".app-frame");
          expect({
            elsewhere,
            newDesign: (await framesDrawn(page)).newDesign,
          }).toEqual({ elsewhere, newDesign: 0 });
        } finally {
          await page.close();
        }
      }
    }, 180_000);

    test(`signing out forgets every design answer kept, in ${engine}`, async () => {
      const { page } = await open(engine, `${CHAT}?slow=${SLOW_MS}`);
      try {
        await drawn(page);
        expect(await keptDesignEntries(page)).not.toEqual([]);
        await page.locator("#railAccount").click();
        await page.locator("[data-row=sign-out]").click();
        await page.waitForURL((url) => url.pathname === "/sign", {
          timeout: 30_000,
        });
        expect(await keptDesignEntries(page)).toEqual([]);
        // Signed in again here, where the server now offers today's design: nothing kept draws the new one.
        // (Today's design is what this person is offered here, so its frame is no failure.)
        await reopen(page, `${CHAT}?slow=${SLOW_MS}&design=old`);
        await drawn(page, ".app-frame");
        expect((await framesDrawn(page)).newDesign).toBe(0);
      } finally {
        await page.close();
      }
    }, 180_000);

    /*
     * FOUND BY THE END-TO-END RUN ON STAGING BUILD 305, 1 JAN 2027, in Chromium and WebKit: with
     * every answer held 5 s, a returning person in the new design saw today's frame (its
     * Conversations panel, strip tiles and avatar rows) for the whole wait. The frame's placeholder
     * drew today's frame whenever the server hadn't yet said "new design". The no-errors tests before
     * this one opened every page in a fresh browser, as somebody who had never signed in there, for
     * whom the placeholder draws nothing: the returning person's placeholder was never drawn.
     *
     * Here every answer is held until the test lets it go, and every piece of today's design drawn
     * at any moment is recorded from before the app's script (`oldDesignSeen`).
     */
    test(`with every answer held, a first visit draws neither design's frame, in ${engine}`, async () => {
      const { page } = await open(engine, `${CHAT}?hold=1`);
      try {
        await whileHeld(page, "#root", `${engine}-first`);
        expect(await oldDesignSeen(page)).toEqual([]);
        // at once: the answers are held; nothing of the new design's frame is drawn either.
        expect(await page.locator(".redesign-shell").count()).toBe(0);
        await letGo(page);
        await drawn(page);
        expect(await oldDesignSeen(page)).toEqual([]);
        expect(await framesDrawn(page)).toEqual({ today: 0, newDesign: 1 });
      } finally {
        await page.close();
      }
    }, 180_000);

    test(`with every answer held, a returning person sees their own design at once, in ${engine}`, async () => {
      const { page } = await open(engine, CHAT);
      try {
        await drawn(page);
        await reopen(page, `${CHAT}?hold=1`);
        await whileHeld(page, "#root > *", `${engine}-returning`);
        // at once: the answers are held; whatever the page drew while it waits is already recorded.
        expect(await oldDesignSeen(page)).toEqual([]);
        await page
          .locator("[data-frame-placeholder]")
          .waitFor({ state: "attached", timeout: 30_000 });
        await letGo(page);
        await drawn(page);
        expect(await oldDesignSeen(page)).toEqual([]);
        expect(await framesDrawn(page)).toEqual({ today: 0, newDesign: 1 });
      } finally {
        await page.close();
      }
    }, 180_000);

    /*
     * FOUND BY THE END-TO-END RUN ON STAGING BUILD 311, 1 JAN 2027: the deployment read answered
     * 503, the app stayed blank through its retries, then drew the whole of today's design (its
     * rail with Chats, Bots, Routines, Plugins and Artifacts, and today's Admin settings) and stayed
     * there, because a read that failed counted as "no". Not knowing is never "no": the page says
     * OpenBot isn't answering and asks again by itself, and once it answers the new design is drawn.
     */
    test(`with the design unreadable, neither design is drawn, the page says so and asks again, in ${engine}`, async () => {
      for (const path of ["/admin", CHAT]) {
        const { page } = await open(engine, `${path}?deployment=503`);
        try {
          const saying = page.locator("[data-slot=back-in-a-moment]");
          // Whichever comes first once the read has failed: the page saying so, or a frame.
          await page
            .locator(
              "[data-slot=back-in-a-moment], .app-frame, [data-slot=strip], .redesign-shell:not([data-frame-placeholder])",
            )
            .first()
            .waitFor({ state: "attached", timeout: 60_000 });
          expect(await oldDesignSeen(page)).toEqual([]);
          await saying.waitFor({ state: "visible", timeout: 60_000 });
          // It asks again by itself, backing off, with nobody pressing anything.
          const refusedOnce = await deploymentRefused(page);
          await expectSettled(() => deploymentRefused(page)).toBeGreaterThan(
            refusedOnce,
          );
          expect(await oldDesignSeen(page)).toEqual([]);
          if (process.env.OPENBOT_TEST_SHOTS)
            await page.screenshot({
              path: `${process.env.OPENBOT_TEST_SHOTS}/down-waiting-${engine}${path.replaceAll("/", "-")}.png`,
            });
          await page.evaluate(() =>
            (
              window as unknown as { answerDeployment: () => void }
            ).answerDeployment(),
          );
          await page
            .locator(".redesign-shell")
            .first()
            .waitFor({ state: "attached", timeout: 60_000 });
          await expectSettled(() => saying.count()).toBe(0);
          expect(
            await page.evaluate(() =>
              document.documentElement.hasAttribute("data-redesign"),
            ),
          ).toBe(true);
          expect(await oldDesignSeen(page)).toEqual([]);
          const shots = process.env.OPENBOT_TEST_SHOTS;
          if (shots)
            await page.screenshot({
              path: `${shots}/down-${engine}${path.replaceAll("/", "-")}.png`,
            });
        } finally {
          await page.close();
        }
      }
    }, 300_000);
  }
});

/** How many times the stand-in refused the deployment read. */
function deploymentRefused(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { deploymentRefused: number }).deploymentRefused,
  );
}

/**
 * The page with every answer held: it has asked, drawn `shown`, and painted it, and the test has
 * its picture. What the person sees for as long as the server takes.
 */
async function whileHeld(page: Page, shown: string, name: string) {
  await expectSettled(() =>
    page.evaluate(() => (window as unknown as { held: number }).held),
  ).toBeGreaterThan(0);
  await page
    .locator(shown)
    .first()
    .waitFor({ state: "attached", timeout: 30_000 });
  // Two frames: whatever was drawn has been painted.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const shots = process.env.OPENBOT_TEST_SHOTS;
  if (shots) await page.screenshot({ path: `${shots}/held-${name}.png` });
}

/** Let every held answer go, as the server finally answers. */
async function letGo(page: Page) {
  await page.evaluate(() =>
    (window as unknown as { releaseHeld: () => void }).releaseHeld(),
  );
}

/** A page drawn in both designs, with a message box in each. */
const CHAT = "/channel/main-ledger";

/** Open `path` again in the same browser, its storage kept, as a reload or a link from elsewhere does. */
async function reopen(page: Page, path: string) {
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
}

/**
 * The page drawn in `frame`'s design with its message box, and every read it asked answered, the
 * server's answer on the design among them: nothing is left that could draw it again.
 */
async function drawn(page: Page, frame = ".redesign-shell") {
  await page
    .locator(`${frame} [data-slot=composer]`)
    .first()
    .waitFor({ timeout: 30_000 });
  await expectSettled(() =>
    page.evaluate(() => (window as unknown as { inFlight: number }).inFlight),
  ).toBe(0);
}

/** Which design each frame drawn since the page opened was in, in order. */
async function frameOrder(page: Page): Promise<("new" | "today")[]> {
  return (await framesLog(page)).map((one) =>
    one.includes("redesign-shell") ? "new" : "today",
  );
}

/** The names (never the values) of the design answers this browser keeps. */
function keptDesignEntries(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("openbot:design")),
  );
}
