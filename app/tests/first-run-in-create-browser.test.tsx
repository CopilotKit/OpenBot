import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, BrowserType, Page } from "playwright-core";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  type ConversationServer,
  shoot as shootTo,
  startConversationServer,
} from "./conversation-browser-scene";
import { test } from "./renderer-crash";

/**
 * A NEW CONVERSATION'S FIRST RUN LEAVES WITH THE REQUEST THAT MAKES IT, AND IS THE RUN ITS SCREEN
 * WOULD HAVE SENT.
 *
 * Home made the conversation, opened its screen, and only then did the screen build the first run
 * and post it: a round trip and a page's work between Send and the Bot being asked anything. The
 * leaders start the answer with the request that makes the chat (ChatGPT and Grok send the first
 * message in it; the AI SDK's chat template saves the chat and streams the model in one POST). So
 * where the server says `firstRunInCreate`, Home builds the run as the screen builds it and sends it
 * with the conversation; the server starts it, and the screen's own first run is answered with the
 * server's answer, so it joins the run already going instead of starting another.
 *
 * In a real browser, the app's own provider, Home's start and the real conversation, against a
 * server that answers as the API, the runtime and the thread's gateway do (Intelligence mode).
 * First the way every server before this is met (the run is posted by the screen), then the new
 * way: no run is posted, the answer arrives, and the run that went with the conversation is the
 * one the screen posted, but for the ids that differ from one run to the next.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/first-run-in-create-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each answer is saved as first-run-<way>-<engine>.png.
 *
 * FAILED BEFORE THIS CHANGE: nothing went with the conversation, and the screen posted the run.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const ANSWERED = "Your next three meetings are at 10, 1 and 4.";
const QUESTION = "What meetings do I have today?";

const browsers = new Map<string, Browser>();
let server: ConversationServer;

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWERED,
    fixture: "first-run-in-create.fixture.tsx",
  });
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
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

/** A run as a Bot gets it, without what differs from one run to the next: its ids. */
function sameRun(run: Record<string, unknown>) {
  const {
    threadId: _thread,
    runId: _run,
    forwardedProps,
    messages,
    ...rest
  } = run;
  const { __copilotkitRequestId: _request, ...props } = (forwardedProps ??
    {}) as Record<string, unknown>;
  return {
    ...rest,
    forwardedProps: props,
    messages: (messages as Record<string, unknown>[]).map(
      ({ id: _id, ...message }) => message,
    ),
  };
}

/** The license's cards a run declares (`drawn-cards.ts`): both where OpenBot has its own, else none. */
function licenceCards(run: Record<string, unknown>) {
  const { openbotCards } = run.forwardedProps as {
    openbotCards: { tools: string[] };
  };
  return openbotCards.tools.filter((tool) =>
    ["get_license", "ask_for_more_time"].some((name) => tool.endsWith(name)),
  );
}

/** Onboarding's first task as its step hands it to Home: the fixture's `FIRST_TASK_RUN`. */
const FIRST_TASK_RUN = {
  runId: "4c50498e-fa83-4d97-8573-2979ec41318d",
  onboardingAttemptId: "8ed526aa-3c6e-4932-929f-82ebdd655072",
  onboardingVersion: "split_v1",
};

/** Home, a question sent, and the Bot's answer on the conversation it opened. */
async function startFromHome(page: Page, path = "/home") {
  await page.goto(`${server.origin}${path}`);
  await box(page).waitFor({ timeout: 15_000 });
  await box(page).click();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/channel\//, { timeout: 15_000 });
  await page.getByText(ANSWERED).waitFor({ timeout: 15_000 });
}

describe.skipIf(!asked)("a new conversation's first run", () => {
  for (const engine of engines)
    test(`goes with the conversation, starts once, and is the run its screen would have sent, in ${engine}`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const said: string[] = [];
      const open = async () => {
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        page.on("console", (message) => said.push(message.text()));
        return { context, page };
      };

      // A server from before this: the conversation is made alone, and its screen posts the run.
      // It has a license of its own, so the very first run says this app draws its cards.
      server.reset();
      server.ownLicence(true);
      server.firstRunInCreate(false);
      const before = await open();
      try {
        await startFromHome(before.page);
        await shootTo(before.page, shots, `first-run-before-${engine}`);
      } finally {
        await before.context.close();
      }
      const old = server.scene();
      expect(old.created).toHaveLength(1);
      expect(old.created[0]?.run).toBeUndefined();
      expect(old.posted).toHaveLength(1);
      expect(old.runs).toEqual([QUESTION]);
      const posted = old.posted[0] as Record<string, unknown>;

      // Now the run goes with the conversation: the screen posts nothing, and the answer arrives.
      server.reset();
      server.firstRunInCreate(true);
      const after = await open();
      try {
        // The answer comes only through a run, so a run the screen posted would be in before it.
        await startFromHome(after.page);
        await shootTo(after.page, shots, `first-run-after-${engine}`);
      } finally {
        await after.context.close();
      }
      const now = server.scene();
      expect(now.created).toHaveLength(1);
      expect(now.posted).toHaveLength(0);
      expect(now.runs).toEqual([QUESTION]);
      const sent = now.created[0]?.run as Record<string, unknown>;
      expect(sent).toBeDefined();
      // The server sets the thread: the conversation's, made in the same request.
      expect(sent.threadId).toBeUndefined();
      // Every tool, the context, the generative UI envelope and the person's props, as the screen sent them.
      expect(sameRun(sent)).toEqual(sameRun(posted));
      expect((sent.tools as unknown[]).length).toBeGreaterThan(0);
      expect(licenceCards(sent)).toEqual([
        "openbot-settings/get_license",
        "openbot-settings/ask_for_more_time",
      ]);
      expect(said.filter((line) => line.includes("[first-run]"))).toEqual([]);
    }, 90_000);

  /*
   * Onboarding's first task is joined to its onboarding attempt by its run: the run's id, and the
   * marker the server reads only on the run with that id (`openbotOnboarding`). The screen's run
   * carries both; the run that goes with the conversation must carry the same, or the server starts
   * a run it never joins, and the screen's run, answered in its place, differs from it.
   * FAILED BEFORE: the run sent with the conversation had an id of its own and no marker.
   */
  for (const engine of engines)
    test(`onboarding's first task goes with the conversation under its own run id and marker, in ${engine}`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const said: string[] = [];
      server.reset();
      server.ownLicence(false);
      server.firstRunInCreate(true);
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        page.on("console", (message) => said.push(message.text()));
        await startFromHome(page, "/home?onboarding");
      } finally {
        await context.close();
      }
      const now = server.scene();
      expect(now.created).toHaveLength(1);
      expect(now.posted).toHaveLength(0);
      expect(now.runs).toEqual([QUESTION]);
      const sent = now.created[0]?.run as Record<string, unknown>;
      expect(sent.runId).toBe(FIRST_TASK_RUN.runId);
      expect(sent.forwardedProps).toMatchObject({
        openbotOnboarding: FIRST_TASK_RUN,
      });
      // No license of its own here, so its cards are not declared.
      expect(licenceCards(sent)).toEqual([]);
      expect(said.filter((line) => line.includes("[first-run]"))).toEqual([]);
    }, 90_000);
});
