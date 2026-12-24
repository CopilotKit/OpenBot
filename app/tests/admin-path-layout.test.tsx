import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * "This app needs an admin", in a real browser, as a member and an admin read it.
 *
 * FOUND IN DOGFOODING. A member asked for TikHub through Everyday Work, his organization's shared
 * assistant, which nobody owns, while the organization's apps were locked down. Apps were opened
 * that day. Six days on his request still waited, the card still said Requested and hid the way to
 * add the app, and nothing said why the step wasn't his, who to ask, or that Everyday Work was the
 * organization's Bot rather than his own.
 *
 * The server now says why a step is an admin's (`restrictedBy`, on an app and on a refusal), and a
 * request carries a note and how urgent it is. This drives the real card, a Bot's page and Apps
 * tab, the Bots list and Admin's Requests, with the fixture playing the server to the API spec, and
 * checks each in the app's stylesheet at a desktop app's width and a phone's: the shared Bot says
 * what it is and names the admins; adding the app stays beside Requested; Request access opens a
 * note and how urgent, and sends both; the member's own Bot is one press, and an admin's refusal of
 * it names the admins; the Bot's page and the Bots list say which Bot is shared; and an admin reads
 * the note and Urgent on the request.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-path-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as admin-path-<step>-<engine>-<width>.png.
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
const WIDTHS = [1000, 390];

const SHARED =
  "This is a shared Bot. Connectors given to it reach everyone who uses it, so an admin gives them: Priya Raman (priya@northwind.test) or Ines Duarte (ines@northwind.test). Add it to your own Bot instead.";
const SENT = "Sent to Priya Raman and Ines Duarte.";
/** A Bot's Apps tab: what its section says, and what it says to a member on a shared Bot. */
const APPS_TAB =
  "Review the connectors this Bot can use and check which accounts you still need to connect.";
const SHARED_APPS_TAB =
  "This is a shared Bot. Connectors given to it reach everyone who uses it, so an admin gives them: Priya Raman (priya@northwind.test) or Ines Duarte (ines@northwind.test). You can give your own Bot access to connectors.";
const NOTE = "To pull this week's video stats for the launch report.";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "admin-path-layout.fixture.tsx")],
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
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page, with its motion finished. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

/** The fixture at `path`, `width` wide. */
async function open(
  engine: string,
  width: number,
  path: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  // The app's own face (app/src/styles.css): the page is measured in the type it ships with.
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/admin-path.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/admin-path.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  await style(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `admin-path-${step}-${name}.png`),
    fullPage: true,
  });
}

/** Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [
      ...element.querySelectorAll("p, span, button, a, textarea"),
    ].every((child) => {
      const inner = child.getBoundingClientRect();
      return (
        inner.width === 0 ||
        (inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5)
      );
    });
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/**
 * How far the open note's box sits from the card's sentence, left edge to left edge, in pixels: 0
 * where the note lines up with the sentence it answers.
 */
function noteOffset(card: Locator) {
  return card.evaluate((element) => {
    const sentence = element.querySelector("p.text-muted-foreground");
    const note = element.querySelector("textarea");
    if (!sentence || !note) return Number.NaN;
    return Math.round(
      note.getBoundingClientRect().left - sentence.getBoundingClientRect().left,
    );
  });
}

/** The text of `line` once it reads `want`, or what it reads after a few seconds of not. */
async function textOnceSettled(line: Locator, want: string): Promise<string> {
  let text = "";
  for (let tries = 0; tries < 40; tries++) {
    text = await line.innerText();
    if (text === want) return text;
    await new Promise((done) => setTimeout(done, 250));
  }
  return text;
}

const events = (page: Page) =>
  page.evaluate(() => (window as unknown as { __events: string[] }).__events);

describe.skipIf(!asked)("this app needs an admin", () => {
  for (const engine of engines)
    for (const width of WIDTHS) {
      const name = `${engine}-${width}`;

      test(`the shared Bot's card says what it is, names the admins, and keeps adding the app beside Requested, in ${name}`, async () => {
        const page = await open(engine, width, "/?case=ownerless");
        try {
          const card = page.locator("[data-app-access]");
          await card
            .getByText(SHARED, { exact: true })
            .waitFor({ timeout: 15_000 });
          await card.getByText(SENT, { exact: true }).waitFor();
          await expectSettled(() =>
            card.getByText("Requested", { exact: true }).count(),
          ).toBe(1);
          // No dead end: adding it and connecting their own account is still theirs.
          await expectSettled(() =>
            card.getByRole("button", { name: "Connect TikHub" }).count(),
          ).toBe(1);
          await style(page);
          await shoot(page, "card-shared-bot", name);
          expect(await fits(card)).toEqual({ inside: true, sideways: false });
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`Request access opens a note and how urgent, and sends both, in ${name}`, async () => {
        const page = await open(engine, width, "/?case=fresh");
        try {
          const card = page.locator("[data-app-access]");
          await card
            .getByRole("button", { name: "Request access to TikHub" })
            .click({ timeout: 15_000 });
          const note = card.getByRole("textbox", {
            name: "Note for the admin",
          });
          await note.waitFor();
          // The note is where the press left the focus.
          expect(
            await note.evaluate((box) => box === document.activeElement),
          ).toBe(true);
          await note.fill(NOTE);
          await card.getByRole("combobox", { name: "How urgent" }).click();
          await page
            .getByRole("option", { name: "Urgent", exact: true })
            .click();
          await style(page);
          await shoot(page, "card-note-open", name);
          expect(await fits(card)).toEqual({ inside: true, sideways: false });
          // In from the card's edge by the app's mark, level with the sentence it answers.
          expect(await noteOffset(card)).toBe(0);
          await card
            .getByRole("button", { name: "Send request for TikHub" })
            .click();
          await card.getByText(SENT, { exact: true }).waitFor({
            timeout: 15_000,
          });
          const sent = (await events(page)).filter((event) =>
            event.startsWith(
              "POST /api/v2/organizations/default/app-access-requests",
            ),
          );
          expect(sent).toHaveLength(1);
          expect(JSON.parse(sent[0].slice(sent[0].indexOf("{")))).toEqual({
            botId: "everyday-work",
            appId: "composio-tik_hub",
            note: NOTE,
            urgent: true,
          });
          await style(page);
          await shoot(page, "card-note-sent", name);
        } finally {
          await page.close();
        }
      }, 90_000);

      /*
       * Inside another card that already shows the app there is no mark beside the sentence, so the
       * note starts where the sentence does. It was indented by a mark that isn't there.
       */
      test(`drawn inline, inside another card, the note lines up with the sentence, in ${name}`, async () => {
        const page = await open(engine, width, "/inline?case=fresh");
        try {
          const card = page.locator("[data-app-access]");
          await card
            .getByRole("button", { name: "Request access to TikHub" })
            .click({ timeout: 15_000 });
          await card
            .getByRole("textbox", { name: "Note for the admin" })
            .waitFor();
          await style(page);
          await shoot(page, "inline-card-note-open", name);
          expect(await fits(card)).toEqual({ inside: true, sideways: false });
          expect(await noteOffset(card)).toBe(0);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`on the member's own Bot it is one press, and an admin's refusal names the admins, in ${name}`, async () => {
        const page = await open(engine, width, "/?case=own");
        try {
          const card = page.locator("[data-app-access]");
          const give = card.getByRole("button", {
            name: "Give Gmail to My Assistant",
          });
          await give.waitFor({ timeout: 15_000 });
          await expectSettled(() => card.getByText(/Request/).count()).toBe(0);
          await give.click();
          await card
            .getByRole("alert")
            .getByText(
              "An admin turned off giving apps to your own Bots. Your admins are Priya Raman (priya@northwind.test) and Ines Duarte (ines@northwind.test).",
              { exact: true },
            )
            .waitFor({ timeout: 15_000 });
          await style(page);
          await shoot(page, "card-own-refused", name);
          expect(await fits(card)).toEqual({ inside: true, sideways: false });
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`a shared Bot's page and Apps tab say it is shared, in ${name}`, async () => {
        const page = await open(engine, width, "/bot?bot=everyday&case=fresh");
        try {
          await page
            .getByTestId("bot-whose")
            .getByText("Shared with everyone in the organization.", {
              exact: true,
            })
            .waitFor({ timeout: 15_000 });
          const row = page.locator(`[data-app="composio-tik_hub"]`);
          await row
            .getByRole("button", { name: "Request access to TikHub" })
            .waitFor({ timeout: 15_000 });
          /*
           * Said once: the section's description says the Bot is shared and who gives it apps, so
           * an app it wasn't given says only what is missing, beside its own buttons.
           */
          const sectionSaid = await textOnceSettled(
            page
              .locator("section", {
                has: page.getByRole("heading", {
                  name: "Connectors it can use",
                }),
              })
              .locator(":scope > p")
              .first(),
            SHARED_APPS_TAB,
          );
          await style(page);
          await shoot(page, "bot-page-shared", name);
          expect(sectionSaid).toBe(SHARED_APPS_TAB);
          await expectSettled(() =>
            row.locator("[data-slot=item-description]").innerText(),
          ).toBe("TikHub isn't turned on yet.");
          await expectSettled(() =>
            row.getByRole("button", { name: "Connect TikHub" }).count(),
          ).toBe(1);
          await expectSettled(
            async () =>
              (await page.locator("body").innerText()).split(
                "This is a shared Bot.",
              ).length - 1,
          ).toBe(1);
          expect(await fits(row)).toEqual({ inside: true, sideways: false });
          // The note opens under the row, the whole width of it.
          await row
            .getByRole("button", { name: "Request access to TikHub" })
            .click();
          await row
            .getByRole("textbox", { name: "Note for the admin" })
            .waitFor();
          await style(page);
          await shoot(page, "apps-row-note-open", name);
          expect(await fits(row)).toEqual({ inside: true, sideways: false });
        } finally {
          await page.close();
        }
      }, 90_000);

      /*
       * FOUND IN THE FUSED END-TO-END RUN. A shared Bot that already holds apps drew no word of
       * being shared on its Apps tab: only the empty state and a not-given app's row said it. The
       * section's own description says it now, to a member, with the admins named.
       */
      test(`a shared Bot's Apps tab that holds apps says it is shared, to a member only, in ${name}`, async () => {
        for (const [path, said] of [
          ["/bot?bot=everyday", SHARED_APPS_TAB],
          ["/bot?bot=everyday&role=admin", APPS_TAB],
          ["/bot?bot=mine", APPS_TAB],
        ] as const) {
          const page = await open(engine, width, path);
          try {
            const section = page.locator("section", {
              has: page.getByRole("heading", { name: "Connectors it can use" }),
            });
            await section
              .locator('[data-app="notion"], [data-app="composio-gmail"]')
              .first()
              .waitFor({ timeout: 15_000 });
            // Once the admins are read, where they are.
            const text = await textOnceSettled(
              section.locator(":scope > p").first(),
              said,
            );
            if (path === "/bot?bot=everyday") {
              await style(page);
              await shoot(page, "apps-tab-shared-with-apps", name);
            }
            expect(text).toBe(said);
            if (path === "/bot?bot=everyday") {
              // Once on the page, and the waiting request keeps its Requested beside Connect.
              await expectSettled(
                async () =>
                  (await page.locator("body").innerText()).split(
                    "This is a shared Bot.",
                  ).length - 1,
              ).toBe(1);
              const row = page.locator(`[data-app="composio-tik_hub"]`);
              await expectSettled(() =>
                row.locator("[data-slot=item-description]").innerText(),
              ).toBe("TikHub isn't turned on yet.");
              await expectSettled(() =>
                row.getByText(SENT, { exact: true }).count(),
              ).toBe(1);
              await expectSettled(() =>
                row.getByRole("button", { name: "Connect TikHub" }).count(),
              ).toBe(1);
              expect(await fits(section)).toEqual({
                inside: true,
                sideways: false,
              });
            }
          } finally {
            await page.close();
          }
        }
      }, 90_000);

      test(`the member's own Bot's page says it is theirs, in ${name}`, async () => {
        const page = await open(engine, width, "/bot?bot=mine");
        try {
          await page
            .getByTestId("bot-whose")
            .getByText("Your Bot.", { exact: true })
            .waitFor({ timeout: 15_000 });
          await page
            .getByRole("button", { name: "Give Gmail to My Assistant" })
            .waitFor();
          await style(page);
          await shoot(page, "bot-page-mine", name);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`the Bots list says which Bot is shared, in ${name}`, async () => {
        const page = await open(engine, width, "/bots");
        try {
          const shared = page.getByRole("link", { name: /Everyday Work/ });
          await shared.waitFor({ timeout: 15_000 });
          await expectSettled(() => shared.innerText()).toContain(
            "Shared with everyone in the organization",
          );
          const mine = page.getByRole("link", { name: /My Assistant/ });
          await expectSettled(() => mine.innerText()).not.toContain("Shared");
          await style(page);
          await shoot(page, "bots-list", name);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`an admin reads the note and Urgent on the request, in ${name}`, async () => {
        const page = await open(engine, width, "/requests?role=admin");
        try {
          const row = page.locator('[data-request="req_tikhub"]');
          await row
            .getByText(/^Urgent\. Sam Lee asked/)
            .waitFor({ timeout: 15_000 });
          await expectSettled(() => row.innerText()).toContain(`“${NOTE}”`);
          const plain = page.locator('[data-request="req_notion"]');
          await expectSettled(() => plain.innerText()).not.toContain("Urgent");
          await style(page);
          await shoot(page, "admin-requests", name);
          expect(await fits(row)).toEqual({ inside: true, sideways: false });
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});
