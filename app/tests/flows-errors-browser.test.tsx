import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { AGUIMock, AGUIRunAgentInput } from "@copilotkit/aimock";
import type { Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  appOnSlowServer,
  framesDrawn,
  framesLog,
  refused,
  styled,
} from "./nav-errors-page";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";
import { startStandInAgent } from "./stand-in-agent";
import {
  ASKED,
  BUDGET_ID,
  BUDGET_TITLE,
  PREVIOUS_CALL,
} from "./stand-in-agent-words";

/**
 * Whole ways through the new design, on a slow server, raise no error: no uncaught error or
 * rejection in the page, nothing logged as an error, and no request the server refuses. The whole
 * app, on its real route tree and in the new design's frame (nav-errors.fixture.tsx), with a stock
 * AG-UI agent that knows nothing about OpenBot as the Bot (stand-in-agent.ts, aimock's AG-UI mock),
 * reached as the server reaches any Bot connected over AG-UI. Each step waits for what a person
 * sees; the record of errors is read once the way is walked.
 *
 * FROM A BOT'S DRAWING TO ITS ARTIFACT. Found by the end-to-end run on staging (builds 269 and 271),
 * in WebKit: "useSidePanel is used inside the new design's frame only." on this way, though on none
 * of its pages opened alone. The Bot draws an answer in the canvas, which opens by itself in the side
 * panel; the person presses the canvas's "Make this an artifact"; the Bot answers with
 * `artifact_create`, whose card is drawn; the person opens the artifact from the card, which puts
 * `?artifact=` on the conversation's address, and the conversation's screen draws it.
 *
 * A DRAFT WHILE RESIZING. A Bot loaded after the first Send added the work panels' wrapper around
 * the chat, replacing it and losing the send that should open the canvas. Resizing across the phone
 * width did the same to the cursor in an unsent message. Keep typing before the final full stop.
 *
 * NEW BOT OVER A STOCK AG-UI AGENT. Found on staging, build 261: a 409 as the new Bot's first view
 * opened (whether it was working was asked by making a join token), and "View transition update
 * callback timed out" (its birth waited for the first view inside the transition's update). New Bot,
 * Connect an agent, the agent's address, Use agent (the server's connection test reaches it), Create
 * Bot, and the new Bot's first view. The same as a built-in Bot gets: nothing here is OpenBot's own.
 *
 * DRAWN IN THE NEW DESIGN FROM THE FIRST FRAME, ONCE. The app first drew today's frame while the
 * server's answer on the design was on its way, then the new design's in its place: the page was
 * built twice. New Bot's name, typed into the first, was gone, a press landed on the first one's
 * layer as it left, and parts drawn in both designs asked for the new frame's side panel outside it,
 * which is where staging's "useSidePanel is used inside the new design's frame only." came from.
 * The frame now waits for the answer (`useRedesignAnswer`).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/flows-errors-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
/** Later than a view transition's update may wait for its new view, as a loaded server is. */
const SLOW_MS = 700;
/** Long enough for a slow server's several answers in a row. */
const STEP_MS = 30_000;

const app = appOnSlowServer();
let agent: AGUIMock | undefined;

beforeAll(async () => {
  if (!asked) return;
  [agent] = await Promise.all([startStandInAgent(), app.build()]);
}, 120_000);

afterAll(async () => {
  await app.close();
  await agent?.stop();
}, BROWSER_TEARDOWN_MS);

function agentAddress(): string {
  if (!agent) throw new Error("the stand-in agent isn't running");
  return agent.url;
}

/** The conversation's message box, as a person finds it. */
const messageBox = (page: Page) =>
  page.locator('[data-slot="composer-input"] [role="textbox"]').first();

/**
 * Walk a way from `path` and read the whole record once it is walked: nothing refused, nothing
 * raised, and the page drawn in the new design's frame from the first frame, once (`framesDrawn`).
 * Any failure on the way is told with what the page raised and drew, so a stuck step names its cause.
 */
async function walk(
  engine: Parameters<typeof app.open>[0],
  path: string,
  steps: (page: Page) => Promise<void>,
) {
  const { page, errors, resizeLoops } = await app.open(engine, path);
  try {
    await steps(page);
    // at once: the way is walked; what it raised, asked and drew is the whole record.
    expect(await refused(page)).toEqual({
      refused: [],
      joinTokens: [],
      twice: [],
    });
    expect(errors).toEqual([]);
    expect(await framesDrawn(page)).toEqual({ today: 0, newDesign: 1 });
  } catch (failure) {
    const drawn = await framesLog(page).catch(() => ["unknown"]);
    const loops = await resizeLoops().catch(() => ["unknown"]);
    throw new Error(
      `${String(failure)}\nFrames drawn: ${JSON.stringify(drawn, null, 1)}\nResized again in one frame: ${JSON.stringify(loops, null, 1)}\nRaised on the way: ${JSON.stringify(errors, null, 1)}`,
    );
  } finally {
    await page.close();
  }
}

describe.skipIf(!asked)(
  "whole ways through the new design on a slow server",
  () => {
    for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
      test(`a Bot's drawing, made an artifact and opened from its card, raises no error, in ${engine}`, async () => {
        const path = `/channel/main-ledger?slow=${SLOW_MS}&called=1&agent=${encodeURIComponent(agentAddress())}`;
        await walk(engine, path, async (page) => {
          const box = messageBox(page);
          await box.waitFor({ timeout: STEP_MS });
          await styled(page);
          await box.click();
          await box.fill(ASKED);
          const [sent] = await Promise.all([
            page.waitForRequest(
              (request) =>
                new URL(request.url()).pathname === "/stand-in-agent",
              { timeout: STEP_MS },
            ),
            box.press("Enter"),
          ]);

          // The Bot draws in the canvas, and the canvas opens by itself in the side panel.
          const canvas = page.locator('#side-panel[data-panel="canvas"]');
          const make = canvas.getByRole("button", {
            name: "Make this an artifact",
          });
          await make.waitFor({ timeout: STEP_MS });
          await expectSettled(() => make.isEnabled()).toBe(true);
          await styled(page);
          await expectSettled(() =>
            page.getByRole("main").getByRole("alert").count(),
          ).toBe(0);
          await expectSettled(() =>
            page.locator("[data-newer-messages=failed]").count(),
          ).toBe(0);

          // A quick first Send still carries the saved call to the stock agent.
          const input = sent.postDataJSON() as AGUIRunAgentInput;
          expect(
            input.context?.some(({ value }) => value.includes(PREVIOUS_CALL)),
          ).toBe(true);

          await make.click();

          // The Bot answers with artifact_create, and its card is drawn in the conversation.
          const card = page.locator('[data-slot="artifact-card"]', {
            hasText: BUDGET_TITLE,
          });
          const open = card.getByRole("button", {
            name: `Open ${BUDGET_TITLE}`,
          });
          await open.waitFor({ timeout: STEP_MS });
          await styled(page);
          await open.click();

          // Opened from its card: the conversation's address names it, and its screen draws it.
          await page.waitForURL(
            (url) =>
              url.pathname === "/channel/main-ledger" &&
              url.searchParams.get("artifact") === BUDGET_ID,
            { timeout: STEP_MS },
          );
          await page
            .locator('[data-slot="artifact-viewer"]')
            .getByRole("heading", { name: BUDGET_TITLE })
            .first()
            .waitFor({ timeout: STEP_MS });

          // The source is Ledger's main chat, with the same name and destination as in the sidebar.
          const source = page
            .locator('[data-slot="artifact-viewer"]')
            .getByRole("link", { name: /Chat with Ledger/ });
          await source.waitFor({ timeout: STEP_MS });
          await expectSettled(() => source.getAttribute("href")).toBe(
            "/channel/main-ledger",
          );
        });
      }, 180_000);

      test(`a main chat keeps the draft and the cursor as its work panels come and go, in ${engine}`, async () => {
        await walk(
          engine,
          `/channel/main-ledger?slow=${SLOW_MS}`,
          async (page) => {
            const box = messageBox(page);
            const toggle = page.locator("[data-slot=work-panels-toggle]");
            await toggle.waitFor({ timeout: STEP_MS });
            await styled(page);
            await box.click();
            await page.keyboard.type("Plan.");
            await page.keyboard.press("ArrowLeft");

            // Keep typing before the full stop, without focusing the box again.
            await page.setViewportSize({ width: 390, height: 844 });
            await toggle.waitFor({ state: "detached", timeout: STEP_MS });
            await page.keyboard.type(" a");
            await expectSettled(() => box.innerText()).toBe("Plan a.");
            await page.setViewportSize({ width: 1440, height: 900 });
            await toggle.waitFor({ timeout: STEP_MS });
            await page.keyboard.type(" trip");
            await expectSettled(() => box.innerText()).toBe("Plan a trip.");
          },
        );
      }, 180_000);

      test(`New Bot over a stock AG-UI agent reaches the Bot's first view with no error, in ${engine}`, async () => {
        await walk(engine, `/bots?new=true&slow=${SLOW_MS}`, async (page) => {
          const maker = page.locator("#botBuilder");
          const name = maker.getByRole("textbox", { name: "Name" });
          await name.waitFor({ timeout: STEP_MS });
          await styled(page);
          await name.fill("Field Agent");

          // Model, then Connect an agent: AG-UI, at the stand-in agent's address.
          await maker.locator('[data-make="model"]').click();
          await maker.locator('[data-make="connect"]').click();
          const address = maker.getByRole("textbox", { name: "Agent address" });
          await address.waitFor({ timeout: STEP_MS });
          await address.fill(agentAddress());
          // Use agent: the server's connection test reaches the agent, and About shows it chosen.
          await maker.locator('[data-make="useAgent"]').click();
          // A refused test stays on Connect and says why: that sentence is the failure, not a timeout.
          const refusal = maker.getByRole("alert");
          await name.or(refusal).first().waitFor({ timeout: STEP_MS });
          // at once: one of the two is drawn, and a refusal drawn now is the test's answer, said in its words.
          expect(await refusal.allTextContents()).toEqual([]);
          await expectSettled(() => name.inputValue()).toBe("Field Agent");
          await styled(page);

          // Create Bot: the new Bot's first view, in its main chat.
          await maker.getByRole("button", { name: "Create Bot" }).click();
          await page.waitForURL(
            (url) => url.pathname.startsWith("/channel/main-"),
            {
              timeout: STEP_MS,
            },
          );
          await page.locator(".first-greeting").waitFor({ timeout: STEP_MS });
        });
      }, 180_000);
    }
  },
);
