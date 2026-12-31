import { describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { setDefaultTimeout, test } from "../../tests/support/browser-test";
import {
  asked,
  browser,
  buildWindow,
  cloudBuilt,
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
  // Every failure before anything moved: nothing was deleted, and Retry is all there is.
  for (const said of [
    "The earlier OpenBot has no local Platform to move from.",
    "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data is still there, updated for this version of OpenBot.",
    "The software your earlier OpenBot ran on is missing or won't start, so OpenBot can't move it yet. Nothing was deleted.",
    "Some things couldn't be moved yet: files on your Bots' own computers. Nothing was deleted. Select Retry to try again.",
  ]) {
    test(`"${said}" offers Retry alone and shows where it stopped`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        const shown = await moveFails(page, { said });
        console.log(`failed before anything moved: ${JSON.stringify(shown)}`);
        expect(shown.buttons).toEqual(["Retry"]);
        expect(shown.failedRows).toEqual([
          "Packing up your Bots and their work",
        ]);
      } finally {
        await page.close();
      }
    });
  }

  /*
   * An earlier OpenBot on this computer is always moved here: the native install never keeps one
   * beside it. So with one found, the first screen offers only OpenBot (Self-Contained), picked, and
   * says the earlier one comes over; never OpenBot Cloud or Business, which would leave it running
   * with nothing managing it. Until the answer is in, the screen waits on its loading state, and
   * nothing installs until Install is pressed.
   */
  test("with an earlier OpenBot found, the first screen offers only Self-Contained", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await page.addInitScript(`
        globalThis.__choices = [];
        new MutationObserver(() => {
          for (const choice of document.querySelectorAll("button, input[type=radio]")) {
            const said = choice.value && choice.type === "radio" ? "radio:" + choice.value : choice.textContent ?? "";
            if (!globalThis.__choices.includes(said)) globalThis.__choices.push(said);
          }
        }).observe(document, { childList: true, subtree: true, characterData: true });
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            // The read-only check, held: the first screen waits for it.
            next.setAnswer("scv1_found", { mode: "never" });
            // The move's own check at the window's mount, whose launch work (a put-back, a
            // delivery taken back) never ends here: the first screen does not wait on it. The
            // resume check's own ask, which the first screen has always waited for, answers.
            next.setAnswer("scv1_move_pending", {
              mode: "script",
              run: (_args, call) =>
                call === 1 ? new Promise(() => {}) : { root: ${JSON.stringify(ROOT)} },
            });
          },
        });
      `);
      // A build with OpenBot Cloud on, where Cloud is otherwise picked to begin with.
      await open(page, "", cloudBuilt);
      // A slow answer: the first screen is not drawn meanwhile.
      await page.waitForTimeout(1_000);
      const whileAsking = await page.evaluate(() => ({
        loading: document.querySelector('[role="status"]') !== null,
        firstScreen: document.querySelector(".choice-head") !== null,
        radios: document.querySelectorAll("input[type=radio][name=hosting]")
          .length,
      }));
      await page.evaluate(() =>
        globalThis.__workbench?.setAnswer("scv1_found", {
          mode: "value",
          value: true,
        }),
      );
      // The first screen, whichever way it is picked to begin with.
      await page.locator(".choice-head h2").waitFor({ timeout: 10_000 });
      await settled(page);
      const shown = await page.evaluate(() => ({
        choices: (globalThis as { __choices?: string[] }).__choices,
        radios: [
          ...document.querySelectorAll<HTMLInputElement>(
            "input[type=radio][name=hosting]",
          ),
        ].map((radio) => ({ value: radio.value, checked: radio.checked })),
        note: document.querySelector('[role="note"]')?.textContent,
        calls: globalThis.__workbench?.calls().map(({ command }) => command),
      }));
      console.log(
        `earlier OpenBot found: ${JSON.stringify({ whileAsking, shown })}`,
      );
      expect(whileAsking).toEqual({
        loading: true,
        firstScreen: false,
        radios: 0,
      });
      expect(shown.radios).toEqual([{ value: "this-computer", checked: true }]);
      // Never drawn, not even while the answer was on its way.
      expect(
        (shown.choices ?? []).filter((said) =>
          [
            "radio:cloud",
            "radio:business",
            "Sign in to OpenBot Cloud",
            "Connect to it",
          ].includes(said),
        ),
      ).toEqual([]);
      expect(shown.note).toBeTruthy();
      // Nothing installs until the person presses Install.
      expect(shown.calls).not.toContain("prepare_installation");
    } finally {
      await page.close();
    }
  });

  /*
   * `show_connected` as the shell runs it: it takes this window to the saved OpenBot, and the setup
   * page is gone. Nothing the page does after it is seen.
   */
  const SHOW_CONNECTED_LEAVES = `next.setAnswer("show_connected", {
    mode: "script",
    run: () => {
      location.assign("https://openbot.test/connected");
      return new Promise(() => {});
    },
  });`;

  /*
   * Signed in to a saved OpenBot Cloud or Business connection, with an earlier OpenBot still here:
   * the offer to bring it over shows instead of opening that connection, which would replace this
   * page. Bring it over switches to this computer (`use_this_computer`) and goes on to the first
   * screen with only Self-Contained.
   */
  for (const switchFails of [false, true]) {
    test(`a saved connection with an earlier OpenBot here offers to bring it over, not open${switchFails ? " (and says why the switch failed)" : ""}`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        await page.addInitScript(`
          let control;
          Object.defineProperty(globalThis, "__workbench", {
            configurable: true,
            get: () => control,
            set: (next) => {
              control = next;
              next.setAnswer("connection", {
                mode: "value",
                value: { mode: "connected", address: "https://cloud.openbot.test", signedIn: true },
              });
              ${SHOW_CONNECTED_LEAVES}
              next.setAnswer("scv1_found", { mode: "value", value: true });
              next.setAnswer("scv1_move_pending", {
                mode: "value",
                value: { root: ${JSON.stringify(ROOT)} },
              });
              ${
                switchFails
                  ? `next.setAnswer("use_this_computer", {
                       mode: "fail",
                       problem: { said: "OpenBot couldn't sign out of cloud.openbot.test." },
                     });`
                  : ""
              }
            },
          });
        `);
        await open(page, "", cloudBuilt);
        await page
          .getByRole("button", { name: "Bring it over", exact: true })
          .waitFor({ timeout: 10_000 });
        const offered =
          (await page.evaluate(() =>
            globalThis.__workbench?.calls().map(({ command }) => command),
          )) ?? [];
        // Asked read only, and the saved connection not opened; nothing switched, and none of the
        // move's launch work started, before the person pressed Bring it over.
        expect(offered).toContain("scv1_found");
        expect(offered).not.toContain("show_connected");
        expect(offered).not.toContain("scv1_move_pending");
        expect(offered).not.toContain("use_this_computer");
        await page
          .getByRole("button", { name: "Bring it over", exact: true })
          .click();
        if (switchFails) {
          await page.getByRole("alert").waitFor({ timeout: 10_000 });
          // The failure is on screen, and the offer can be pressed again.
          const again = await page
            .getByRole("button", { name: "Bring it over", exact: true })
            .evaluate((button) => !(button as HTMLButtonElement).disabled);
          const after = await page.evaluate(() =>
            globalThis.__workbench?.calls().map(({ command }) => command),
          );
          console.log(`switch failed: ${JSON.stringify({ offered, again })}`);
          expect(again).toBe(true);
          // Still here: the failed switch did not go on to setup on this computer.
          expect(after).not.toContain("already_configured");
          return;
        }
        await page
          .getByRole("button", { name: "Install", exact: true })
          .waitFor({ timeout: 10_000 });
        const after = await page.evaluate(() => ({
          radios: [
            ...document.querySelectorAll<HTMLInputElement>(
              "input[type=radio][name=hosting]",
            ),
          ].map((radio) => radio.value),
          calls: globalThis.__workbench?.calls().map(({ command }) => command),
        }));
        console.log(
          `brought over from a saved connection: ${JSON.stringify({ offered, after })}`,
        );
        // The move's own check runs only in setup here, after the switch.
        const calls = after.calls ?? [];
        expect(calls).not.toContain("show_connected");
        expect(calls.indexOf("use_this_computer")).toBeGreaterThan(-1);
        expect(calls.indexOf("scv1_move_pending")).toBeGreaterThan(
          calls.indexOf("use_this_computer"),
        );
        expect(after.radios).toEqual(["this-computer"]);
      } finally {
        await page.close();
      }
    });
  }

  /*
   * Every other screen that chooses where OpenBot runs keeps to the same rule (`chooserGate`): with
   * an earlier OpenBot found, only Self-Contained, picked. A saved connection that is signed out,
   * one that wouldn't open, the person stopping the reconnect, and the choice asked for from
   * Settings over a setup that would resume.
   */
  const NATIVE_INSTALLATION = {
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
  };
  for (const entry of [
    "signed out of a saved connection",
    "choosing again from Settings",
  ] as const) {
    test(`with an earlier OpenBot found, ${entry} offers only Self-Contained`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      const connected = entry === "signed out of a saved connection";
      const answers: Record<string, unknown> = {
        scv1_found: { mode: "value", value: true },
        scv1_move_pending: { mode: "value", value: { root: ROOT } },
        connection: {
          mode: "value",
          value: {
            mode: connected ? "connected" : "local",
            address: "https://cloud.openbot.test",
            signedIn: false,
          },
        },
      };
      // Why the saved connection is signed out: still said over the earlier OpenBot.
      if (connected)
        answers.take_connection_notice = {
          mode: "value",
          value: { kind: "signed-out", message: "Your sign-in ended." },
        };
      if (entry === "choosing again from Settings") {
        answers.take_connection_notice = {
          mode: "value",
          value: { kind: "choose", message: null },
        };
        answers.already_configured = {
          mode: "value",
          value: NATIVE_INSTALLATION,
        };
        answers.already_running = { mode: "value", value: false };
      }
      try {
        await page.addInitScript(`
          let control;
          Object.defineProperty(globalThis, "__workbench", {
            configurable: true,
            get: () => control,
            set: (next) => {
              control = next;
              for (const [command, answer] of Object.entries(${JSON.stringify(answers)}))
                next.setAnswer(command, answer);
            },
          });
        `);
        await open(page, "", cloudBuilt);
        await page.locator(".choice-head h2").waitFor({ timeout: 10_000 });
        await settled(page);
        const shown = await page.evaluate(() => ({
          radios: [
            ...document.querySelectorAll<HTMLInputElement>(
              "input[type=radio][name=hosting]",
            ),
          ].map((radio) => ({ value: radio.value, checked: radio.checked })),
          notice: document.querySelector('[role="alert"]') !== null,
          calls: globalThis.__workbench?.calls().map(({ command }) => command),
        }));
        console.log(`${entry}: ${JSON.stringify(shown)}`);
        expect(shown.radios).toEqual([
          { value: "this-computer", checked: true },
        ]);
        if (connected) {
          expect(shown.notice).toBe(true);
          // A connected launch reads only: none of the move's launch work.
          expect(shown.calls).not.toContain("scv1_move_pending");
        }
      } finally {
        await page.close();
      }
    });
  }

  /*
   * A saved connection with no earlier OpenBot here opens as ever. It asks only the read-only
   * `scv1_found`, never `scv1_move_pending`, whose launch work (a put-back, the delivery taken
   * back) belongs to setup on this computer.
   */
  test("a connected launch never calls scv1_move_pending", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            next.setAnswer("connection", {
              mode: "value",
              value: { mode: "connected", address: "https://cloud.openbot.test", signedIn: true },
            });
            next.setAnswer("scv1_found", { mode: "value", value: false });
            next.setAnswer("show_connected", { mode: "value", value: null });
          },
        });
      `);
      await open(page, "", cloudBuilt);
      // Until the saved connection is opened, then a second more for anything after it.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const look = () =>
              globalThis.__workbench
                ?.calls()
                .some(({ command }) => command === "show_connected")
                ? resolve()
                : setTimeout(look, 50);
            look();
          }),
      );
      await page.waitForTimeout(1_000);
      const calls =
        (await page.evaluate(() =>
          globalThis.__workbench?.calls().map(({ command }) => command),
        )) ?? [];
      console.log(`connected launch: ${JSON.stringify(calls)}`);
      expect(calls).toContain("show_connected");
      expect(calls).not.toContain("scv1_move_pending");
    } finally {
      await page.close();
    }
  });

  /*
   * Set up here and started before, with the move to OpenBot Cloud due, and an earlier OpenBot found
   * whose move has not begun: the relaunch never asks about the move to Cloud. The earlier OpenBot
   * is moved here, so Self-Contained is the only place OpenBot runs.
   */
  test("a relaunch with an earlier OpenBot here never offers the move to Cloud", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            next.setAnswer("already_configured", {
              mode: "value",
              value: ${JSON.stringify(NATIVE_INSTALLATION)},
            });
            next.setAnswer("already_running", { mode: "value", value: false });
            next.setAnswer("scv1_found", { mode: "value", value: true });
            next.setAnswer("scv1_move_pending", {
              mode: "value",
              value: { root: ${JSON.stringify(ROOT)} },
            });
            next.setAnswer("move_offer", {
              mode: "value",
              value: { due: true, fromSettings: false, footprintBytes: 20200000000 },
            });
          },
        });
      `);
      await open(page, "", cloudBuilt);
      // Until the launch has asked whether to change the AI connection, the step before the offer,
      // then a second more for anything after it.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const look = () =>
              globalThis.__workbench
                ?.calls()
                .some(({ command }) => command === "take_ai_connection_change")
                ? resolve()
                : setTimeout(look, 50);
            look();
          }),
      );
      await page.waitForTimeout(1_000);
      const calls =
        (await page.evaluate(() =>
          globalThis.__workbench?.calls().map(({ command }) => command),
        )) ?? [];
      console.log(`relaunch, move to Cloud due: ${JSON.stringify(calls)}`);
      expect(calls).toContain("scv1_found");
      expect(calls).not.toContain("move_offer");
    } finally {
      await page.close();
    }
  });

  /*
   * Desktop was quit or killed part-way through the move: OpenBot is not running at the relaunch,
   * and the move's journal says the move began (`resumes`). The relaunch goes straight back into
   * the move, on the AI connection carried over, with no setup screen first. "answered slowly":
   * `scv1_move_pending` takes 16 s to answer, longer than any give-up a launch might put on it; the
   * relaunch still waits for it and goes back into the move.
   */
  for (const configured of [
    "nothing recorded",
    "the native installation",
    "answered slowly",
  ] as const) {
    const slow = configured === "answered slowly";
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
                mode: ${slow ? '"delay", ms: 16000' : '"value"'},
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
          .waitFor({ timeout: slow ? 30_000 : 10_000 })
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
          .getByRole("button", { name: "Retry", exact: true })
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
        expect(seen.buttons).not.toContain("Install");
        expect(seen.starts).toEqual([
          expect.objectContaining({ provider: "anthropic", login: "api-key" }),
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  /*
   * The same relaunch part-way through the move, with parts of this OpenBot from before still
   * running (`blocked`): the window says so with Retry, and nothing starts by itself, not even on
   * the AI connection carried over.
   */
  test("a relaunch part-way through the move with parts from before still running starts nothing", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            next.setAnswer("scv1_move_pending", {
              mode: "value",
              value: {
                root: ${JSON.stringify(ROOT)},
                resumes: true,
                blocked: "Parts of OpenBot from before are still running.",
              },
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
          },
        });
      `);
      await open(page);
      await page
        .getByRole("button", { name: "Retry", exact: true })
        .waitFor({ timeout: 10_000 });
      await settled(page);
      await page.waitForTimeout(1_500);
      const seen = await page.evaluate(() => ({
        alert: document.querySelector('[role="alert"]')?.textContent,
        calls: globalThis.__workbench?.calls().map(({ command }) => command),
      }));
      console.log(`relaunch held: ${JSON.stringify(seen)}`);
      expect(seen.alert).toContain("still running");
      expect(seen.calls).not.toContain("start_stack");
      expect(seen.calls).not.toContain("scv1_move_run");
    } finally {
      await page.close();
    }
  }, 60_000);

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

  /*
   * Seen on a Mac, in the fixed 1000x633 window: the failure and its Retry were drawn below the
   * window, and the mouse wheel never reached them (only Tab did). Whatever the window's size, the
   * wheel over the page brings both into view, where a click lands on Retry.
   */
  /**
   * The native build, as the Mac runs it, with the page as tall as the move makes it: the earlier
   * OpenBot's own start rows, what to connect again, and the move failing with `problem`.
   */
  async function tallMoveFails(page: Page, problem: Record<string, unknown>) {
    const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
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
    await open(page, "", served);
    await page.evaluate(() => {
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
      control?.setAnswer("scv1_move_run", { mode: "never" });
    });
    await page.getByRole("button", { name: "Install", exact: true }).click();
    await page
      .getByRole("heading", { name: "Moving your earlier OpenBot here" })
      .waitFor({ timeout: 10_000 });
    await page.evaluate((problem) => {
      const control = globalThis.__workbench;
      for (const [step, detail] of [
        ["scv1-engine", "Your earlier OpenBot's engine is running"],
        ["scv1-update", "Your earlier OpenBot is updated to this release"],
        ["scv1-start", "Your earlier OpenBot started"],
      ])
        control?.emit("setup:progress", { step, ok: true, detail });
      control?.emit(
        "scv1:reconnect",
        "Your Slack and Telegram delivery move, but each has to be connected again here after the move.",
      );
      control?.setAnswer("scv1_move_run", {
        mode: "fail",
        problem: problem as { said: string },
      });
    }, problem);
    await page
      .getByRole("button", { name: "Retry", exact: true })
      .waitFor({ timeout: 10_000 });
    await settled(page);
  }

  /** Where the failure and its Retry are: on screen where a click lands on them, or not. */
  const failureWhere = (page: Page) =>
    page.evaluate(() => {
      const inView = (element: Element | null | undefined) => {
        if (!element) return "missing";
        const box = element.getBoundingClientRect();
        if (box.top < 0 || box.bottom > innerHeight) return "out of view";
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return hit && element.contains(hit) ? "reachable" : "covered";
      };
      return {
        alert: inView(document.querySelector('[role="alert"]')),
        retry: inView(
          [...document.querySelectorAll("button")].find(
            (button) => button.textContent === "Retry",
          ),
        ),
      };
    });

  for (const [width, height] of [
    [1000, 633],
    [1440, 900],
    [375, 667],
  ] as const) {
    test(`a failed move's reason and Retry can be reached at ${width}x${height}`, async () => {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        await tallMoveFails(page, {
          said: "Some things couldn't be moved yet: files on your Bots' own computers. Nothing was deleted. Select Retry to try again.",
          detail: "export: 3 of 7 Bot computers did not answer",
        });
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/scv1-move-failed-${width}x${height}-before-wheel.png`,
          });
        // In view as the failure comes up, with no scrolling.
        const atOnce = await failureWhere(page);
        // The wheel turned where a person's pointer rests, beside the column, not over it.
        await page.mouse.move(16, height / 2);
        for (let turn = 0; turn < 10; turn++) {
          await page.mouse.wheel(0, 400);
          await page.waitForTimeout(50);
        }
        await settled(page);
        if (shots)
          await page.screenshot({
            path: `${shots}/scv1-move-failed-${width}x${height}.png`,
          });
        const afterWheel = await failureWhere(page);
        console.log(
          `failed move at ${width}x${height}: ${JSON.stringify({ atOnce, afterWheel })}`,
        );
        expect({ atOnce, afterWheel }).toEqual({
          atOnce: { alert: "reachable", retry: "reachable" },
          afterWheel: { alert: "reachable", retry: "reachable" },
        });
      } finally {
        await page.close();
      }
    });
  }

  /*
   * The longest failure the move says, with the sentence about restarting the earlier OpenBot and
   * its details opened: taller than the 1000x633 window's foot. The text scrolls inside the foot;
   * Retry stays on screen.
   */
  test("the longest move failure, details open, keeps Retry on screen at 1000x633", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    try {
      await tallMoveFails(page, {
        said: "Some of your things didn't arrive in this OpenBot: Bots, conversations, memory, skills, routines, files, artifacts, approvals, delivery settings, people's accounts and their sign-ins. The check found fewer conversations and files here than your earlier OpenBot holds. Nothing was deleted from your earlier OpenBot.",
        cause:
          "Your earlier OpenBot couldn't be started again: its engine didn't answer within two minutes. Start Docker Desktop, then select Retry.",
        detail: Array.from(
          { length: 40 },
          (_, line) =>
            `verify: table ${line} expected ${line * 7} rows, found ${line * 5}`,
        ).join("\n"),
      });
      await page.getByText("Technical details", { exact: true }).click();
      await settled(page);
      const shots = process.env.OPENBOT_APP_SHOTS;
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-move-failed-longest-1000x633.png`,
        });
      const seen = await failureWhere(page);
      const alertTop = await page.evaluate(
        () =>
          document.querySelector('[role="alert"]')?.getBoundingClientRect()
            .top ?? -1,
      );
      console.log(
        `longest move failure: ${JSON.stringify({ ...seen, alertTop })}`,
      );
      expect(seen.retry).toBe("reachable");
      // Its first words are on screen too, under the rows: never pushed above the window.
      expect(alertTop).toBeGreaterThanOrEqual(0);
      expect(alertTop).toBeLessThan(633);
    } finally {
      await page.close();
    }
  });

  /** Whether `text` is on screen at 1000x633: in the page, and where a click on it lands on it. */
  const onScreen = (page: Page, text: string) =>
    page.evaluate((text) => {
      const holder = [...document.querySelectorAll("p, li, span, div")].find(
        (element) =>
          element.children.length === 0 && element.textContent?.includes(text),
      );
      if (!holder) return "missing";
      const box = holder.getBoundingClientRect();
      if (box.top < 0 || box.bottom > innerHeight) return "out of view";
      const hit = document.elementFromPoint(
        box.left + Math.min(box.width / 2, 20),
        box.top + box.height / 2,
      );
      return hit && (hit === holder || holder.contains(hit))
        ? "on screen"
        : "covered";
    }, text);

  /*
   * What the move keeps and leaves out of the earlier OpenBot's settings, by name only, said while
   * the move runs, before anything of the earlier OpenBot is removed (`scv1_move_status`). On
   * screen at 1000x633, and still beside a failure and its Retry pinned in the foot.
   */
  test("the settings kept and left out are named before removal, at 1000x633", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    try {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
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
      await open(page, "", served);
      await page.evaluate(() => {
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
        control?.setAnswer("scv1_move_run", { mode: "never" });
        control?.setAnswer("scv1_move_status", {
          mode: "value",
          value: { putBack: null, settings: null },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page
        .getByRole("heading", { name: "Moving your earlier OpenBot here" })
        .waitFor({ timeout: 10_000 });
      // The import checked: the settings are named, removal not begun.
      await page.evaluate(() => {
        const control = globalThis.__workbench;
        for (const [step, detail] of [
          ["scv1-engine", "Your earlier OpenBot's engine is running"],
          ["scv1-update", "Your earlier OpenBot is updated to this release"],
          ["scv1-start", "Your earlier OpenBot started"],
        ])
          control?.emit("setup:progress", { step, ok: true, detail });
        control?.emit(
          "scv1:reconnect",
          "Your Slack and Telegram delivery move, but each has to be connected again here after the move.",
        );
        control?.setAnswer("scv1_move_status", {
          mode: "value",
          value: {
            putBack: null,
            settings: {
              kept: [
                "SLACK_BOT_TOKEN",
                "SLACK_SIGNING_SECRET",
                "OPENAI_BASE_URL",
              ],
              leftOut: ["TELEGRAM_BOT_TOKEN"],
            },
          },
        });
      });
      await page
        .getByText("TELEGRAM_BOT_TOKEN", { exact: false })
        .waitFor({ timeout: 5_000 });
      await settled(page);
      const shots = process.env.OPENBOT_APP_SHOTS;
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-move-settings-named-1000x633.png`,
        });
      const whileMoving = {
        kept: await onScreen(page, "SLACK_SIGNING_SECRET"),
        leftOut: await onScreen(page, "TELEGRAM_BOT_TOKEN"),
      };
      // The move fails after that: the names stay in view beside the failure and its Retry.
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("scv1_move_run", {
          mode: "fail",
          problem: {
            said: "Some of your things didn't arrive in this OpenBot: conversations, files. Nothing was deleted from your earlier OpenBot.",
          },
        });
      });
      // The run waiting is answered by the new answer; Retry asks again.
      await page
        .getByRole("button", { name: "Retry", exact: true })
        .waitFor({ timeout: 10_000 });
      await settled(page);
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-move-settings-named-failed-1000x633.png`,
        });
      const afterFailure = {
        kept: await onScreen(page, "SLACK_SIGNING_SECRET"),
        leftOut: await onScreen(page, "TELEGRAM_BOT_TOKEN"),
        retry: (await failureWhere(page)).retry,
      };
      console.log(
        `settings named: ${JSON.stringify({ whileMoving, afterFailure })}`,
      );
      expect({ whileMoving, afterFailure }).toEqual({
        whileMoving: { kept: "on screen", leftOut: "on screen" },
        afterFailure: {
          kept: "on screen",
          leftOut: "on screen",
          retry: "reachable",
        },
      });
    } finally {
      await page.close();
    }
  });

  /*
   * A launch after a move that failed or was cut short puts the earlier OpenBot back first
   * (`putBack` on `scv1_move_pending` and `scv1_move_status`). While it runs the window says so and
   * Retry can't be pressed; a restart that failed says how to start it; one that worked says so.
   */
  test("putting the earlier OpenBot back is said, and Retry waits for it, at 1000x633", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    const FAILED =
      "OpenBot couldn't start your earlier OpenBot again. Open Docker Desktop, then open your earlier OpenBot from its folder.";
    try {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            const restoring = {
              state: "restoring",
              said: "Starting your earlier OpenBot again.",
            };
            next.setAnswer("scv1_move_pending", {
              mode: "value",
              value: { root: ${JSON.stringify(ROOT)}, resumes: true, putBack: restoring },
            });
            next.setAnswer("scv1_move_status", {
              mode: "value",
              value: { putBack: restoring, settings: null },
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
            // As the shell answers a move asked for while the put-back runs.
            next.setAnswer("scv1_move_run", {
              mode: "fail",
              problem: {
                said: "Your earlier OpenBot is being started again. Wait for that to finish.",
              },
            });
          },
        });
      `);
      await open(page, "", served);
      await page
        .getByText("Starting your earlier OpenBot again…", { exact: true })
        .waitFor({ timeout: 10_000 });
      await settled(page);
      const shots = process.env.OPENBOT_APP_SHOTS;
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-put-back-restoring-1000x633.png`,
        });
      const retryEnabled = () =>
        page.evaluate(() =>
          [...document.querySelectorAll("button")].some(
            (button) => button.textContent === "Retry" && !button.disabled,
          ),
        );
      const restoring = {
        said: await onScreen(page, "Starting your earlier OpenBot again…"),
        retryEnabled: await retryEnabled(),
      };
      await page.evaluate((said) => {
        globalThis.__workbench?.setAnswer("scv1_move_status", {
          mode: "value",
          value: { putBack: { state: "failed", said }, settings: null },
        });
      }, FAILED);
      await page.getByText(FAILED, { exact: true }).waitFor({ timeout: 5_000 });
      await settled(page);
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-put-back-failed-1000x633.png`,
        });
      const failed = {
        said: await onScreen(page, FAILED),
        retryEnabled: await retryEnabled(),
      };
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("scv1_move_status", {
          mode: "value",
          value: {
            putBack: {
              state: "restored",
              said: "Your earlier OpenBot is back, but Bots can't use folders or run commands on this computer until it's moved here. Select Retry to move it.",
            },
            settings: null,
          },
        });
      });
      await page
        .getByText(
          "Your earlier OpenBot is back, but Bots can't use folders or run commands on this computer until it's moved here. Select Retry to move it.",
          {
            exact: true,
          },
        )
        .waitFor({ timeout: 5_000 });
      await settled(page);
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-put-back-restored-1000x633.png`,
        });
      const runs = () =>
        page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "scv1_move_run").length ?? 0,
        );
      const restored = {
        said: await onScreen(
          page,
          "Your earlier OpenBot is back, but Bots can't use folders or run commands on this computer until it's moved here. Select Retry to move it.",
        ),
        retryEnabled: await retryEnabled(),
        movesBeforeRetry: await runs(),
      };
      // Retry moves again, and the put-back's line gives way to the move's own.
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("scv1_move_run", { mode: "never" });
      });
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page
        .getByText(
          "Your earlier OpenBot is back, but Bots can't use folders or run commands on this computer until it's moved here. Select Retry to move it.",
          {
            exact: true,
          },
        )
        .waitFor({ state: "hidden", timeout: 5_000 });
      await settled(page);
      const afterRetry = {
        moves: await runs(),
        putBackSaid: await onScreen(
          page,
          "Your earlier OpenBot is back, but Bots can't use folders or run commands on this computer until it's moved here. Select Retry to move it.",
        ),
      };
      console.log(
        `put back: ${JSON.stringify({ restoring, failed, restored, afterRetry })}`,
      );
      expect({ restoring, failed, restored, afterRetry }).toEqual({
        restoring: { said: "on screen", retryEnabled: false },
        failed: { said: "on screen", retryEnabled: true },
        restored: {
          said: "on screen",
          retryEnabled: true,
          movesBeforeRetry: 0,
        },
        afterRetry: { moves: 1, putBackSaid: "missing" },
      });
    } finally {
      await page.close();
    }
  });

  /*
   * A put-back that ends with nothing to say ("in use": the person started their earlier OpenBot
   * by hand; or "can't be told") leaves `putBack` null. The move must still wait for Retry: on its
   * own it would take down the OpenBot the person just started.
   */
  test("a put-back that ends with nothing said still waits for Retry, at 1000x633", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    const STILL_HERE =
      "Your earlier OpenBot is still here. Select Retry to move it.";
    try {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            const restoring = {
              state: "restoring",
              said: "Starting your earlier OpenBot again.",
            };
            next.setAnswer("scv1_move_pending", {
              mode: "value",
              value: { root: ${JSON.stringify(ROOT)}, resumes: true, putBack: restoring },
            });
            next.setAnswer("scv1_move_status", {
              mode: "value",
              value: { putBack: restoring, settings: null },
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
            next.setAnswer("scv1_move_run", { mode: "never" });
          },
        });
      `);
      await open(page, "", served);
      await page
        .getByText("Starting your earlier OpenBot again…", { exact: true })
        .waitFor({ timeout: 10_000 });
      // The put-back ends "in use": nothing left to say.
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("scv1_move_status", {
          mode: "value",
          value: { putBack: null, settings: null },
        });
      });
      await page
        .getByText("Starting your earlier OpenBot again…", { exact: true })
        .waitFor({ state: "hidden", timeout: 5_000 });
      // Two status reads later, still nothing moved on its own.
      await page.waitForTimeout(2_500);
      await settled(page);
      const shots = process.env.OPENBOT_APP_SHOTS;
      if (shots)
        await page.screenshot({
          path: `${shots}/scv1-put-back-ended-unsaid-1000x633.png`,
        });
      const runs = () =>
        page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "scv1_move_run").length ?? 0,
        );
      const beforeRetry = {
        moves: await runs(),
        said: await onScreen(page, STILL_HERE),
        retry: (await failureWhere(page)).retry,
      };
      console.log(`put back ended unsaid: ${JSON.stringify({ beforeRetry })}`);
      expect(beforeRetry).toEqual({
        moves: 0,
        said: "on screen",
        retry: "reachable",
      });
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page
        .getByText(STILL_HERE, { exact: true })
        .waitFor({ state: "hidden", timeout: 5_000 });
      await settled(page);
      const afterRetry = { moves: await runs() };
      console.log(`put back ended unsaid: ${JSON.stringify({ afterRetry })}`);
      expect(afterRetry).toEqual({ moves: 1 });
    } finally {
      await page.close();
    }
  });

  /*
   * The same, when the put-back ends "in use" between the launch's two checks: the first says a
   * put-back started, the second (the resume) has nothing left to say. What the first saw holds for
   * this launch, so the move still waits for Retry.
   */
  test("a put-back the second launch check no longer sees still waits for Retry, at 1000x633", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    try {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            const restoring = {
              state: "restoring",
              said: "Starting your earlier OpenBot again.",
            };
            next.setAnswer("scv1_move_pending", {
              mode: "script",
              run: (_args, call) => ({
                root: ${JSON.stringify(ROOT)},
                resumes: true,
                putBack: call === 1 ? restoring : null,
              }),
            });
            next.setAnswer("scv1_move_status", {
              mode: "value",
              value: { putBack: null, settings: null },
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
            next.setAnswer("scv1_move_run", { mode: "never" });
          },
        });
      `);
      await open(page, "", served);
      await page
        .getByRole("heading", { name: "Moving your earlier OpenBot here" })
        .waitFor({ timeout: 10_000 });
      // Two status reads later, still nothing moved on its own.
      await page.waitForTimeout(2_500);
      await settled(page);
      const runs = () =>
        page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "scv1_move_run").length ?? 0,
        );
      const beforeRetry = {
        moves: await runs(),
        retry: (await failureWhere(page)).retry,
      };
      console.log(
        `put back unseen at second check: ${JSON.stringify({ beforeRetry })}`,
      );
      expect(beforeRetry).toEqual({ moves: 0, retry: "reachable" });
    } finally {
      await page.close();
    }
  });

  /*
   * A put-back that ended before the launch's first check read its status (it timed out, or the
   * earlier OpenBot was in use) leaves no status at all. The shell still says one was due
   * (`putBackDue`), and the move waits for Retry on that.
   */
  test("a put-back due with no status at the first check still waits for Retry, at 1000x633", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    try {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      await page.addInitScript(`
        let control;
        Object.defineProperty(globalThis, "__workbench", {
          configurable: true,
          get: () => control,
          set: (next) => {
            control = next;
            next.setAnswer("scv1_move_pending", {
              mode: "value",
              value: {
                root: ${JSON.stringify(ROOT)},
                resumes: true,
                putBack: null,
                putBackDue: true,
              },
            });
            next.setAnswer("scv1_move_status", {
              mode: "value",
              value: { putBack: null, settings: null },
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
            next.setAnswer("scv1_move_run", { mode: "never" });
          },
        });
      `);
      await open(page, "", served);
      await page
        .getByRole("heading", { name: "Moving your earlier OpenBot here" })
        .waitFor({ timeout: 10_000 });
      // Two status reads later, still nothing moved on its own.
      await page.waitForTimeout(2_500);
      await settled(page);
      const runs = () =>
        page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "scv1_move_run").length ?? 0,
        );
      const beforeRetry = {
        moves: await runs(),
        retry: (await failureWhere(page)).retry,
      };
      console.log(
        `put back due, no status: ${JSON.stringify({ beforeRetry })}`,
      );
      expect(beforeRetry).toEqual({ moves: 0, retry: "reachable" });
    } finally {
      await page.close();
    }
  });

  /*
   * Seen on a Mac: the key the earlier OpenBot ran on was refused at Start, and Back opened
   * "Connect your AI" with no API key field, so no other key could be given.
   *
   * A Start that fails on the AI connection (`connection: "model"`) says nothing more the window can
   * tell apart: a provider's refusal with its own answer, which can hold part of the key, and a saved
   * credential that couldn't be read (the Keychain denied) look the same. Each is said in OpenBot's
   * own neutral words, never "refused", and never with the answer.
   */
  const providerAnswer = {
    said: "Incorrect API key provided: sk-ant-api03-Zq7Xw9RAWKEYTAIL",
    detail:
      '401 {"error":{"message":"invalid x-api-key sk-ant-api03-Zq7Xw9RAWKEYTAIL"}}',
    connection: "model",
  };
  const keychainDenied = {
    said: "macOS didn't let OpenBot read the saved key from the Keychain.",
    connection: "model",
  };
  for (const [name, connection, problem] of [
    [
      "an Anthropic key the provider refused",
      { provider: "anthropic", login: "api-key" },
      providerAnswer,
    ],
    [
      "an endpoint the provider refused",
      {
        provider: "openai-compatible",
        login: "endpoint",
        baseUrl: "http://127.0.0.1:4010/v1",
        model: "gpt-5.6-terra",
      },
      providerAnswer,
    ],
    [
      "a key the Keychain didn't give",
      { provider: "anthropic", login: "api-key" },
      keychainDenied,
    ],
    [
      "a Claude sign-in",
      { provider: "anthropic", login: "plan" },
      providerAnswer,
    ],
  ] as const)
    test(`Back from a failed carried AI connection says why in our words (${name})`, async () => {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 633 },
      });
      try {
        const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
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
        await open(page, "", served);
        await page.evaluate(
          ({ connection, problem }) => {
            const control = globalThis.__workbench;
            control?.setAnswer("native_operator_license_status", {
              mode: "value",
              value: { status: "valid" },
            });
            control?.setAnswer("scv1_move_carry", {
              mode: "value",
              value: { licence: null, connection },
            });
            control?.setAnswer("start_stack", { mode: "fail", problem });
          },
          { connection, problem },
        );
        const NEUTRAL_AT_START =
          "OpenBot couldn't use your saved AI connection. Select Back to check it, then try again.";
        const NEUTRAL_AT_AI =
          "OpenBot couldn't use your saved AI connection. Check it, then try again.";
        // What the page says, and whether "refused" is anywhere in it.
        const says = (sentence: string) =>
          page.evaluate(
            (sentence) => ({
              sentence: document.body.innerText.includes(sentence),
              refused: /refused/i.test(document.body.innerText),
            }),
            sentence,
          );
        // Anywhere in the page, shown or not: text, attributes, the details' folded output.
        const leaked = () =>
          page.evaluate(() =>
            document.documentElement.outerHTML.includes("RAWKEYTAIL"),
          );
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Back", exact: true })
          .waitFor({ timeout: 10_000 });
        await settled(page);
        const leakedAtStart = await leaked();
        const atStart = await says(NEUTRAL_AT_START);
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await page
          .getByRole("heading", { name: /Connect your AI|AI connection/ })
          .waitFor({ timeout: 10_000 });
        await settled(page);
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/scv1-ai-failed-back-${name.replaceAll(" ", "-")}.png`,
          });
        // In view, not only in the page: below the fold of the 1000x633 window it looked absent.
        const keyFields = await page.evaluate(
          () =>
            [...document.querySelectorAll("#key, #ekey")].filter((field) => {
              const box = field.getBoundingClientRect();
              const hit = document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              );
              return (
                box.top >= 0 &&
                box.bottom <= innerHeight &&
                hit !== null &&
                (hit === field || field.contains(hit))
              );
            }).length,
        );
        const buttons = await page.evaluate(() =>
          [...document.querySelectorAll("button")].map(
            (button) => button.textContent,
          ),
        );
        const leakedAtAi = await leaked();
        // Why, in OpenBot's own words, on the AI step too.
        const atAi = await says(NEUTRAL_AT_AI);
        console.log(
          `back from a failed AI connection (${name}): ${JSON.stringify({ keyFields, atStart, atAi, leakedAtStart, leakedAtAi, buttons })}`,
        );
        expect({ keyFields, atStart, atAi, leakedAtStart, leakedAtAi }).toEqual(
          {
            // A sign-in has no key to enter.
            keyFields: connection.login === "plan" ? 0 : 1,
            atStart: { sentence: true, refused: false },
            atAi: { sentence: true, refused: false },
            leakedAtStart: false,
            leakedAtAi: false,
          },
        );
      } finally {
        await page.close();
      }
    });

  test("the failed carried AI connection's notice stays with its own row", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 633 },
    });
    try {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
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
      await open(page, "", served);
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
          control?.setAnswer("start_stack", { mode: "fail", problem });
        },
        { problem: providerAnswer },
      );
      const NEUTRAL_AT_AI =
        "OpenBot couldn't use your saved AI connection. Check it, then try again.";
      const shown = () =>
        page.evaluate(
          (sentence) => document.body.innerText.includes(sentence),
          NEUTRAL_AT_AI,
        );
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page
        .getByRole("button", { name: "Back", exact: true })
        .waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page
        .getByRole("heading", { name: /Connect your AI|AI connection/ })
        .waitFor({ timeout: 10_000 });
      await settled(page);
      const onFailedRow = await shown();
      // Another provider: the notice is about the carried connection, not this one.
      await page
        .getByRole("button", { name: "Choose a different provider" })
        .click();
      await page
        .locator('label:has(> input[name="provider"][value="openai"])')
        .click();
      await settled(page);
      const onOtherRow = await shown();
      expect({ onFailedRow, onOtherRow }).toEqual({
        onFailedRow: true,
        onOtherRow: false,
      });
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
      expect(shown.buttons).toEqual(["Retry"]);
    } finally {
      await page.close();
    }
  });
});
