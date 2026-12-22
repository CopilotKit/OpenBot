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
        expect(
          await page
            .getByRole("button", { name: "I have an operator-issued license" })
            .count(),
        ).toBe(1);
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
        // Native has no automatic app setup: the step never asks for it.
        expect(await callsTo(page, "connect_copilotkit_apps")).toEqual([]);
        expect(await callsTo(page, "native_operator_license_import")).toEqual(
          [],
        );
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  /*
   * Someone who chose their operator's license, and the window reloaded (or Desktop started again):
   * the step opens on the operator license screen, as they left it. Seen in review: from there,
   * nothing led back to signing in for the free evaluation license, ever.
   */
  for (const [width, height] of [
    [375, 667],
    [430, 932],
    [1440, 900],
  ] as const)
    test(`the operator license choice can be taken back after a reload at ${width}x${height}`, async () => {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        const unlicensed = {
          agreement: "developer-edition-2026-10-01-web",
          licensed: { status: "valid" },
        };
        await open(page);
        await nativeWithoutLicense(page, unlicensed);
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("button", { name: "I have an operator-issued license" })
          .click();
        await page
          .getByLabel("Operator-issued license", { exact: true })
          .waitFor();

        // The window loaded again: its storage stays, as the shell's own window keeps it.
        await open(page);
        await nativeWithoutLicense(page, unlicensed);
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByLabel("Operator-issued license", { exact: true })
          .waitFor();
        await settled(page);
        const back = page.getByRole("button", {
          name: "Sign in to CopilotKit instead",
          exact: true,
        });
        expect(await back.count()).toBe(1);
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-operator-sign-in-instead-${width}x${height}.png`,
          });
        await back.click();
        // Back on the account step, with the evaluation license got as a first choice gets it.
        await page.getByRole("button", { name: "Accept" }).click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
        expect(await callsTo(page, "native_evaluation_license")).toHaveLength(
          1,
        );
        expect(
          await page.evaluate(() =>
            localStorage.getItem("openbot.nativeLicense.operator"),
          ),
        ).toBeNull();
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

  test("a license CopilotKit did not issue says why, and offers Try again and the operator license", async () => {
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
      await page.getByRole("button", { name: "Try again" }).click();
      await page
        .getByText("Accept the current evaluation agreement, then try again.")
        .waitFor();
      expect(await callsTo(page, "native_evaluation_license")).toHaveLength(2);
      await page
        .getByRole("button", { name: "I have an operator-issued license" })
        .click();
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
    } finally {
      await page.close();
    }
  }, 30_000);
});
