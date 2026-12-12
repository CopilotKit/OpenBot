import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page, Route } from "playwright-core";
import type { Bot, Routine } from "@/lib/api/generated/model";
import { waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import {
  APP,
  bundle,
  ORIGIN,
  packageDir,
  stylesheet,
} from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * A press changes the screen before the server answers, and what the server answered is drawn
 * without waiting for anything else to be read again.
 *
 * Reported by David: "anything you do takes 4 or 5 seconds for anything to show up on the screen",
 * making a new Bot the example. Every write's `onSuccess` returned its `invalidateQueries`, and
 * TanStack Query waits for a promise a mutation callback returns before the write is done: so New
 * Bot waited for the create, then for the whole roster to be read again, then for each app to be
 * given, before it said the Bot was ready, and the Bot's page then waited for the Bot to be read
 * again before it drew anything. A routine's switch stayed where it was until the write and the
 * read after it had both answered.
 *
 * Now the server's answer goes into the cache and everything else is read again behind it
 * (lib/in-background.ts), the apps are given while the sheet says the Bot is ready, and a routine's
 * switch moves when it is pressed and goes back if the server refuses.
 *
 * Rendered in a real browser, because what was wrong is what a person sees and how long they wait
 * for it. The Bots page with its New Bot sheet, a Bot's page and the Routines page are the app's own
 * routes (writes-answer-at-once.fixture.tsx); only OpenBot's API is the routes below, which answer
 * in its shapes and can hold any answer back.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/writes-answer-at-once-browser.test.tsx
 *
 * With OPENBOT_APP_TIMINGS=1 it also times New Bot and a routine's switch with every answer
 * 300ms away and a create taking 800ms, and prints them. With OPENBOT_APP_SHOTS=<dir> it saves the
 * New Bot sheet while it creates, once it says the Bot is ready, and the Bot's page after, light and
 * dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const timings = process.env.OPENBOT_APP_TIMINGS === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORGANIZATION = "/api/v2/organizations/default";

/** A Bot in the API's own shape, every field the spec requires. */
function bot(id: string, name: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: `You are ${name}.`,
    avatarSeed: name,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: true,
    mine: true,
    assignedToMe: false,
    lastConversationAt: null,
    builtIn: true,
    runsOnOpenBotModel: true,
    keyFromOpenBot: true,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

const GENERAL = bot("general-assistant", "General Assistant");
const MADE = bot("bot-expense-review", "Expense Review", {
  title: "Powered by OpenBot",
});

/** A routine in the API's own shape. */
const ROUTINE: Routine = {
  id: "r-brief",
  botId: GENERAL.id,
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "UTC",
  instruction: "Send me the morning brief.",
  title: "Morning brief",
  conversation: { id: "c-brief", name: null, title: "Brief", gone: false },
  enabled: true,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-11-20T10:00:00.000Z",
} as Routine;

/** A refusal as the API sends one: problem details with the server's own sentence. */
function problem(status: number, detail: string) {
  return {
    status,
    contentType: "application/problem+json",
    body: JSON.stringify({
      type: "about:blank",
      title: "Refused",
      status,
      code: "VALIDATION_ERROR",
      detail,
    }),
  };
}

/** What the server holds, which a test changes as the server would. */
type Server = {
  bots: Bot[];
  routines: Routine[];
  /** What a create of a Bot answers: the Bot made, or a refusal. */
  create: "made" | { refuse: string };
  /** What pausing a routine answers. */
  pause: "paused" | { refuse: string };
};

/** The server's answer to one request, or undefined for one nobody here reads. */
function answer(
  server: Server,
  method: string,
  url: URL,
): { status?: number; json?: unknown; contentType?: string; body?: string } {
  const path = url.pathname;
  if (method === "POST" && path === `${ORGANIZATION}/bots`) {
    if (server.create !== "made") return problem(400, server.create.refuse);
    server.bots = [...server.bots, MADE];
    return { status: 201, json: { bot: MADE } };
  }
  if (
    method === "POST" &&
    path === `${ORGANIZATION}/routines/${ROUTINE.id}/pause`
  ) {
    if (server.pause !== "paused") return problem(409, server.pause.refuse);
    server.routines = server.routines.map((each) =>
      each.id === ROUTINE.id ? { ...each, enabled: false } : each,
    );
    return { json: { enabled: false } };
  }
  if (method !== "GET") return { status: 404, json: { detail: "Not found." } };
  switch (path) {
    case "/api/v2/people/me/organizations":
      return {
        json: {
          organizations: [
            {
              id: "default",
              slug: "default",
              name: "Acme Freight",
              role: "admin",
              personal: false,
              active: true,
            },
          ],
          canCreate: true,
          nextCursor: null,
        },
      };
    case `${ORGANIZATION}/deployment`:
      return { json: deploymentBody({ edition: "team", builtInBots: true }) };
    case `${ORGANIZATION}/people/me`:
      return {
        json: {
          person: personBody({
            id: "dana",
            name: "Dana Whitfield",
            email: "dana@example.com",
            role: "admin",
          }),
          openbotVersion: "v1.2.12",
        },
      };
    case `${ORGANIZATION}/people/me/capabilities`:
      return { json: { capabilities: {}, enforced: true } };
    case `${ORGANIZATION}/people/me/giveable-apps`:
      return { json: { apps: [], nextCursor: null } };
    case `${ORGANIZATION}/people/me/bot-attention`:
      return { json: { attention: [], lastPingId: null, nextCursor: null } };
    case `${ORGANIZATION}/bots`:
      return {
        json: {
          bots: server.bots.filter(
            (each) =>
              each.hidden === (url.searchParams.get("hidden") === "true"),
          ),
          nextCursor: null,
        },
      };
    case `${ORGANIZATION}/routines`:
      return { json: { routines: server.routines, nextCursor: null } };
    case `${ORGANIZATION}/goals`:
      return { json: { goals: [], nextCursor: null } };
    case `${ORGANIZATION}/check-ins`:
      return { json: { checkIns: [], allowed: true, nextCursor: null } };
    case `${ORGANIZATION}/check-in-items`:
      return { json: { checkInItems: [], nextCursor: null } };
  }
  const one = server.bots.find(
    (each) => path === `${ORGANIZATION}/bots/${each.id}`,
  );
  if (one) return { json: { bot: one } };
  return { status: 404, json: { detail: "Not found." } };
}

/**
 * The server's answers, each after `delayMs`, and any request `held` names kept waiting until the
 * test lets it go. Every request is recorded with when it was sent.
 */
type Wire = {
  server: Server;
  delayMs: number;
  /** Requests kept waiting, by a test of their method and address. */
  held: Array<(method: string, url: URL) => boolean>;
  /** What a held request waits on. */
  gate: Promise<void>;
  /** Lets every held request go, and holds nothing more until told. */
  release: () => void;
  sent: Array<{ method: string; path: string }>;
};

function wire(server: Server, delayMs = 0): Wire {
  let released: () => void = () => {};
  const closed = () =>
    new Promise<void>((resolve) => {
      released = resolve;
    });
  const state: Wire = {
    server,
    delayMs,
    held: [],
    sent: [],
    gate: closed(),
    release: () => {
      released();
      state.held = [];
      state.gate = closed();
    },
  };
  return state;
}

let script: string;
let css: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("writes-answer-at-once.fixture.tsx");
  // Every class the pages here can draw, read from their source.
  const sources = [
    "ui",
    "layout",
    "agents",
    "bots",
    "bot-profile",
    "routines",
    "plugins",
    "edition",
  ]
    .flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => join(APP, "src", "components", dir, file)),
    )
    .concat(
      join(APP, "src", "routes", "_authed", "_app", "bots.index.tsx"),
      join(APP, "src", "routes", "_authed", "_app", "routines.tsx"),
    )
    .flatMap((file) => readFileSync(file, "utf8").split(/[\s"'`]+/));
  css = await stylesheet([...new Set(sources)].sort());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The app opened at `path`, its API answered by `on`. */
async function open(
  browser: Browser,
  on: Wire,
  path: string,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
    deviceScaleFactor: shots ? 2 : 1,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const at = url.pathname;
    if (at.startsWith("/api/")) {
      const method = request.method();
      on.sent.push({ method, path: at });
      if (on.held.some((holds) => holds(method, url))) await on.gate;
      if (on.delayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, on.delayMs));
      const said = answer(on.server, method, url);
      return route
        .fulfill(
          said.body !== undefined
            ? {
                status: said.status ?? 200,
                contentType: said.contentType,
                body: said.body,
              }
            : { status: said.status ?? 200, json: said.json },
        )
        .catch(() => undefined);
    }
    if (at === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Where the page keeps each mark's time from the press, null until it is first seen. */
type PressTimes = { __pressTimes?: Record<string, number | null> };

/**
 * Milliseconds from a press to the first frame where each mark holds, read in the page itself on
 * every frame, so it is what a person would see and not when the test got round to looking. The
 * test's own limit ends a wait for a mark that never shows, and the wait says which ones were seen.
 */
async function pressAndTime(
  page: Page,
  press: string,
  marks: Record<string, string>,
): Promise<Record<string, number | null>> {
  await page.evaluate(
    ({ press, marks }) => {
      const found = (test: string) => {
        const [kind, value] = test.split("=", 2) as [string, string];
        if (kind === "text")
          return document.body.innerText.includes(value ?? "");
        if (kind === "heading")
          return [...document.querySelectorAll("h1")].some(
            (heading) => heading.textContent?.trim() === value,
          );
        if (kind === "unchecked")
          return (
            document
              .querySelector(`[role="switch"][aria-label="${value}"]`)
              ?.getAttribute("aria-checked") === "false"
          );
        return false;
      };
      const times: Record<string, number | null> = {};
      for (const name of Object.keys(marks)) times[name] = null;
      (window as unknown as PressTimes).__pressTimes = times;
      const button = [
        ...document.querySelectorAll<HTMLElement>("button, [role=switch]"),
      ].find(
        (each) =>
          each.textContent?.trim() === press ||
          each.getAttribute("aria-label") === press,
      );
      if (!button) throw new Error(`nothing to press called ${press}`);
      const start = performance.now();
      button.click();
      // Every frame from the press, until every mark has been seen.
      const frame = () => {
        for (const [name, test] of Object.entries(marks))
          if (times[name] === null && found(test))
            times[name] = Math.round(performance.now() - start);
        if (Object.values(times).some((time) => time === null))
          requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    },
    { press, marks },
  );
  let times: Record<string, number | null> = {};
  return waitUntil(
    async () => {
      const now = await page.evaluate(
        () => (window as unknown as PressTimes).__pressTimes ?? null,
      );
      if (!now) return undefined;
      times = now;
      return Object.values(now).every((time) => time !== null)
        ? now
        : undefined;
    },
    () => `every mark after pressing ${press} (${JSON.stringify(times)})`,
  );
}

/** The page's address, without the slash the router may leave at its end. */
function where(page: Page): string {
  return new URL(page.url()).pathname.replace(/(.)\/$/, "$1");
}

/** The New Bot sheet open on the Bots page, with a name typed. */
async function newBot(page: Page, name = "Expense Review") {
  const field = page.getByLabel("Name", { exact: true });
  await field.waitFor();
  await field.fill(name);
}

const serverToday = (): Server => ({
  bots: [GENERAL],
  routines: [ROUTINE],
  create: "made",
  pause: "paused",
});

describe.skipIf(!asked)("writes the screen answers at once", () => {
  test("Create Bot says Creating… at once, says the Bot is ready as soon as the server made it, and its page draws it without asking again", async () => {
    for (const [engine, browser] of engines) {
      const on = wire(serverToday());
      const page = await open(browser, on, "/bots/?new=true");
      try {
        await newBot(page);
        // The create is held: nothing may say the Bot exists yet.
        on.held.push(
          (method, url) => method === "POST" && url.pathname.endsWith("/bots"),
        );
        await page.getByRole("button", { name: "Create Bot" }).click();
        await page.getByRole("button", { name: "Creating…" }).waitFor();
        await expectSettled(async () => ({
          engine,
          ready: await page.getByText("Expense Review is ready").count(),
        })).toEqual({
          engine,
          ready: 0,
        });

        /*
         * From here every read of Bots is held: the roster read again, and the Bot itself. The sheet
         * says the Bot is ready from the create's own answer, and its page draws it from there.
         */
        on.release();
        on.held.push(
          (method, url) =>
            method === "GET" && url.pathname.startsWith(`${ORGANIZATION}/bots`),
        );
        await page.getByText("Expense Review is ready").waitFor();
        await page
          .getByRole("heading", { level: 1, name: "Expense Review" })
          .waitFor();
        expect({ engine, at: where(page) }).toEqual({
          engine,
          at: `/bots/${MADE.id}`,
        });
        on.release();
      } finally {
        on.release();
        await page.close();
      }
    }
  }, 120_000);

  test("a create the server refuses says the server's sentence on the sheet, and nothing says the Bot is ready", async () => {
    for (const [engine, browser] of engines) {
      const on = wire({
        ...serverToday(),
        create: { refuse: "A Bot called Expense Review already exists." },
      });
      const page = await open(browser, on, "/bots/?new=true");
      try {
        await newBot(page);
        await page.getByRole("button", { name: "Create Bot" }).click();
        await page
          .getByRole("alert")
          .filter({ hasText: "A Bot called Expense Review already exists." })
          .waitFor();
        await expectSettled(async () => ({
          engine,
          ready: await page.getByText("is ready").count(),
          create: await page
            .getByRole("button", { name: "Create Bot" })
            .isEnabled(),
          at: where(page),
        })).toEqual({ engine, ready: 0, create: true, at: "/bots" });
      } finally {
        on.release();
        await page.close();
      }
    }
  }, 120_000);

  test("a routine's switch moves when it is pressed, before the server answers, and goes back with why when the server refuses", async () => {
    for (const [engine, browser] of engines) {
      const on = wire(serverToday());
      const page = await open(browser, on, "/routines");
      try {
        const routine = page.getByRole("switch", { name: "Morning brief" });
        await routine.waitFor();
        await expectSettled(async () => ({
          engine,
          on: await routine.getAttribute("aria-checked"),
        })).toEqual({
          engine,
          on: "true",
        });
        // Held: the switch is off from the press, while the server has not said anything.
        on.held.push(
          (method, url) => method === "POST" && url.pathname.endsWith("/pause"),
        );
        await routine.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[role="switch"][aria-label="Morning brief"]')
              ?.getAttribute("aria-checked") === "false",
          undefined,
        );
        // It stays off once the server says so, and once the list is read again.
        on.release();
        await still(page);
        await expectSettled(async () => ({
          engine,
          on: await routine.getAttribute("aria-checked"),
        })).toEqual({
          engine,
          on: "false",
        });
      } finally {
        on.release();
        await page.close();
      }

      // Refused: it moves at the press, then goes back, and the row says it couldn't.
      const refusing = wire({
        ...serverToday(),
        pause: { refuse: "This routine can't be paused right now." },
      });
      const again = await open(browser, refusing, "/routines");
      try {
        const routine = again.getByRole("switch", { name: "Morning brief" });
        await routine.waitFor();
        await routine.click();
        await again
          .getByRole("alert")
          .filter({ hasText: "Couldn't turn it off. Try again." })
          .waitFor();
        await expectSettled(async () => ({
          engine,
          on: await routine.getAttribute("aria-checked"),
        })).toEqual({
          engine,
          on: "true",
        });
      } finally {
        refusing.release();
        await again.close();
      }
    }
  }, 120_000);

  test.skipIf(!timings)(
    "timings: New Bot and a routine's switch, every answer 300ms away and a create 800ms",
    async () => {
      for (const [engine, browser] of engines) {
        const on = wire(serverToday(), 300);
        const page = await open(browser, on, "/bots/?new=true");
        try {
          await newBot(page);
          // A create takes longer than a read: it writes and sets the Bot up.
          on.held.push(
            (method, url) =>
              method === "POST" && url.pathname.endsWith("/bots"),
          );
          setTimeout(() => on.release(), 500);
          const created = await pressAndTime(page, "Create Bot", {
            feedback: "text=Creating…",
            ready: "text=Expense Review is ready",
            page: "heading=Expense Review",
          });
          console.log(`[timings] ${engine} New Bot`, JSON.stringify(created));
        } finally {
          on.release();
          await page.close();
        }
        const routines = wire(serverToday(), 300);
        const list = await open(browser, routines, "/routines");
        try {
          await list.getByRole("switch", { name: "Morning brief" }).waitFor();
          const toggled = await pressAndTime(list, "Morning brief", {
            moved: "unchecked=Morning brief",
          });
          await still(list);
          const settled = await list
            .getByRole("switch", { name: "Morning brief" })
            .isEnabled();
          console.log(
            `[timings] ${engine} routine switch`,
            JSON.stringify({ ...toggled, settledEnabled: settled }),
          );
        } finally {
          routines.release();
          await list.close();
        }
      }
    },
    180_000,
  );

  test.skipIf(!shots)(
    "screenshots of New Bot creating, ready, and the Bot's page after, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const [engine, browser] of engines) {
        for (const theme of ["light", "dark"] as const) {
          const on = wire(serverToday());
          const page = await open(browser, on, "/bots/?new=true", theme);
          try {
            await newBot(page);
            on.held.push(
              (method, url) =>
                method === "POST" && url.pathname.endsWith("/bots"),
            );
            await page.getByRole("button", { name: "Create Bot" }).click();
            await page.getByRole("button", { name: "Creating…" }).waitFor();
            await still(page);
            await page.screenshot({
              path: join(shots, `new-bot-creating-${engine}-${theme}.png`),
            });
            on.release();
            await page.getByText("Expense Review is ready").waitFor();
            await still(page);
            await page.screenshot({
              path: join(shots, `new-bot-ready-${engine}-${theme}.png`),
            });
            await page
              .getByRole("heading", { level: 1, name: "Expense Review" })
              .waitFor();
            await still(page);
            await page.screenshot({
              path: join(shots, `new-bot-page-${engine}-${theme}.png`),
            });
          } finally {
            on.release();
            await page.close();
          }
        }
      }
    },
    240_000,
  );
});
