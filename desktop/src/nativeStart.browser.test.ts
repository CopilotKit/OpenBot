import { describe, expect, test } from "bun:test";
import {
    asked,
    browser,
    open,
    type Page,
    settled,
    withSetupWindow,
} from "./setupLayout.browser.harness";

withSetupWindow();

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
                await page
                    .getByText("Deployment license verified.", { exact: true })
                    .waitFor({ timeout: 4_000 });
                console.log(
                    "Actual renderer displayed verified native account.",
                );
                await page
                    .getByRole("button", { name: "Continue", exact: true })
                    .click();
                await page
                    .getByRole("heading", { name: "Connect your AI" })
                    .waitFor({ timeout: 4_000 });
                console.log("Actual renderer displayed model setup.");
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
                const legacy = await page.evaluate(
                    () =>
                        globalThis.__workbench
                            ?.calls()
                            .filter(({ command }) =>
                                /^(run_local_eval|set_up_local_eval|connect_local_eval)$/.test(
                                    command,
                                ),
                            ).length,
                );
                expect(legacy).toBe(0);
                expect(
                    await page
                        .getByText("OpenBot’s local services are running.")
                        .count(),
                ).toBe(0);
                await page.setViewportSize({ width, height });
                await settled(page);
                const shots = process.env.OPENBOT_APP_SHOTS;
                if (shots)
                    await page.screenshot({
                        path: `${shots}/native-start-${width}x${height}.png`,
                    });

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
                expect(
                    await page
                        .getByText("OpenBot’s local services are running.")
                        .count(),
                ).toBe(0);
                await page.evaluate(() => {
                    globalThis.__workbench?.setAnswer("start_stack", {
                        mode: "value",
                        value: null,
                    });
                });
                await page
                    .getByRole("button", { name: "Retry", exact: true })
                    .click();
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
                            .filter(({ command }) => command === "show_openbot")
                            .length === 2,
                    undefined,
                    { timeout: 4_000 },
                );
                const lifecycle = await page.evaluate(() =>
                    globalThis.__workbench
                        ?.calls()
                        .map(({ command }) => command)
                        .filter((command) =>
                            /^(start_stack|show_openbot)$/.test(command),
                        ),
                );
                expect(lifecycle).toEqual([
                    "start_stack",
                    "start_stack",
                    "show_openbot",
                    "show_openbot",
                ]);
            } finally {
                await page.close();
            }
        }, 30_000);
    }
});
