import { describe, expect } from "bun:test";
import { test } from "../../tests/support/browser-test";
import {
  asked,
  browser,
  open,
  settled,
  withSetupWindow,
} from "./setupLayout.browser.harness";

withSetupWindow();

/** What the window shows now: its headings, buttons, problems and status lines, and the field. */
async function shown(page: Awaited<ReturnType<typeof browser.newPage>>) {
  return page.evaluate(() => {
    const texts = (selector: string) =>
      [...document.querySelectorAll(selector)].map(
        (element) => element.textContent,
      );
    return {
      headings: texts("h1, h2"),
      buttons: texts("button"),
      statusLines: texts('[role="status"]'),
      licenseField: texts("#native-operator-license").length,
      statusReads: globalThis.__workbench
        ?.calls()
        .filter(({ command }) => command === "native_operator_license_status")
        .length,
    };
  });
}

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
          globalThis.__workbench?.setAnswer("native_operator_license_status", {
            mode: "value",
            value: { status: "missing" },
          });
          globalThis.__workbench?.setAnswer("native_operator_license_import", {
            mode: "value",
            value: {
              status: "valid",
              expiresAt: "2040-02-01T00:00:00Z",
            },
          });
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
          await field.evaluate((element) => (element as HTMLInputElement).type),
        ).toBe("password");
        await settled(page);
        const screenshots = process.env.OPENBOT_APP_SHOTS;
        if (screenshots) {
          await page.screenshot({
            path: `${screenshots}/native-license-${width}x${height}-${colorScheme}.png`,
          });
        }
        await field.fill("isolated-browser-fixture");
        await page.getByRole("button", { name: "Import license" }).click();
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
                ({ command }) => command === "native_operator_license_import",
              )?.args,
        );
        expect(call).toEqual({ token: "isolated-browser-fixture" });
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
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
        // Every heading the page ever shows, from its first paint: the license screen for a
        // single frame counts.
        await page.addInitScript(`
          globalThis.__headings = [];
          new MutationObserver(() => {
            for (const heading of document.querySelectorAll("h1, h2")) {
              const said = heading.textContent ?? "";
              if (!globalThis.__headings.includes(said))
                globalThis.__headings.push(said);
            }
          }).observe(document, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        `);
        await open(page);
        // The shell answers late, as a real IPC round trip does.
        await page.evaluate((older) => {
          globalThis.__workbench?.setAnswer(
            "native_operator_license_status",
            older
              ? {
                  mode: "script",
                  run: () =>
                    new Promise((_, reject) =>
                      setTimeout(
                        () =>
                          reject(
                            "Command native_operator_license_status not found",
                          ),
                        500,
                      ),
                    ),
                }
              : { mode: "delay", ms: 500, value: null },
          );
        }, legacy === "older shell");
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
        const headings = await page.evaluate(
          () => (globalThis as { __headings?: string[] }).__headings,
        );
        console.log(`${legacy} headings shown: ${JSON.stringify(headings)}`);
        expect(headings).toContain("Connect your AI");
        expect(headings).not.toContain("Deployment license");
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
                ({ command }) => command === "native_operator_license_import",
              ),
          ),
        ).toBe(false);
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  test("a status read that keeps failing offers Retry, and a good read clears the problem", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      // The shell's status read fails with a real problem until the test repairs it.
      await page.evaluate(() => {
        const shell = globalThis as { __statusBroken?: boolean };
        shell.__statusBroken = true;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () =>
            shell.__statusBroken
              ? Promise.reject({ said: "The license store could not be read." })
              : { status: "missing" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const failure = page.getByText("The license store could not be read.", {
        exact: true,
      });
      await failure.waitFor();
      await settled(page);
      console.log(
        `after a failed status read: ${JSON.stringify(await shown(page))}`,
      );
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor({ timeout: 5_000 });
      await page.evaluate(() => {
        (globalThis as { __statusBroken?: boolean }).__statusBroken = false;
      });
      await retry.click();
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      expect(await failure.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a status problem from a failed preparation clears when Retry preparation runs", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        // The first preparation fails; the next one takes a moment and succeeds.
        let prepared = 0;
        globalThis.__workbench?.setAnswer("prepare_installation", {
          mode: "script",
          run: () => {
            prepared += 1;
            if (prepared === 1)
              return Promise.reject({ said: "Preparation broke." });
            return new Promise((resolve) =>
              setTimeout(() => resolve(null), 1_500),
            );
          },
        });
        // The status read follows the latest preparation, as the shell's does: preparing while it
        // runs, a real problem after it failed, missing once it completed.
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            const latest = globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "prepare_installation")
              .at(-1);
            if (!latest?.settled) return { status: "preparing" };
            if (latest.settled === "rejected")
              return Promise.reject({
                said: "The license store could not be read.",
              });
            return { status: "missing" };
          },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const failure = page.getByText("The license store could not be read.", {
        exact: true,
      });
      await failure.waitFor();
      await page.getByRole("button", { name: "Retry preparation" }).click();
      await settled(page);
      console.log(
        `while preparation runs again: ${JSON.stringify(await shown(page))}`,
      );
      await page
        .getByText("Preparing the local installation…", { exact: true })
        .waitFor({ timeout: 5_000 });
      expect(await failure.count()).toBe(0);
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      expect(await failure.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a status read that never answers offers Retry, never the license screen", async () => {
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
        }).observe(document, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      `);
      await open(page);
      // The status read hangs until the test repairs the shell.
      await page.evaluate(() => {
        const shell = globalThis as { __statusHung?: boolean };
        shell.__statusHung = true;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () =>
            shell.__statusHung ? new Promise(() => {}) : { status: "missing" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      try {
        await retry.waitFor({ timeout: 20_000 });
      } finally {
        console.log(
          `while the status read hangs: ${JSON.stringify(await shown(page))}`,
        );
      }
      expect(
        await page.evaluate(
          () => (globalThis as { __headings?: string[] }).__headings,
        ),
      ).not.toContain("Deployment license");
      await page.evaluate(() => {
        (globalThis as { __statusHung?: boolean }).__statusHung = false;
      });
      await retry.click();
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a later status read that never answers still offers Retry", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        const shell = globalThis as { __statusHung?: boolean };
        shell.__statusHung = true;
        globalThis.__workbench?.setAnswer("prepare_installation", {
          mode: "script",
          run: () =>
            new Promise((resolve) => setTimeout(() => resolve(null), 1_500)),
        });
        // As the real shell does, the read answers "preparing" while preparation runs. It then
        // goes silent for the read that follows preparation, until the test repairs it.
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            const latest = globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "prepare_installation")
              .at(-1);
            if (!latest?.settled) return { status: "preparing" };
            return shell.__statusHung
              ? new Promise(() => {})
              : { status: "missing" };
          },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const silence = page.getByText(
        "OpenBot did not hear back from the local installation.",
        { exact: true },
      );
      await silence.waitFor({ timeout: 20_000 });
      await settled(page);
      console.log(
        `after the later read went silent: ${JSON.stringify(await shown(page))}`,
      );
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor({ timeout: 2_000 });
      // The last answer was "preparing", so there is nothing to import yet: only Retry.
      const field = page.getByLabel("Operator-issued license", { exact: true });
      expect(await field.count()).toBe(0);
      await page.evaluate(() => {
        (globalThis as { __statusHung?: boolean }).__statusHung = false;
      });
      await retry.click();
      await silence.waitFor({ state: "hidden", timeout: 5_000 });
      await field.waitFor();
      expect(await retry.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 45_000);

  for (const late of ["answers late", "never answers"] as const) {
    test(`an import is not undone by a status read that ${late}`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        await open(page);
        await page.evaluate((hang) => {
          const shell = globalThis as { __laterRead?: boolean };
          globalThis.__workbench?.setAnswer("prepare_installation", {
            mode: "script",
            run: () =>
              new Promise((resolve) => setTimeout(() => resolve(null), 1_500)),
          });
          // An installation prepared in an earlier session: the shell answers "missing" at once,
          // even while preparation runs again. The read that follows preparation is still in
          // flight when the person imports: it answers with the old status later, or never.
          let reads = 0;
          globalThis.__workbench?.setAnswer("native_operator_license_status", {
            mode: "script",
            run: () => {
              reads += 1;
              if (reads === 1) return { status: "missing" };
              shell.__laterRead = true;
              return hang
                ? new Promise(() => {})
                : new Promise((resolve) =>
                    setTimeout(() => resolve({ status: "missing" }), 3_000),
                  );
            },
          });
          globalThis.__workbench?.setAnswer("native_operator_license_import", {
            mode: "value",
            value: { status: "valid", expiresAt: "2040-02-01T00:00:00Z" },
          });
        }, late === "never answers");
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        const field = page.getByLabel("Operator-issued license", {
          exact: true,
        });
        await field.waitFor();
        // Import once preparation has finished and the read that follows it is in flight.
        for (let waited = 0; waited < 10_000; waited += 100) {
          if (
            await page.evaluate(
              () =>
                (globalThis as { __laterRead?: boolean }).__laterRead &&
                globalThis.__workbench
                  ?.calls()
                  .some(
                    ({ command, settled }) =>
                      command === "prepare_installation" && settled,
                  ),
            )
          )
            break;
          await page.waitForTimeout(100);
        }
        await field.fill("isolated-browser-fixture");
        await page.getByRole("button", { name: "Import license" }).click();
        await page
          .getByText("Deployment license verified.", { exact: true })
          .waitFor();
        // Past the late answer, and past the stale read's own 10-second wait.
        await page.waitForTimeout(late === "never answers" ? 11_000 : 4_000);
        const after = await shown(page);
        console.log(`after the stale read (${late}): ${JSON.stringify(after)}`);
        expect(after.statusLines).toContain("Deployment license verified.");
        expect(after.buttons).toContain("Continue");
        expect(after.buttons).not.toContain("Retry");
        expect(
          await page
            .getByText(
              "OpenBot did not hear back from the local installation.",
              { exact: true },
            )
            .count(),
        ).toBe(0);
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      } finally {
        await page.close();
      }
    }, 45_000);
  }

  test("the connected path never requests an operator license", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "value",
          value: { status: "missing" },
        });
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
              ({ command }) => command === "native_operator_license_status",
            ),
        ),
      ).toBe(false);
    } finally {
      await page.close();
    }
  }, 30_000);
});
