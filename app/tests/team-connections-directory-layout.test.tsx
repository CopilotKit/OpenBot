import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { APPS_PATH } from "./apps-api";
import { APP_ACCESS_REQUESTS_PATH } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { myConnectionPath } from "./connections-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * OpenBot Cloud's Connections, in a real browser: find an app from Connections, add and connect it,
 * or ask an admin for it, and remove it from its own page, without opening Admin.
 *
 * Reported by the admin of their own organization: Connections listed only the apps already added,
 * its search filtered only those, and the directory and the switch that removes an app were only in
 * Admin. team-connections-directory.test.tsx and connections-app-remove.test.tsx hold the behaviour;
 * this drives the real pages with a real mouse in the app's stylesheet, as an admin and as a member,
 * and looks at each step.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/team-connections-directory-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as <step>-<engine>-<theme>.png.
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
/** Who a member's request went to: the fixture's admins, owners first. */
const SENT_TO = "Sent to Priya Raman and Ines Duarte.";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "team-connections-directory-layout.fixture.tsx"),
    ],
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

/**
 * The fixture at `path`, as `role`, in a window the width of a desktop app. Apps are locked down
 * unless `apps` is "open".
 */
async function open(
  engine: string,
  theme: "light" | "dark",
  role: "admin" | "member",
  path: string,
  apps: "open" | "locked" = "locked",
  /** More of the fixture's query, such as `&asked=linear`. */
  more = "",
  /** The window's width: a desktop app's unless a test asks for another (1440, a phone's 390). */
  width = 1000,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: {
      width,
      height: width === 1000 ? 760 : width < 600 ? 844 : 900,
    },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/connections.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/connections.js"></script></body></html>`,
    });
  });
  await page.goto(
    `${ORIGIN}${path}?theme=${theme}&role=${role}&apps=${apps}${more}`,
  );
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  await style(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${step}-${name}.png`) });
}

/** Nothing runs off the side of the page, and every tile sits inside the page's column. */
function fits(page: Page) {
  return page.evaluate(() => {
    const column = document
      .querySelector("[data-slot=page-header]")
      ?.parentElement?.getBoundingClientRect();
    const tiles = [
      ...document.querySelectorAll(
        "[data-testid^=directory-], [data-testid^=account-]",
      ),
    ];
    return {
      sideways: document.documentElement.scrollWidth > innerWidth,
      inside:
        column !== undefined &&
        tiles.every((tile) => {
          const box = tile.getBoundingClientRect();
          return box.left >= column.left - 1 && box.right <= column.right + 1;
        }),
    };
  });
}

const events = (page: Page) =>
  page.evaluate(() => (window as unknown as { __events: string[] }).__events);

/**
 * Searches Browse apps for `term`, and waits for the search to land. The directory reads the box
 * 250ms after the last key, and lists the popular apps until then: Slack and Linear among them, so
 * their tiles were on the page before the search was. A test that found one and pressed it raced
 * the swap: on a loaded runner the results replaced the list after the press, and the tile pressed
 * was off the page by the time its opacity was read. A detached element's opacity reads "", and
 * Number("") is 0.
 */
async function search(page: Page, term: string) {
  if (new URL(page.url()).pathname === "/connections")
    await page.getByTestId("account-browse").click();
  await page.getByRole("searchbox", { name: "Search connectors" }).fill(term);
  await page
    .getByRole("heading", { name: "Search results" })
    .waitFor({ timeout: 15_000 });
}

describe.skipIf(!asked)("Connections on OpenBot Cloud", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const) {
      const name = `${engine}-${theme}`;

      test(`switching between app tabs keeps the toolbar in place without replaying its entrance, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, "admin", "/connections");
        try {
          await page.emulateMedia({ reducedMotion: "no-preference" });
          const navigation = page.getByRole("navigation", {
            name: "Connector pages",
          });
          const tabs = navigation.getByRole("tablist");
          const search = page.getByRole("searchbox", {
            name: "Search connectors",
          });
          await navigation
            .getByRole("tab", { name: "Your connectors", selected: true })
            .waitFor();
          await style(page);
          const arrival = await page.locator(".page-arrival").elementHandle();
          const initialSearch = await steadyBox(search);
          expect(initialSearch).not.toBeNull();
          for (const name of ["Browse connectors", "Your connectors"]) {
            await tabs.getByRole("tab", { name, exact: true }).click();
            await tabs.getByRole("tab", { name, selected: true }).waitFor();
            expect(
              await arrival.evaluate((element) => element.isConnected),
            ).toBe(true);
            await expectSettled(() => tabs.getAttribute("data-variant")).toBe(
              "default",
            );
            await style(page);
            expect(await steadyBox(search)).toEqual(initialSearch);
            await page.getByRole("button", { name: "Add connector" }).waitFor();
          }
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`an admin finds an app nobody added and adds and connects it in one press, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, "admin", "/connections");
        try {
          const browse = page.getByTestId("account-browse");
          await browse.waitFor({ timeout: 15_000 });
          await style(page);
          await shoot(page, "admin-connections", name);
          await expectSettled(() => browse.innerText()).toContain(
            "Browse connectors",
          );
          await expectSettled(() => browse.getAttribute("href")).toBe(
            "/connections/browse/composio",
          );

          await search(page, "slack");
          const slack = page.getByTestId("directory-slack");
          await slack.waitFor({ timeout: 15_000 });
          await style(page);
          await shoot(page, "admin-search", name);
          await expectSettled(() => slack.innerText()).toContain("Connect");
          expect(await fits(page)).toEqual({ sideways: false, inside: true });

          await slack.getByRole("button", { name: "Connect Slack" }).click();
          await page
            .getByText("Finish signing in to Slack in the tab that opened.")
            .waitFor({ timeout: 15_000 });
          await shoot(page, "admin-signing-in", name);
          const done = await events(page);
          expect(done.slice(0, 3)).toEqual([
            "tab claimed",
            `POST ${APPS_PATH}`,
            `POST ${myConnectionPath("composio-slack", "connect")}`,
          ]);
          expect(done.some((event) => event.startsWith("tab to "))).toBe(true);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`an admin removes an app from its own Connections page with Admin's switch, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "admin",
          "/connections/composio-rootly",
        );
        try {
          const row = page.getByTestId("organization-app-switch");
          await row.waitFor({ timeout: 15_000 });
          await style(page);
          await shoot(page, "admin-app-page", name);
          await expectSettled(() => row.innerText()).toContain(
            "On for everyone",
          );
          await expectSettled(() => row.innerText()).toContain(
            "Turning this off removes it for everyone, along with every Bot's access to its tools.",
          );
          await row.getByRole("switch").click();
          // Off asks first: on again doesn't bring back the connections and Bots' tools it ends.
          const asked = page.getByRole("dialog");
          await asked.waitFor({ timeout: 15_000 });
          expect(
            (await events(page)).filter((event) => event.startsWith("DELETE")),
          ).toEqual([]);
          // The dialog's own classes, which the page's stylesheet was built before.
          await style(page);
          await shoot(page, "admin-turn-off-asked", name);
          await asked.getByRole("button", { name: "Turn it off" }).click();
          await page.waitForURL(`${ORIGIN}/connections`, { timeout: 15_000 });
          // The one write the switch makes (the page's own account check aside).
          expect(
            (await events(page)).filter((event) => !event.endsWith("/confirm")),
          ).toEqual([`DELETE ${APPS_PATH}/composio-rootly`]);
          await page.getByTestId("account-browse").waitFor({ timeout: 15_000 });
          await expectSettled(() =>
            page.getByTestId("account-composio-rootly").count(),
          ).toBe(0);
          await shoot(page, "admin-removed", name);
        } finally {
          await page.close();
        }
      }, 90_000);

      /*
       * The OpenBot Cloud report of 2026-12-09: servers added by their address were on neither tab
       * until you signed in, and turning one's switch off just after adding it deleted it. The
       * switch is gone: a server added by its address has who it's for, and Delete, which asks.
       */
      test(`servers added by their address are under Your apps, with no switch on their page, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "admin",
          "/connections",
          "locked",
          "&added=address",
        );
        try {
          const clay = page.getByTestId("account-clay-mcp");
          await clay.waitFor({ timeout: 15_000 });
          const revops = page.getByTestId("account-sample-revops-data");
          await style(page);
          await shoot(page, "added-your-apps", name);
          await expectSettled(() => clay.innerText()).toContain("api.clay.com");
          await expectSettled(() =>
            clay.getByTestId("tile-not-connected").count(),
          ).toBe(1);
          await expectSettled(() => clay.innerText()).toContain("Connect");
          await expectSettled(() => revops.innerText()).toContain("On");
          expect(await fits(page)).toEqual({ sideways: false, inside: true });

          await revops.click();
          await page
            .getByTestId("added-server-audience")
            .waitFor({ timeout: 15_000 });
          await expectSettled(() => page.getByRole("switch").count()).toBe(0);
          await expectSettled(() =>
            page.getByTestId("organization-app-switch").count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 90_000);

      /*
       * Sam's report (Deerfield, on 1.2.9): an app an admin added for everybody was on a member's
       * Your apps only once they connected it. Rootly, from the directory, isn't connected here.
       */
      test(`an app an admin added is on a member's Your apps before they connect it, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, "member", "/connections");
        try {
          // Notion is connected, so it is on Your apps either way: the page has drawn.
          const notion = page.getByTestId("account-composio-notion");
          await notion.waitFor({ timeout: 15_000 });
          await style(page);
          await shoot(page, "member-your-apps", name);
          const rootly = page.getByTestId("account-composio-rootly");
          await expectSettled(() => rootly.count()).toBe(1);
          await expectSettled(() =>
            rootly.getByTestId("tile-not-connected").count(),
          ).toBe(1);
          await expectSettled(() => rootly.innerText()).toContain("Connect");
          await expectSettled(() =>
            notion.getByTestId("tile-not-connected").count(),
          ).toBe(0);

          const desktop = await notion.boundingBox();
          const desktopNext = await rootly.boundingBox();
          if (!desktop || !desktopNext)
            throw new Error("App cards did not render");
          expect(desktopNext.y).toBe(desktop.y);
          expect(desktopNext.x).toBeGreaterThan(desktop.x);

          await page.setViewportSize({ width: 390, height: 844 });
          const narrow = await notion.boundingBox();
          const narrowNext = await rootly.boundingBox();
          if (!narrow || !narrowNext)
            throw new Error("App cards did not render");
          expect(narrowNext.x).toBe(narrow.x);
          expect(narrowNext.y).toBeGreaterThan(narrow.y);
          expect(await fits(page)).toEqual({ sideways: false, inside: true });
        } finally {
          await page.close();
        }
      }, 90_000);

      /*
       * David's decision of 2026-12-09: Add custom MCP asks who the server is for (Just me unless an
       * admin chooses everyone), its page says who it's for and lets the right people change it,
       * which never deletes it, and Delete asks first, saying who loses it. At a desktop window's
       * width and a phone's.
       */
      for (const width of [1440, 390])
        test(`Add custom MCP asks who it's for, and the server's page has who it's for and Delete, at ${width}, in ${engine}, ${theme}`, async () => {
          const at = `${name}-${width}`;
          const page = await open(
            engine,
            theme,
            "admin",
            "/connections/new",
            "locked",
            "&added=address",
            width,
          );
          try {
            const justMe = page.getByRole("radio", { name: /^Just me/ });
            // Unstyled until `style`, a radio has no size of its own to be seen by.
            await justMe.waitFor({ state: "attached", timeout: 15_000 });
            await style(page);
            await shoot(page, "add-custom-mcp", at);
            await expectSettled(() => justMe.getAttribute("aria-checked")).toBe(
              "true",
            );
            await expectSettled(() =>
              page
                .getByRole("radio", { name: /^Everyone in Northwind/ })
                .getAttribute("aria-checked"),
            ).toBe("false");
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);

            // Added just for the admin, as nothing else was chosen, and its page says so.
            await page.getByLabel("Name", { exact: true }).fill("Figma");
            await page
              .getByLabel("Server address", { exact: true })
              .fill("https://mcp.figma.com/mcp");
            await page
              .getByRole("button", {
                name: "Add custom MCP connector",
                exact: true,
              })
              .click();
            const audience = page.getByTestId("added-server-audience");
            await audience.waitFor({ timeout: 15_000 });
            expect(
              await page.evaluate(
                () => (window as unknown as { __bodies: unknown[] }).__bodies,
              ),
            ).toEqual([
              {
                from: "address",
                title: "Figma",
                url: "https://mcp.figma.com/mcp",
                visibility: "private",
              },
            ]);
            await expectSettled(() =>
              audience
                .getByRole("combobox", { name: "Who Figma is for" })
                .innerText(),
            ).toContain("Just me");
            await style(page);
            await shoot(page, "added-server-just-me", at);

            // A server for everyone: making it just yours asks first.
            await page.goto(
              `${ORIGIN}/connections/sample-revops-data?theme=${theme}&role=admin&apps=locked&added=address`,
            );
            const choice = page
              .getByTestId("added-server-audience")
              .getByRole("combobox", { name: "Who Sample RevOps data is for" });
            await choice.waitFor({ timeout: 15_000 });
            await expectSettled(() => choice.innerText()).toContain(
              "Everyone in Northwind",
            );
            await style(page);
            await shoot(page, "server-page-everyone", at);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            await choice.click();
            await page.getByRole("option", { name: "Just me" }).click();
            const asked = page.getByRole("dialog");
            await asked
              .getByRole("heading", {
                name: "Make Sample RevOps data just yours?",
              })
              .waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "just-me-asked", at);
            await asked.getByRole("button", { name: "Cancel" }).click();
            await asked.waitFor({ state: "detached", timeout: 15_000 });

            // Delete asks, and says everyone loses it.
            await page
              .getByTestId("added-server-delete")
              .getByRole("button", { name: "Delete" })
              .click();
            const deleting = page.getByRole("dialog");
            await deleting
              .getByRole("heading", {
                name: "Delete Sample RevOps data for everyone?",
              })
              .waitFor({ timeout: 15_000 });
            await expectSettled(() =>
              deleting.getByTestId("added-server-delete-who").innerText(),
            ).toContain("everyone in Northwind");
            await style(page);
            await shoot(page, "delete-asked", at);
            await deleting.getByRole("button", { name: "Cancel" }).click();
            await deleting.waitFor({ state: "detached", timeout: 15_000 });
            // Nothing was changed or deleted by looking.
            expect(
              (await events(page)).filter(
                (event) =>
                  event.startsWith("DELETE") || event.startsWith("PATCH"),
              ),
            ).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);

      for (const width of [1440, 390])
        test(`a member's Add custom MCP says it's just for them, with no choice, at ${width}, in ${engine}, ${theme}`, async () => {
          const page = await open(
            engine,
            theme,
            "member",
            "/connections/new",
            "open",
            "",
            width,
          );
          try {
            const line = page.getByTestId("add-server-just-you");
            await line.waitFor({ timeout: 15_000 });
            await expectSettled(() => page.getByRole("radio").count()).toBe(0);
            await style(page);
            await shoot(page, "member-add-custom-mcp", `${name}-${width}`);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
          } finally {
            await page.close();
          }
        }, 90_000);

      test(`apps open, a member finds an app nobody added and adds and connects it in one press, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "member",
          "/connections",
          "open",
        );
        try {
          const browse = page.getByTestId("account-browse");
          await browse.waitFor({ timeout: 15_000 });
          await page
            .getByRole("button", { name: "Add connector", exact: true })
            .waitFor({ timeout: 15_000 });
          await expectSettled(() => browse.innerText()).not.toContain("admin");
          await style(page);
          await shoot(page, "member-open-connections", name);
          await search(page, "slack");
          const slack = page.getByTestId("directory-slack");
          await slack.waitFor({ timeout: 15_000 });
          await expectSettled(() => slack.innerText()).toContain("Connect");
          await expectSettled(() => slack.innerText()).not.toContain("Request");
          await style(page);
          await shoot(page, "member-open-search", name);
          expect(await fits(page)).toEqual({ sideways: false, inside: true });
          await slack.getByRole("button", { name: "Connect Slack" }).click();
          await page
            .getByText("Finish signing in to Slack in the tab that opened.")
            .waitFor({ timeout: 15_000 });
          const done = await events(page);
          expect(done.slice(0, 3)).toEqual([
            "tab claimed",
            `POST ${APPS_PATH}`,
            `POST ${myConnectionPath("composio-slack", "connect")}`,
          ]);
          expect(done).not.toContain(`POST ${APP_ACCESS_REQUESTS_PATH}`);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`apps locked down, an app a member asked for names the admins it went to, on its tile and in Browse apps, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "member",
          "/connections",
          "locked",
          "&asked=linear",
        );
        try {
          await page.getByTestId("account-browse").waitFor({ timeout: 15_000 });
          await search(page, "linear");
          const tile = page.getByTestId("directory-linear");
          await tile
            .getByText(SENT_TO, { exact: true })
            .waitFor({ timeout: 15_000 });
          await expectSettled(() => tile.innerText()).toContain("Requested");
          await shoot(page, "member-requested-named", name);
          expect(await fits(page)).toEqual({ sideways: false, inside: true });

          await page.goto(
            `${ORIGIN}/connections/browse/composio?theme=${theme}&role=member&apps=locked&asked=linear`,
          );
          await search(page, "linear");
          const row = page.getByTestId("directory-linear");
          await row
            .getByText(SENT_TO, { exact: true })
            .waitFor({ timeout: 15_000 });
          await expectSettled(() => row.innerText()).toContain("Requested");
          await shoot(page, "member-browse-requested-named", name);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            ),
          ).toBe(false);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`apps open, an app a member asked for alone is offered to connect, not Requested, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          "member",
          "/connections",
          "open",
          "&asked=linear",
        );
        try {
          await page.getByTestId("account-browse").waitFor({ timeout: 15_000 });
          await search(page, "linear");
          const tile = page.getByTestId("directory-linear");
          await tile.waitFor({ timeout: 15_000 });
          await expectSettled(() => tile.innerText()).toContain("Connect");
          await expectSettled(() => tile.innerText()).not.toContain(
            "Requested",
          );

          await page.goto(
            `${ORIGIN}/connections/browse/composio?theme=${theme}&role=member&apps=open&asked=linear`,
          );
          await search(page, "linear");
          await page
            .getByTestId("directory-linear")
            .getByRole("button", { name: "Connect Linear" })
            .waitFor({ timeout: 15_000 });
          await expectSettled(() =>
            page.getByTestId("directory-linear").getByText("Requested").count(),
          ).toBe(0);
          await shoot(page, "member-open-browse-asked", name);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`apps locked down, a member finds an app and asks an admin for it in one press, and gets no switch, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, "member", "/connections");
        try {
          const browse = page.getByTestId("account-browse");
          await browse.waitFor({ timeout: 15_000 });
          await expectSettled(() => browse.innerText()).toContain(
            "Browse connectors",
          );
          await search(page, "linear");
          const linear = page.getByTestId("directory-linear");
          await linear.waitFor({ timeout: 15_000 });
          await expectSettled(() => linear.innerText()).toContain("Request");
          await linear.getByRole("button", { name: "Request Linear" }).click();
          await page
            .getByTestId("directory-linear")
            .getByText("Requested")
            .waitFor({ timeout: 15_000 });
          await style(page);
          await shoot(page, "member-requested", name);
          expect(await events(page)).toEqual([
            `POST ${APP_ACCESS_REQUESTS_PATH}`,
          ]);
          expect(await fits(page)).toEqual({ sideways: false, inside: true });
          // A tile asked for is a plain tile, never a faded, disabled button.
          const faded = await page
            .getByTestId("directory-linear")
            .evaluate((tile) => Number(getComputedStyle(tile).opacity));
          expect(faded).toBe(1);

          await page.goto(
            `${ORIGIN}/connections/composio-rootly?theme=${theme}&role=member&apps=locked`,
          );
          await page.getByText("Your account").waitFor({ timeout: 15_000 });
          await expectSettled(() =>
            page.getByTestId("organization-app-switch").count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});
