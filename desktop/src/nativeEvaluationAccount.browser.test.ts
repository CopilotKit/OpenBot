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

type Page = Awaited<ReturnType<typeof browser.newPage>>;

/** Every call the window made to `command`, with its arguments. */
async function callsTo(page: Page, command: string) {
  return page.evaluate(
    (wanted) =>
      globalThis.__workbench
        ?.calls()
        .filter((call) => call.command === wanted)
        .map((call) => call.args) ?? [],
    command,
  );
}

/** Records every heading the page ever shows, from its first paint: one frame counts. */
async function recordHeadings(page: Page) {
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
}

async function headingsShown(page: Page) {
  return page.evaluate(
    () => (globalThis as { __headings?: string[] }).__headings ?? [],
  );
}

/**
 * A native installation with no license yet. The CopilotKit sign-in succeeds; the agreement is
 * already accepted unless `agreement` names a version still to accept. Getting the evaluation
 * license answers `licensed`.
 */
async function nativeWithoutLicense(
  page: Page,
  {
    agreement,
    licensed,
  }: {
    agreement?: string;
    licensed: { status: string } | { fails: string };
  },
) {
  await page.evaluate(
    ({ agreement, licensed }) => {
      let held = "missing";
      globalThis.__workbench?.setAnswer("native_operator_license_status", {
        mode: "script",
        run: () => ({ status: held }),
      });
      globalThis.__workbench?.setAnswer("sign_in_to_copilotkit", {
        mode: "value",
        value: { signedIn: true },
      });
      globalThis.__workbench?.setAnswer("local_eval_terms", {
        mode: "value",
        value: agreement
          ? {
              status: "required",
              accepted: false,
              version: agreement,
              url: "https://copilotkit.ai/legal/developer-edition",
              organizationName: "Acme",
            }
          : { status: "not-required" },
      });
      globalThis.__workbench?.setAnswer("native_evaluation_license", {
        mode: "script",
        run: () => {
          if ("fails" in licensed)
            return Promise.reject({ said: licensed.fails });
          held = licensed.status;
          return licensed;
        },
      });
    },
    { agreement, licensed },
  );
}

describe.skipIf(!asked)("the native Self-Contained account step", () => {
  for (const [width, height, colorScheme] of [
    [375, 667, "light"],
    [430, 932, "light"],
    [1440, 900, "light"],
    [1440, 900, "dark"],
  ] as const) {
    test(`signs in, accepts the agreement and gets the evaluation license at ${width}x${height} (${colorScheme})`, async () => {
      const page = await browser.newPage({
        viewport: { width, height },
        colorScheme,
      });
      try {
        await open(page);
        await nativeWithoutLicense(page, {
          agreement: "developer-edition-2026-10-01-web",
          licensed: { status: "valid" },
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        const accept = page.getByRole("button", { name: "Accept" });
        await accept.waitFor();
        // Regular has no pasted licence: neither does this step.
        expect(
          await page
            .getByRole("button", { name: "I have an operator-issued license" })
            .count(),
        ).toBe(0);
        expect(await callsTo(page, "native_evaluation_license")).toEqual([]);
        await settled(page);
        const screenshots = process.env.OPENBOT_APP_SHOTS;
        if (screenshots) {
          await page.screenshot({
            path: `${screenshots}/native-evaluation-${width}x${height}-${colorScheme}.png`,
          });
        }
        await accept.click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
        const asked = await callsTo(page, "native_evaluation_license");
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({
          acceptedEulaVersion: "developer-edition-2026-10-01-web",
        });
        // Signed in and agreed, the step connects this installation's apps, as Regular's does.
        expect(await callsTo(page, "connect_copilotkit_apps")).toHaveLength(1);
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  /*
   * Someone who chose an operator's license in an earlier build has that choice in the window's
   * storage. There is no operator license screen any more: the step opens on CopilotKit sign-in.
   */
  test("an operator license choice kept from an earlier build opens on sign-in", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await recordHeadings(page);
      await open(page);
      await nativeWithoutLicense(page, {
        agreement: "developer-edition-2026-10-01-web",
        licensed: { status: "valid" },
      });
      await page.evaluate(() =>
        localStorage.setItem("openbot.nativeLicense.operator", "1"),
      );
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page.getByRole("button", { name: "Accept" }).click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      expect(await headingsShown(page)).not.toContain("Deployment license");
      expect(
        await page
          .getByLabel("Operator-issued license", { exact: true })
          .count(),
      ).toBe(0);
      expect(await callsTo(page, "native_evaluation_license")).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("an agreement already accepted gets the license with no acceptance sent", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await nativeWithoutLicense(page, { licensed: { status: "valid" } });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      const asked = await callsTo(page, "native_evaluation_license");
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ acceptedEulaVersion: null });
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a license already held passes the step with no sign-in", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "value",
          value: { status: "valid" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      expect(await callsTo(page, "sign_in_to_copilotkit")).toEqual([]);
      expect(await callsTo(page, "native_evaluation_license")).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a license CopilotKit did not issue says why, and offers Try again", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await nativeWithoutLicense(page, {
        licensed: {
          fails: "Accept the current evaluation agreement, then try again.",
        },
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page
        .getByText("Accept the current evaluation agreement, then try again.")
        .waitFor();
      await settled(page);
      expect(
        await page
          .getByRole("button", { name: "I have an operator-issued license" })
          .count(),
      ).toBe(0);
      await page.getByRole("button", { name: "Try again" }).click();
      await page
        .getByText("Accept the current evaluation agreement, then try again.")
        .waitFor();
      expect(await callsTo(page, "native_evaluation_license")).toHaveLength(2);
    } finally {
      await page.close();
    }
  }, 30_000);

  for (const legacy of ["ordinary", "older shell"]) {
    test(`${legacy} setup keeps Regular's account step`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        await recordHeadings(page);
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
        expect(await headingsShown(page)).not.toContain("Deployment license");
        expect(await callsTo(page, "native_evaluation_license")).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  test("a license status read that fails says why and offers Try again, which reads again", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await recordHeadings(page);
      await open(page);
      await nativeWithoutLicense(page, { licensed: { status: "valid" } });
      // The status read fails with a real problem until the test repairs it.
      await page.evaluate(() => {
        const shell = globalThis as { __statusBroken?: boolean };
        shell.__statusBroken = true;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () =>
            shell.__statusBroken
              ? Promise.reject({ said: "The license store could not be read." })
              : { status: "valid" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const failure = page.getByText("The license store could not be read.", {
        exact: true,
      });
      await failure.waitFor();
      expect(await headingsShown(page)).not.toContain("Deployment license");
      await page.evaluate(() => {
        (globalThis as { __statusBroken?: boolean }).__statusBroken = false;
      });
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a license status read that never answers offers Try again", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await recordHeadings(page);
      await open(page);
      await nativeWithoutLicense(page, { licensed: { status: "valid" } });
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
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.waitFor({ timeout: 20_000 });
      expect(await headingsShown(page)).not.toContain("Deployment license");
      await page.evaluate(() => {
        (globalThis as { __statusHung?: boolean }).__statusHung = false;
      });
      await retry.click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      expect(await callsTo(page, "native_evaluation_license")).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a setup run for an ended license goes through CopilotKit sign-in, which renews it", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await recordHeadings(page);
      await open(page);
      await nativeWithoutLicense(page, { licensed: { status: "valid" } });
      // The relaunch did not resume (`native_resume`): the held license has ended.
      await page.evaluate(() => {
        let renewed = false;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => ({ status: renewed ? "valid" : "expired" }),
        });
        globalThis.__workbench?.setAnswer("native_evaluation_license", {
          mode: "script",
          run: () => {
            renewed = true;
            return { status: "valid" };
          },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      expect(await callsTo(page, "sign_in_to_copilotkit")).toHaveLength(1);
      expect(await callsTo(page, "native_evaluation_license")).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a read that fails after Try again already opened the account step leaves the step open", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await recordHeadings(page);
      await open(page);
      await nativeWithoutLicense(page, { licensed: { status: "valid" } });
      // The first status read hangs until the test fails it; every later read answers at once.
      // The CopilotKit sign-in stays in progress, so the account step stays on screen.
      await page.evaluate(() => {
        const shell = globalThis as {
          __failFirstRead?: (problem: unknown) => void;
        };
        let reads = 0;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            reads += 1;
            if (reads > 1) return { status: "missing" };
            return new Promise((_, fail) => {
              shell.__failFirstRead = fail;
            });
          },
        });
        globalThis.__workbench?.setAnswer("sign_in_to_copilotkit", {
          mode: "script",
          run: () => new Promise(() => {}),
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.waitFor({ timeout: 20_000 });
      await retry.click();
      await retry.waitFor({ state: "hidden" });
      const headings = () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll("h1"), (h) => h.textContent),
        );
      const onTheStep = await headings();
      // The first read now fails, long after Try again was answered.
      await page.evaluate(() =>
        (
          globalThis as { __failFirstRead?: (problem: unknown) => void }
        ).__failFirstRead?.({ said: "The stale read failed." }),
      );
      await page.waitForTimeout(1_000);
      const after = {
        headings: await headings(),
        staleFailure: await page.getByText("The stale read failed.").count(),
        tryAgain: await retry.count(),
      };
      console.log(
        `account step ${JSON.stringify(onTheStep)}; after the stale failure ${JSON.stringify(after)}`,
      );
      expect(after.staleFailure).toBe(0);
      expect(after.tryAgain).toBe(0);
      expect(after.headings).toEqual(onTheStep);
    } finally {
      await page.close();
    }
  }, 45_000);
});
