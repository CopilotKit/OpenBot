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
  phase: "downloading" | "checking" | "installing";
  done: number;
  total: number;
};

/** Start's steps as the shell lists them (`native_part_progress::START_STEPS`). */
const START_STEPS = [
  { id: "database", label: "Starting the database", part: "runtime" },
  { id: "intelligence", label: "Starting the local services" },
  {
    id: "computer-parts",
    label: "Getting the Agent Computer ready",
    part: "guest",
  },
  { id: "computer", label: "Starting the Agent Computer" },
  { id: "openbot-data", label: "Getting OpenBot’s data ready" },
  { id: "files", label: "Starting file storage" },
  { id: "openbot", label: "Starting OpenBot" },
  { id: "checking", label: "Checking everything works" },
] as const;

type StepId = (typeof START_STEPS)[number]["id"];

/**
 * What the shell sends while a native part is downloaded, checked and installed (`PartProgress`),
 * and as Start reaches each of its steps (a step, its state, and every step in order), on the same
 * event (`native_part_progress.rs`).
 */
async function send(
  page: Page,
  progress: PartProgress | { step: StepId; state: "active" | "done" },
) {
  const sent =
    "step" in progress ? { ...progress, steps: START_STEPS } : progress;
  await page.evaluate((sent) => {
    globalThis.__workbench?.emit("setup:native-part", sent);
  }, sent);
  await settled(page);
}

/** The rows as they should be with Start on row `at`: before it done, after it waiting. */
function startAt(at: number) {
  return START_STEPS.map(({ label }, index) => ({
    name: label,
    state: index < at ? "done" : index === at ? "active" : "waiting",
  }));
}

/** Start's step list as a screen reader reads it: each row's name, and whether it is done (✓ mark),
 * the current step, or waiting. */
async function startRows(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll('ol[aria-label="Starting OpenBot"] > li'),
    ].map((row) => ({
      name: row.getAttribute("aria-label"),
      state: row.classList.contains("pending")
        ? "waiting"
        : row.getAttribute("aria-current") === "step"
          ? "active"
          : row.querySelector(".mark.good")
            ? "done"
            : "other",
    })),
  );
}

/** The Agent Computer's download, check and install under its row. */
async function computerStages(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'ol[aria-label="Download, check and install"] > li',
      ),
    ].map((stage) => ({
      said: stage.textContent,
      state: stage.getAttribute("data-state"),
    })),
  );
}

/** What a row's status badge says, with the time it has taken while it runs. */
async function statusOf(page: Page, name: string) {
  return page.evaluate(
    (name) =>
      document.querySelector(
        `ol[aria-label="Starting OpenBot"] > li[aria-label="${name}"] .step-status`,
      )?.textContent ?? null,
    name,
  );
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
        document.querySelector('.native-part-steps [aria-current="step"]')
          ?.textContent ?? null,
    };
  });
}

/** Download, check and install, each with a bar that moves. */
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

type Resizable = Page & {
  setViewportSize(viewport: { width: number; height: number }): Promise<void>;
};

/**
 * Finishing setup with its Start running: the model chosen at desktop size, as
 * nativeStart.browser.test.ts does, then the screen at `width`x`height`.
 */
async function finishingSetup(
  width: number,
  height: number,
  startStack?: (page: Page) => Promise<void>,
) {
  const page = (await browser.newPage({
    viewport: { width: 1440, height: 900 },
  })) as Resizable;
  await open(page);
  await page.evaluate(() => {
    const control = globalThis.__workbench;
    control?.setAnswer("native_operator_license_status", {
      mode: "value",
      value: { status: "valid" },
    });
    control?.setAnswer("start_stack", { mode: "never" });
  });
  await startStack?.(page);
  await page.getByRole("button", { name: "Install", exact: true }).click();
  await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
  await page.getByText("Anthropic", { exact: true }).click();
  await page.getByRole("tab", { name: "Use an API key", exact: true }).click();
  await page
    .getByLabel("Anthropic API key", { exact: true })
    .fill("isolated-model-fixture");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("heading", { name: "Finishing setup" }).waitFor();
  await page.setViewportSize({ width, height });
  return page;
}

/** Nothing heard yet: the line with its spinner, no steps, and no bar claiming a fraction. */
async function nothingHeardYet(page: Page) {
  await page
    .getByText("Starting the local services…", { exact: true })
    .waitFor();
  expect(await startRows(page)).toEqual([]);
  expect(await bar(page)).toBeNull();
}

/** No bare "Starting…" spinner line: what starts is said in its row. */
async function noBareStarting(page: Page) {
  expect(await page.getByText("Starting…", { exact: true }).count()).toBe(0);
}

/**
 * The shell as it runs Start: its first step is said as soon as `start_stack` is asked, before the
 * screen that lists the steps has drawn. `failFirst`: the first Start fails at that step and the
 * next (Retry) says it again, as `native_part_progress::Steps` does.
 */
const FIRST_ROW =
  'ol[aria-label="Starting OpenBot"] > li[aria-label="Starting the database"]';

async function startSaysItsFirstStep(page: Page, failFirst: boolean) {
  await page.evaluate(
    ({ steps, failFirst }) => {
      const control = globalThis.__workbench;
      let starts = 0;
      control?.setAnswer("start_stack", {
        mode: "script",
        run: () => {
          starts += 1;
          control?.emit("setup:native-part", {
            step: "database",
            state: "active",
            steps,
          });
          if (failFirst && starts === 1)
            return Promise.reject({ said: "The database did not start." });
          return new Promise(() => {});
        },
      });
    },
    { steps: START_STEPS, failFirst },
  );
}

describe.skipIf(!asked)("native part progress on the setup screens", () => {
  for (const [width, height] of [
    [375, 667],
    [430, 932],
    [1440, 900],
  ] as const) {
    test(`Start's first step, said as Start begins, lists the steps at ${width}x${height}`, async () => {
      const page = await finishingSetup(width, height, (page) =>
        startSaysItsFirstStep(page, false),
      );
      try {
        await page.locator(FIRST_ROW).waitFor({ timeout: 4_000 });
        expect(await startRows(page)).toEqual(startAt(0));
        await noBareStarting(page);
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-start-first-step-${width}x${height}.png`,
          });
      } finally {
        await page.close();
      }
    });

    test(`Retry after a Start that failed at its first step lists the steps at ${width}x${height}`, async () => {
      const page = await finishingSetup(width, height, (page) =>
        startSaysItsFirstStep(page, true),
      );
      try {
        await page
          .getByText("The database did not start.", { exact: true })
          .waitFor({ timeout: 4_000 });
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await page.locator(FIRST_ROW).waitFor({ timeout: 4_000 });
        expect(await startRows(page)).toEqual(startAt(0));
        // The Retry's own time, not the failed Start's.
        expect(await statusOf(page, "Starting the database")).toMatch(
          /^In progress · [0-2]s elapsed$/,
        );
      } finally {
        await page.close();
      }
    });
  }

  for (const [width, height] of [
    [375, 667],
    [1440, 900],
  ] as const) {
    test(`Finishing setup shows the Agent Computer's download, check and install among Start's steps at ${width}x${height}`, async () => {
      const page = await finishingSetup(width, height);
      try {
        await nothingHeardYet(page);
        await send(page, { step: "database", state: "active" });
        await send(page, { step: "intelligence", state: "active" });
        await send(page, { step: "computer-parts", state: "active" });
        expect(await startRows(page)).toEqual(startAt(2));

        await walkTheStages(
          page,
          "guest",
          1_820_000_000,
          "Downloading the Agent Computer",
        );
        expect((await bar(page))?.text).toContain("1.8 GB of 1.8 GB");
        expect(await startRows(page)).toEqual(startAt(2));
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-part-progress-start-${width}x${height}.png`,
          });

        // The Computer boots: its row, with the time it has taken, and no bar.
        await send(page, { step: "computer", state: "active" });
        expect(await startRows(page)).toEqual(startAt(3));
        expect(await computerStages(page)).toEqual([
          { said: "Download", state: "done" },
          { said: "Check", state: "done" },
          { said: "Install", state: "done" },
        ]);
        expect(await bar(page)).toBeNull();
        expect(await statusOf(page, "Getting the Agent Computer ready")).toBe(
          "Complete",
        );
        await noBareStarting(page);
      } finally {
        await page.close();
      }
    });

    test(`Finishing setup with the parts already installed shows each of Start's steps at ${width}x${height}`, async () => {
      // Jordan's run: postgres and Intelligence started under a bare spinner, then the Agent
      // Computer's check, then the Computer, file storage and OpenBot under "Starting…".
      const page = await finishingSetup(width, height);
      try {
        await nothingHeardYet(page);
        await send(page, { step: "database", state: "active" });
        expect(await startRows(page)).toEqual(startAt(0));
        // Jordan saw "Starting the local services…" above the list while the database row was
        // the one in progress: once a step is heard, its row says what starts, and no line over
        // the list names another step.
        expect(
          await page
            .getByText("Starting the local services…", { exact: true })
            .count(),
        ).toBe(0);
        await send(page, { step: "intelligence", state: "active" });
        expect(await startRows(page)).toEqual(startAt(1));

        // Already downloaded: only the check of the image runs, with its bar.
        await send(page, { step: "computer-parts", state: "active" });
        await send(page, {
          part: "guest",
          phase: "checking",
          done: 455_000_000,
          total: 1_820_000_000,
        });
        expect(await startRows(page)).toEqual(startAt(2));
        expect(await computerStages(page)).toEqual([
          { said: "Download: already installed", state: "done" },
          { said: "Check", state: "active" },
          { said: "Install", state: "waiting" },
        ]);
        expect(await bar(page)).toMatchObject({ now: "25", current: "Check" });
        const shots = process.env.OPENBOT_APP_SHOTS;
        if (shots)
          await page.screenshot({
            path: `${shots}/native-start-steps-check-${width}x${height}.png`,
          });

        await send(page, {
          part: "guest",
          phase: "checking",
          done: 1_820_000_000,
          total: 1_820_000_000,
        });
        // The Computer boots: the steps stay, Download, Check and Install shown done, and the
        // boot's row counts its time.
        await send(page, { step: "computer", state: "active" });
        expect(await startRows(page)).toEqual(startAt(3));
        expect(await computerStages(page)).toEqual([
          { said: "Download: already installed", state: "done" },
          { said: "Check", state: "done" },
          { said: "Install: already installed", state: "done" },
        ]);
        expect(await bar(page)).toBeNull();
        await noBareStarting(page);
        // Nothing was downloaded or installed: the row says so, rather than hiding the stages.
        expect(await statusOf(page, "Getting the Agent Computer ready")).toBe(
          "Already installed",
        );
        // The boot has no finer progress: its row counts the time it has taken, no percent.
        expect(await statusOf(page, "Starting the Agent Computer")).toMatch(
          /^In progress · \d+s elapsed$/,
        );
        if (shots)
          await page.screenshot({
            path: `${shots}/native-start-steps-computer-${width}x${height}.png`,
          });

        for (const [step, at] of [
          ["openbot-data", 4],
          ["files", 5],
          ["openbot", 6],
          ["checking", 7],
        ] as const) {
          await send(page, { step, state: "active" });
          expect(await startRows(page)).toEqual(startAt(at));
          await noBareStarting(page);
        }
        await send(page, { step: "checking", state: "done" });
        expect(await startRows(page)).toEqual(startAt(START_STEPS.length));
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
          // Signed in with the agreement accepted: the licence step waits on preparation.
          control?.setAnswer("sign_in_to_copilotkit", {
            mode: "value",
            value: { signedIn: true },
          });
          control?.setAnswer("local_eval_terms", {
            mode: "value",
            value: { status: "not-required" },
          });
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("heading", { name: "Your OpenBot license" })
          .waitFor();
        await page
          .getByText(
            "You’re signed in. Getting OpenBot ready on this computer…",
            { exact: true },
          )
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
