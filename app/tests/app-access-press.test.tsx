import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { AppAccess, AppAccessRequest } from "@/lib/app-access/queries";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
} from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessApprovalResponse,
  appAccessRequest,
  appAccessRequestPath,
  appAccessRequestsResponse,
  botAppPath,
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import { BOTS_PATH, botResponse, problemResponse } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * An app given to a Bot, in a real browser, on the two screens it is given from: an admin's
 * Approve on Requests, and the owner's own switch on a Bot's Apps page.
 *
 * PENDING AT ONCE, GIVEN WHEN THE SERVER SAYS SO, AND NOT A ROUND TRIP LATER. The press shows it is
 * out in the frame it is pressed in (Approve says "Approving…", the switch is disabled and stays
 * off), and the request leaves the inbox, or the switch comes on, when the server answers the
 * write. Each press used to wait on top of that for every plugin list on screen to be read again,
 * and these hold that read to show it no longer does. A refusal puts the control back with the
 * server's sentence, without waiting for anything to be read again either.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/app-access-press.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved before and after its press, light and dark.
 * OPENBOT_APP_TIMINGS=1 prints how long each press takes to show its answer, with the write and the
 * read each answered 1.5 s after they are asked.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const timings = process.env.OPENBOT_APP_TIMINGS === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP_DIR = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const BOT = "expenses";
const LATENCY_MS = 1500;
/** Long enough for any frame to be drawn, far short of the held read it must not wait for. */
const AT_ONCE_MS = 1000;

const EXPENSES = {
  id: BOT,
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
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

const GMAIL = {
  key: "composio-gmail",
  displayName: "Gmail",
  logo: null,
  account: "personal" as const,
};

/** A promise and the hand that settles it. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The server, for one page: what it holds, and when it answers. Until the write is asked, every
 * read is answered at once. The write waits on `write` (or `latency`), and every read asked after
 * the write was asked waits on `reads` (or `latency`), so a test holds the refetch a press used to
 * wait for. The write's outcome changes what the reads answer only once it is answered.
 */
type Server = {
  requests: AppAccessRequest[];
  apps: AppAccess[];
  /** What the write answers: done, or refused with this sentence. */
  refuse?: string;
  write?: Promise<void>;
  reads?: Promise<void>;
  latency?: number;
  writes: string[];
  unanswered: string[];
};

function server(overrides: Partial<Server> = {}): Server {
  return {
    requests: [appAccessRequest({ id: "req_gmail" })],
    apps: [
      appAccess({
        state: "owner_grantable",
        granted: false,
        givenByOwner: false,
        connectedAt: "2026-11-30T09:00:00.000Z",
      }),
    ],
    writes: [],
    unanswered: [],
    ...overrides,
  };
}

async function answer(
  state: Server,
  method: string,
  url: URL,
): Promise<Response | undefined> {
  const path = url.pathname;
  if (method === "POST") {
    state.writes.push(`${method} ${path}`);
    if (state.latency) await wait(state.latency);
    else if (state.write) await state.write;
    if (state.refuse) return problemResponse(409, state.refuse);
    if (path === `${appAccessRequestPath("req_gmail")}/approve`) {
      const [request] = state.requests;
      state.requests = [];
      if (!request) return problemResponse(404, "That request is gone.");
      return appAccessApprovalResponse({
        request: { ...request, status: "approved" },
        enabled: true,
        granted: ["composio-gmail/GMAIL_FETCH_EMAILS"],
      });
    }
    if (path === `${botAppPath(BOT, "composio-gmail")}/give`) {
      state.apps = state.apps.map((app) => ({
        ...app,
        state: "ready",
        granted: true,
        givenByOwner: true,
      }));
      return Response.json({ given: ["composio-gmail/GMAIL_FETCH_EMAILS"] });
    }
    return undefined;
  }
  if (method !== "GET") return undefined;
  if (state.writes.length > 0) {
    if (state.latency) await wait(state.latency);
    else if (state.reads) await state.reads;
  }
  if (path === DEPLOYMENT_PATH) return deploymentResponse({ edition: "team" });
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "admin",
      },
    });
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === APP_ACCESS_REQUESTS_PATH)
    return appAccessRequestsResponse(state.requests);
  if (path === `${BOTS_PATH}/${BOT}`) return botResponse(EXPENSES);
  if (path === botAppsPath(BOT)) return botAppsResponse(state.apps);
  if (path === GIVEABLE_APPS_PATH) return giveableAppsResponse([GMAIL]);
  if (path === botGrantsPath(BOT)) return botGrantsResponse();
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "app-access-press.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP_DIR, "node_modules", name),
    join(APP_DIR, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", APP_DIR),
  );
  const entry = join(APP_DIR, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Styles the page for the classes on it now, as the app's build styles it. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const sheet = await stylesheet([...new Set(classes)]);
  await page.evaluate((content) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = content;
  }, sheet);
  await page.evaluate(() => document.fonts.ready);
}

async function open(
  engine: string,
  path: string,
  state: Server,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1000, height: 800 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const where = url.pathname;
    if (where === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.startsWith("/api/")) {
      const response = await answer(state, request.method(), url).catch(
        () => undefined,
      );
      if (!response) state.unanswered.push(`${request.method()} ${where}`);
      return response
        ? route
            .fulfill({
              status: response.status,
              contentType:
                response.headers.get("content-type") ?? "application/json",
              body: await response.text(),
            })
            .catch(() => undefined)
        : route
            .fulfill({ status: 404, json: { detail: "Not found." } })
            .catch(() => undefined);
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/**
 * Milliseconds from the press to the frame `shown` first holds, measured in the page: the press is
 * dispatched there, and a frame loop watches for the answer.
 */
async function pressToShown(
  page: Page,
  press: string,
  shown: string,
): Promise<number> {
  return page.evaluate(
    ([press, shown]) =>
      new Promise<number>((resolve) => {
        const target = document.querySelector<HTMLElement>(press);
        if (!target) throw new Error(`nothing at ${press}`);
        const start = performance.now();
        target.click();
        const look = () => {
          if (new Function(`return (${shown})`)() === true)
            resolve(Math.round(performance.now() - start));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    [press, shown] as const,
  );
}

/** Once `locator` is on the page: styled as the app's build styles it, so it can be pressed. */
async function drawn(page: Page, locator: Locator) {
  await locator.waitFor({ state: "attached" });
  await style(page);
  await locator.waitFor();
}

async function photograph(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

const gmailRow = '[data-request="req_gmail"]';
const yourGmail = '[role="switch"][aria-label="Let Expenses use Gmail"]';

describe.skipIf(!asked)("an app given to a Bot answers its press", () => {
  for (const engine of engines) {
    test(`Approve says it is out at once, and the request leaves when the server approves it, in ${engine}`, async () => {
      const write = gate();
      const reads = gate();
      const state = server({ write: write.opened, reads: reads.opened });
      const page = await open(engine, "/requests", state);
      try {
        const row = page.locator(gmailRow);
        await drawn(page, row);
        await row.getByRole("button", { name: "Approve" }).click();
        // Out, and said so, while the server has not answered.
        // clock: the check itself: it shows within AT_ONCE_MS.
        await row
          .getByRole("button", { name: "Approving…" })
          .waitFor({ timeout: AT_ONCE_MS });
        await expectSettled(() => row.count()).toBe(1);
        // Answered: the request leaves with every read after it still held.
        write.open();
        // clock: the check itself: it shows within AT_ONCE_MS.
        await row.waitFor({ state: "detached", timeout: AT_ONCE_MS });
        // And it stays gone once the inbox read the press used to wait for has landed.
        const reread = page.waitForResponse((response) =>
          response.url().includes(APP_ACCESS_REQUESTS_PATH),
        );
        reads.open();
        await reread;
        await still(page);
        await expectSettled(() => page.locator(gmailRow).count()).toBe(0);
        expect(state.unanswered).toEqual([]);
      } finally {
        reads.open();
        write.open();
        await page.close();
      }
    }, 60_000);

    test(`a refused Approve leaves the request with the server's sentence, without waiting for a read, in ${engine}`, async () => {
      const reads = gate();
      const state = server({
        refuse: "Connect the shared Gmail account first.",
        reads: reads.opened,
      });
      const page = await open(engine, "/requests", state);
      try {
        const row = page.locator(gmailRow);
        await drawn(page, row);
        await row.getByRole("button", { name: "Approve" }).click();
        // clock: the check itself: it shows within AT_ONCE_MS.
        await row
          .getByRole("alert")
          .filter({ hasText: "Connect the shared Gmail account first." })
          .waitFor({ timeout: AT_ONCE_MS });
        await expectSettled(() =>
          row.getByRole("button", { name: "Approve" }).isEnabled(),
        ).toBe(true);
        expect(state.unanswered).toEqual([]);
      } finally {
        reads.open();
        await page.close();
      }
    }, 60_000);

    test(`the switch on a Bot's Apps waits for the server, then comes on with every read after it held, in ${engine}`, async () => {
      const write = gate();
      const reads = gate();
      const state = server({ write: write.opened, reads: reads.opened });
      const page = await open(engine, `/bots/${BOT}/apps`, state);
      try {
        const toggle = page.locator(yourGmail);
        await drawn(page, toggle);
        await expectSettled(() => toggle.getAttribute("aria-checked")).toBe(
          "false",
        );
        await toggle.click();
        /*
         * Out: the switch shows the press at once, dimmed (disabled), and the row never says the Bot
         * can use the app before the server says so.
         */
        // clock: the check itself: it shows within AT_ONCE_MS.
        await page.waitForFunction(
          (selector) =>
            document.querySelector(selector)?.hasAttribute("disabled") ||
            document.querySelector(selector)?.getAttribute("aria-disabled") ===
              "true",
          yourGmail,
          { timeout: AT_ONCE_MS },
        );
        await expectSettled(() =>
          page.getByText("Expenses can use your Gmail.").count(),
        ).toBe(0);
        // Answered: on, from the server's own answer, while the reads behind it are held.
        write.open();
        // clock: the check itself: it shows within AT_ONCE_MS.
        await page.waitForFunction(
          (selector) =>
            document.querySelector(selector)?.getAttribute("aria-checked") ===
            "true",
          yourGmail,
          { timeout: AT_ONCE_MS },
        );
        // clock: the check itself: it shows within AT_ONCE_MS.
        await page
          .getByText("Expenses can use your Gmail.")
          .waitFor({ timeout: AT_ONCE_MS });
        // And no flicker once the reads land: still on, and no longer waiting.
        reads.open();
        await page.waitForFunction((selector) => {
          const element = document.querySelector(selector);
          return (
            element?.getAttribute("aria-checked") === "true" &&
            !element.hasAttribute("disabled") &&
            element.getAttribute("aria-disabled") !== "true"
          );
        }, yourGmail);
        expect(state.unanswered).toEqual([]);
      } finally {
        reads.open();
        write.open();
        await page.close();
      }
    }, 60_000);

    test(`a refused switch goes back with the server's sentence, without waiting for a read, in ${engine}`, async () => {
      const reads = gate();
      const state = server({
        refuse: "An admin turned off giving apps to your own Bots.",
        reads: reads.opened,
      });
      const page = await open(engine, `/bots/${BOT}/apps`, state);
      try {
        const toggle = page.locator(yourGmail);
        await drawn(page, toggle);
        await toggle.click();
        // clock: the check itself: it shows within AT_ONCE_MS.
        await page
          .getByRole("alert")
          .filter({
            hasText: "An admin turned off giving apps to your own Bots.",
          })
          .waitFor({ timeout: AT_ONCE_MS });
        await expectSettled(() => toggle.getAttribute("aria-checked")).toBe(
          "false",
        );
        await expectSettled(() => toggle.isEnabled()).toBe(true);
        expect(state.unanswered).toEqual([]);
      } finally {
        reads.open();
        await page.close();
      }
    }, 60_000);

    test.skipIf(!timings)(
      `how long each press takes to show its answer, in ${engine}`,
      async () => {
        const approve = await open(
          engine,
          "/requests",
          server({ latency: LATENCY_MS }),
        );
        try {
          await drawn(approve, approve.locator(gmailRow));
          const ms = await pressToShown(
            approve,
            `${gmailRow} button:last-of-type`,
            `document.querySelector('${gmailRow}') === null`,
          );
          console.log(`[timing] ${engine} Approve → request gone: ${ms} ms`);
        } finally {
          await approve.close();
        }
        const give = await open(
          engine,
          `/bots/${BOT}/apps`,
          server({ latency: LATENCY_MS }),
        );
        try {
          await drawn(give, give.locator(yourGmail));
          const ms = await pressToShown(
            give,
            yourGmail,
            `document.querySelector('${yourGmail.replaceAll("'", "\\'")}')?.getAttribute('aria-checked') === 'true'`,
          );
          console.log(`[timing] ${engine} Your apps switch → on: ${ms} ms`);
        } finally {
          await give.close();
        }
      },
      60_000,
    );

    if (shots)
      for (const theme of ["light", "dark"] as const)
        test(`screens before and after the press, ${engine}, ${theme}`, async () => {
          for (const [name, path, press] of [
            ["requests", "/requests", "approve"],
            ["bot-apps", `/bots/${BOT}/apps`, "switch"],
          ] as const) {
            const write = gate();
            const reads = gate();
            const state = server({ write: write.opened, reads: reads.opened });
            const page = await open(engine, path, state, theme);
            try {
              const control =
                press === "approve"
                  ? page
                      .locator(gmailRow)
                      .getByRole("button", { name: "Approve" })
                  : page.locator(yourGmail);
              await drawn(page, control);
              await photograph(page, `${name}-${engine}-${theme}-before`);
              await control.click();
              await photograph(page, `${name}-${engine}-${theme}-pending`);
              write.open();
              // The server's answer drawn: the request gone, or the switch on.
              if (press === "approve")
                await page.locator(gmailRow).waitFor({ state: "detached" });
              else
                await page.waitForFunction(
                  (selector) =>
                    document
                      .querySelector(selector)
                      ?.getAttribute("aria-checked") === "true",
                  yourGmail,
                );
              await photograph(page, `${name}-${engine}-${theme}-answered`);
              const reread = page.waitForResponse((response) =>
                response
                  .url()
                  .includes(
                    press === "approve"
                      ? APP_ACCESS_REQUESTS_PATH
                      : botAppsPath(BOT),
                  ),
              );
              reads.open();
              await reread;
              await photograph(page, `${name}-${engine}-${theme}-after`);
            } finally {
              reads.open();
              write.open();
              await page.close();
            }
          }
        }, 90_000);
  }
});
