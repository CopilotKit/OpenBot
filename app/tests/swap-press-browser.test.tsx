import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
  Browser,
  BrowserType,
  Locator,
  Page,
  Route,
} from "playwright-core";
import { steadyBox } from "../../tests/support/steady-box";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { style } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

// Each case bundles nothing of its own, but launches a page, styles it and presses through a hand-over.
setDefaultTimeout(60_000);

/**
 * A CONTROL THAT TURNS INTO ITS OPPOSITE IN PLACE NEVER TAKES A SECOND PRESS BY ACCIDENT (shared/swap-press.ts), in
 * the engines a person uses it in: Chromium, and WebKit, Safari's and OpenBot Desktop's Mac window's.
 *
 * Seen on the new design's staging, 2 Jan 2027: a person pressed Hand back on the Bot's screen, opened full size from
 * the Computer panel. The server answered
 * within a third of a second, the same button turned into an enabled Take control under the pointer, and the second
 * click of a double click took the computer back from the Bot (a new request, taken). The button never said it was
 * busy, and the panel's status line still said "You have control" beside Take control.
 *
 * The real Computer panel and the OpenDots look's Pause (swap-press.fixture.tsx), with the app's stylesheet. The test
 * is the server: it counts every request, take and release, and holds an answer behind a promise while the test
 * presses again, so each press lands where it is meant to with no sleeps. The page's clock is the test's: paused,
 * and moved on only by the test, so "0.3 s later" is exactly that however loaded the machine is.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/swap-press-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the panel and the full-size screen busy and settled, at 1440 and 390 wide,
 * light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "https://openbot.test";
const BOT = "fernhill-guide";
const COMPUTER = `/api/v2/organizations/default/computers/${BOT}`;
const LIFECYCLE = `/api/v2/organizations/default/bots/${BOT}`;
/** A stated moment for the page's clock (browser-clock-pinned.test.ts). */
const AT = new Date("2027-01-04T10:00:00.000Z");
const SINCE = AT.toISOString();
/** The panel's main button: Hand back, or Take control where the status line offers it. */
const PANEL_BUTTON =
  "#computer-panel-primary, .computer-status .computer-button";
/** The classes the busy state draws that the page has not drawn yet when it is styled. */
const BUSY_CLASSES = ["motion-safe:animate-spin"];

/** A 1x1 PNG: the picture the screen draws until the live screen connects. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Held = { release: () => void; answered: Promise<void> };
function held(): Held {
  let release = () => {};
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, answered };
}

/** The server, as the test plays it: who holds the wheel, and every write it was sent. */
type Server = {
  holder: "bot" | "human";
  request: { id: string; source: string; status: string } | undefined;
  /** What the computer's own status read says someone is doing: read on its own, and behind a hand-over. */
  activity: "idle" | "held";
  paused: boolean;
  sent: {
    request: number;
    take: number;
    release: number;
    pause: number;
    resume: number;
  };
  /** An answer the test holds until it lets it go. */
  hold: Partial<Record<"take" | "release" | "pause", Held>>;
};

function controlOf(server: Server) {
  return {
    holder: server.holder,
    since: SINCE,
    requested: server.holder === "bot" && server.request?.status === "waiting",
    ...(server.request
      ? {
          reason: "Sign in to the site so I can carry on.",
          request: {
            ...server.request,
            reason: "Sign in to the site so I can carry on.",
            createdAt: SINCE,
            updatedAt: SINCE,
          },
        }
      : {}),
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
  };
}

function lifecycleOf(server: Server) {
  return { agentId: BOT, paused: server.paused, state: "active" };
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "swap-press.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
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

/** The answer to a write, once the test lets it go when it holds it. */
async function answer(server: Server, kind: keyof Server["hold"]) {
  const hold = server.hold[kind];
  if (hold) await hold.answered;
}

async function serve(server: Server, route: Route, scriptText: string) {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const post = request.method() === "POST";
  if (path === "/")
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" data-redesign=""><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
    });
  if (path === "/view.js")
    return route.fulfill({ contentType: "text/javascript", body: scriptText });
  const font = join(
    packageDir("@fontsource-variable/inter"),
    "files",
    path.split("/").pop() ?? "",
  );
  if (path.startsWith("/files/") && existsSync(font))
    return route.fulfill({ path: font });
  // The new design is offered here, so the Bot's screen opens full size as staging draws it (Screen and Terminal).
  if (path.endsWith("/deployment"))
    return route.fulfill({
      json: {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        botComputers: true,
        redesign: true,
        personalOrder: true,
      },
    });
  // The Bot's browser in the full-size screen: running, one tab, nothing recording.
  if (path === `/api/computers/${BOT}/browser`)
    return route.fulfill({
      json: {
        open: true,
        tabs: [
          {
            id: "tab-1",
            url: "https://example.com/sign-in",
            title: "Sign in",
            active: true,
          },
        ],
        mine: server.holder === "human",
        recordingIsMine: false,
      },
    });
  if (path === `${COMPUTER}/control/release` && post) {
    server.sent.release += 1;
    await answer(server, "release");
    server.holder = "bot";
    if (server.request) server.request.status = "completed";
    return route.fulfill({ json: controlOf(server) });
  }
  if (path === `${COMPUTER}/control/request` && post) {
    server.sent.request += 1;
    server.request = {
      id: `req-${server.sent.request + 1}`,
      source: "manual",
      status: "waiting",
    };
    return route.fulfill({ json: controlOf(server) });
  }
  if (path === `${COMPUTER}/control/take` && post) {
    server.sent.take += 1;
    await answer(server, "take");
    server.holder = "human";
    if (server.request) server.request.status = "taken";
    return route.fulfill({ json: controlOf(server) });
  }
  if (path === `${COMPUTER}/control`)
    return route.fulfill({ json: controlOf(server) });
  if (path === `${COMPUTER}/screenshot`)
    return route.fulfill({
      json: {
        base64: PIXEL,
        width: 1280,
        height: 800,
        capturedAt: SINCE,
        url: "https://example.com/sign-in",
        title: "Sign in",
      },
    });
  if (path === COMPUTER)
    return route.fulfill({
      json: {
        botId: BOT,
        state: "ready",
        activity: { state: server.activity },
      },
    });
  if (path === `${LIFECYCLE}/lifecycle`)
    return route.fulfill({ json: lifecycleOf(server) });
  if (path === `${LIFECYCLE}/pause` && post) {
    server.sent.pause += 1;
    await answer(server, "pause");
    server.paused = true;
    return route.fulfill({ json: { lifecycle: lifecycleOf(server) } });
  }
  if (path === `${LIFECYCLE}/resume` && post) {
    server.sent.resume += 1;
    server.paused = false;
    return route.fulfill({ json: lifecycleOf(server) });
  }
  return route.fulfill({ status: 404, json: { error: "not found" } });
}

/** The page, `width` wide, with the server as `server` says and the page's clock paused at `AT`. */
async function open(
  engine: string,
  server: Server,
  { width = 1440, dark = false }: { width?: number; dark?: boolean } = {},
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: dark ? "dark" : "light",
  });
  // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
  atTestEnd(() => context.close());
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  // The screen's socket: connected, and quiet. The panel draws its picture meanwhile.
  await page.routeWebSocket(/\/screen$/, () => {});
  await page.route(`${ORIGIN}/**`, (route) => serve(server, route, script));
  await page.clock.install({ time: AT });
  await page.goto(`${ORIGIN}/`);
  if (dark)
    await page.evaluate(() => {
      document.documentElement.classList.remove("light");
      document.documentElement.classList.add("dark");
    });
  const panel = page.getByRole("region", { name: "Computer sidebar" });
  await panel.getByRole("status", { name: "Computer state" }).waitFor();
  await page
    .getByRole("button", { name: /^(Pause|Resume) Fernhill Guide$/ })
    .waitFor();
  await style(page, { classes: BUSY_CLASSES });
  return { page, panel };
}

/** From here the page's time moves only when the test moves it. */
async function pauseTime(page: Page) {
  await page.clock.pauseAt(new Date(AT.getTime() + 60_000));
}

/** Lets the page run what is due now (a batch of query updates), without moving its time on. */
async function due(page: Page) {
  await page.clock.runFor(0);
}

/** What a control says of itself: busy, and whether it takes a press. */
async function stateOf(page: Page, selector: string) {
  return page.locator(selector).evaluate((element) => ({
    name: (element.textContent ?? "").trim(),
    busy: element.getAttribute("aria-busy") === "true",
    off:
      element.hasAttribute("disabled") ||
      element.getAttribute("aria-disabled") === "true",
  }));
}

/** What the button under a point says of itself: its name, busy, and whether it takes a press. */
function stateAt(page: Page, point: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const button = document.elementFromPoint(x, y)?.closest("button");
    return {
      name: (button?.textContent ?? "").trim(),
      busy: button?.getAttribute("aria-busy") === "true",
      off:
        button?.hasAttribute("disabled") === true ||
        button?.getAttribute("aria-disabled") === "true",
    };
  }, point);
}

/**
 * The panel's status line, as a person reads it: beside the full-size screen too, where the open dialog keeps it out
 * of the accessibility tree, so it is found by what it is rather than by role.
 */
function statusOf(page: Page) {
  return page
    .locator(`.computer-panel [role="status"][aria-label="Computer state"]`)
    .innerText();
}

/**
 * The middle of a control, once it holds still: where a person's pointer stays for the second click. Read before the
 * page's time is paused, as holding still is counted in frames.
 */
async function pointerOn(target: Locator) {
  const box = await steadyBox(target);
  if (!box) throw new Error(`${String(target)} is not drawn`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * The Bot's screen opened full size from the panel, as the person holding the wheel has it: its toolbar's Hand back is
 * the button that turned into Take control under the pointer on staging.
 */
async function fullSize(page: Page, panel: Locator) {
  await panel.getByRole("button", { name: "Open computer" }).click();
  const screen = page.getByRole("dialog", { name: "The Bot's screen" });
  await screen.getByRole("button", { name: "Hand back" }).waitFor();
  return screen;
}

function heldByPerson(): Server {
  return {
    holder: "human",
    request: { id: "req-1", source: "model", status: "taken" },
    // The computer's own status read still says the person has it: it is read on its own, and lags.
    activity: "held",
    paused: false,
    sent: { request: 0, take: 0, release: 0, pause: 0, resume: 0 },
    hold: {},
  };
}

function heldByBot(): Server {
  return {
    ...heldByPerson(),
    holder: "bot",
    request: undefined,
    activity: "idle",
  };
}

describe.skipIf(!asked)(
  "A control that turns into its opposite in place",
  () => {
    for (const engine of engines) {
      for (const again of [300, 1000, 2000]) {
        test(`Hand back pressed again ${again / 1000} s later never takes the computer back, in ${engine}`, async () => {
          const server = heldByPerson();
          const { page, panel } = await open(engine, server);
          const screen = await fullSize(page, panel);
          const pointer = await pointerOn(
            screen.getByRole("button", { name: "Hand back" }),
          );
          await pauseTime(page);
          const releasing = held();
          server.hold.release = releasing;

          await page.mouse.click(pointer.x, pointer.y);
          await waitUntil(() => server.sent.release === 1, "Hand back sent");
          await due(page);
          // What the button under the pointer and the status line say while the answer is on its way, asserted last.
          const whileBusy = {
            ...(await stateAt(page, pointer)),
            status: await statusOf(page),
          };

          // The second press, `again` later, while the answer is still on its way.
          await page.clock.runFor(again);
          await page.mouse.click(pointer.x, pointer.y);
          await due(page);
          expect(server.sent).toMatchObject({
            request: 0,
            take: 0,
            release: 1,
          });

          // The server answers: the Bot has it, and Take control is in Hand back's place, under the pointer.
          releasing.release();
          const take = screen.getByRole("button", { name: "Take control" });
          await waitUntil(async () => {
            await due(page);
            return take.isVisible();
          }, "Take control in Hand back's place");
          const settling = {
            ...(await stateAt(page, pointer)),
            status: await statusOf(page),
          };
          // The rest of the double click lands on it. Handled: it took no press, or it sent a take.
          await page.mouse.click(pointer.x, pointer.y);
          await waitUntil(async () => {
            await due(page);
            return (
              server.sent.request > 0 ||
              server.sent.take > 0 ||
              (await take.getAttribute("aria-disabled")) === "true"
            );
          }, "the rest of the double click handled");
          expect(server.sent).toMatchObject({
            request: 0,
            take: 0,
            release: 1,
          });
          expect(server.holder).toBe("bot");
          // Busy from the press until the server answers, to a screen reader too, taking no press, and the status line
          // saying the same. Then Take control, settling, beside a status line that never says "You have control".
          expect(whileBusy).toEqual({
            name: "Handing back…",
            busy: true,
            off: true,
            status: "Handing back…",
          });
          expect(settling).toEqual({
            name: "Take control",
            busy: false,
            off: true,
            status: "Ready",
          });

          // A second on, it takes a press, and one that is meant does what it says.
          await page.clock.runFor(1000);
          // at once: the page's time is paused, so this read is the moment the second ends, and nothing moves after it.
          expect(await take.getAttribute("aria-disabled")).toBeNull();
          expect(await statusOf(page)).toBe("Ready");
          await page.mouse.click(pointer.x, pointer.y);
          await waitUntil(async () => {
            await due(page);
            return server.holder === "human";
          }, "a meant Take control taking the computer");
          expect(server.sent).toMatchObject({
            request: 1,
            take: 1,
            release: 1,
          });
        });
      }

      test(`Take control pressed twice takes the computer once and never hands it back, in ${engine}`, async () => {
        const server = heldByBot();
        const { page, panel } = await open(engine, server);
        const pointer = await pointerOn(
          panel.getByRole("button", { name: "Take control" }),
        );
        await pauseTime(page);
        const taking = held();
        server.hold.take = taking;

        await page.mouse.click(pointer.x, pointer.y);
        await waitUntil(() => server.sent.take === 1, "Take control sent");
        await due(page);
        const whileBusy = {
          ...(await stateAt(page, pointer)),
          status: await statusOf(page),
        };

        await page.clock.runFor(300);
        await page.mouse.click(pointer.x, pointer.y);
        await due(page);
        expect(server.sent).toMatchObject({ request: 1, take: 1, release: 0 });

        taking.release();
        await waitUntil(async () => {
          await due(page);
          return (
            (await stateOf(page, "#computer-panel-primary").catch(() => null))
              ?.name === "Hand back"
          );
        }, "Hand back in Take control's place");
        // Hand back, wherever it is drawn (the panel, and the screen opened full size), waits out the double click.
        const panelHandBack = await stateOf(page, "#computer-panel-primary");
        const full = page.getByRole("dialog", { name: "The Bot's screen" });
        const fullHandBack = (await full.isVisible())
          ? await full
              .getByRole("button", { name: "Hand back" })
              .getAttribute("aria-disabled")
          : "true";
        await page.mouse.click(pointer.x, pointer.y);
        await due(page);
        expect(server.sent).toMatchObject({ request: 1, take: 1, release: 0 });
        expect(server.holder).toBe("human");
        expect(whileBusy).toEqual({
          name: "Taking control…",
          busy: true,
          off: true,
          status: "Taking control…",
        });
        expect(panelHandBack.off).toBe(true);
        expect(fullHandBack).toBe("true");
      });

      test(`Pause pressed twice pauses the Bot once, in ${engine}`, async () => {
        const server = heldByBot();
        const { page } = await open(engine, server);
        const pointer = await pointerOn(
          page.getByRole("button", { name: "Pause Fernhill Guide" }),
        );
        await pauseTime(page);
        const pausing = held();
        server.hold.pause = pausing;

        await page.mouse.click(pointer.x, pointer.y);
        await waitUntil(async () => {
          await due(page);
          return server.sent.pause === 1;
        }, "Pause sent");
        const resume = page.getByRole("button", {
          name: "Resume Fernhill Guide",
        });
        await waitUntil(async () => {
          await due(page);
          return resume.isVisible();
        }, "Resume in Pause's place");
        const whileBusy = await stateAt(page, pointer);

        await page.clock.runFor(300);
        await page.mouse.click(pointer.x, pointer.y);
        pausing.release();
        // Answered: busy no more (or, with nothing to say it is busy, taking presses again).
        await waitUntil(async () => {
          await due(page);
          const now = await stateAt(page, pointer);
          return whileBusy.busy ? !now.busy : !now.off;
        }, "the pause answered");
        // Answered a third of a second after the press: the rest of the double click still lands on nothing.
        await page.mouse.click(pointer.x, pointer.y);
        await waitUntil(async () => {
          await due(page);
          return server.sent.resume > 0 || (await stateAt(page, pointer)).off;
        }, "the rest of the double click handled");
        expect(server.sent).toMatchObject({ pause: 1, resume: 0 });
        expect(server.paused).toBe(true);
        expect(whileBusy).toMatchObject({ busy: true, off: true });
        await page.clock.runFor(1000);
        // at once: the page's time is paused, so this read is the moment the second ends, and nothing moves after it.
        expect(await resume.isDisabled()).toBe(false);
      });

      if (shots)
        for (const width of [1440, 390])
          for (const dark of [false, true])
            test(`draws Hand back busy and Take control settled as the app does, ${width} wide, ${dark ? "dark" : "light"}, in ${engine}`, async () => {
              mkdirSync(shots, { recursive: true });
              const server = heldByPerson();
              const { page, panel } = await open(engine, server, {
                width,
                dark,
              });
              // Time runs here: a screenshot waits for frames. Only the look is read.
              const name = (state: string) =>
                join(
                  shots,
                  `swap-press-${state}-${width}-${dark ? "dark" : "light"}-${engine}.png`,
                );
              // The panel's Hand back, busy.
              await panel.getByRole("button", { name: "Hand back" }).waitFor();
              await panel.screenshot({
                animations: "disabled",
                path: name("panel-held"),
              });
              const releasing = held();
              server.hold.release = releasing;
              await panel.getByRole("button", { name: "Hand back" }).click();
              await waitUntil(
                () => server.sent.release === 1,
                "Hand back sent",
              );
              await panel
                .getByRole("button", { name: "Handing back…" })
                .waitFor();
              await panel.screenshot({
                animations: "disabled",
                path: name("panel-busy"),
              });
              releasing.release();
              await panel
                .getByRole("button", { name: "Take control" })
                .waitFor();
              await page.clock.runFor(1000);

              // The full-size screen's Hand back, where staging's double click landed: held, busy, settling, ready.
              const taking = held();
              server.hold.take = taking;
              await panel.getByRole("button", { name: "Take control" }).click();
              await panel
                .getByRole("button", { name: "Taking control…" })
                .waitFor();
              await panel.screenshot({
                animations: "disabled",
                path: name("panel-taking"),
              });
              taking.release();
              const screen = page.getByRole("dialog", {
                name: "The Bot's screen",
              });
              await screen.getByRole("button", { name: "Hand back" }).waitFor();
              await page.clock.runFor(1000);
              await page.screenshot({
                animations: "disabled",
                path: name("screen-held"),
              });
              const again = held();
              server.hold.release = again;
              await screen.getByRole("button", { name: "Hand back" }).click();
              await screen
                .getByRole("button", { name: "Handing back…" })
                .waitFor();
              await page.screenshot({
                animations: "disabled",
                path: name("screen-busy"),
              });
              again.release();
              await screen
                .getByRole("button", { name: "Take control" })
                .waitFor();
              await page.screenshot({
                animations: "disabled",
                path: name("screen-settling"),
              });
              await page.clock.runFor(1000);
              await page.screenshot({
                animations: "disabled",
                path: name("screen-ready"),
              });
            });
    }
  },
);
