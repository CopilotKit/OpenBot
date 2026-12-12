import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { PLAN_ID } from "./artifacts-api";
import { bundle } from "./artifacts-screens.harness";
import { botOperationPath } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { BOT_ID, COMPONENT, OwnRowServer } from "./own-row-presses.server";
import { still } from "./page-still";
import {
  AT_ONCE_MS,
  alerts,
  deferred,
  engines,
  openScreen,
  pressUntil,
  shoot,
  shows,
  style,
  THEMES,
  type Theme,
  timings,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A press the server refuses goes back AND says why; a control waits while its write is out.
 *
 * FOUND LIVE: these presses draw the pressed value from the frame they are pressed in and put the
 * old one back when the server refuses (TanStack Query's optimistic update, as Shopify Polaris's
 * setting toggle has it: flip at once, roll back on failure, show the error). But on these screens
 * nothing said the server had refused: the control snapped back in silence, and the person was left
 * to wonder whether they had pressed it at all. Some of them could also be pressed again while
 * their write was still out.
 *
 * So, with the server held or refusing:
 *
 * - A Bot's page: Active and Notifications move from the press, wait while the server decides, and
 *   go back with the server's sentence when it refuses. The pause banner's Resume does the same.
 * - The top bar's pause control: Pause shows Resume from the press, waits, and a refusal puts it
 *   back and says the server's sentence in a toast.
 * - Admin, a UI component: Published and each data function's switch wait, dimmed, while their own
 *   write is out (the other functions stay free), and Published, a data function and a saved
 *   description go back with the server's sentence when it refuses.
 * - The artifact viewer: Unpin waits while its write is out, and a refusal puts Pin back and says
 *   why in a toast.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/refusals-said-browser.test.tsx
 *
 * Chromium by default, as CI has it. With OPENBOT_APP_TIMINGS=1 the press-to-screen times with a
 * 1500 ms write and a 1500 ms read are printed. With OPENBOT_APP_SHOTS=<dir> each screen is saved
 * idle, waiting on a press and refused, in light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("own-row-presses.fixture.tsx");
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

const BOT = { path: "/bot", ready: "Notifications" };
const PAUSE = { path: "/pause", ready: "Pause" };
const COMPONENT_PAGE = {
  path: `/admin/components/${COMPONENT}`,
  ready: "Published",
};
const ARTIFACT = {
  path: `/artifact?artifact=${PLAN_ID}`,
  ready: "Q3 launch plan",
};
const REFUSED = "You can't change this Bot right now. Try again in a moment.";

async function open(
  engine: string,
  where: { path: string; ready: string },
  theme: Theme = "light",
  setUp: (server: OwnRowServer) => void = () => {},
) {
  const server = new OwnRowServer();
  setUp(server);
  const page = await openScreen({
    browser: browserOf(engine),
    script,
    server,
    path: where.path,
    ready: where.ready,
    theme,
  });
  return { server, page };
}

/** Until `holds` is true, looked at every frame's worth of time, for at most `ms`. */
async function until(holds: () => Promise<boolean>, what: string, ms = 3_000) {
  const deadline = Date.now() + ms;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`Not within ${ms}ms: ${what}`);
    await Bun.sleep(16);
  }
}

/** Whether the page says `sentence` anywhere a person reads it, a toast included. */
const says = (page: Page, sentence: string) =>
  page.evaluate(
    (sentence) => document.body.innerText.includes(sentence),
    sentence,
  );

const paused = (server: OwnRowServer) => {
  server.lifecycle = { ...server.lifecycle, paused: true };
};

/** The viewer's More actions menu, open, styled. */
async function moreActions(page: Page) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menu").waitFor();
  await style(page);
}

describe.skipIf(!asked)("a refused press says why", () => {
  for (const engine of engines) {
    test(`a Bot's Active switch moves at once, waits, and a refusal goes back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, BOT);
      try {
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: "Active" },
          { switchOf: "Active", checked: false, disabled: true },
        );
        console.log(`[${engine}] Active switch shown: ${ms.toFixed(1)} ms`);
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(server.written).toEqual([
          `POST ${botOperationPath(BOT_ID, "pause")}`,
        ]);
        server.refuse = REFUSED;
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Active",
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        await until(
          async () => (await alerts(page)).includes(REFUSED),
          "the server's sentence beside the switch",
        );
        expect(server.unanswered).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a Bot's Notifications select waits while it saves, and a refusal goes back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, BOT);
      try {
        const select = page.getByRole("combobox", { name: "Notifications" });
        await select.click();
        await page
          .getByRole("option", { name: "Nothing (badges only)" })
          .waitFor();
        server.writes = deferred();
        await page
          .getByRole("option", { name: "Nothing (badges only)" })
          .click();
        await until(
          async () =>
            (await select.textContent())?.includes("Nothing (badges only)") ===
            true,
          "the select saying the chosen value",
        );
        await expectSettled(() => select.isDisabled()).toBe(true);
        server.refuse = REFUSED;
        server.writes.release();
        await until(
          async () => (await alerts(page)).includes(REFUSED),
          "the server's sentence",
        );
        await expectSettled(() => select.textContent()).toContain("Everything");
        await expectSettled(() => select.isDisabled()).toBe(false);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`the pause banner's Resume goes from the press, and a refusal brings it back and says why, in ${engine}`, async () => {
      const { server, page } = await open(
        engine,
        { path: "/bot", ready: "Paused. Resume" },
        "light",
        paused,
      );
      try {
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { button: "Paused. Resume" },
          { text: "Paused. Resume", present: false },
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        server.refuse = REFUSED;
        server.writes.release();
        await page.getByRole("button", { name: "Paused. Resume" }).waitFor();
        await until(
          async () => (await alerts(page)).includes(REFUSED),
          "the server's sentence under the banner",
        );
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`the top bar's pause control says Resume from the press, waits, and a refusal goes back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, PAUSE);
      try {
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { button: "Pause Expense Review" },
          { button: "Resume Expense Review", disabled: true },
        );
        console.log(`[${engine}] pause control shown: ${ms.toFixed(1)} ms`);
        expect(ms).toBeLessThan(AT_ONCE_MS);
        server.refuse = REFUSED;
        server.writes.release();
        expect(
          await shows(page, {
            button: "Pause Expense Review",
            disabled: false,
          }),
        ).toBe(true);
        await until(
          () => says(page, REFUSED),
          "the server's sentence in a toast",
        );
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a component's Published switch waits while it saves, and a refusal goes back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, COMPONENT_PAGE);
      try {
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: "Published" },
          { switchOf: "Published", checked: false, disabled: true },
        );
        console.log(`[${engine}] Published shown: ${ms.toFixed(1)} ms`);
        expect(ms).toBeLessThan(AT_ONCE_MS);
        server.refuse = "Only an admin can publish a component.";
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "Published",
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        await until(
          async () =>
            (await alerts(page)).includes(
              "Only an admin can publish a component.",
            ),
          "the server's sentence",
        );
        expect(server.unanswered).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a component's data function waits on its own write, the others stay free, and a refusal says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, COMPONENT_PAGE);
      try {
        await page.getByTestId(`functions-${COMPONENT}`).click();
        await page.getByRole("dialog").waitFor();
        await style(page);
        server.writes = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: "refunds.lookup" },
          { switchOf: "refunds.lookup", checked: true, disabled: true },
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(
          await shows(
            page,
            { switchOf: "orders.lookup", checked: false, disabled: false },
            0,
          ),
        ).toBe(true);
        server.refuse = "Only an admin can change what a component reads.";
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: "refunds.lookup",
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        await until(
          async () =>
            (await alerts(page)).includes(
              "Only an admin can change what a component reads.",
            ),
          "the server's sentence in the dialog",
        );
        // Allowed: on from the press, and still on once the server has answered.
        server.refuse = null;
        server.writes = null;
        await page.getByRole("switch", { name: "orders.lookup" }).click();
        expect(
          await shows(page, {
            switchOf: "orders.lookup",
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        await still(page);
        expect(
          await shows(
            page,
            { switchOf: "orders.lookup", checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a component's description saved and refused goes back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, COMPONENT_PAGE);
      try {
        await page.getByTestId(`description-${COMPONENT}`).click();
        await page.getByRole("dialog").waitFor();
        await style(page);
        const field = page.getByRole("textbox", { name: "Description" });
        await field.fill("Show a refund, with who asked for it.");
        server.writes = deferred();
        server.refuse = "That description is too long.";
        await page.getByRole("button", { name: "Save", exact: true }).click();
        // Saved from the press: the row says the new words while the server decides.
        const row = page.getByTestId(`description-${COMPONENT}`);
        await until(
          async () =>
            (await row.textContent())?.includes(
              "Show a refund, with who asked for it.",
            ) === true,
          "the row saying the new words while the server decides",
        );
        server.writes.release();
        await until(
          async () =>
            (await alerts(page)).includes("That description is too long."),
          "the server's sentence",
        );
        await expectSettled(() => row.textContent()).toContain(
          "Show a refund with its amount, reason and status.",
        );
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`the artifact viewer's Unpin waits while it saves, and a refusal puts Pin back and says why, in ${engine}`, async () => {
      const { server, page } = await open(engine, ARTIFACT);
      try {
        await moreActions(page);
        server.writes = deferred();
        await page.getByRole("menuitem", { name: "Unpin" }).click();
        // Unpinned from the press, and waiting: the menu says Pin, and it can't be pressed again.
        await moreActions(page);
        const pin = page.getByRole("menuitem", { name: "Pin", exact: true });
        await pin.waitFor();
        await expectSettled(() => pin.getAttribute("aria-disabled")).toBe(
          "true",
        );
        await page.keyboard.press("Escape");
        server.refuse = "You can't pin this artifact.";
        server.writes.release();
        await until(
          () => says(page, "You can't pin this artifact."),
          "the server's sentence in a toast",
        );
        await moreActions(page);
        await page.getByRole("menuitem", { name: "Unpin" }).waitFor();
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test.skipIf(!timings)(
      `timed against a slow server (1500 ms write, 1500 ms read), in ${engine}`,
      async () => {
        const said: Record<string, number> = {};
        const slow = async (
          where: { path: string; ready: string },
          name: string,
          run: (page: Page) => Promise<number>,
        ) => {
          const { server, page } = await open(engine, where);
          try {
            server.latency = 1500;
            said[name] = Math.round(await run(page));
          } finally {
            server.releaseAll();
            await page.close();
          }
        };
        await slow(BOT, "Active switch off", (page) =>
          pressUntil(
            page,
            { switchOf: "Active" },
            { switchOf: "Active", checked: false },
          ),
        );
        await slow(PAUSE, "pause control says Resume", (page) =>
          pressUntil(
            page,
            { button: "Pause Expense Review" },
            { button: "Resume Expense Review" },
          ),
        );
        await slow(COMPONENT_PAGE, "Published off", (page) =>
          pressUntil(
            page,
            { switchOf: "Published" },
            { switchOf: "Published", checked: false },
          ),
        );
        console.log(`[timings] ${engine} (ms):`, JSON.stringify(said));
      },
      120_000,
    );

    test.skipIf(!process.env.OPENBOT_APP_SHOTS)(
      `screenshots idle, waiting and refused, light and dark, in ${engine}`,
      async () => {
        for (const theme of THEMES) {
          const shot = async (
            where: { path: string; ready: string },
            name: string,
            press: (page: Page) => Promise<void>,
            setUp?: (server: OwnRowServer) => void,
          ) => {
            const { server, page } = await open(engine, where, theme, setUp);
            try {
              await shoot(page, `${name}-idle-${engine}-${theme}`);
              server.writes = deferred();
              server.refuse = REFUSED;
              await press(page);
              await shoot(page, `${name}-waiting-${engine}-${theme}`);
              server.writes.release();
              await Bun.sleep(400);
              await still(page);
              await shoot(page, `${name}-refused-${engine}-${theme}`);
            } finally {
              server.releaseAll();
              await page.close();
            }
          };
          await shot(BOT, "bot-active", (page) =>
            page.getByRole("switch", { name: "Active" }).click(),
          );
          await shot(BOT, "bot-notifications", async (page) => {
            await page.getByRole("combobox", { name: "Notifications" }).click();
            await page
              .getByRole("option", { name: "Nothing (badges only)" })
              .click();
          });
          await shot(
            { path: "/bot", ready: "Paused. Resume" },
            "bot-pause-banner",
            (page) =>
              page.getByRole("button", { name: "Paused. Resume" }).click(),
            paused,
          );
          await shot(PAUSE, "pause-control", (page) =>
            page.getByRole("button", { name: "Pause Expense Review" }).click(),
          );
          await shot(COMPONENT_PAGE, "component-published", (page) =>
            page.getByRole("switch", { name: "Published" }).click(),
          );
          await shot(COMPONENT_PAGE, "component-functions", async (page) => {
            await page.getByTestId(`functions-${COMPONENT}`).click();
            await page.getByRole("dialog").waitFor();
            await style(page);
            await page.getByRole("switch", { name: "refunds.lookup" }).click();
          });
          await shot(COMPONENT_PAGE, "component-description", async (page) => {
            await page.getByTestId(`description-${COMPONENT}`).click();
            await page.getByRole("dialog").waitFor();
            await style(page);
            await page
              .getByRole("textbox", { name: "Description" })
              .fill("Show a refund, with who asked for it.");
            await page
              .getByRole("button", { name: "Save", exact: true })
              .click();
          });
          await shot(ARTIFACT, "artifact-pin", async (page) => {
            await moreActions(page);
            await page.getByRole("menuitem", { name: "Unpin" }).click();
          });
        }
      },
      300_000,
    );
  }
});
