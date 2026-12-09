import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import { marksPlugin } from "./marks-plugin";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { pathOf } from "./schedules-api";

/**
 * Bots on the strip opens the Bots page, as every other section on the strip opens its own.
 *
 * REPORTED FROM DOGFOODING (v1.2.13, Chrome): clicking Bots on the strip never reached the Bots page
 * (/bots), the one place that says which Bots are yours, which are shared with you and which come
 * with OpenBot. It opened the Bots panel beside the strip and left the page and the address alone,
 * and pressed again it closed the panel. Routines, Memory, Skills, Artifacts and Apps each open their
 * page. A Bot's page had lost its way back to /bots in 1.2.12, so the page was found only by typing
 * its address.
 *
 * Bots now goes to the Bots page and shows the Bots panel beside it, as Claude's Projects and
 * ChatGPT's GPTs open their full page while the sidebar keeps the short list. In a narrow window,
 * where the strip and the panel are a sheet over the page, it goes to the page and the sheet closes,
 * as any page the sheet opens does; opened again, the sheet shows the Bots panel.
 *
 * Drawn in a real browser, in the app's real frame with its real strip, panels and roster, because
 * what a press on the strip reaches is what is at stake: the address, the page's sections, and the
 * panel or sheet beside it. Chromium and WebKit, a desktop window's width and a phone's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bots-rail-page-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as bots-rail-<step>-<engine>-<width>.png.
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
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

/** A desktop window, where the panel sits beside the page; and a phone, where it is a sheet. */
const WIDE = 1280;
const NARROW = 390;

const BOT = {
  ...getGetBotResponseMock().bot,
  canManage: true,
  hidden: false,
  pinned: false,
  assignedToMe: false,
  packageBotId: null,
  visibility: "private" as const,
};
/** The person's own Bot. */
const MINE = {
  ...BOT,
  id: "research",
  name: "Research Bot",
  mine: true,
  systemOwned: false,
};
/** A Bot a teammate shared with the person: what only the Bots page sets apart. */
const SHARED = {
  ...BOT,
  id: "finance",
  name: "Finance Bot",
  mine: false,
  canManage: false,
  systemOwned: false,
  visibility: "organization" as const,
};
const BOTS = [MINE, SHARED];

/** The Bots the server has, oldest first, as it lists them. A test that makes one adds it here. */
let bots: unknown[] = BOTS;
/** How long the server takes over the Bots list once a Bot is made; nothing until then. */
let listDelayMs = 0;
/** The Bots lists the server is still taking its time over, to wait on rather than on the clock. */
const heldLists: Promise<unknown>[] = [];

/** The API's answer to one request, as the routes of a real server would give it. */
async function answer(
  url: string,
  method: string,
  body?: string | null,
): Promise<{ status: number; body: string } | undefined> {
  const path = pathOf(url);
  const json = (value: unknown, status = 200) => ({
    status,
    body: JSON.stringify(value),
  });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      // Bots run here, so New Bot makes one from its name alone.
      builtInBots: true,
    });
  // createBot: the Bot as the server answers it, made last, so it is on the list from now on.
  if (method === "POST" && path === `${ORGANIZATION}/bots`) {
    const { name } = JSON.parse(body ?? "{}") as { name: string };
    const made = {
      ...MINE,
      id: name.toLowerCase().replaceAll(" ", "-"),
      name,
    };
    bots = [...bots, made];
    return json({ bot: made }, 201);
  }
  if (method === "GET" && path === `${ORGANIZATION}/bots` && listDelayMs) {
    const held = new Promise((resolve) => setTimeout(resolve, listDelayMs));
    heldLists.push(held);
    await held;
  }
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "user",
      }),
      openbotVersion: "v1.2.13",
    });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (method === "GET" && path === CONVERSATIONS_PATH)
    return json(conversationPage([]));
  const served =
    answerBotsList(url, { method }, { visible: bots }) ??
    answerBotAttention(url, { method }, { bots: [] });
  return served
    ? { status: served.status, body: await served.text() }
    : undefined;
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "bots-rail-page.fixture.tsx")],
    target: "browser",
    // New Bot's model list reaches the brand marks, read with Vite's `import.meta.glob`.
    plugins: [marksPlugin],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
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
});

/** Every class the page draws with, styled by one stylesheet built from them. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await still(page);
}

async function open(path: string, engine: string, width: number) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const path = new URL(url).pathname;
    if (path === "/fixture.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const served = await answer(
        url,
        route.request().method(),
        route.request().postData(),
      );
      return served
        ? route.fulfill({
            status: served.status,
            contentType: "application/json",
            body: served.body,
          })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  /*
   * Styled once the page has drawn: a panel folded away is hidden by the stylesheet, not taken out
   * of the page, so without it a folded panel still reads as shown.
   */
  await page.locator("main").getByRole("heading", { level: 1 }).waitFor();
  await style(page);
  return page;
}

/** A section on the strip, by the name written under its icon, a link or a button alike. */
function stripSection(scope: Page | Locator, name: string): Locator {
  return scope
    .getByRole("navigation", { name: "Sections" })
    .locator('[data-slot="strip-label"]')
    .getByText(name, { exact: true });
}

/** The Bots panel's own heading, beside the strip or in the sheet. */
function botsPanel(scope: Page | Locator): Locator {
  return scope
    .locator('[data-slot="section-panel"]')
    .getByRole("heading", { level: 2, name: "Bots", exact: true });
}

/** The Bots page's sections, as its roster draws them. */
function botsPageSection(page: Page, title: string): Locator {
  return page
    .locator("main")
    .getByRole("heading", { name: title, exact: true });
}

async function shot(page: Page, step: string, engine: string, width: number) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.screenshot({
    path: join(shots, `bots-rail-${step}-${engine}-${width}.png`),
  });
}

describe.skipIf(!asked)("Bots on the strip", () => {
  for (const engine of engines) {
    for (const from of ["/", "/routines", "/bots/research"]) {
      test(`goes from ${from} to the Bots page, with the Bots panel beside it, in ${engine} at ${WIDE}px`, async () => {
        const page = await open(from, engine, WIDE);
        try {
          await stripSection(page, "Bots").waitFor();
          await shot(
            page,
            `wide-before-${from.replaceAll("/", "_")}`,
            engine,
            WIDE,
          );
          await stripSection(page, "Bots").click();
          await shot(
            page,
            `wide-pressed-${from.replaceAll("/", "_")}`,
            engine,
            WIDE,
          );
          await page.waitForURL(`${ORIGIN}/bots`, { timeout: 3_000 });
          // What only the Bots page says: whose each Bot is.
          await botsPageSection(page, "Yours").waitFor();
          await botsPageSection(page, "Shared with you").waitFor();
          expect(
            await page.getByText("Finance Bot", { exact: true }).count(),
          ).toBeGreaterThan(0);
          // The quick list beside it.
          await botsPanel(page).waitFor();
          expect(await botsPanel(page).isVisible()).toBe(true);
          // Bots is the open section and the current page, as Routines is on its own page.
          const bots = page
            .getByRole("navigation", { name: "Sections" })
            .getByRole("link", { name: /^Bots/ });
          expect(await bots.getAttribute("aria-current")).toBe("page");
          await shot(
            page,
            `wide-after-${from.replaceAll("/", "_")}`,
            engine,
            WIDE,
          );
          // And on to Routines: its page, with the panel folded away, as before.
          await stripSection(page, "Routines").click();
          await page.waitForURL(`${ORIGIN}/routines`, { timeout: 3_000 });
          await botsPanel(page).waitFor({ state: "hidden" });
          expect(
            await page
              .getByRole("navigation", { name: "Sections" })
              .getByRole("link", { name: "Routines" })
              .getAttribute("aria-current"),
          ).toBe("page");
        } finally {
          await page.close();
        }
      }, 30_000);
    }

    test(`on the Bots page, Bots again folds the panel and shows it again, staying on the page, in ${engine} at ${WIDE}px`, async () => {
      const page = await open("/bots", engine, WIDE);
      try {
        await botsPageSection(page, "Shared with you").waitFor();
        await botsPanel(page).waitFor();
        await stripSection(page, "Bots").click();
        await botsPanel(page).waitFor({ state: "hidden" });
        expect(new URL(page.url()).pathname).toBe("/bots");
        await stripSection(page, "Bots").click();
        await botsPanel(page).waitFor();
        expect(new URL(page.url()).pathname).toBe("/bots");
      } finally {
        await page.close();
      }
    }, 30_000);

    /*
     * REPORTED FROM DOGFOODING: a Bot just made should be at the top of the Bots list. Read oldest
     * first, it sat at the foot of Yours, and past the first page once Yours was long. Made from New
     * Bot, the app goes to the new Bot's page; back on the Bots page it heads Yours at once, while
     * the list read again is still on its way (held here), with no reload.
     */
    test(`a Bot made from New Bot heads Yours on the way back to the Bots page, in ${engine} at ${WIDE}px`, async () => {
      const older = { ...MINE, id: "notes", name: "Notes Bot" };
      bots = [older, MINE, SHARED];
      const page = await open("/bots", engine, WIDE);
      try {
        const yours = page
          .locator("main section")
          .filter({
            has: page.getByRole("heading", { name: "Yours", exact: true }),
          })
          .locator('[data-slot="item-title"]');
        await botsPageSection(page, "Yours").waitFor();
        // Newest first: Research Bot was made after Notes Bot.
        expect(await yours.allTextContents()).toEqual([
          "Research Bot",
          "Notes Bot",
        ]);
        await shot(page, "newest-before", engine, WIDE);

        await page
          .locator("main")
          .getByText("New Bot", { exact: true })
          .click({ timeout: 3_000 });
        const sheet = page.getByRole("dialog");
        await sheet
          .getByLabel("Name", { exact: true })
          .fill("Expense Review", { timeout: 3_000 });
        // Styled for the sheet's own classes, which the page had none of before it opened.
        await style(page);
        await shot(page, "newest-sheet", engine, WIDE);
        listDelayMs = 4_000;
        await sheet
          .getByRole("button", { name: "Create Bot" })
          .click({ timeout: 3_000 });
        await page.waitForURL(`${ORIGIN}/bots/expense-review`, {
          timeout: 5_000,
        });

        await stripSection(page, "Bots").click();
        await page.waitForURL(`${ORIGIN}/bots`, { timeout: 3_000 });
        // On top at once, well before the list the server is still answering.
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll("main section")]
              .find((section) =>
                [...section.querySelectorAll("h2")].some(
                  (heading) => heading.textContent === "Yours",
                ),
              )
              ?.querySelector('[data-slot="item-title"]')?.textContent ===
            "Expense Review",
          undefined,
          { timeout: 1_500 },
        );
        await shot(page, "newest-after", engine, WIDE);
        // Only then did the server answer the lists it was holding.
        expect(heldLists.length).toBeGreaterThan(0);
        // And still there once the server has answered, once only.
        listDelayMs = 0;
        await Promise.all(heldLists);
        // The answers drawn: a frame for the browser to take them in, then the page still.
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(resolve)),
        );
        await still(page);
        expect(await yours.allTextContents()).toEqual([
          "Expense Review",
          "Research Bot",
          "Notes Bot",
        ]);
      } finally {
        listDelayMs = 0;
        heldLists.length = 0;
        bots = BOTS;
        await page.close();
      }
    }, 30_000);

    test(`in a narrow window's sheet, goes to the Bots page and closes the sheet, which opens again on the Bots panel, in ${engine} at ${NARROW}px`, async () => {
      const page = await open("/routines", engine, NARROW);
      try {
        await page.getByRole("button", { name: "Show sidebar" }).click();
        const sheet = page.getByRole("dialog");
        await stripSection(sheet, "Bots").waitFor();
        await shot(page, "narrow-before", engine, NARROW);
        await stripSection(sheet, "Bots").click();
        await shot(page, "narrow-pressed", engine, NARROW);
        await page.waitForURL(`${ORIGIN}/bots`, { timeout: 3_000 });
        await sheet.waitFor({ state: "hidden" });
        await botsPageSection(page, "Shared with you").waitFor();
        await shot(page, "narrow-after", engine, NARROW);
        // Opened again, the sheet is on the Bots panel: the quick list is a press away.
        await page.getByRole("button", { name: "Show sidebar" }).click();
        await botsPanel(page.getByRole("dialog")).waitFor();
        await shot(page, "narrow-sheet-again", engine, NARROW);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});
