import { describe, expect } from "bun:test";
import { setDefaultTimeout, test } from "../../tests/support/browser-test";
import {
  asked,
  browser,
  open,
  type Page,
  settled,
  withSetupWindow,
} from "./setupLayout.browser.harness";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

withSetupWindow();

type PartProgress = {
  part: "runtime" | "guest";
  phase: "downloading" | "checking" | "installing" | "starting";
  done: number;
  total: number;
};

/** What the shell sends while a native part is downloaded, checked and installed. */
async function send(page: Page, progress: PartProgress) {
  await page.evaluate((sent) => {
    globalThis.__workbench?.emit("setup:native-part", sent);
  }, progress);
  await settled(page);
}

/** The bar as a screen reader reads it, the stage marked current, and the line under the bar. */
async function bar(page: Page) {
  // Found by its role, as a screen reader finds it: one bar, or none.
  const count = await page.getByRole("progressbar").count();
  if (count === 0) return null;
  expect(count).toBe(1);
  return page.evaluate(() => {
    const progressbar = document.querySelector("progress");
    const read = (name: string) => progressbar?.getAttribute(name) ?? null;
    return {
      now: read("aria-valuenow"),
      min: read("aria-valuemin"),
      max: read("aria-valuemax"),
      text: read("aria-valuetext"),
      current:
        document.querySelector('[aria-current="step"]')?.textContent ?? null,
    };
  });
}

/** Download, check and install, each with a bar that moves, then Starting with a spinner. */
async function walkTheStages(
  page: Page,
  part: PartProgress["part"],
  total: number,
  downloading: string,
) {
  await send(page, { part, phase: "downloading", done: total / 2, total });
  expect(await bar(page)).toMatchObject({
    now: "50",
    min: "0",
    max: "100",
    current: "Download",
  });
  expect((await bar(page))?.text).toContain("50%");
  await page.getByText(downloading, { exact: true }).waitFor();

  await send(page, { part, phase: "checking", done: total / 4, total });
  expect(await bar(page)).toMatchObject({ now: "25", current: "Check" });
  await page.getByText("Checking the download", { exact: true }).waitFor();

  await send(page, { part, phase: "installing", done: total, total });
  expect(await bar(page)).toMatchObject({ now: "100", current: "Install" });
  await page.getByText("Installing", { exact: true }).waitFor();
}

describe.skipIf(!asked)("native part progress on the setup screens", () => {
  for (const [width, height] of [
    [375, 667],
    [1440, 900],
  ] as const) {
    test(`Finishing setup shows the Agent Computer's download, check and install at ${width}x${height}`, async () => {
      // Choose the model at desktop size, as nativeStart.browser.test.ts does, then look at the
      // Start screen at each size.
      const page = (await browser.newPage({
        viewport: { width: 1440, height: 900 },
      })) as Page & {
        setViewportSize(viewport: {
          width: number;
          height: number;
        }): Promise<void>;
      };
      try {
        await open(page);
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          control?.setAnswer("native_operator_license_status", {
            mode: "value",
            value: { status: "valid" },
          });
          control?.setAnswer("start_stack", { mode: "never" });
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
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
        await page.getByRole("heading", { name: "Finishing setup" }).waitFor();
        await page.setViewportSize({ width, height });
        // Nothing heard yet: the spinner, with no bar claiming a fraction.
        await page
          .getByText("Starting the local services…", { exact: true })
          .waitFor();
        expect(await bar(page)).toBeNull();

        await walkTheStages(
          page,
          "guest",
          1_820_000_000,
          "Downloading the Agent Computer",
        );
        expect((await bar(page))?.text).toContain("1.8 GB of 1.8 GB");
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-part-progress-start-${width}x${height}.png`,
          });

        // Starting has no total: a spinner, and no bar.
        await send(page, {
          part: "guest",
          phase: "starting",
          done: 0,
          total: 0,
        });
        await page.getByText("Starting…", { exact: true }).waitFor();
        expect(await bar(page)).toBeNull();
      } finally {
        await page.close();
      }
    });

    test(`Getting OpenBot ready shows OpenBot's download, check and install at ${width}x${height}`, async () => {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        await open(page);
        await page.evaluate(() => {
          const control = globalThis.__workbench;
          // Preparation runs until the test ends; the status read says "preparing" meanwhile.
          control?.setAnswer("prepare_installation", { mode: "never" });
          control?.setAnswer("native_operator_license_status", {
            mode: "value",
            value: { status: "preparing" },
          });
          localStorage.setItem("openbot.nativeLicense.operator", "1");
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("heading", {
            name: "Getting OpenBot ready on this computer",
          })
          .waitFor();
        await page
          .getByText("Preparing the local installation…", { exact: true })
          .waitFor();
        expect(await bar(page)).toBeNull();

        await walkTheStages(
          page,
          "runtime",
          212_000_000,
          "Downloading OpenBot",
        );
        expect((await bar(page))?.text).toContain("212.0 MB of 212.0 MB");
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-part-progress-prepare-${width}x${height}.png`,
          });
      } finally {
        await page.close();
      }
    });
  }
});
