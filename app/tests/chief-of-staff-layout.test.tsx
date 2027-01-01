import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CHIEF_OF_STAFF_SCHEDULES,
  scheduleChoiceLabel,
} from "@openbot/shared/chief-of-staff-schedule";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { addStyle } from "./page-style";
import { test } from "./renderer-crash";
import { cutRowWords } from "./row-words";

/**
 * The Chief of Staff's screens and the card `suggest_next_step` draws, laid out in a real browser:
 * the card beside the Needs you row it matches, in a conversation column at its narrowest (340px)
 * and wider (640px), and the screens (its page's Tasks and Made tabs, filled and empty; its Settings
 * screen, and the same while an admin has Proactivity off; Schedule, Activity and Instructions; the
 * Notifications row that opens Settings; a covered Bot's proactive check, which looks on the Chief of
 * Staff's schedule, beside the same check while its Bot reaches the person directly; and New
 * routine's Only tell you for each of those Bots) on a phone (390px) and a desktop window (1440px).
 * Nothing runs past its column, its card or the window, the page's tabs, Look now and Settings are
 * there by role and name, and each screen's control for how often is there: the Select, or the
 * Change link in its place.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/chief-of-staff-layout.test.tsx
 *
 * Chromium alone unless OPENBOT_APP_ENGINES names WebKit too, as CI's WebKit job has it. With
 * OPENBOT_APP_SHOTS=<dir> it also saves every screen, light and dark, at each width, as
 * <engine>-<theme>-<width>-<screen>.png (the column as <engine>-<theme>-<width>-column.png), and the
 * Schedule screen with its picker open as `schedule-picker`, and the Tasks tab's paused runs closed
 * and opened in every state as `tasks-paused-closed` and `tasks-paused-open`.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
// CI's cross-browser list runs this file once per engine (browser-engines.ts).
// Not asked, the tests are still listed, as skipped.
const engines = asked
  ? [...selectedEngines(process.env.OPENBOT_APP_ENGINES)]
  : ["chromium"];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const COLUMN_WIDTHS = [340, 640] as const;
/** A phone and a desktop window. */
const PAGE_WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;

type Screen = {
  /** What says the screen has loaded. */
  ready: string;
  /** What must be on it, by role and name, at every width. */
  check: (page: Page) => Promise<void>;
};

const visible = async (page: Page, role: "combobox" | "button", name: string) =>
  await expectSettled(() =>
    page.getByRole(role, { name, exact: true }).isVisible(),
  ).toBe(true);
const absent = async (page: Page, role: "combobox" | "button", name: string) =>
  await expectSettled(() =>
    page.getByRole(role, { name, exact: true }).count(),
  ).toBe(0);

/**
 * Every row of a section that is out of place, by its title.
 *
 * A list (`PageRows`) is a card whose edge is where the section's title starts, and it pads each row
 * 16px in from its border, finding its rows by `data-slot="item"`. A row that names itself with its
 * own `data-slot` drops out of that and sits apart from every other row (the Morning brief, Usage and
 * Held back rows did). A row outside a list starts where the title does. Measured here, on
 * every screen, so any row that falls out of its list goes red, whatever made it. So does a row whose
 * words run under its own actions on a phone (the Bots rows' did, before their actions wrapped).
 */
const rowsOffTheColumn = (page: Page) =>
  page.evaluate(() => {
    const off: string[] = [];
    for (const section of document.querySelectorAll("section")) {
      const title = section.querySelector('[data-slot="page-section-title"]');
      if (!title) continue;
      const left = title.getBoundingClientRect().left;
      for (const content of section.querySelectorAll(
        '[data-slot="item-content"]',
      )) {
        const row = content.parentElement;
        // A row with a picture or an icon first lines that up instead of its words.
        const first = row?.firstElementChild ?? content;
        if (content.closest("section") !== section) continue;
        const at = first.getBoundingClientRect().left;
        const name =
          content.querySelector('[data-slot="item-title"]')?.textContent ?? "?";
        const list = content.closest('[data-slot="page-rows"]');
        if (list) {
          const edge = list.getBoundingClientRect().left;
          if (Math.abs(edge - left) > 1)
            off.push(`${name}: its list ${Math.round(edge - left)}px`);
          // 16px of padding inside the card's border, which is 1px, or half a pixel on a 2x screen.
          if (at - edge < 16 || at - edge > 18)
            off.push(`${name}: ${Math.round(at - edge)}px inside its list`);
        } else if (Math.abs(at - left) > 1)
          off.push(`${name}: ${Math.round(at - left)}px`);
        // Its words never run under its actions: on a line of their own, or beside them.
        const actions = content
          .closest('[data-slot="item"]')
          ?.querySelector('[data-slot="item-actions"]');
        if (actions) {
          const words = content.getBoundingClientRect();
          const controls = actions.getBoundingClientRect();
          const sameLine =
            words.top < controls.bottom && controls.top < words.bottom;
          if (sameLine && words.right > controls.left + 1)
            off.push(`${name}: under its actions`);
        }
      }
    }
    return off;
  });

/** The Chief of Staff's own screens, whose rows are its settings and what it reports: said whole. */
const WHOLE = new Set([
  "tasks",
  "tasks-empty",
  "tasks-never-looked-empty",
  "tasks-lost-bot",
  "made",
  "made-empty",
  "settings",
  "apps",
  "settings-off",
  "schedule",
  "activity",
  "instructions",
]);

/**
 * The page's header. Its page is its conversation now, so All tasks and Made are pages of their own
 * with no tabs, each with a way back to it. All tasks keeps Look now and Settings, by role and name.
 */
const header = async (page: Page, { lookNow }: { lookNow: boolean }) => {
  await expectSettled(() => page.getByRole("tab").count()).toBe(0);
  await expectSettled(() =>
    page.locator('a[href="/chief-of-staff"]').count(),
  ).toBeGreaterThan(0);
  if (!lookNow) return;
  // The header's own Look now (an empty list offers a second one).
  await expectSettled(() =>
    page
      .getByRole("banner")
      .getByRole("button", { name: "Look now", exact: true })
      .isVisible(),
  ).toBe(true);
  await expectSettled(() =>
    page
      .getByRole("button", { name: "Chief of Staff settings" })
      .getAttribute("href"),
  ).toBe("/chief-of-staff/settings");
};
const tasksHeader = (page: Page) => header(page, { lookNow: true });
const madeHeader = (page: Page) => header(page, { lookNow: false });

const SCREENS: Record<string, Screen> = {
  // A person with none: its page offers Set up, a press; opening it made nothing.
  "set-up": {
    ready: "Chief of Staff",
    check: (page) => visible(page, "button", "Set up"),
  },
  tasks: {
    ready: "Draft the Q4 renewal forecast",
    check: async (page) => {
      await tasksHeader(page);
      await expectSettled(() =>
        page.getByRole("button", { name: "Work on it" }).count(),
      ).toBeGreaterThan(0);
      // Cards a run is stopped on open where they are answered: Review for an approval card,
      // Answer for any other.
      await expectSettled(() =>
        page
          .getByRole("button", {
            name: "Review: Post the launch note to #general",
          })
          .getAttribute("href"),
      ).toBe("/channel/c-launch");
      await expectSettled(() =>
        page
          .getByRole("button", {
            name: "Answer: Keep going with the competitor pricing scan?",
          })
          .getAttribute("href"),
      ).toBe("/channel/c-scan");
      await expectSettled(() =>
        page
          .getByRole("button", { name: /^Show done/ })
          .getAttribute("aria-expanded"),
      ).toBe("false");
    },
  },
  "tasks-empty": {
    ready: "Nothing needs you",
    check: tasksHeader,
  },
  // Opened by a notification's link for one that never looked: no look starts, so none is shown as
  // under way, and Look now is there, in the header and in the empty list.
  "tasks-never-looked-empty": {
    ready: "It hasn't looked yet.",
    check: async (page) => {
      await tasksHeader(page);
      await expectSettled(() =>
        page.locator('[data-empty="first-look"]').count(),
      ).toBe(0);
      await expectSettled(() =>
        page.getByRole("button", { name: "Look now", exact: true }).count(),
      ).toBe(2);
    },
  },
  // A Bot the person lost: which Bot, how many items, why and who to ask, above the list.
  "tasks-lost-bot": {
    ready: "3 items from Pipeline Bot are off your list",
    check: async (page) => {
      await tasksHeader(page);
      // Named by its Bot, so a screen reader says which Bot it is about.
      await expectSettled(() =>
        page
          .getByRole("status", { name: /Pipeline Bot/ })
          .getAttribute("data-reason"),
      ).toBe("unshared");
      // The list starts a section's gap (48px) under it, never the notice's margin on top of that.
      const gap = await page.evaluate(() => {
        const notice = document.querySelector('[data-slot="unavailable-bot"]');
        const next = [...document.querySelectorAll("section")].find(
          (one) =>
            notice &&
            one.getBoundingClientRect().top >
              notice.getBoundingClientRect().bottom,
        );
        if (!notice || !next) return null;
        return Math.round(
          next.getBoundingClientRect().top -
            notice.getBoundingClientRect().bottom,
        );
      });
      expect(gap).toBe(48);
    },
  },
  made: {
    ready: "Q4 pipeline review",
    check: async (page) => {
      await madeHeader(page);
      await expectSettled(() =>
        page.getByRole("link", { name: /Monday brief/ }).getAttribute("href"),
      ).toBe("/artifacts/a1");
    },
  },
  "made-empty": {
    ready: "Nothing made yet",
    check: madeHeader,
  },
  settings: {
    ready: "Bots you start using join switched on.",
    check: async (page) => {
      await expectSettled(() =>
        page
          .getByRole("link", { name: "Sales proactivity" })
          .getAttribute("href"),
      ).toBe("/bots/sales/proactivity");
      await expectSettled(() =>
        page.locator('[data-proactivity-setting="proactivity"]').count(),
      ).toBe(1);
      // Pause and its Bot, there by name, and Your apps naming the apps it reads.
      await visible(page, "combobox", "Which Bot is your Chief of Staff");
      await expectSettled(() =>
        page
          .getByRole("switch", {
            name: "Pause your Chief of Staff",
            exact: true,
          })
          .isVisible(),
      ).toBe(true);
      const apps = page.locator('[data-settings-row="your-apps"]');
      await expectSettled(() => apps.getAttribute("href")).toBe(
        "/chief-of-staff/settings/apps",
      );
      await expectSettled(() => apps.textContent()).toContain(
        "Gmail, Google Drive, Slack",
      );
      // Each Bot's row says what its own switch is set to, and nothing of another setting: Finance
      // is switched off, the rest on (the fixture's server). Support's own Proactive switch is off
      // and Recruiting paused, which their rows never say beside this switch (dogfooding, Dec 2026).
      for (const [bot, covered] of [
        ["sales", "true"],
        ["support", "true"],
        ["recruiting", "true"],
        ["finance", "false"],
      ] as const) {
        const row = page.locator(
          `[data-row="coverage-row"][data-bot-id="${bot}"]`,
        );
        await expectSettled(() =>
          row.getByRole("switch").getAttribute("aria-checked"),
        ).toBe(covered);
        await expectSettled(() =>
          row.locator("[data-covered]").getAttribute("data-covered"),
        ).toBe(covered);
        await expectSettled(() => row.locator("[data-looking]").count()).toBe(
          0,
        );
      }
    },
  },
  apps: {
    ready: "Notion",
    check: async (page) => {
      // A switch for each app it reads, each there by name.
      for (const name of [
        "Read Gmail",
        "Read Google Drive",
        "Read Notion",
        "Read Slack",
      ])
        await expectSettled(() =>
          page.getByRole("switch", { name, exact: true }).isVisible(),
        ).toBe(true);
    },
  },
  "settings-off": {
    ready: "Bots you start using join switched on.",
    check: async (page) => {
      await expectSettled(() =>
        page.locator('[data-off-by="admin"]').count(),
      ).toBeGreaterThan(0);
    },
  },
  schedule: {
    ready: "Next look",
    check: async (page) => {
      await visible(page, "combobox", "How often it looks");
      await expectSettled(() =>
        page
          .getByRole("combobox", { name: "How often it looks" })
          .textContent(),
      ).toBe("Every 4 hours");
    },
  },
  activity: {
    ready: "Held back",
    // A look paused at its limit reads as waiting on the person, in the app's waiting badge, never as looking.
    check: async (page) => {
      const paused = page.locator('[data-row="look-row"][data-waiting="true"]');
      await expectSettled(() => paused.count()).toBe(1);
      await expectSettled(() =>
        paused.locator('[data-slot="badge"]').getAttribute("data-variant"),
      ).toBe("warning");
    },
  },
  instructions: {
    ready: "History",
    check: async () => {},
  },
  notifications: {
    ready: "Proactivity and your Chief of Staff",
    check: async (page) => {
      const row = page.locator("[data-chief-of-staff-row]");
      await expectSettled(() => row.getAttribute("href")).toBe(
        "/chief-of-staff/settings",
      );
      // A row of the list: its card starts where the section's title does, and its words sit 16px
      // inside the card's edge, as every row's do.
      const lefts = await page.evaluate(() =>
        [
          document.querySelector('[data-slot="page-section-title"]'),
          document.querySelector('[data-slot="page-rows"]'),
          document.querySelector(
            '[data-chief-of-staff-row] [data-slot="item-title"]',
          ),
        ].map((element) =>
          element ? element.getBoundingClientRect().left : null,
        ),
      );
      expect(lefts.every((left) => left !== null)).toBe(true);
      const [title = 0, card = 0, words = 0] = lefts as number[];
      expect(Math.abs(card - title)).toBeLessThanOrEqual(1);
      expect(words - card).toBeGreaterThanOrEqual(16);
      expect(words - card).toBeLessThanOrEqual(18);
    },
  },
  "check-in-follows": {
    ready: "Remove proactive check",
    check: async (page) => {
      await visible(page, "button", "Change");
      await expectSettled(() =>
        page.getByRole("button", { name: "Change" }).getAttribute("href"),
      ).toBe("/chief-of-staff/settings/schedule");
      await absent(page, "combobox", "How often");
      /*
       * Its row is one of the page's rows: its words start where Run now's do. It once took a
       * data-slot of its own, lost the row's place in the list and sat indented under the others.
       */
      const left = (text: string) =>
        page.evaluate((said) => {
          const title = [
            ...document.querySelectorAll<HTMLElement>(
              '[data-slot="item-title"]',
            ),
          ].find((element) => element.textContent?.trim() === said);
          return title ? Math.round(title.getBoundingClientRect().left) : null;
        }, text);
      expect(await left("How often")).toBe(await left("Run now"));
    },
  },
  "new-routine-follows": {
    ready: "Create routine",
    check: async (page) => {
      await page.getByRole("button", { name: "Change" }).waitFor();
      await expectSettled(() =>
        page.getByRole("button", { name: "Change" }).getAttribute("href"),
      ).toBe("/chief-of-staff/settings/schedule");
      await absent(page, "combobox", "How often");
    },
  },
  "new-routine-own": {
    ready: "Create routine",
    check: async (page) => {
      await visible(page, "combobox", "How often");
      await absent(page, "button", "Change");
    },
  },
  "check-in-own": {
    ready: "Remove proactive check",
    check: async (page) => {
      await visible(page, "combobox", "How often");
      await absent(page, "button", "Change");
    },
  },
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "chief-of-staff-layout.fixture.tsx")],
    target: "browser",
    plugins: [marksPlugin],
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
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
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
  const { chromium, webkit } = await import("playwright-core");
  const opened: [string, Browser][] = [];
  try {
    await launchBrowserEngines(
      { chromium, webkit },
      process.env.OPENBOT_APP_ENGINES,
      opened,
    );
  } finally {
    for (const [engine, browser] of opened) browsers.set(engine, browser);
  }
});

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** `view` drawn and styled, in a window `windowWidth` wide; `ready` is text that says it has loaded. */
async function open(
  engine: string,
  view: string,
  windowWidth: number,
  ready: string,
  theme: "light" | "dark" = "light",
  columnWidth = 420,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: windowWidth, height: 1200 },
    deviceScaleFactor: 2,
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}&width=${columnWidth}`);
  await page.getByText(ready).first().waitFor();
  // Let every read land and the page settle before the classes are gathered.
  await still(page);
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const primitives = [
    "button.tsx",
    "badge.tsx",
    "switch.tsx",
    "select.tsx",
    "alert.tsx",
    // A toast is drawn after the stylesheet is gathered: Look now's answer.
    "toast.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", "components", "ui", file), "utf8").split(
      /[\s"'`]+/,
    ),
  );
  await addStyle(
    page,
    await stylesheet([...new Set([...classes, ...primitives])]),
  );
  await page.evaluate(() => document.fonts.ready);
  /*
   * The stylesheet lands after the page drew, so every control with a transition (a switch's
   * knob, a button's color) moves from the browser's own look to the app's. WebKit's screenshot
   * caught them halfway, a blue link-colored Change and a grey switch, so they are let finish.
   */
  await still(page);
  return page;
}

/**
 * The stylesheet again, for what was drawn after the page loaded: a row's card, opened with a press,
 * has classes the first sheet was never built for, and drew with the browser's own radios and no
 * padding until they were styled too.
 */
async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await still(page);
}

/** Whether anything in `selector` runs past its own box or the window. */
async function overflowing(page: Page, selector: string) {
  return page.evaluate((within) => {
    const box = document.querySelector(within) as HTMLElement | null;
    if (!box) return ["missing"];
    const edge = box.getBoundingClientRect();
    return [...box.querySelectorAll<HTMLElement>("*")]
      .filter((element) => {
        const own = element.getBoundingClientRect();
        if (own.width === 0 || own.height === 0) return false;
        return own.right > edge.right + 1 || own.left < edge.left - 1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
  }, selector);
}

/**
 * Anything drawn past the window's right or left edge. The shapes inside an SVG are left to the SVG,
 * which clips them to its own box: a Bot's avatar paints blurred shapes larger than it.
 */
async function pastTheWindow(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => {
        if ((element as unknown as SVGElement).ownerSVGElement) return false;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        return box.right > width + 1 || box.left < -1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
    return {
      scrolls: document.documentElement.scrollWidth > width,
      out,
    };
  });
}

const shot = (engine: string, theme: string, width: number, screen: string) =>
  shots ? join(shots, `${engine}-${theme}-${width}-${screen}.png`) : undefined;

for (const engine of engines)
  describe.concurrent.skipIf(!asked)(
    `the Chief of Staff, laid out in ${engine}`,
    () => {
      endWaitsAfterAll();
      for (const width of COLUMN_WIDTHS)
        test(`at ${width}px, the card and the row it matches stay in the column`, async () => {
          for (const theme of shots ? THEMES : (["light"] as const)) {
            const page = await open(
              engine,
              "column",
              width + 40,
              "Work on it",
              theme,
              width,
            );
            try {
              expect(
                await overflowing(page, '[data-slot="cos-column"]'),
              ).toEqual([]);
              // Every state, each in place of the buttons it replaced.
              for (const said of [
                "Started. Any change asks you first.",
                "Hidden. It won't be raised again for 30 days.",
                "Cleared. This no longer needs you.",
                "You asked it to work on",
              ])
                await page.getByText(said).waitFor();
              // The started item's Open, to the conversation made for it alone, under what it says.
              const open = page.getByRole("button", {
                name: "Open: Reply to the three tickets about the login outage",
              });
              await expectSettled(() => open.getAttribute("href")).toBe(
                "/channel/conv_item_started",
              );
              /*
               * NOTHING IN THE PERSON'S NAME THEY DIDN'T TYPE (David, 2026-12-08): the first look is
               * the Bot's own message and its cards, and Work on it opens with the item as the app's
               * chip.
               */
              await expectSettled(() =>
                page.locator('[data-slot="live-check-in"]').count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .locator('[data-slot="turn-origin"][data-kind="item"]')
                  .count(),
              ).toBe(1);
              // The row, and the two cards raised from the same two Bots.
              await expectSettled(() =>
                page.getByText("From Sales, Support").count(),
              ).toBe(3);
              const path = shot(engine, theme, width, "column");
              if (path) {
                mkdirSync(dirname(path), { recursive: true });
                await page.locator('[data-slot="cos-column"]').screenshot({
                  path,
                  animations: "disabled",
                });
              }
            } finally {
              await page.close();
            }
          }
        }, 120_000);

      /*
       * FOUND ON THE TEST BOX (Proactivity 2): Look now, refused, wrote red text under the header's
       * buttons and pushed the whole page down. What it answers is a toast now: the header and the
       * page under it stay exactly where they were, and a look already running opens in Chat.
       */
      test("Look now's answer moves nothing on the page, at a phone's width and a desktop's", async () => {
        for (const width of PAGE_WIDTHS)
          for (const theme of shots ? THEMES : (["light"] as const)) {
            const page = await open(
              engine,
              "look-recent",
              width,
              "Look now",
              theme,
            );
            try {
              const boxes = () =>
                page.evaluate(() =>
                  [
                    "[data-look-now]",
                    '[data-slot="page-header"]',
                    '[role="tablist"], nav',
                  ]
                    .map((selector) => document.querySelector(selector))
                    .map((element) => {
                      const box = element?.getBoundingClientRect();
                      return box
                        ? [Math.round(box.top), Math.round(box.height)]
                        : null;
                    }),
                );
              const before = await boxes();
              await page.locator("[data-look-now]").click();
              await page
                .getByText(
                  "Looked 3 minutes ago. You can look again in 7 minutes.",
                )
                .waitFor();
              await page.getByRole("button", { name: "Open" }).waitFor();
              await still(page);
              expect({ width, theme, boxes: await boxes() }).toEqual({
                width,
                theme,
                boxes: before,
              });
              expect((await pastTheWindow(page)).out).toEqual([]);
              const path = shot(engine, theme, width, "look-now-toast");
              if (path) {
                mkdirSync(dirname(path), { recursive: true });
                await page.screenshot({ path, animations: "disabled" });
              }
            } finally {
              await page.close();
            }
            const running = await open(
              engine,
              "look-running",
              width,
              "Look now",
              theme,
            );
            try {
              await running.locator("[data-look-now]").click();
              await running.locator('[data-slot="cos-chat"]').waitFor();
              await running
                .getByText("Already looking, started 1 minute ago.")
                .waitFor();
              await still(running);
              const path = shot(engine, theme, width, "look-now-running");
              if (path)
                await running.screenshot({ path, animations: "disabled" });
            } finally {
              await running.close();
            }
            /*
             * FOUND IN DOGFOODING (18 Dec 2026): a queued look greyed Look now and said nothing. It
             * reads as working until the look ends, then says what it found, moving nothing.
             */
            const queued = await open(
              engine,
              "look-queued",
              width,
              "Look now",
              theme,
            );
            try {
              const look = queued.locator("[data-look-now]");
              const header = () =>
                queued.evaluate(() => {
                  const box = document
                    .querySelector('[data-slot="page-header"]')
                    ?.getBoundingClientRect();
                  return box
                    ? [Math.round(box.top), Math.round(box.height)]
                    : null;
                });
              const before = await header();
              await look.click();
              await still(queued);
              const looking = shot(engine, theme, width, "look-now-looking");
              if (looking)
                await queued.screenshot({
                  path: looking,
                  animations: "disabled",
                });
              await expectSettled(() => look.getAttribute("aria-busy")).toBe(
                "true",
              );
              expect(await header()).toEqual(before);
              await queued.evaluate(() =>
                (window as unknown as { endLook: () => void }).endLook(),
              );
              await queued.locator('[data-slot="toast"]').waitFor();
              await queued.getByRole("button", { name: "Open" }).waitFor();
              await expectSettled(() => look.getAttribute("aria-busy")).toBe(
                "false",
              );
              await still(queued);
              expect(await header()).toEqual(before);
              expect((await pastTheWindow(queued)).out).toEqual([]);
              const found = shot(engine, theme, width, "look-now-found");
              if (found)
                await queued.screenshot({
                  path: found,
                  animations: "disabled",
                });
            } finally {
              await queued.close();
            }
          }
      }, 360_000);

      /*
       * EVERY PAUSED RUN LANDS IN NEEDS YOU WITH A WAY TO ANSWER. A run nobody was watching that
       * paused at its limit is a row on the Tasks tab; Answer opens its own card under the row, where
       * it is answered. Each state the card settles in (waiting, what it found with Look at it,
       * sending, kept going, stopped, answered already, can't carry on) and a row left closed, beside
       * the app's approval row: inside the window and its row, on a phone and a desktop.
       */
      test("a paused run's row opens its card and settles there in every state, on a phone and a desktop", async () => {
        const row = (page: Page, id: string) =>
          page.locator(`[data-paused-run="${id.padEnd(32, "0")}"]`);
        const card = (page: Page, id: string) =>
          row(page, id).locator('[data-slot="run-paused-card"]');
        for (const width of PAGE_WIDTHS)
          for (const theme of shots ? THEMES : (["light"] as const)) {
            const page = await open(
              engine,
              "tasks-paused",
              width,
              "Read 40 of the 120 renewal emails",
              theme,
            );
            try {
              // Closed, every row is the app's own row: an icon, the heading, its line, Answer.
              expect(await rowsOffTheColumn(page)).toEqual([]);
              expect((await pastTheWindow(page)).out).toEqual([]);
              const closed = shot(engine, theme, width, "tasks-paused-closed");
              if (closed) {
                mkdirSync(dirname(closed), { recursive: true });
                await page.screenshot({
                  path: closed,
                  fullPage: true,
                  animations: "disabled",
                });
              }
              for (const id of ["a1", "b2", "c3", "d4", "e5", "f6", "a7"]) {
                const answer = row(page, id).getByRole("button", {
                  name: /^Answer/,
                });
                await answer.click();
                await expectSettled(() =>
                  answer.getAttribute("aria-expanded"),
                ).toBe("true");
                await card(page, id).waitFor();
              }
              // What it found leads, with Look at it to its conversation; none without one.
              await expectSettled(() =>
                card(page, "b2")
                  .getByRole("button", { name: "Look at it" })
                  .getAttribute("href"),
              ).toBe("/channel/c-scan");
              await expectSettled(() =>
                card(page, "a1")
                  .getByRole("button", { name: "Look at it" })
                  .count(),
              ).toBe(0);
              await card(page, "c3")
                .getByRole("radio", { name: "Stop here" })
                .check();
              await card(page, "c3")
                .getByRole("button", { name: "Stop here" })
                .click();
              for (const id of ["d4", "e5", "f6", "a7"])
                await card(page, id)
                  .getByRole("button", { name: "Keep going" })
                  .click();
              const settled = (id: string, state: string) =>
                page.waitForFunction(
                  ([selector, want]) =>
                    document
                      .querySelector(selector as string)
                      ?.getAttribute("data-answered") === want,
                  [
                    `[data-paused-run="${id.padEnd(32, "0")}"] [data-slot="run-paused-card"]`,
                    state,
                  ],
                );
              await settled("c3", "stop");
              await settled("d4", "keep_going");
              await settled("e5", "before");
              await settled("f6", "gone");
              // In flight: busy, and nothing to press twice.
              const sending = card(page, "a7").locator(
                "button[aria-busy=true]",
              );
              await sending.waitFor();
              await expectSettled(() => sending.isDisabled()).toBe(true);
              await restyle(page);
              expect((await pastTheWindow(page)).out).toEqual([]);
              expect(await rowsOffTheColumn(page)).toEqual([]);
              // Each card sits inside its row.
              const outside = await page.evaluate(() =>
                [
                  ...document.querySelectorAll<HTMLElement>(
                    "[data-paused-run] [data-slot=run-paused-card]",
                  ),
                ]
                  .filter((one) => {
                    const box = one.getBoundingClientRect();
                    const edge = (
                      one.closest("[data-paused-run]") as HTMLElement
                    ).getBoundingClientRect();
                    return (
                      box.left < edge.left - 0.5 ||
                      box.right > edge.right + 0.5 ||
                      one.scrollWidth > one.clientWidth + 1
                    );
                  })
                  .map(
                    (one) =>
                      one
                        .closest("[data-paused-run]")
                        ?.getAttribute("data-paused-run") ?? "?",
                  ),
              );
              expect(outside).toEqual([]);
              const open = shot(engine, theme, width, "tasks-paused-open");
              if (open)
                await page.screenshot({
                  path: open,
                  fullPage: true,
                  animations: "disabled",
                });
            } finally {
              await page.close();
            }
          }
      }, 240_000);

      for (const [name, screen] of Object.entries(SCREENS))
        test(`the ${name} screen fits a phone and a desktop window, its controls there by name`, async () => {
          for (const width of PAGE_WIDTHS)
            for (const theme of shots ? THEMES : (["light"] as const)) {
              const page = await open(engine, name, width, screen.ready, theme);
              try {
                const drawn = await pastTheWindow(page);
                expect({ width, theme, ...drawn }).toEqual({
                  width,
                  theme,
                  scrolls: false,
                  out: [],
                });
                await screen.check(page);
                expect(await rowsOffTheColumn(page)).toEqual([]);
                if (WHOLE.has(name))
                  expect({ width, cut: await cutRowWords(page) }).toEqual({
                    width,
                    cut: [],
                  });
                const path = shot(engine, theme, width, name);
                if (path) {
                  mkdirSync(dirname(path), { recursive: true });
                  await page.screenshot({
                    path,
                    fullPage: true,
                    animations: "disabled",
                  });
                }
                // The schedule picker, opened once: its four choices, inside the window.
                if (name === "schedule") {
                  await page
                    .getByRole("combobox", { name: "How often it looks" })
                    .click();
                  // Waited for: the list opens with a short animation. The default is marked in the list.
                  for (const choice of CHIEF_OF_STAFF_SCHEDULES.map(
                    (schedule) => scheduleChoiceLabel(schedule.minutes),
                  ))
                    await page
                      .getByRole("option", { name: choice, exact: true })
                      .waitFor({ state: "visible" });
                  await still(page);
                  expect((await pastTheWindow(page)).out).toEqual([]);
                  const picker = shot(engine, theme, width, "schedule-picker");
                  if (picker)
                    await page.screenshot({
                      path: picker,
                      animations: "disabled",
                    });
                }
              } finally {
                await page.close();
              }
            }
        }, 240_000);
    },
  );
