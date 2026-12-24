import { describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { setDefaultTimeout, test } from "../../tests/support/browser-test";
import {
  asked,
  browser,
  buildWindow,
  open,
  type Page,
  settled,
  withSetupWindow,
} from "./setupLayout.browser.harness";

/**
 * What the shell reads back at a relaunch after a finished move (`already_configured`), as the
 * real Rust path writes and reads it (`scv1_relaunch_tests.rs`, which keeps this file current).
 */
const readBack = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));
const relaunchAfterMove = readBack("scv1MovedRelaunch.fixture.json");
// The same, for an installation whose native Start ran before Desktop kept the endpoint's address.
const relaunchWithNoAddress = readBack(
  "scv1MovedRelaunchNoAddress.fixture.json",
);

/** A native build relaunched on `configured`, with what it showed and started recorded. */
async function relaunchOn(page: Page, configured: unknown) {
  const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
  await page.addInitScript(`
    globalThis.__headings = [];
    new MutationObserver(() => {
      for (const heading of document.querySelectorAll("h1, h2")) {
        const said = heading.textContent ?? "";
        if (!globalThis.__headings.includes(said))
          globalThis.__headings.push(said);
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
    let control;
    Object.defineProperty(globalThis, "__workbench", {
      configurable: true,
      get: () => control,
      set: (next) => {
        control = next;
        next.setAnswer("scv1_move_pending", { mode: "value", value: null });
        next.setAnswer("already_running", { mode: "value", value: false });
        next.setAnswer("already_configured", {
          mode: "value",
          value: ${JSON.stringify(configured)},
        });
        next.setAnswer("start_stack", { mode: "never" });
      },
    });
  `);
  await open(page, "", served);
  return () =>
    page.evaluate(() => ({
      headings: (globalThis as { __headings?: string[] }).__headings,
      buttons: [...document.querySelectorAll("button")].map(
        (button) => button.textContent,
      ),
      starts: globalThis.__workbench
        ?.calls()
        .filter(({ command }) => command === "start_stack")
        .map(({ args }) => (args as { model?: unknown })?.model),
    }));
}

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

withSetupWindow();

const ROOT = "/Users/fixture/OpenBot";

/**
 * The earlier OpenBot found at launch, carried over, and native Start done: the move runs and
 * fails with `problem`, as `scv1_move_run` (desktop_scv1_move.rs) answers it.
 */
async function moveFails(page: Page, problem: { said: string; kind?: string }) {
  // Found at launch: answered before the window's first ask.
  await page.addInitScript(`
    let control;
    Object.defineProperty(globalThis, "__workbench", {
      configurable: true,
      get: () => control,
      set: (next) => {
        control = next;
        next.setAnswer("scv1_move_pending", {
          mode: "value",
          value: { root: ${JSON.stringify(ROOT)} },
        });
      },
    });
  `);
  await open(page);
  await page.evaluate(
    ({ problem }) => {
      const control = globalThis.__workbench;
      control?.setAnswer("native_operator_license_status", {
        mode: "value",
        value: { status: "valid" },
      });
      control?.setAnswer("scv1_move_carry", {
        mode: "value",
        value: {
          licence: null,
          connection: { provider: "anthropic", login: "api-key" },
        },
      });
      control?.setAnswer("start_stack", { mode: "value", value: null });
      control?.setAnswer("scv1_move_run", { mode: "fail", problem });
      control?.setAnswer("scv1_move_start_fresh", {
        mode: "value",
        value: null,
      });
    },
    { problem },
  );
  await page.getByRole("button", { name: "Install", exact: true }).click();
  try {
    await page
      .getByRole("button", { name: "Retry", exact: true })
      .waitFor({ timeout: 10_000 });
  } catch (error) {
    const seen = await page.evaluate(() => ({
      headings: [...document.querySelectorAll("h1, h2")].map(
        (heading) => heading.textContent,
      ),
      buttons: [...document.querySelectorAll("button")].map(
        (button) => button.textContent,
      ),
      calls: globalThis.__workbench?.calls().map(({ command }) => command),
    }));
    throw new Error(`The move never failed: ${JSON.stringify(seen)}`, {
      cause: error,
    });
  }
  await settled(page);
  return page.evaluate(() => ({
    said: document.querySelector('[role="alert"]')?.textContent,
    buttons: [...document.querySelectorAll("button")].map(
      (button) => button.textContent,
    ),
    failedRows: [
      ...document.querySelectorAll('[aria-label="Move progress"] li'),
    ]
      .filter((row) => row.querySelector(".mark.bad"))
      .map((row) => row.getAttribute("aria-label")),
  }));
}

describe.skipIf(!asked)("the move from the earlier OpenBot", () => {
  // Every failure before anything moved (the shell gives it the kind): nothing was deleted.
  for (const said of [
    "The earlier OpenBot has no local Platform to move from.",
    "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data is still there, updated for this version of OpenBot.",
    "The software your earlier OpenBot ran on is missing or won't start, so OpenBot can't move it yet. Nothing was deleted.",
  ]) {
    test(`"${said}" offers Start fresh and shows where it stopped`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        const shown = await moveFails(page, { said, kind: "scv1-start-fresh" });
        console.log(`failed before anything moved: ${JSON.stringify(shown)}`);
        expect(shown.buttons).toContain("Retry");
        expect(shown.buttons).toContain("Start fresh");
        expect(shown.failedRows).toEqual([
          "Packing up your Bots and their work",
        ]);
        await page
          .getByRole("button", { name: "Start fresh", exact: true })
          .click();
        await page
          .getByRole("heading", { name: "Moving your earlier OpenBot here" })
          .waitFor({ state: "hidden", timeout: 5_000 });
        const startedFresh = await page.evaluate(() =>
          globalThis.__workbench
            ?.calls()
            .filter(({ command }) => command === "scv1_move_start_fresh")
            .map(({ args }) => args),
        );
        expect(startedFresh).toEqual([{ root: ROOT }]);
      } finally {
        await page.close();
      }
    });
  }

  /*
   * Desktop was quit or killed part-way through the move: OpenBot is not running at the relaunch,
   * and the move's journal says the move began (`resumes`). The relaunch goes straight back into
   * the move, on the AI connection carried over, with no setup screen first.
   */
  for (const configured of [
    "nothing recorded",
    "the native installation",
  ] as const) {
    test(`a relaunch part-way through the move goes back into it (${configured})`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        await page.addInitScript(`
          globalThis.__headings = [];
          new MutationObserver(() => {
            for (const heading of document.querySelectorAll("h1, h2")) {
              const said = heading.textContent ?? "";
              if (!globalThis.__headings.includes(said))
                globalThis.__headings.push(said);
            }
          }).observe(document, { childList: true, subtree: true, characterData: true });
          let control;
          Object.defineProperty(globalThis, "__workbench", {
            configurable: true,
            get: () => control,
            set: (next) => {
              control = next;
              next.setAnswer("scv1_move_pending", {
                mode: "value",
                value: { root: ${JSON.stringify(ROOT)}, resumes: true },
              });
              next.setAnswer("scv1_move_carry", {
                mode: "value",
                value: {
                  licence: null,
                  connection: { provider: "anthropic", login: "api-key" },
                },
              });
              next.setAnswer("already_running", { mode: "value", value: false });
              next.setAnswer("start_stack", { mode: "value", value: null });
              next.setAnswer("scv1_move_run", {
                mode: "fail",
                problem: {
                  said: "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data is still there, updated for this version of OpenBot.",
                  kind: "scv1-start-fresh",
                },
              });
              ${
                configured === "the native installation"
                  ? `next.setAnswer("already_configured", {
                mode: "value",
                value: {
                  values: {},
                  saved: {
                    modelApiKeys: { openai: false, anthropic: true },
                    modelSessions: {},
                    model: "anthropic-api-key",
                  },
                  launch: { harness: { id: "langgraph" } },
                  installation: { harness: { id: "langgraph" } },
                  localEval: {
                    stack: "local-abc123",
                    ownership: "created",
                    phase: "installed",
                    connected: true,
                  },
                  nativeMacFreshSetup: true,
                },
              });`
                  : ""
              }
            },
          });
        `);
        await open(page);
        await page
          .getByRole("heading", { name: "Moving your earlier OpenBot here" })
          .waitFor({ timeout: 10_000 })
          .catch(async (error) => {
            const seen = await page.evaluate(() => ({
              headings: (globalThis as { __headings?: string[] }).__headings,
              buttons: [...document.querySelectorAll("button")].map(
                (button) => button.textContent,
              ),
              calls: globalThis.__workbench
                ?.calls()
                .map(({ command }) => command),
            }));
            throw new Error(
              `The relaunch did not go back into the move: ${JSON.stringify(seen)}`,
              { cause: error },
            );
          });
        await page
          .getByRole("button", { name: "Start fresh", exact: true })
          .waitFor({ timeout: 10_000 });
        await settled(page);
        const seen = await page.evaluate(() => ({
          headings: (globalThis as { __headings?: string[] }).__headings,
          buttons: [...document.querySelectorAll("button")].map(
            (button) => button.textContent,
          ),
          starts: globalThis.__workbench
            ?.calls()
            .filter(({ command }) => command === "start_stack")
            .map(({ args }) => (args as { model?: unknown })?.model),
        }));
        console.log(
          `relaunch part-way (${configured}): ${JSON.stringify(seen)}`,
        );
        expect(seen.buttons).toContain("Retry");
        expect(seen.buttons).toContain("Start fresh");
        expect(seen.buttons).not.toContain("Install");
        expect(seen.starts).toEqual([
          expect.objectContaining({ provider: "anthropic", login: "api-key" }),
        ]);
      } finally {
        await page.close();
      }
    });
  }

  /*
   * The move finished (journal: removed), and Desktop is launched again. Seen on Windows and on the
   * Mac: setup ran again from its first screen, and its AI step was empty, though the key the move
   * carried was still kept. Like Regular, the relaunch starts again by itself on that connection.
   */
  test("a relaunch after the move finished starts on the carried AI connection, with no setup", async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const seen = await relaunchOn(page, relaunchAfterMove);
      await page
        .getByText("Starting the local services…", { exact: true })
        .waitFor({ timeout: 6_000 })
        .catch(async (error) => {
          throw new Error(
            `The relaunch after the move did not start by itself: ${JSON.stringify(await seen())}`,
            { cause: error },
          );
        });
      await settled(page);
      const shown = await seen();
      console.log(`relaunch after the move: ${JSON.stringify(shown)}`);
      expect(shown.headings).not.toContain("Set up OpenBot");
      expect(shown.buttons).not.toContain("Install");
      expect(shown.starts).toEqual([
        expect.objectContaining({
          provider: "openai-compatible",
          login: "endpoint",
          baseUrl: "http://127.0.0.1:4010/v1",
          model: "gpt-4o",
          saved: true,
        }),
      ]);
    } finally {
      await page.close();
    }
  });

  /*
   * The installation's native Start ran before Desktop kept the endpoint's address and model. Seen on
   * Windows: the relaunch skipped the AI step and started on an endpoint with no address, and Start
   * failed. With no connection it can name, it goes to the AI step instead, never to Start.
   */
  test("a relaunch with no usable AI connection goes to the AI step, not to Start", async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const seen = await relaunchOn(page, relaunchWithNoAddress);
      await page
        .getByRole("heading", { name: /AI connection|Connect your AI/ })
        .waitFor({ timeout: 6_000 })
        .catch(async (error) => {
          throw new Error(
            `The relaunch did not go to the AI step: ${JSON.stringify(await seen())}`,
            { cause: error },
          );
        });
      await settled(page);
      const shown = await seen();
      console.log(
        `relaunch with no usable connection: ${JSON.stringify(shown)}`,
      );
      expect(shown.headings).not.toContain("Set up OpenBot");
      expect(shown.buttons).not.toContain("Install");
      expect(shown.starts).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("a failure after everything moved offers only Retry", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      const shown = await moveFails(page, {
        said: "OpenBot couldn't keep track of the move. Check there's room on the disk, then try again.",
      });
      console.log(`failed after it moved: ${JSON.stringify(shown)}`);
      expect(shown.buttons).toContain("Retry");
      expect(shown.buttons).not.toContain("Start fresh");
    } finally {
      await page.close();
    }
  });
});
