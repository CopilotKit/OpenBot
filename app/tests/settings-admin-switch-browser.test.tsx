import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Settings and Admin show a Personal / Admin switch, to an admin, and to nobody else.
 *
 * Reported from OpenBot Desktop (Tyler, #openbot-dogfooding, 2026-12-08): "It's effectively a
 * toggle without the toggle button." Getting between your Settings and Admin worked like a toggle,
 * but nothing at the top of the sidebar showed which of the two you were in.
 *
 * In a real browser, Chromium and WebKit (the engine OpenBot Desktop's Mac window draws with), with
 * Settings' and Admin's real frames and sidebars (settings-admin-switch.fixture.tsx):
 *
 * - An admin sees the switch at the top of both sidebars, with the side they are in chosen. It
 *   crosses to the other side and back, and "Back to app" still goes back to the conversation
 *   Settings was opened from, from either side.
 * - A member, who can't open Admin, sees no switch at all, and no way to Admin: their Settings
 *   sidebar starts with Back to app and General, as it always has.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/settings-admin-switch-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each sidebar, in light and in dark, wide and narrow,
 * as settings-admin-switch-<case>-<scheme>-<width>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

type Role = "admin" | "member";

/** What the server answers the sidebars, for a person with `role` in a company's own OpenBot. */
function answer(path: string, role: Role): unknown {
  switch (path) {
    case `${ORGANIZATION}/people/me`:
      return {
        person: personBody({
          id: "tyler",
          name: "Tyler Reed",
          email: "tyler@example.com",
          role,
        }),
        openbotVersion: "v1.2.14",
      };
    case `${ORGANIZATION}/deployment`:
      return {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
        hostedSignIn: false,
      };
    case "/api/v2/people/me/organizations":
      return {
        organizations: [
          {
            id: "default",
            slug: "default",
            name: "Acme Freight",
            role,
            personal: false,
            active: true,
          },
        ],
        canCreate: true,
        nextCursor: null,
      };
    default:
      return undefined;
  }
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "settings-admin-switch.fixture.tsx")],
    target: "browser",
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

let script: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
});

type Window = {
  role: Role;
  scheme?: "light" | "dark";
  width?: number;
};

/** A new window, its own history and session storage, opening `path` as a person with `role`. */
async function open(
  browser: Browser,
  path: string,
  { role, scheme = "light", width = 1000 }: Window,
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height: 640 },
    colorScheme: scheme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/")) {
      const json = answer(url.pathname, role);
      return json === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json });
    }
    // Every other address is the app's page, as the app's server answers a route it draws.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${scheme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Waits for the page that says `title`, and answers where the window is. */
async function on(page: Page, title: string): Promise<string> {
  await page.locator(`[data-page="${title}"]`).waitFor();
  return new URL(page.url()).pathname;
}

const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]').first();
const tab = (page: Page, name: "Personal" | "Admin") =>
  page.getByRole("tab", { name, exact: true });

/** Which side the switch says the person is in. */
async function chosen(page: Page): Promise<string | null> {
  const selected = page.locator('[role="tab"][aria-selected="true"]');
  await selected.waitFor();
  return selected.textContent();
}

const backToApp = (page: Page) =>
  page.getByRole("link", { name: "Back to app" }).click();

describe.skipIf(!asked)("Settings and Admin show which one you're in", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`an admin switches from Settings to Admin and back, and Back to app still goes back, in ${name}`, async () => {
      const page = await open(browser(), "/", { role: "admin" });
      try {
        await on(page, "Conversations");
        await page.getByRole("link", { name: "Research", exact: true }).click();
        await on(page, "Research");
        await page.getByRole("link", { name: "Settings" }).click();
        await on(page, "General");

        // The switch is the first thing under Back to app, with Personal chosen.
        await tab(page, "Personal").waitFor();
        await tab(page, "Admin").waitFor();
        expect(await chosen(page)).toBe("Personal");
        const order = await sidebar(page)
          .locator('a[href], [role="tab"]')
          .allTextContents();
        expect(order.slice(0, 4).map((text) => text.trim())).toEqual([
          "Back to app",
          "Personal",
          "Admin",
          "General",
        ]);
        /*
         * The menu's title and the switch share a row: "Settings" at its left, the switch at its
         * right (the designer, 2026-12-10). A title over the switch pushed it down a row.
         */
        const titleRow = sidebar(page).locator(
          '[data-slot="menu-sidebar-header"]',
        );
        expect({
          title: await titleRow.getByRole("heading").allTextContents(),
          tabs: await titleRow.getByRole("tab").allTextContents(),
        }).toEqual({ title: ["Settings"], tabs: ["Personal", "Admin"] });

        await tab(page, "Admin").click();
        expect(await on(page, "Admin overview")).toBe("/admin");
        expect(await chosen(page)).toBe("Admin");

        // Admin stays chosen on Admin's other pages.
        await sidebar(page).getByRole("link", { name: "People" }).click();
        expect(await on(page, "People")).toBe("/admin/people");
        expect(await chosen(page)).toBe("Admin");

        await tab(page, "Personal").click();
        expect(await on(page, "General")).toBe("/settings");
        expect(await chosen(page)).toBe("Personal");

        // Back to app, past every Settings and Admin page between: the conversation.
        await backToApp(page);
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`an admin's Back to app from Admin goes back to the conversation Settings was opened from, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1", { role: "admin" });
      try {
        await on(page, "Research");
        await page.getByRole("link", { name: "Settings" }).click();
        await on(page, "General");
        await tab(page, "Admin").click();
        await on(page, "Admin overview");
        expect(await chosen(page)).toBe("Admin");
        await backToApp(page);
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a member sees no switch and no way to Admin, and Back to app still goes back, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1", { role: "member" });
      try {
        await on(page, "Research");
        await page.getByRole("link", { name: "Settings" }).click();
        await on(page, "General");
        // Wait for the person's role to land: the sidebar's Teams entry shows once it has.
        await sidebar(page).getByRole("link", { name: "Teams" }).waitFor();

        expect(await page.getByRole("tablist").count()).toBe(0);
        expect(await page.getByRole("tab").count()).toBe(0);
        expect(await sidebar(page).locator('a[href="/admin"]').count()).toBe(0);
        expect(await page.getByText("Admin", { exact: true }).count()).toBe(0);
        const order = await sidebar(page).locator("a[href]").allTextContents();
        expect(order.slice(0, 2).map((text) => text.trim())).toEqual([
          "Back to app",
          "General",
        ]);

        await backToApp(page);
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    if (shots)
      for (const scheme of ["light", "dark"] as const)
        for (const width of [1000, 420])
          test(`shots: Settings and Admin sidebars, ${scheme}, ${width}px, in ${name}`, async () => {
            for (const [role, path, title, label] of [
              ["admin", "/settings", "General", "settings-admin"],
              ["admin", "/admin", "Admin overview", "admin"],
              ["member", "/settings", "General", "settings-member"],
            ] as const) {
              const page = await open(browser(), path, {
                role,
                scheme,
                width,
              });
              try {
                await on(page, title);
                const style = async () => {
                  const classes = await page.evaluate(() =>
                    [...document.querySelectorAll("[class]")].flatMap(
                      (element) => [...element.classList],
                    ),
                  );
                  await page.addStyleTag({
                    content: await stylesheet([...new Set(classes)]),
                  });
                };
                // In a narrow window the sidebar is a sheet over the page, closed: open it.
                if (width < 768) {
                  await style();
                  await page
                    .getByRole("button", { name: "Show sidebar" })
                    .click();
                }
                await sidebar(page)
                  .getByRole("link", {
                    name: path === "/admin" ? "People" : "Teams",
                  })
                  .waitFor();
                await style();
                await still(page);
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `settings-admin-switch-${label}-${scheme}-${width}-${name}.png`,
                  ),
                });
              } finally {
                await page.context().close();
              }
            }
          }, 60_000);
  }
});
