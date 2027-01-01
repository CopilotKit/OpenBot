import { describe, expect } from "bun:test";
import { setDefaultTimeout, test } from "../../tests/support/browser-test";
import type { DesktopStatus } from "./StatusWindow";
import {
  asked,
  browser,
  buildWindow,
  built,
  open,
  type Page,
  settled,
  withSetupWindow,
} from "./setupLayout.browser.harness";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

withSetupWindow();

async function requestStartInStatus(page: Page, pending: boolean) {
  await open(page, "?stopped#status");
  const app = page.getByRole("region", { name: "App" });
  await app.waitFor();
  await page.evaluate(async (pending) => {
    const control = globalThis.__workbench;
    if (!control) throw new Error("Status fixture was not loaded.");
    const stopped = (await control.call("desktop_status")) as DesktopStatus;
    control.setAnswer("desktop_status", {
      mode: "value",
      value: {
        ...stopped,
        native: true,
        engine: null,
        intelligenceStack: null,
      },
    });
    control.setAnswer(
      "start_openbot_from_status",
      pending ? { mode: "never" } : { mode: "value", value: null },
    );
    control.emit("status:refresh", null);
  }, pending);
  await settled(page);
  await app.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByText("Starting OpenBot…", { exact: true }).waitFor();
}

async function statusState(page: Page) {
  await settled(page);
  return page
    .getByRole("region", { name: "App" })
    .getByRole("button", { name: "Start", exact: true })
    .evaluate((button) => ({
      state: button.closest("section")?.querySelector(".status-state")
        ?.textContent,
      startEnabled: !(button as HTMLButtonElement).disabled,
    }));
}

/** How often the window was sent to OpenBot. */
function opened(page: Page) {
  return page.evaluate(
    () =>
      globalThis.__workbench
        ?.calls()
        .filter(({ command }) => command === "show_openbot").length ?? 0,
  );
}

async function openedTimes(page: Page, times: number) {
  for (let tries = 0; tries < 40 && (await opened(page)) < times; tries++)
    await page.waitForTimeout(100);
  expect(await opened(page)).toBe(times);
}

describe.skipIf(!asked)("native Self-Contained startup", () => {
  for (const [width, height] of [
    [375, 667],
    [430, 932],
    [1440, 900],
  ] as const) {
    test(`model selection starts owned services at ${width}x${height}`, async () => {
      // Use the desktop model chooser, then inspect the native Start screen at each size.
      const page = (await browser.newPage({
        viewport: { width: 1440, height: 900 },
      })) as Page & {
        setViewportSize(viewport: {
          width: number;
          height: number;
        }): Promise<void>;
        waitForFunction(
          predicate: () => boolean,
          arg: undefined,
          options: { timeout: number },
        ): Promise<unknown>;
      };
      const inlineStatus = await browser.newPage({
        viewport: { width, height },
      });
      const retryStatus = await browser.newPage({
        viewport: { width, height },
      });
      const askFromStatus = async () => {
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          if (!control?.listenerCount("setup:start"))
            throw new Error("The setup window is not listening for Status.");
          control.setAnswer("take_start_asked", {
            mode: "script",
            run: () => {
              control.clearAnswer("take_start_asked");
              return true;
            },
          });
          control.emit("setup:start", null);
        });
        await settled(page);
      };
      const lifecycle = () =>
        page.evaluate(() =>
          globalThis.__workbench
            ?.calls()
            .map(({ command }) => command)
            .filter((command) =>
              /^(start_stack|show_openbot|run_local_eval|set_up_local_eval|connect_local_eval)$/.test(
                command,
              ),
            ),
        );
      const statusCompletions = () =>
        page.evaluate(() =>
          (globalThis.__workbench?.calls() ?? [])
            .filter(({ command }) => command === "start_from_status_ended")
            .map(({ args }) => args?.native === true),
        );
      const relayStatusCompletions = async (status: Page, from: number) => {
        const completions = (await statusCompletions()).slice(from);
        for (const native of completions) {
          await status.evaluate((native) => {
            globalThis.__workbench?.emit(
              native ? "status:native-start-ended" : "status:refresh",
              null,
            );
          }, native);
        }
        return completions.length;
      };
      try {
        await open(page);
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          control?.setAnswer("native_operator_license_status", {
            mode: "value",
            value: { status: "valid" },
          });
          for (const legacy of [
            "run_local_eval",
            "set_up_local_eval",
            "connect_local_eval",
          ]) {
            control?.setAnswer(legacy, {
              mode: "fail",
              problem: {
                said: "Legacy setup cannot start this native installation.",
              },
            });
          }
          control?.setAnswer("start_stack", { mode: "never" });
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        // A license already held passes the Account step straight through, to Connect your AI.
        await page
          .getByRole("heading", { name: "Connect your AI" })
          .waitFor({ timeout: 4_000 });
        console.log("Actual renderer displayed model setup.");
        await askFromStatus();
        expect(await statusCompletions()).toEqual([true]);
        expect(await lifecycle()).toEqual([]);
        await page
          .getByText("Anthropic", { exact: true })
          .waitFor({ timeout: 4_000 });
        await page.getByText("Anthropic", { exact: true }).click();
        await page
          .getByRole("tab", { name: "Use an API key", exact: true })
          .waitFor({ timeout: 4_000 });
        await page
          .getByRole("tab", { name: "Use an API key", exact: true })
          .click();
        await page
          .getByLabel("Anthropic API key", { exact: true })
          .waitFor({ timeout: 4_000 });
        await page
          .getByLabel("Anthropic API key", { exact: true })
          .fill("isolated-model-fixture");
        await page
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        console.log("Actual renderer accepted model choice.");
        try {
          await page
            .getByText("Starting the local services…", {
              exact: true,
            })
            .waitFor({ timeout: 5_000 });
        } catch (error) {
          const commands = await page.evaluate(() =>
            globalThis.__workbench
              ?.calls()
              .map(({ command }) => command)
              .filter((command) =>
                /engine|local_eval|start_stack/.test(command),
              ),
          );
          throw new Error(
            `Native Start did not appear. Runtime commands: ${commands?.join(", ")}`,
            { cause: error },
          );
        }

        const calls = await page.evaluate(() =>
          globalThis.__workbench
            ?.calls()
            .filter(({ command }) => command === "start_stack"),
        );
        expect(calls).toHaveLength(1);
        expect(calls?.[0]?.args).toMatchObject({
          root: expect.any(String),
          apiUrl: "",
          gatewayWsUrl: "",
          model: { provider: "anthropic", login: "api-key" },
        });
        expect(
          await page.getByText("OpenBot’s local services are running.").count(),
        ).toBe(0);
        await page.setViewportSize({ width, height });
        await settled(page);
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-start-${width}x${height}.png`,
          });

        const inlineFrom = (await statusCompletions()).length;
        await requestStartInStatus(inlineStatus, false);
        await askFromStatus();
        expect(await lifecycle()).toEqual(["start_stack"]);
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", {
            mode: "fail",
            problem: { said: "The owned service could not start." },
          });
        });
        await page
          .getByText("The owned service could not start.", {
            exact: true,
          })
          .waitFor();
        const inlineCompletions = await relayStatusCompletions(
          inlineStatus,
          inlineFrom,
        );
        const inlineResult = await statusState(inlineStatus);
        expect(
          await page.getByText("OpenBot’s local services are running.").count(),
        ).toBe(0);
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", { mode: "never" });
        });
        const retryFrom = (await statusCompletions()).length;
        await requestStartInStatus(retryStatus, true);
        await askFromStatus();
        await page.waitForFunction(
          () => {
            const calls = globalThis.__workbench?.calls() ?? [];
            return (
              calls.filter(({ command }) => command === "start_stack").length >
                1 ||
              calls.some(({ command }) => command === "set_up_local_eval")
            );
          },
          undefined,
          { timeout: 4_000 },
        );
        await askFromStatus();
        expect(await lifecycle()).toEqual(["start_stack", "start_stack"]);
        await retryStatus.evaluate(() => {
          globalThis.__workbench?.emit("status:refresh", null);
        });
        const unrelatedRefresh = await statusState(retryStatus);
        expect(
          await page.evaluate(() =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "start_stack")
              .map(({ args }) => args),
          ),
        ).toEqual([calls?.[0]?.args, calls?.[0]?.args]);
        expect((await statusCompletions()).slice(retryFrom)).toEqual([]);
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", {
            mode: "fail",
            problem: { said: "The Status retry could not start." },
          });
        });
        await page.getByText("The Status retry could not start.").waitFor();
        const earlyCompletions = await relayStatusCompletions(
          retryStatus,
          retryFrom,
        );
        await retryStatus.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_openbot_from_status", {
            mode: "value",
            value: null,
          });
        });
        const earlyResult = await statusState(retryStatus);
        expect({
          inlineCompletions,
          inlineResult,
          unrelatedRefresh,
          earlyCompletions,
          earlyResult,
        }).toEqual({
          inlineCompletions: 1,
          inlineResult: { state: "Stopped", startEnabled: true },
          unrelatedRefresh: { state: "Starting", startEnabled: false },
          earlyCompletions: 1,
          earlyResult: { state: "Stopped", startEnabled: true },
        });
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", {
            mode: "value",
            value: null,
          });
        });
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await page
          .getByText("OpenBot’s local services are running.", {
            exact: true,
          })
          .waitFor();
        expect(
          await page.evaluate(() =>
            globalThis.__workbench
              ?.calls()
              .some(({ command }) => command === "show_openbot"),
          ),
        ).toBe(false);

        await settled(page);
        if (shots)
          await page.screenshot({
            path: `${shots}/native-ready-${width}x${height}.png`,
          });
        const openOpenBot = page.getByRole("button", {
          name: "Open OpenBot",
          exact: true,
        });
        await openOpenBot.waitFor({ timeout: 4_000 });
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("show_openbot", {
            mode: "fail",
            problem: { said: "The window could not open." },
          });
        });
        await openOpenBot.click();
        const openFailure = page.getByText("The window could not open.", {
          exact: true,
        });
        await openFailure.waitFor({ timeout: 4_000 });
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("show_openbot", {
            mode: "value",
            value: null,
          });
        });
        await openOpenBot.click();
        await openFailure.waitFor({ state: "hidden", timeout: 4_000 });
        await page.waitForFunction(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "show_openbot").length === 2,
          undefined,
          { timeout: 4_000 },
        );
        expect(await lifecycle()).toEqual([
          "start_stack",
          "start_stack",
          "start_stack",
          "show_openbot",
          "show_openbot",
        ]);
      } finally {
        await Promise.all([
          page.close(),
          inlineStatus.close(),
          retryStatus.close(),
        ]);
      }
    }, 30_000);
  }

  /*
   * The AI choice is recorded before native Start runs (`record_ai_connection_chosen`). Seen in
   * review: while that call was out, the window showed Regular's connect screen, with Regular's
   * own actions, and a call that never answered left it there.
   */
  test("the native Start screen shows while the AI choice is recorded", async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        const control = globalThis.__workbench;
        control?.setAnswer("native_operator_license_status", {
          mode: "value",
          value: { status: "valid" },
        });
        control?.setAnswer("record_ai_connection_chosen", { mode: "never" });
        control?.setAnswer("start_stack", { mode: "never" });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page.getByText("Anthropic", { exact: true }).click();
      await page
        .getByRole("tab", { name: "Use an API key", exact: true })
        .click();
      await page
        .getByLabel("Anthropic API key", { exact: true })
        .fill("isolated-model-fixture");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page
        .getByRole("heading", { name: "Finishing setup" })
        .waitFor({ timeout: 2_000 });
      await page
        .getByText("Starting the local services…", { exact: true })
        .waitFor({ timeout: 2_000 });
      await settled(page);
      const heading = await page.evaluate(
        () => document.querySelector("h1")?.textContent ?? null,
      );
      const starts = () =>
        page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "start_stack").length,
        );
      expect({ heading, starts: await starts() }).toEqual({
        heading: "Finishing setup",
        starts: 0,
      });
      // Recorded: Start runs, on the same screen.
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("record_ai_connection_chosen", {
          mode: "value",
          value: null,
        });
      });
      await page.waitForTimeout(200);
      expect(await starts()).toBe(1);
      await page
        .getByText("Starting the local services…", { exact: true })
        .waitFor({ timeout: 2_000 });
    } finally {
      await page.close();
    }
  }, 30_000);

  // The same window from a native build, which leaves Regular's own setup out (`nativeBuild.ts`).
  for (const native of [false, true])
    test(`Status Start after the services stopped starts them again${native ? " in a native build" : ""}`, async () => {
      const served = native
        ? await buildWindow({ VITE_OPENBOT_NATIVE: "true" })
        : built;
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      const status = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      const starts = () =>
        page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "start_stack").length,
        );
      try {
        await open(page, "", served);
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          control?.setAnswer("native_operator_license_status", {
            mode: "value",
            value: { status: "valid" },
          });
          control?.setAnswer("start_stack", { mode: "value", value: null });
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        // A license already held passes the Account step straight through.
        await page.getByText("Anthropic", { exact: true }).click();
        await page
          .getByRole("tab", { name: "Use an API key", exact: true })
          .click();
        await page
          .getByLabel("Anthropic API key", { exact: true })
          .fill("isolated-model-fixture");
        await page
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Open OpenBot", exact: true })
          .waitFor({ timeout: 4_000 });
        expect(await starts()).toBe(1);
        // A first run waits for the press, for longer than the fade before OpenBot opens.
        await page.waitForTimeout(600);
        expect(await opened(page)).toBe(0);

        // The services stopped: the Status window says Stopped and offers Start.
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", { mode: "never" });
        });
        await requestStartInStatus(status, false);
        // The shell hands the Status window's Start to the setup window.
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          control?.setAnswer("take_start_asked", {
            mode: "script",
            run: () => {
              control.clearAnswer("take_start_asked");
              return true;
            },
          });
          control?.emit("setup:start", null);
        });
        await settled(page);
        const progress = await page
          .getByText("Starting the local services…", { exact: true })
          .count();
        console.log(
          `Second Start from Status: start_stack calls ${await starts()}, progress shown ${progress > 0}`,
        );
        expect(await starts()).toBe(2);
        expect(progress).toBe(1);

        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", {
            mode: "value",
            value: null,
          });
        });
        await page
          .getByRole("button", { name: "Open OpenBot", exact: true })
          .waitFor({ timeout: 4_000 });
        expect(await starts()).toBe(2);
        // Started here before, so this Start opens OpenBot by itself.
        await openedTimes(page, 1);
      } finally {
        await Promise.all([page.close(), status.close()]);
      }
    }, 30_000);

  /*
   * A native build relaunched over an installation it set up and started before: it starts again by
   * itself, through its own Start. And one whose last run stopped says why, with a way to start it.
   * Seen in review: both sat on "Getting OpenBot ready" with nothing to press.
   */
  describe("a native build relaunched over its installation", () => {
    const relaunch = (lastFailure: string | null, answers = "") => `
      let control;
      Object.defineProperty(globalThis, "__workbench", {
        configurable: true,
        get: () => control,
        set: (next) => {
          control = next;
          next.setAnswer("already_configured", {
            mode: "value",
            value: {
              values: {},
              saved: {
                modelApiKeys: { openai: true, anthropic: false },
                modelSessions: {},
                model: "open-ai-api-key",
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
          });
          next.setAnswer("start_stack", { mode: "never" });
          ${
            lastFailure === null
              ? ""
              : `next.setAnswer("last_failure", {
            mode: "value",
            value: { said: ${JSON.stringify(lastFailure)} },
          });`
          }
          ${answers}
        },
      });
    `;
    const starts = (page: Page) =>
      page.evaluate(
        () =>
          globalThis.__workbench
            ?.calls()
            .filter(({ command }) => command === "start_stack").length ?? 0,
      );

    test("starts again by itself", async () => {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await page.addInitScript(relaunch(null));
        await open(page, "", served);
        await page
          .getByText("Starting the local services…", { exact: true })
          .waitFor({ timeout: 6_000 });
        await settled(page);
        expect(await starts(page)).toBe(1);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("after a run that stopped, says why and starts on Start", async () => {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await page.addInitScript(relaunch("OpenBot stopped unexpectedly."));
        await open(page, "", served);
        await page
          .getByText("OpenBot stopped unexpectedly.", { exact: true })
          .waitFor({ timeout: 6_000 });
        // An interrupted run waits for the person: nothing started by itself.
        expect(await starts(page)).toBe(0);
        await page
          .getByRole("button", { name: "Start OpenBot", exact: true })
          .click();
        await page
          .getByText("Starting the local services…", { exact: true })
          .waitFor({ timeout: 6_000 });
        await settled(page);
        expect(await starts(page)).toBe(1);
      } finally {
        await page.close();
      }
    }, 30_000);

    /*
     * Every later Start stopped at Finishing setup until the person pressed Open OpenBot, where
     * Regular waits for that press on a first run only.
     */
    test("opens OpenBot by itself, and says why with the button when it can't", async () => {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      const starting = page.getByText("Starting the local services…", {
        exact: true,
      });
      const servicesStart = () =>
        page.evaluate(() => {
          globalThis.__workbench?.setAnswer("start_stack", {
            mode: "value",
            value: null,
          });
        });
      try {
        await page.addInitScript(relaunch(null));
        await open(page, "", served);
        await starting.waitFor({ timeout: 6_000 });
        expect(await opened(page)).toBe(0);
        await servicesStart();
        await openedTimes(page, 1);

        // Started again from the Status window, and this time the window can't open.
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          control?.setAnswer("start_stack", { mode: "never" });
          control?.setAnswer("show_openbot", {
            mode: "fail",
            problem: { said: "The window could not open." },
          });
          control?.setAnswer("take_start_asked", {
            mode: "script",
            run: () => {
              control.clearAnswer("take_start_asked");
              return true;
            },
          });
          control?.emit("setup:start", null);
        });
        await starting.waitFor({ timeout: 4_000 });
        await servicesStart();
        await page
          .getByText("The window could not open.", { exact: true })
          .waitFor({ timeout: 4_000 });
        expect(await opened(page)).toBe(2);
        expect(await starts(page)).toBe(2);

        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("show_openbot", {
            mode: "value",
            value: null,
          });
        });
        await page
          .getByRole("button", { name: "Open OpenBot", exact: true })
          .click();
        await openedTimes(page, 3);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("with an earlier OpenBot here, a Start that failed offers it beside Retry", async () => {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const failing = `
          next.setAnswer("scv1_can_go_back", { mode: "value", value: true });
          next.setAnswer("start_stack", {
            mode: "fail",
            problem: { said: "The services could not start." },
          });
        `;
        await page.addInitScript(relaunch(null, failing));
        await open(page, "", served);
        await page
          .getByRole("button", { name: "Use the earlier version" })
          .waitFor({ timeout: 6_000 });
        expect(
          await page
            .getByRole("button", { name: "Retry", exact: true })
            .count(),
        ).toBe(1);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("with an earlier OpenBot still to move, shows the move and doesn't open OpenBot", async () => {
      const served = await buildWindow({ VITE_OPENBOT_NATIVE: "true" });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const earlier = `
          next.setAnswer("scv1_found", { mode: "value", value: true });
          next.setAnswer("scv1_move_pending", {
            mode: "value",
            value: { root: "/Users/you/OpenBot" },
          });
          next.setAnswer("scv1_move_run", { mode: "never" });
          next.setAnswer("start_stack", { mode: "value", value: null });
        `;
        await page.addInitScript(relaunch(null, earlier));
        await open(page, "", served);
        await page
          .getByRole("heading", { name: "Moving your earlier OpenBot here" })
          .waitFor({ timeout: 6_000 });
        // Longer than setup takes to fade before it opens OpenBot (`handover.fadeMs`).
        await page.waitForTimeout(600);
        expect(await starts(page)).toBe(1);
        expect(await opened(page)).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);
  });
});

describe.skipIf(!asked)("Self-Contained welcome disk guidance", () => {
  for (const [width, height] of [
    [375, 667],
    [430, 932],
    [1440, 900],
  ] as const) {
    for (const [mode, nativeMacFreshSetup, userAgent, expected] of [
      [
        "native Mac",
        true,
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        "10 GB of free disk space for setup",
      ],
      [
        "stock Mac",
        false,
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        "20 GB of free disk space",
      ],
      [
        "Windows",
        false,
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "20 GB of free disk space",
      ],
    ] as const) {
      test(`${mode} at ${width}x${height}`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          userAgent,
        });
        try {
          if (nativeMacFreshSetup) {
            await page.addInitScript(`
              let control;
              Object.defineProperty(globalThis, "__workbench", {
                configurable: true,
                get: () => control,
                set: (next) => {
                  control = next;
                  next.setAnswer("already_configured", {
                    mode: "value",
                    value: {
                      values: {},
                      saved: { modelApiKeys: {}, modelSessions: {} },
                      nativeMacFreshSetup: true,
                    },
                  });
                },
              });
            `);
          }
          await open(page);
          const needs = page.getByRole("region", {
            name: "What this computer needs",
          });
          await needs.waitFor();
          const disk = page.locator(".needs-list li", {
            hasText: "free disk space",
          });
          const guidance = await disk.textContent();
          if (process.env.OPENBOT_DISK_GUIDANCE_SCREENSHOTS) {
            await settled(page);
            await disk.evaluate((row) =>
              row.scrollIntoView({ block: "nearest" }),
            );
            await page.screenshot({
              path: `${process.env.OPENBOT_DISK_GUIDANCE_SCREENSHOTS}/${mode.replace(" ", "-")}-${width}x${height}.png`,
            });
          }
          console.log(`${mode} ${width}x${height}: ${guidance}`);
          expect(guidance).toBe(expected);
        } finally {
          await page.close();
        }
      });

      /*
       * Settings' "choose where OpenBot runs" over a setup that resumes past the first screen shows
       * the same choice from another branch of App. It must say the same disk figure.
       */
      test(`${mode} choosing again from Settings at ${width}x${height}`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          userAgent,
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
                  value: { mode: "local", address: null, signedIn: false },
                });
                next.setAnswer("take_connection_notice", {
                  mode: "value",
                  value: { kind: "choose", message: null },
                });
                next.setAnswer("already_configured", {
                  mode: "value",
                  value: {
                    values: {},
                    saved: {
                      modelApiKeys: { openai: true, anthropic: false },
                      modelSessions: {},
                      model: "open-ai-api-key",
                    },
                    launch: { harness: { id: "langgraph" } },
                    localEval: {
                      stack: "local-abc123",
                      ownership: "created",
                      phase: "installed",
                      connected: true,
                    },
                    ${nativeMacFreshSetup ? "nativeMacFreshSetup: true," : ""}
                  },
                });
              },
            });
          `);
          await open(page);
          const needs = page.getByRole("region", {
            name: "What this computer needs",
          });
          await needs.waitFor();
          // The resuming variant of the first screen: the choice asked for from Settings.
          await page.getByRole("button", { name: "Continue" }).waitFor();
          const disk = page.locator(".needs-list li", {
            hasText: "free disk space",
          });
          const guidance = await disk.textContent();
          if (process.env.OPENBOT_DISK_GUIDANCE_SCREENSHOTS) {
            await settled(page);
            await disk.evaluate((row) =>
              row.scrollIntoView({ block: "nearest" }),
            );
            await page.screenshot({
              path: `${process.env.OPENBOT_DISK_GUIDANCE_SCREENSHOTS}/choosing-${mode.replace(" ", "-")}-${width}x${height}.png`,
            });
          }
          console.log(`choosing ${mode} ${width}x${height}: ${guidance}`);
          expect(guidance).toBe(expected);
        } finally {
          await page.close();
        }
      });

      /*
       * Away from a saved connection, picking this computer shows what it needs above the Continue
       * that switches. That Continue starts the same setup as a first run, so the figure is the same.
       */
      test(`${mode} switching from a saved connection at ${width}x${height}`, async () => {
        const page = await browser.newPage({
          viewport: { width, height },
          userAgent,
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
                  value: {
                    mode: "connected",
                    address: "https://openbot.example.com",
                    signedIn: false,
                  },
                });
                next.setAnswer("take_connection_notice", {
                  mode: "value",
                  value: null,
                });
                next.setAnswer("already_configured", {
                  mode: "value",
                  value: {
                    values: {},
                    saved: { modelApiKeys: {}, modelSessions: {} },
                    ${nativeMacFreshSetup ? "nativeMacFreshSetup: true," : ""}
                  },
                });
              },
            });
            // Every disk figure the page ever shows, from its first paint: a wrong one for a
            // single frame counts.
            globalThis.__diskShown = [];
            new MutationObserver(() => {
              for (const row of document.querySelectorAll(".needs-list li")) {
                const said = row.textContent ?? "";
                const shown = globalThis.__diskShown;
                if (said.includes("free disk space") && shown.at(-1) !== said)
                  shown.push(said);
              }
            }).observe(document, {
              childList: true,
              subtree: true,
              characterData: true,
            });
          `);
          await open(page);
          await page
            .locator('input[name="hosting"][value="this-computer"]')
            .click();
          const needs = page.getByRole("region", {
            name: "What this computer needs",
          });
          await needs.waitFor();
          // The switching variant: Continue signs out of the saved connection first.
          await page.getByRole("button", { name: "Continue" }).waitFor();
          const disk = page.locator(".needs-list li", {
            hasText: "free disk space",
          });
          // What the switch would set up is read once this computer is picked: it must land.
          await page
            .locator(".needs-list li", { hasText: expected })
            .waitFor({ timeout: 4_000 });
          await settled(page);
          const shown = await page.evaluate(
            () => (globalThis as { __diskShown?: string[] }).__diskShown,
          );
          console.log(
            `switching ${mode} ${width}x${height} shown: ${JSON.stringify(shown)}`,
          );
          // Only ever the right figure: never the other one first.
          expect(shown).toEqual([expected]);
          const guidance = await disk.textContent();
          if (process.env.OPENBOT_DISK_GUIDANCE_SCREENSHOTS) {
            await disk.evaluate((row) =>
              row.scrollIntoView({ block: "nearest" }),
            );
            await page.screenshot({
              path: `${process.env.OPENBOT_DISK_GUIDANCE_SCREENSHOTS}/switching-${mode.replace(" ", "-")}-${width}x${height}.png`,
            });
          }
          console.log(`switching ${mode} ${width}x${height}: ${guidance}`);
          expect(guidance).toBe(expected);
        } finally {
          await page.close();
        }
      });
    }
  }
});
