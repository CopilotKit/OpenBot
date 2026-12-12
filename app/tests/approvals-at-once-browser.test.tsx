import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import {
  approvalInboxResponse,
  approvalWriteResponse,
  problemResponse,
  type TestInbox,
} from "./approvals-api";
import { bundle, packageDir, stylesheet } from "./artifacts-screens.harness";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { answerScheduleLists } from "./schedules-api";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A press on an approval answers in the frame it was made in, as Claude's and ChatGPT's do, and the
 * work goes on behind it.
 *
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up"): a switch in Settings
 * → Approvals stayed where it was until the server had saved it and every list of the inbox had been
 * read again, a second round trip. Removing one rule greyed out every rule for as long. Allow on a
 * Needs you row left the row up, its buttons greyed, until the whole inbox had been read again,
 * though the server had already said the action was allowed.
 *
 * So, with the server held (each write, then the read after it, kept waiting by the test):
 *
 * - a switch shows its new place in the frame it is pressed in, dimmed while the server has not
 *   answered, and keeps that place with the server's answer in and the read after it still out;
 * - a switch the server refuses goes back, and the page says the server's reason;
 * - removing one rule waits on that rule alone, and the rule goes once the server removed it;
 * - Allow never shows as allowed before the server says so: its buttons wait at once, and the row
 *   leaves when the server has decided, not after the inbox is read again;
 * - a decision the server refuses leaves the row, its buttons back, with the server's reason.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approvals-at-once-browser.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_TIMINGS=1 each press is also timed against a server that takes 1500 ms to save and
 * 1500 ms to read, from the press to the frame where its answer shows, and printed. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved before and after its press.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const timings = process.env.OPENBOT_APP_TIMINGS === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

/**
 * The longest a press may take to show while its write is held: far under the hold, never near a
 * frame. On a quiet machine it shows in 5 to 15 ms; under CI's eight browsers a WebKit frame has
 * taken 150 ms (press-at-once.harness.ts says more).
 */
const AT_ONCE_MS = 1_000;

const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "inbox",
  name: "Inbox Bot",
  mine: true,
  canManage: true,
};

const RULE = (id: string, toolRef: string) => ({
  id,
  botId: "*",
  toolRef,
  effect: "*",
  scope: "*",
  behaviour: "ask",
});

/** What the person's approvals hold when a test starts: nothing turned on, two rules, one request. */
function startingInbox(): TestInbox {
  return {
    enabled: false,
    preferences: { enabled: false, autoReview: false, hostCommands: "ask" },
    team: {
      enforceAutoReview: false,
      customRulesEnabled: true,
      hostCommandsCap: "allow",
    },
    rules: [
      RULE("gmail", "composio-gmail/GMAIL_SEND_EMAIL"),
      RULE("drive", "composio-googledrive/*"),
    ],
    teamRules: [],
    questions: [],
    requests: [
      {
        id: "r-order",
        action: {
          botId: "inbox",
          toolRef: "computer_click",
          effect: "write",
          scope: "shop.example",
          threadId: "t-order",
          args: { element: "Place order" },
          target: null,
          policy: {
            behaviour: "ask",
            source: "kind",
            reason: "Paying, buying or moving money asks you first.",
          },
        },
      },
    ],
  };
}

type Deferred = { promise: Promise<void>; release: () => void };
function deferred(): Deferred {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * The server, as these screens reach it: what it holds, and, when a test says so, a write or a read
 * kept waiting until the test lets it go, or a write refused with the server's sentence.
 */
class Server {
  inbox = startingInbox();
  /** Writes wait for this, when set. */
  writes: Deferred | null = null;
  /** Reads wait for this, when set. */
  reads: Deferred | null = null;
  /** A write is refused with this sentence, when set. */
  refuse: string | null = null;
  /** How long each write and read takes, when set: the timed runs' latency. */
  latency = 0;
  /** Writes the server has received. */
  written: string[] = [];

  async answer(
    method: string,
    url: URL,
    body: string | null,
  ): Promise<Response | undefined> {
    const path = url.pathname;
    if (this.latency) await Bun.sleep(this.latency);
    if (method !== "GET") {
      this.written.push(`${method} ${path}`);
      if (this.writes) await this.writes.promise;
      if (this.refuse) return problemResponse(403, this.refuse);
      const answer = approvalWriteResponse(
        url.href,
        { method, body: body ?? undefined },
        this.inbox,
      );
      this.keep(method, path, body);
      return answer;
    }
    if (this.reads) await this.reads.promise;
    return this.read(url);
  }

  /** What a write changed, so the read after it says so, as the real server's would. */
  keep(method: string, path: string, body: string | null) {
    const sent = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
    const inbox = this.inbox;
    if (path.endsWith("/people/me/approval-preferences")) {
      inbox.preferences = { ...inbox.preferences, ...sent };
      if (typeof sent.enabled === "boolean") inbox.enabled = sent.enabled;
    } else if (path.endsWith("/approval-settings"))
      inbox.team = { ...inbox.team, ...sent };
    else if (path.includes("/people/me/approval-rules/") && method === "DELETE")
      inbox.rules = (inbox.rules ?? []).filter(
        (rule) => !path.endsWith(`/${(rule as { id: string }).id}`),
      );
    else if (path.endsWith("/decide"))
      inbox.requests = (inbox.requests ?? []).map((request) =>
        path.includes(`/${(request as { id: string }).id}/`)
          ? {
              ...(request as object),
              status: sent.decision === "deny" ? "denied" : "approved",
              decision: sent.decision,
              decidedAt: "2026-11-14T09:00:00.000Z",
            }
          : request,
      );
  }

  read(url: URL): Response | undefined {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({
        edition: "team",
        generativeUi: true,
        builtInBots: true,
      });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "dana",
          name: "Dana Whitfield",
          email: "dana.whitfield@northwind.example",
          role: "admin",
        },
        version: "v1.2.12",
      });
    if (path === SETUP_CHECKLIST_PATH)
      return setupChecklistResponse({ audience: "admin", rows: [] });
    if (path === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "default",
            slug: "northwind",
            name: "Northwind Freight",
            role: "owner",
            active: true,
            personal: false,
            joinedAt: "2026-11-01T09:00:00.000Z",
          },
        ],
        canCreate: true,
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/shared-use-requests`)
      return Response.json({ sharedUseRequests: [], nextCursor: null });
    if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
    if (path === `${ORGANIZATION}/reviewer-guidance`)
      return Response.json({ guidance: null });
    if (path === `${ORGANIZATION}/tasks`)
      return Response.json({ tasks: [], nextCursor: null });
    if (path === CONVERSATIONS_PATH) return Response.json(conversationPage([]));
    return (
      approvalInboxResponse(url.href, this.inbox) ??
      answerScheduleLists(url.href, { method: "GET" }) ??
      answerBotsList(url.href, { method: "GET" }, { visible: [BOT] }) ??
      answerBotAttention(
        url.href,
        { method: "GET" },
        {
          bots: [
            attentionOf("inbox", "Inbox Bot", {
              tasks: { needsInput: 0, ready: 0, failed: 0 },
            }),
          ],
        },
      )
    );
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("approvals-at-once.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Each stylesheet built so far, by the classes it was built for. */
const css = new Map<string, string>();

/** Styles the page for the classes on it now, as the app's build styles it. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const key = [...new Set(classes)].sort().join(" ");
  let sheet = css.get(key);
  if (!sheet) {
    sheet = await stylesheet(key.split(" "));
    css.set(key, sheet);
  }
  await page.evaluate((content) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = content;
  }, sheet);
}

/** One of the screens, in `engine`, answered by `server`, once its first `ready` text is drawn. */
async function open(
  engine: string,
  theme: Theme,
  server: Server,
  path: string,
  ready: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(installReader);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname.startsWith("/api/")) {
      const response = await server.answer(
        request.method(),
        url,
        request.postData(),
      );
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
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page
    .getByText(ready)
    .first()
    .waitFor()
    .catch(async (error) => {
      // What the page drew instead, to say why.
      console.error(await page.evaluate(() => document.body.innerText));
      await page.close();
      throw error;
    });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What the page shows that a press changes, read in the page on every frame. */
type Shown =
  | { switchOf: string; checked: boolean; disabled?: boolean }
  | { button: string; disabled: boolean }
  | { removes: number }
  | { gone: string };

/**
 * Press what `press` names, in the page, and count the milliseconds to the first frame that shows
 * `shown`, or Infinity when no frame does within `within` ms.
 */
async function pressUntil(
  page: Page,
  press: { switchOf: string } | { button: string; nth?: number },
  shown: Shown,
  within = 4_000,
): Promise<number> {
  return page.evaluate(
    async ({ press, shown, within }) => {
      const reader = (window as unknown as { __reader: Reader }).__reader;
      const target =
        "switchOf" in press
          ? reader.switchOf(press.switchOf)
          : reader.buttonNamed(press.button, press.nth);
      if (!target)
        throw new Error(`nothing to press: ${JSON.stringify(press)}`);
      const start = performance.now();
      target.click();
      return new Promise<number>((resolve) => {
        const frame = () => {
          const spent = performance.now() - start;
          if (reader.showing(shown)) resolve(spent);
          else if (spent > within) resolve(Number.POSITIVE_INFINITY);
          else requestAnimationFrame(frame);
        };
        frame();
      });
    },
    { press, shown, within },
  );
}

type Reader = {
  buttonNamed: (name: string, nth?: number) => HTMLButtonElement | undefined;
  switchOf: (title: string) => HTMLElement | null;
  showing: (shown: Shown) => boolean;
};

/** Reads what the page shows, put in the page before it loads so every check reads it one way. */
function installReader() {
  const buttons = (name: string) =>
    [...document.querySelectorAll("button")].filter(
      (button) => button.textContent?.trim() === name,
    );
  const switchOf = (title: string) =>
    document.querySelector<HTMLElement>(
      `[role=switch][aria-labelledby="${title}"]`,
    );
  const reader: Reader = {
    buttonNamed: (name, nth = 0) => buttons(name)[nth],
    switchOf,
    showing: (shown) => {
      if ("switchOf" in shown) {
        const control = switchOf(shown.switchOf);
        return (
          control?.getAttribute("aria-checked") === String(shown.checked) &&
          (shown.disabled === undefined ||
            control.hasAttribute("data-disabled") === shown.disabled)
        );
      }
      if ("button" in shown)
        return buttons(shown.button).some(
          (button) => button.disabled === shown.disabled,
        );
      // Rules listed, each with its Remove: one being removed is listed until it is gone.
      if ("removes" in shown) return buttons("Remove").length === shown.removes;
      return !document.body.innerText.includes(shown.gone);
    },
  };
  (window as unknown as { __reader: Reader }).__reader = reader;
}

/** Whether the page shows `shown` now, waiting up to `within` ms for it. */
async function shows(page: Page, shown: Shown, within = 4_000) {
  const until = Date.now() + within;
  for (;;) {
    const now = await page.evaluate(
      (shown) =>
        (window as unknown as { __reader: Reader }).__reader.showing(shown),
      shown,
    );
    if (now || Date.now() > until) return now;
    await Bun.sleep(25);
  }
}

/** The sentences the page says in alerts now. */
const alerts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[role=alert]")].map(
      (alert) => alert.textContent?.trim() ?? "",
    ),
  );

async function shoot(page: Page, name: string, engine: string, theme: Theme) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.screenshot({
    path: join(shots, `${name}-${engine}-${theme}.png`),
  });
}

const AUTO_REVIEW = "auto-review-title";
/** The waiting order's row, by the line that says why it asks. */
const ORDER = "Paying, buying or moving money asks you first.";
const REFUSED = "Only an admin can change this for you.";

describe.skipIf(!asked)("a press on an approval answers at once", () => {
  const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
    .split(",")
    .map((name) => name.trim());
  for (const engine of engines)
    for (const theme of THEMES) {
      test(`a switch moves when pressed and holds while the server answers, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await open(
          engine,
          theme,
          server,
          "/settings/approvals",
          "Auto-review",
        );
        try {
          await shoot(page, "auto-review-before", engine, theme);
          server.writes = deferred();
          server.reads = deferred();
          const ms = await pressUntil(
            page,
            { switchOf: AUTO_REVIEW },
            { switchOf: AUTO_REVIEW, checked: true },
          );
          console.log(
            `[${engine}] Auto-review switch shown on: ${ms.toFixed(1)} ms`,
          );
          expect(ms).toBeLessThan(AT_ONCE_MS);
          // Not saved yet, and it says so: dimmed while the server has not answered.
          expect(server.written).toEqual([
            "PATCH /api/v2/organizations/default/people/me/approval-preferences",
          ]);
          expect(
            await shows(
              page,
              { switchOf: AUTO_REVIEW, checked: true, disabled: true },
              0,
            ),
          ).toBe(true);
          await shoot(page, "auto-review-pending", engine, theme);
          // The server answers; the read after it is still out, and the switch stays on, not dimmed.
          server.writes.release();
          expect(
            await shows(page, {
              switchOf: AUTO_REVIEW,
              checked: true,
              disabled: false,
            }),
          ).toBe(true);
          server.reads.release();
          server.reads = null;
          await still(page);
          expect(
            await shows(
              page,
              { switchOf: AUTO_REVIEW, checked: true, disabled: false },
              0,
            ),
          ).toBe(true);
          expect(await alerts(page)).toEqual([]);
          await shoot(page, "auto-review-after", engine, theme);
        } finally {
          server.writes?.release();
          server.reads?.release();
          await page.close();
        }
      }, 30_000);

      test(`a switch the server refuses goes back and says why, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await open(
          engine,
          theme,
          server,
          "/settings/approvals",
          "Auto-review",
        );
        try {
          server.writes = deferred();
          server.refuse = REFUSED;
          const ms = await pressUntil(
            page,
            { switchOf: AUTO_REVIEW },
            { switchOf: AUTO_REVIEW, checked: true },
          );
          expect(ms).toBeLessThan(AT_ONCE_MS);
          server.writes.release();
          expect(
            await shows(page, {
              switchOf: AUTO_REVIEW,
              checked: false,
              disabled: false,
            }),
          ).toBe(true);
          expect(await alerts(page)).toContain(REFUSED);
          await shoot(page, "auto-review-refused", engine, theme);
        } finally {
          server.writes?.release();
          await page.close();
        }
      }, 30_000);

      test(`removing one rule waits on that rule alone, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await open(
          engine,
          theme,
          server,
          "/settings/approvals",
          "Rules for every Bot",
        );
        try {
          server.writes = deferred();
          server.reads = deferred();
          const ms = await pressUntil(
            page,
            { button: "Remove", nth: 0 },
            { button: "Remove", disabled: true },
          );
          console.log(
            `[${engine}] Remove shown as waiting: ${ms.toFixed(1)} ms`,
          );
          expect(ms).toBeLessThan(AT_ONCE_MS);
          // Still listed while the server has not removed it: it still applies.
          expect(await shows(page, { removes: 2 }, 0)).toBe(true);
          // The other rule can still be changed or removed while the first one goes.
          expect(
            await shows(page, { button: "Remove", disabled: false }, 0),
          ).toBe(true);
          await shoot(page, "rule-removing", engine, theme);
          // Gone once the server removed it, with the read after it still out.
          server.writes.release();
          expect(await shows(page, { removes: 1 })).toBe(true);
          expect(
            await shows(page, { button: "Remove", disabled: false }, 0),
          ).toBe(true);
        } finally {
          server.writes?.release();
          server.reads?.release();
          await page.close();
        }
      }, 30_000);

      test(`Allow waits for the server, and the row leaves when it has decided, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await open(engine, theme, server, "/bots/inbox", ORDER);
        try {
          await shoot(page, "allow-before", engine, theme);
          server.writes = deferred();
          const ms = await pressUntil(
            page,
            { button: "Allow" },
            { button: "Allow", disabled: true },
          );
          console.log(
            `[${engine}] Allow shown as waiting: ${ms.toFixed(1)} ms`,
          );
          expect(ms).toBeLessThan(AT_ONCE_MS);
          // Never shown as allowed before the server says so: the row is still there, waiting.
          await expectSettled(() =>
            page.getByText(ORDER).count(),
          ).toBeGreaterThan(0);
          await shoot(page, "allow-pending", engine, theme);
          // The server decides; every read after it is held, and the row goes all the same.
          server.reads = deferred();
          server.writes.release();
          expect(await shows(page, { gone: ORDER })).toBe(true);
          await shoot(page, "allow-after", engine, theme);
        } finally {
          server.writes?.release();
          server.reads?.release();
          await page.close();
        }
      }, 30_000);

      test(`a decision the server refuses leaves the row and says why, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await open(engine, theme, server, "/bots/inbox", ORDER);
        try {
          server.writes = deferred();
          server.refuse = REFUSED;
          expect(
            await pressUntil(
              page,
              { button: "Allow" },
              { button: "Allow", disabled: true },
            ),
          ).toBeLessThan(AT_ONCE_MS);
          server.writes.release();
          expect(await shows(page, { button: "Allow", disabled: false })).toBe(
            true,
          );
          await expectSettled(() =>
            page.getByText(ORDER).count(),
          ).toBeGreaterThan(0);
          expect(await alerts(page)).toContain(REFUSED);
          await shoot(page, "allow-refused", engine, theme);
        } finally {
          server.writes?.release();
          await page.close();
        }
      }, 30_000);

      test.skipIf(!timings)(
        `timed against a slow server, in ${engine}`,
        async () => {
          for (const [name, path, ready, press, shown] of [
            [
              "Auto-review switch on",
              "/settings/approvals",
              "Auto-review",
              { switchOf: AUTO_REVIEW },
              { switchOf: AUTO_REVIEW, checked: true },
            ],
            [
              "Auto-review switch saved (solid)",
              "/settings/approvals",
              "Auto-review",
              { switchOf: AUTO_REVIEW },
              { switchOf: AUTO_REVIEW, checked: true, disabled: false },
            ],
            [
              "Remove: rule gone",
              "/settings/approvals",
              "Rules for every Bot",
              { button: "Remove" },
              { removes: 1 },
            ],
            [
              "Allow: buttons waiting",
              "/bots/inbox",
              ORDER,
              { button: "Allow" },
              { button: "Allow", disabled: true },
            ],
            [
              "Allow: row gone",
              "/bots/inbox",
              ORDER,
              { button: "Allow" },
              { gone: ORDER },
            ],
          ] as const) {
            const server = new Server();
            const page = await open(engine, theme, server, path, ready);
            try {
              server.latency = 1_500;
              const ms = await pressUntil(page, press, shown, 10_000);
              console.log(`[timing ${engine}] ${name}: ${ms.toFixed(0)} ms`);
            } finally {
              await page.close();
            }
          }
        },
        120_000,
      );
    }
});
