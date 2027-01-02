import { afterAll, beforeAll, describe } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { drawnBox, style } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

// The app's bundle is built in beforeAll, and a browser is started per test.
setDefaultTimeout(60_000);

/**
 * THE BOT RAIL SCROLLS TO WHOLE BOTS. In a short window the rail's list shows a Bot or two and
 * scrolls the rest. FOUND IN THE NEW DESIGN'S END-TO-END RUN (staging, Chromium, a 1440 by 460
 * window, 1 Jan 2027): a free scroll stopped wherever the wheel left it, and cut a Bot at each edge
 * of the list. The list's box was already held to whole rows at rest (redesign-rail.test.tsx), but
 * only for where it starts: a scroll moved the rows past that box by any amount. The list now snaps
 * (CSS scroll snap, `y mandatory`, each row's start on the list's own padding), so a wheel, a
 * trackpad or a key always comes to rest on whole Bots, in both directions, and the first and last
 * Bot are still reached.
 *
 * In the whole app against the rail's stand-in server (redesign-rail.fixture.tsx, six Bots), in a
 * real Chromium and WebKit, with names hidden and shown:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-rail-snap.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the scrolled rail.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "redesign-rail.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script: string;
const browsers: Browser[] = [];

beforeAll(async () => {
  if (asked) script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

type Engine = "chromium" | "webkit";

async function open(engine: Engine): Promise<Page> {
  const playwright = await import("playwright-core");
  const browser = await (engine === "chromium"
    ? playwright.chromium.launch({ channel: "chromium" })
    : playwright.webkit.launch());
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 460 },
    colorScheme: "light",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.querySelectorAll("[data-bot-row]").length === 6,
  );
  await style(page);
  await still(page);
  return page;
}

/**
 * Where the list is scrolled, and which Bots it cuts: a Bot is whole inside the list's box, or
 * wholly beyond it; anything else is cut. Read in the page, each time it is asked.
 */
const view = (page: Page) =>
  page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".rail-list");
    if (!list) return null;
    const box = list.getBoundingClientRect();
    const rows = [
      ...list.querySelectorAll<HTMLElement>("[data-bot-row]"),
    ].filter((row) => row.offsetHeight > 0);
    const whole: string[] = [];
    const cut: string[] = [];
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      const id = row.dataset.botRow ?? "";
      if (r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5)
        whole.push(id);
      else if (!(r.top >= box.bottom - 0.5 || r.bottom <= box.top + 0.5))
        cut.push(id);
    }
    const end = list.scrollHeight - list.clientHeight;
    return {
      at:
        list.scrollTop < 1
          ? "start"
          : list.scrollTop > end - 1
            ? "end"
            : "between",
      top: Math.round(list.scrollTop),
      whole,
      cut,
      first: rows[0]?.dataset.botRow,
      last: rows.at(-1)?.dataset.botRow,
    };
  });

/** The pointer over the list, where a wheel or a trackpad scrolls it. */
async function overList(page: Page) {
  const box = await drawnBox(page.locator(".rail-list"));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `rail-snap-${name}.png`) });
}

describe.skipIf(!asked)("the Bot rail in a short window", () => {
  for (const engine of ["chromium", "webkit"] as const)
    test(`comes to rest on whole Bots after a part-way scroll, both ways, and reaches the first and last, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        for (const names of [false, true]) {
          const mode = names ? "names" : "orbs";
          if (names) {
            await page.getByRole("button", { name: "Show bot names" }).click();
            await page.waitForSelector(".redesign-shell[data-names-open]");
            await still(page);
          }
          // The list holds fewer Bots than there are: there's somewhere to scroll.
          await expectSettled(async () => (await view(page))?.at).toBe("start");
          await overList(page);

          // Down by less than a Bot: the amount that stopped mid-Bot on staging.
          await page.mouse.wheel(0, 30);
          await expectSettled(async () => {
            const now = await view(page);
            return { moved: (now?.top ?? 0) > 0, cut: now?.cut };
          }).toEqual({ moved: true, cut: [] });
          await shoot(page, `${engine}-${mode}-down`);
          const down = (await view(page))?.top ?? 0;

          // Back up by less than a Bot: rests above where it was, on whole Bots.
          await page.mouse.wheel(0, -30);
          await expectSettled(async () => {
            const now = await view(page);
            return { back: (now?.top ?? down) < down, cut: now?.cut };
          }).toEqual({ back: true, cut: [] });

          // The last Bot is reached, whole.
          await page.mouse.wheel(0, 2000);
          await expectSettled(async () => {
            const now = await view(page);
            return {
              at: now?.at,
              cut: now?.cut,
              lastWhole: now?.whole.includes(now.last ?? ""),
            };
          }).toEqual({ at: "end", cut: [], lastWhole: true });

          // And the first, whole.
          await page.mouse.wheel(0, -2000);
          await expectSettled(async () => {
            const now = await view(page);
            return {
              at: now?.at,
              cut: now?.cut,
              firstWhole: now?.whole.includes(now.first ?? ""),
            };
          }).toEqual({ at: "start", cut: [], firstWhole: true });

          // The keyboard reaches every Bot: Tab to the last, and it comes into the list whole.
          await page.locator("[data-bot-row]").first().focus();
          // Option-Tab includes buttons with WebKit's default keyboard settings.
          for (let step = 0; step < 5; step += 1)
            await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
          await expectSettled(() =>
            page.evaluate(
              () =>
                (document.activeElement as HTMLElement | null)?.dataset.botRow,
            ),
          ).toBe("quill");
          await expectSettled(async () => {
            const now = await view(page);
            return { cut: now?.cut, lastWhole: now?.whole.includes("quill") };
          }).toEqual({ cut: [], lastWhole: true });
          // Walk back by keyboard too. A trackpad event just as WebKit finishes
          // scrolling to the focused row can be consumed as a single snap.
          for (let step = 0; step < 5; step += 1)
            await page.keyboard.press(
              engine === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab",
            );
          await expectSettled(() =>
            page.evaluate(
              () =>
                (document.activeElement as HTMLElement | null)?.dataset.botRow,
            ),
          ).toBe("atlas");
          await expectSettled(async () => (await view(page))?.at).toBe("start");
        }
      } finally {
        await page.close();
      }
    }, 240_000);
});
