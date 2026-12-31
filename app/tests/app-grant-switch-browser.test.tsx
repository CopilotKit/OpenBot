import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Bot } from "@/lib/api/generated/model";
import { answerAccountMenu } from "./accounts-api";
import {
  type ApiRequest,
  adminFrame,
  asked,
  deferred,
  engines,
  pressedUntil,
  presses,
  type Theme,
  wait,
} from "./app-presses-harness";
import { answerAppsApi, type TodayServer } from "./apps-api";
import { botGrantPath, botGrantsBody } from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * GIVING A BOT ONE OF AN APP'S ACTIONS MOVES ITS SWITCH WHEN IT IS PRESSED.
 *
 * Admin → an app → one of its actions has a switch per Bot. It used to stay where it was until the
 * server had answered and then every plugin list had been read again (the write's refetch was
 * awaited): two round trips before the switch moved. Now the switch moves in the frame it is
 * pressed in, dimmed until the server answers; a refusal puts it back with the server's sentence;
 * and once the server has answered it stays where it was pressed while the lists are read again
 * behind it, so it never flickers back. The server is held in each test to prove which it is.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/app-grant-switch-browser.test.tsx
 *
 * With OPENBOT_APP_TIMING=1 it also prints how long the switch took to move with the write and the
 * read each held 1500ms.
 */

const APP = "linear";
const TOOL = "create_issue";
const PATH = `/admin/plugins/${APP}/tools/${TOOL}`;
const SWITCH = `[role=switch][aria-label*="Expense Review"]`;

function bot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: true,
    mine: true,
    withheld: false,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

const BOTS = [
  bot("general", "General Assistant"),
  bot("expenses", "Expense Review"),
];

/** The deployment, as the server keeps it: Linear's create_issue, held by General Assistant. */
function deployment() {
  const linear: TodayServer = {
    id: APP,
    title: "Linear",
    provenance: "first-party",
    url: "https://mcp.linear.app/mcp",
    tools: [
      {
        name: TOOL,
        description: "Create an issue.",
        effect: "write",
        grantedTo: ["general"],
      },
    ],
  };
  return { servers: [linear] };
}

type Scenario = {
  /** Holds the grant's write until it settles; answered 200 when it does, unless refused. */
  write: Promise<void> | (() => Promise<void>);
  refuse?: string;
  /** Holds every read of the apps after the write, until it settles. */
  readAfter?: Promise<void> | (() => Promise<void>);
};

/** A hold given as a promise, or as a delay that starts when the request arrives. */
const held = (hold: Promise<void> | (() => Promise<void>)) =>
  typeof hold === "function" ? hold() : hold;

/** The API, with the grant's write and the reads after it held as the scenario says. */
function api(scenario: Scenario) {
  const state = deployment();
  let written = false;
  const writes: string[] = [];
  const answer = async (request: ApiRequest) => {
    const frame = adminFrame(request);
    if (frame) return frame;
    const init = { method: request.method };
    const path = request.url.pathname;
    if (path === botGrantPath("expenses", `action:${APP}:${TOOL}`)) {
      writes.push(request.method);
      await held(scenario.write);
      written = true;
      if (scenario.refuse)
        return Response.json(
          {
            type: "https://open.bot/errors/internal",
            title: scenario.refuse,
            status: 500,
            detail: scenario.refuse,
            code: "INTERNAL_SERVER_ERROR",
            category: "internal",
            retryable: false,
            requestId: "req_test",
            traceId: "trace_test",
          },
          { status: 500 },
        );
      const tool = state.servers[0]?.tools?.[0];
      if (tool?.grantedTo && !tool.grantedTo.includes("expenses"))
        tool.grantedTo.push("expenses");
      return Response.json(
        botGrantsBody({ tools: [{ ref: `${APP}/${TOOL}` }] }).grants[0],
      );
    }
    if (written && scenario.readAfter && path.endsWith("/apps"))
      await held(scenario.readAfter);
    return (
      answerAppsApi(request.url.href, init, state) ??
      answerBotsList(request.url.href, init, { visible: BOTS, hidden: [] }) ??
      answerAccountMenu(request.method, path)
    );
  };
  return { answer, writes };
}

const checked = (selector: string) =>
  document.querySelector(selector)?.getAttribute("aria-checked") === "true";

const harness = presses();
beforeAll(harness.setUp, 120_000);
afterAll(harness.tearDown);

async function opened(engine: string, theme: Theme, scenario: Scenario) {
  const server = api(scenario);
  const { page, unanswered } = await harness.open(
    PATH,
    engine,
    theme,
    server.answer,
  );
  // Attached, not visible: the switch has no size until the page is styled.
  await page.locator(SWITCH).waitFor({ state: "attached" });
  await harness.ready(page);
  return { page, unanswered, writes: server.writes };
}

describe.skipIf(!asked)("a grant's switch moves when it is pressed", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const) {
      test(`on at once, dimmed until the server answers, in ${engine}, ${theme}`, async () => {
        const write = deferred();
        const { page, unanswered, writes } = await opened(engine, theme, {
          write: write.held,
        });
        try {
          await harness.shot(page, "grant-switch-before", engine, theme);
          await expectSettled(() =>
            page.locator(SWITCH).getAttribute("aria-checked"),
          ).toBe("false");
          await pressedUntil(page, SWITCH, checked, SWITCH, 1_000);
          // The write is still held: the switch shows the press, and waits on it.
          expect(writes).toEqual(["PUT"]);
          await expectSettled(() =>
            page.locator(SWITCH).getAttribute("aria-checked"),
          ).toBe("true");
          await expectSettled(() =>
            page.locator(SWITCH).getAttribute("data-disabled"),
          ).not.toBeNull();
          await harness.shot(page, "grant-switch-pending", engine, theme);
          write.release();
          await page.waitForFunction(
            (selector) =>
              document
                .querySelector(selector)
                ?.getAttribute("data-disabled") === null,
            SWITCH,
          );
          await expectSettled(() =>
            page.locator(SWITCH).getAttribute("aria-checked"),
          ).toBe("true");
          await harness.ready(page);
          await harness.shot(page, "grant-switch-after", engine, theme);
          await expectSettled(() => page.getByRole("alert").count()).toBe(0);
          expect(unanswered).toEqual([]);
        } finally {
          write.release();
          await page.close();
        }
      }, 60_000);

      test(`back with the server's sentence when it refuses, in ${engine}, ${theme}`, async () => {
        const write = deferred();
        const { page } = await opened(engine, theme, {
          write: write.held,
          refuse: "That Bot could not be changed.",
        });
        try {
          await pressedUntil(page, SWITCH, checked, SWITCH, 1_000);
          write.release();
          await page
            .getByRole("alert")
            .filter({ hasText: "That Bot could not be changed." })
            .waitFor();
          await expectSettled(() =>
            page.locator(SWITCH).getAttribute("aria-checked"),
          ).toBe("false");
          await harness.ready(page);
          await harness.shot(page, "grant-switch-refused", engine, theme);
        } finally {
          write.release();
          await page.close();
        }
      }, 60_000);

      test(`stays on while the lists are read again, in ${engine}, ${theme}`, async () => {
        const write = deferred();
        const readAfter = deferred();
        const { page } = await opened(engine, theme, {
          write: write.held,
          readAfter: readAfter.held,
        });
        try {
          await pressedUntil(page, SWITCH, checked, SWITCH, 1_000);
          write.release();
          // The server has answered and the read after it is held: the press is done, and on.
          await page.waitForFunction(
            (selector) =>
              document
                .querySelector(selector)
                ?.getAttribute("data-disabled") === null,
            SWITCH,
          );
          for (let frame = 0; frame < 20; frame += 1) {
            await expectSettled(() =>
              page.locator(SWITCH).getAttribute("aria-checked"),
            ).toBe("true");
            await wait(25);
          }
          readAfter.release();
          await wait(200);
          await expectSettled(() =>
            page.locator(SWITCH).getAttribute("aria-checked"),
          ).toBe("true");
        } finally {
          write.release();
          readAfter.release();
          await page.close();
        }
      }, 60_000);
    }

  test.if(process.env.OPENBOT_APP_TIMING === "1")(
    "how long the switch takes to move, the write and the read each 1500ms",
    async () => {
      const engine = engines[0] ?? "chromium";
      const server = api({
        write: () => wait(1_500),
        readAfter: () => wait(1_500),
      });
      const { page } = await harness.open(PATH, engine, "light", server.answer);
      try {
        await page.locator(SWITCH).waitFor({ state: "attached" });
        await harness.ready(page);
        const moved = await pressedUntil(page, SWITCH, checked, SWITCH, 10_000);
        const done = await page
          .waitForFunction(
            (selector) =>
              document
                .querySelector(selector)
                ?.getAttribute("data-disabled") === null,
            SWITCH,
            { polling: "raf" },
          )
          .then(() =>
            page.evaluate(() =>
              Math.round(
                performance.now() -
                  (window as unknown as { pressedAt: number }).pressedAt,
              ),
            ),
          );
        console.log(
          `grant switch: moved ${moved} ms after the press, settled ${done} ms after it`,
        );
      } finally {
        await page.close();
      }
    },
    60_000,
  );
});
