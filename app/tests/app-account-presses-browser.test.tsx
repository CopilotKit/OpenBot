import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import { ME_PATH } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import {
  type ApiRequest,
  asked,
  deferred,
  engines,
  ORGANIZATION,
  pressedUntil,
  presses,
  type Theme,
  wait,
} from "./app-presses-harness";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  accountsPage,
  confirmationResponse,
  connectionPage,
  connectionResponse,
  connectionsCall,
  connectionsProblem,
  disconnectionResponse,
  disconnectPreviewResponse,
} from "./connections-api";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * THE PERSON'S ACCOUNTS AT AN APP ANSWER A PRESS AT ONCE.
 *
 * On an app's page under Connections, Make default moves "Default" to the pressed account in the
 * frame it is pressed in, and goes back with the server's sentence when the server refuses.
 * Disconnect waits for the server, since until then the account is still connected and Bots still
 * use it, and the row reads as not connected the moment the server says it ended: not a second
 * round trip later, once the person's connections have been read again. It used to wait on that
 * read (the write's refetch was awaited) and on the account list's for Make default.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/app-account-presses-browser.test.tsx
 *
 * With OPENBOT_APP_TIMING=1 it also prints how long each press took to show, with the write and the
 * read each held 1500ms.
 */

const APP = "composio-gmail";
const PATH = `/connections/${APP}`;

const gmail: TodayServer = {
  authScheme: "OAUTH2",
  id: APP,
  title: "Gmail",
  vendor: "Google",
  url: "https://example.invalid/composio",
  summary: "Mail.",
  provenance: "composio",
  ownerGrants: "any",
  tools: [],
};

const ROW = {
  serverId: APP,
  connectedAt: "2026-11-15T01:39:19.849Z",
  verified: true,
  verifiedAt: "2026-11-15T01:39:19.848Z",
  checkable: true,
  canAddAccount: true,
};

type Account = {
  id: string;
  identity: string;
  label: string;
  isDefault: boolean;
  connectedAt: string;
};

const account = (id: string, email: string, isDefault: boolean): Account => ({
  id,
  identity: email,
  label: email,
  isDefault,
  connectedAt: "2026-11-15T01:39:19.849Z",
});

type Hold = Promise<void> | (() => Promise<void>);
const held = (hold: Hold) => (typeof hold === "function" ? hold() : hold);

type Scenario = {
  accounts: Account[];
  /** Holds every write until it settles. */
  write: Hold;
  /** The server's sentence, where it refuses the write. */
  refuse?: string;
  /** Holds every read of the person's connections and accounts after the write, until it settles. */
  readAfter?: Hold;
};

/** The API, as the server keeps the person's Gmail accounts, with writes and reads held. */
function api(scenario: Scenario) {
  const state = {
    connected: true,
    accounts: scenario.accounts.map((each) => ({ ...each })),
  };
  let written = false;
  const answer = async ({ method, url, body }: ApiRequest) => {
    const init = {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    };
    if (url.pathname === ME_PATH && method === "GET")
      return Response.json({
        user: { id: "u", role: "user", email: "dana@northwind.example" },
      });
    // The organization's apps are open, as an OpenBot starts.
    if (url.pathname === `${ORGANIZATION}/settings/apps` && method === "GET")
      return Response.json({ lockedDown: false });
    if (url.pathname === DEPLOYMENT_PATH && method === "GET")
      return deploymentResponse({
        edition: "team",
        generativeUi: true,
        builtInBots: true,
      });
    const apps = answerAppsApi(url.href, init, {
      catalogue: [],
      servers: [gmail],
      botsMayCallBack: true,
      redirectUri: null,
      composioConfigured: true,
      authorizesPerAction: false,
    });
    if (apps) return apps;
    const call = connectionsCall(url.href, init);
    if (!call) return undefined;
    if (method !== "GET") {
      await held(scenario.write);
      written = true;
      if (scenario.refuse) return connectionsProblem(409, scenario.refuse);
      if (call.operation === "make-default") {
        for (const each of state.accounts)
          each.isDefault = each.id === call.accountId;
        return new Response(null, { status: 204 });
      }
      if (call.operation === "disconnect") {
        state.connected = false;
        state.accounts = [];
        return disconnectionResponse();
      }
    }
    if (
      written &&
      scenario.readAfter &&
      (call.operation === "list" || call.operation === "accounts")
    )
      await held(scenario.readAfter);
    if (call.operation === "list")
      return connectionPage(state.connected ? [ROW] : []);
    if (!state.connected)
      return connectionsProblem(404, "There is no such connection.");
    if (call.operation === "get") return connectionResponse(ROW);
    if (call.operation === "accounts") return accountsPage(state.accounts);
    if (call.operation === "disconnect-preview")
      return disconnectPreviewResponse({ siblings: [], unanswered: 0 });
    if (call.operation === "confirm") return confirmationResponse(true);
    return undefined;
  };
  return { answer };
}

/** The description under the account named `label`, as its row draws it. */
function rowSays(page: Page, label: string) {
  return page.evaluate((label) => {
    const row = [...document.querySelectorAll("[data-slot=item]")].find(
      (item) =>
        item.querySelector("[data-slot=item-title]")?.textContent?.trim() ===
        label,
    );
    return (
      row?.querySelector("[data-slot=item-description]")?.textContent?.trim() ??
      null
    );
  }, label);
}

/** Whether the account named `label` reads as the default. */
const isDefault = (label: string) =>
  [...document.querySelectorAll("[data-slot=item]")]
    .find(
      (item) =>
        item.querySelector("[data-slot=item-title]")?.textContent?.trim() ===
        label,
    )
    ?.querySelector("[data-slot=item-description]")
    ?.textContent?.startsWith("Default.") === true;

const MAKE_DEFAULT = "[data-press=make-default]";
const DISCONNECT = "[data-press=disconnect]";

/** Marks the button to press, so a frame-by-frame timer can press it. */
async function mark(page: Page, name: string, row: string | null, as: string) {
  await page.evaluate(
    ({ name, row, as }) => {
      const scope = row
        ? [...document.querySelectorAll("[data-slot=item]")].find(
            (item) =>
              item
                .querySelector("[data-slot=item-title]")
                ?.textContent?.trim() === row,
          )
        : document;
      const button = [...(scope?.querySelectorAll("button") ?? [])].find(
        (each) => each.textContent?.trim() === name,
      );
      if (!button) throw new Error(`no ${name} button`);
      button.setAttribute("data-press", as);
    },
    { name, row, as },
  );
}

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
  return { page, unanswered };
}

const TWO = [
  account("acc_1", "dana@northwind.example", true),
  account("acc_2", "dana.whitfield@gmail.example", false),
];
const SECOND = "dana.whitfield@gmail.example";

describe.skipIf(!asked)("a person's accounts at an app", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const) {
      test(`Make default moves at once, in ${engine}, ${theme}`, async () => {
        const write = deferred();
        const { page, unanswered } = await opened(engine, theme, {
          accounts: TWO,
          write: write.held,
        });
        try {
          await page.getByText(SECOND).first().waitFor();
          await harness.ready(page);
          await harness.shot(page, "make-default-before", engine, theme);
          await mark(page, "Make default", SECOND, "make-default");
          await pressedUntil(page, MAKE_DEFAULT, isDefault, SECOND, 1_000);
          // The write is still held: the row shows the press.
          expect(await rowSays(page, SECOND)).toStartWith("Default.");
          expect(await rowSays(page, "dana@northwind.example")).not.toStartWith(
            "Default.",
          );
          await harness.shot(page, "make-default-pending", engine, theme);
          write.release();
          await wait(300);
          expect(await rowSays(page, SECOND)).toStartWith("Default.");
          await harness.ready(page);
          await harness.shot(page, "make-default-after", engine, theme);
          await expectSettled(() => page.getByRole("alert").count()).toBe(0);
          expect(unanswered).toEqual([]);
        } finally {
          write.release();
          await page.close();
        }
      }, 60_000);

      test(`Make default goes back with the server's sentence, in ${engine}, ${theme}`, async () => {
        const write = deferred();
        const { page } = await opened(engine, theme, {
          accounts: TWO,
          write: write.held,
          refuse: "Gmail wouldn't change your default account.",
        });
        try {
          await page.getByText(SECOND).first().waitFor();
          await harness.ready(page);
          await mark(page, "Make default", SECOND, "make-default");
          await pressedUntil(page, MAKE_DEFAULT, isDefault, SECOND, 1_000);
          write.release();
          await page
            .getByRole("alert")
            .filter({ hasText: "Gmail wouldn't change your default account." })
            .waitFor();
          expect(await rowSays(page, SECOND)).not.toStartWith("Default.");
          expect(await rowSays(page, "dana@northwind.example")).toStartWith(
            "Default.",
          );
          await harness.ready(page);
          await harness.shot(page, "make-default-refused", engine, theme);
        } finally {
          write.release();
          await page.close();
        }
      }, 60_000);

      test(`Disconnect reads as not connected when the server answers, in ${engine}, ${theme}`, async () => {
        const write = deferred();
        const readAfter = deferred();
        const { page } = await opened(engine, theme, {
          accounts: [account("acc_1", "dana@northwind.example", true)],
          write: write.held,
          readAfter: readAfter.held,
        });
        try {
          await page.getByRole("button", { name: "Disconnect" }).waitFor();
          await harness.ready(page);
          await harness.shot(page, "disconnect-before", engine, theme);
          // Disconnect asks first; the confirm's own Disconnect sends it.
          await page.getByRole("button", { name: "Disconnect" }).click();
          const asked = page.getByRole("dialog");
          await asked.getByRole("button", { name: "Disconnect" }).waitFor();
          // Styled for the confirm's classes too, which weren't on the page when it was first styled.
          await harness.ready(page);
          await harness.shot(page, "disconnect-asks", engine, theme);
          await asked.getByRole("button", { name: "Disconnect" }).click();
          // Until the server answers, the account is still connected.
          await wait(300);
          await expectSettled(() =>
            page.getByRole("button", { name: "Connect", exact: true }).count(),
          ).toBe(0);
          write.release();
          // The server has answered; the person's connections are held: the row says so anyway.
          await page
            .getByRole("button", { name: "Connect", exact: true })
            .waitFor();
          await harness.ready(page, { heldReads: true });
          await harness.shot(page, "disconnect-after", engine, theme);
          readAfter.release();
        } finally {
          write.release();
          readAfter.release();
          await page.close();
        }
      }, 60_000);
    }

  test.if(process.env.OPENBOT_APP_TIMING === "1")(
    "how long each press takes to show, the write and the read each 1500ms",
    async () => {
      const engine = engines[0] ?? "chromium";
      const latency = () => wait(1_500);
      {
        const { page } = await opened(engine, "light", {
          accounts: TWO,
          write: latency,
          readAfter: latency,
        });
        try {
          await page.getByText(SECOND).first().waitFor();
          await mark(page, "Make default", SECOND, "make-default");
          const moved = await pressedUntil(
            page,
            MAKE_DEFAULT,
            isDefault,
            SECOND,
            10_000,
          );
          console.log(`make default: shown ${moved} ms after the press`);
        } finally {
          await page.close();
        }
      }
      {
        const { page } = await opened(engine, "light", {
          accounts: [account("acc_1", "dana@northwind.example", true)],
          write: latency,
          readAfter: latency,
        });
        try {
          await page.getByRole("button", { name: "Disconnect" }).waitFor();
          // Timed from the confirm's Disconnect: the row's only asks.
          await page.getByRole("button", { name: "Disconnect" }).click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: "Disconnect" })
            .evaluate((button) =>
              button.setAttribute("data-press", "disconnect"),
            );
          const shown = await pressedUntil(
            page,
            DISCONNECT,
            (name) =>
              [...document.querySelectorAll("button")].some(
                (button) => button.textContent?.trim() === name,
              ),
            "Connect",
            10_000,
          );
          console.log(`disconnect: not connected ${shown} ms after the press`);
        } finally {
          await page.close();
        }
      }
    },
    60_000,
  );
});
