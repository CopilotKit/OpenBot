import { describe, expect, test } from "bun:test";
import {
    asked,
    browser,
    open,
    settled,
    withSetupWindow,
} from "./setupLayout.browser.harness";

withSetupWindow();

describe.skipIf(!asked)("the native Self-Contained license step", () => {
    for (const [width, height, colorScheme] of [
        [375, 667, "light"],
        [430, 932, "light"],
        [1440, 900, "light"],
        [1440, 900, "dark"],
    ] as const) {
        test(`imports a license and continues from ${width}x${height} (${colorScheme})`, async () => {
            const page = await browser.newPage({
                viewport: { width, height },
                colorScheme,
            });
            try {
                await open(page);
                await page.evaluate(() => {
                    globalThis.__workbench?.setAnswer(
                        "native_operator_license_status",
                        {
                            mode: "value",
                            value: { status: "missing" },
                        },
                    );
                    globalThis.__workbench?.setAnswer(
                        "native_operator_license_import",
                        {
                            mode: "value",
                            value: {
                                status: "valid",
                                expiresAt: "2040-02-01T00:00:00Z",
                            },
                        },
                    );
                });
                await page
                    .getByRole("button", { name: "Install", exact: true })
                    .click();
                await page
                    .getByRole("heading", { name: "Deployment license" })
                    .waitFor();
                const field = page.getByLabel("Operator-issued license", {
                    exact: true,
                });
                expect(
                    await field.evaluate(
                        (element) => (element as HTMLInputElement).type,
                    ),
                ).toBe("password");
                await settled(page);
                const screenshots = process.env.OPENBOT_APP_SHOTS;
                if (screenshots) {
                    await page.screenshot({
                        path: `${screenshots}/native-license-${width}x${height}-${colorScheme}.png`,
                    });
                }
                await field.fill("isolated-browser-fixture");
                await page
                    .getByRole("button", { name: "Import license" })
                    .click();
                await page
                    .getByText("Deployment license verified.", { exact: true })
                    .waitFor();
                expect(
                    await field.evaluate(
                        (element) => (element as HTMLInputElement).value,
                    ),
                ).toBe("");
                const call = await page.evaluate(
                    () =>
                        globalThis.__workbench
                            ?.calls()
                            .find(
                                ({ command }) =>
                                    command ===
                                    "native_operator_license_import",
                            )?.args,
                );
                expect(call).toEqual({ token: "isolated-browser-fixture" });
                await page.getByRole("button", { name: "Continue" }).click();
                await page
                    .getByRole("heading", { name: "Connect your AI" })
                    .waitFor();
            } finally {
                await page.close();
            }
        }, 30_000);
    }
    for (const legacy of ["ordinary", "older shell"]) {
        test(`${legacy} setup keeps the existing account flow`, async () => {
            const page = await browser.newPage({
                viewport: { width: 900, height: 750 },
            });
            try {
                await open(page);
                await page.evaluate((older) => {
                    globalThis.__workbench?.setAnswer(
                        "native_operator_license_status",
                        older
                            ? {
                                  mode: "script",
                                  run() {
                                      throw "Command native_operator_license_status not found";
                                  },
                              }
                            : { mode: "value", value: null },
                    );
                }, legacy === "older shell");
                await page
                    .getByRole("button", { name: "Install", exact: true })
                    .click();
                await page
                    .getByRole("heading", { name: "Connect your AI" })
                    .waitFor();
                expect(
                    await page
                        .getByLabel("Operator-issued license", { exact: true })
                        .count(),
                ).toBe(0);
                expect(
                    await page.evaluate(() =>
                        globalThis.__workbench
                            ?.calls()
                            .some(
                                ({ command }) =>
                                    command ===
                                    "native_operator_license_import",
                            ),
                    ),
                ).toBe(false);
            } finally {
                await page.close();
            }
        }, 30_000);
    }

    test("the connected path never requests an operator license", async () => {
        const page = await browser.newPage({
            viewport: { width: 900, height: 750 },
        });
        try {
            await open(page);
            await page.evaluate(() => {
                globalThis.__workbench?.setAnswer(
                    "native_operator_license_status",
                    {
                        mode: "value",
                        value: { status: "missing" },
                    },
                );
            });
            await page.getByRole("button", { name: "Connect to it" }).click();
            await page
                .getByLabel("Your company's OpenBot address", { exact: true })
                .waitFor();
            expect(
                await page
                    .getByLabel("Operator-issued license", { exact: true })
                    .count(),
            ).toBe(0);
            expect(
                await page.evaluate(() =>
                    globalThis.__workbench
                        ?.calls()
                        .some(
                            ({ command }) =>
                                command === "native_operator_license_status",
                        ),
                ),
            ).toBe(false);
        } finally {
            await page.close();
        }
    }, 30_000);
});
