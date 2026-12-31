import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { personBody } from "./accounts-api";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/** Exercise the settings rail with the actual Settings and Admin frames in both browser engines. */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

type Role = "admin" | "member";

/** What the server answers the sidebars, for a person with `role` in a company's own OpenBot. */
function answer(path: string, role: Role, botAdmin: boolean): unknown {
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
        botAdmin,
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
  const built = await browserBuild({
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
}, BROWSER_TEARDOWN_MS);

type Window = {
  role: Role;
  botAdmin?: boolean;
  scheme?: "light" | "dark";
  width?: number;
};

/** A new window, its own history and session storage, opening `path` as a person with `role`. */
async function open(
  browser: Browser,
  path: string,
  { role, botAdmin = false, scheme = "light", width = 1000 }: Window,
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
      const json = answer(url.pathname, role, botAdmin);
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
const settings = (page: Page) =>
  page.getByRole("link", { name: "Settings", exact: true });
const admin = (page: Page) =>
  page.getByRole("link", { name: "Admin settings" });
const chats = (page: Page) => page.getByRole("link", { name: "Chats" });

async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((el) => [
      ...el.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

async function left(page: Page, slot: "strip" | "sidebar-inset") {
  const box = await steadyBox(page.locator(`[data-slot="${slot}"]`));
  if (!box) throw new Error(`Missing ${slot}`);
  return box.x;
}

describe.skipIf(!asked)("Settings and Admin share the rail", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`the rail and content stay aligned across Settings and Admin, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1", { role: "admin" });
      try {
        await on(page, "Research");
        await settings(page).click();
        expect(await on(page, "General")).toBe("/settings");
        await expectSettled(() =>
          settings(page).getAttribute("aria-current"),
        ).toBe("page");
        await expectSettled(async () =>
          (await settings(page).textContent())?.trim(),
        ).toBe("");
        await style(page);
        const pluginsLabel = page
          .getByRole("link", { name: "Plugins" })
          .locator('[data-slot="strip-label"]');
        expect(
          await pluginsLabel.evaluate((label) => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return range.getClientRects().length;
          }),
        ).toBe(1);
        const account = page.getByRole("button", { name: /Tyler Reed/ });
        const [shield, gear, avatar] = await Promise.all([
          steadyBox(admin(page)),
          steadyBox(settings(page)),
          steadyBox(account),
        ]);
        if (!shield || !gear || !avatar)
          throw new Error("Missing rail controls");
        expect(Math.round(gear.y - shield.y - shield.height)).toBe(8);
        expect(Math.round(avatar.y - gear.y - gear.height)).toBe(8);

        const railX = await left(page, "strip");
        const insetX = await left(page, "sidebar-inset");

        await admin(page).click();
        expect(await on(page, "Admin overview")).toBe("/admin");
        await expectSettled(() =>
          admin(page).getAttribute("aria-current"),
        ).toBe("page");
        await style(page);
        expect(await left(page, "strip")).toBe(railX);
        expect(await left(page, "sidebar-inset")).toBe(insetX);

        const handle = await steadyBox(
          page.locator('[data-slot="sidebar-rail"]'),
        );
        if (!handle) throw new Error("Missing resize handle");
        const x = handle.x + handle.width / 4;
        const y = handle.y + handle.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 32, y, { steps: 4 });
        await page.mouse.up();
        const resizedX = await left(page, "sidebar-inset");
        expect(resizedX).toBeLessThan(insetX);
        await settings(page).click();
        await on(page, "General");
        expect(await left(page, "sidebar-inset")).toBe(resizedX);
        await admin(page).click();
        await on(page, "Admin overview");
        expect(await left(page, "sidebar-inset")).toBe(resizedX);

        await sidebar(page).getByRole("link", { name: "People" }).click();
        expect(await on(page, "People")).toBe("/admin/people");
        await expectSettled(() =>
          admin(page).getAttribute("aria-current"),
        ).toBe("page");

        await page.keyboard.press("Control+b");
        await sidebar(page).getByRole("link", { name: "People" }).waitFor({
          state: "hidden",
        });
        const collapsedX = await left(page, "sidebar-inset");
        await settings(page).click();
        await on(page, "General");
        expect(await left(page, "sidebar-inset")).toBe(collapsedX);
        await page.goBack();
        await on(page, "People");
        await admin(page).focus();
        await page.keyboard.press("Enter");
        await sidebar(page).getByRole("link", { name: "People" }).waitFor();
        expect(await on(page, "People")).toBe("/admin/people");

        await page.goBack();
        expect(await on(page, "Admin overview")).toBe("/admin");
        await page.goForward();
        expect(await on(page, "People")).toBe("/admin/people");
        await chats(page).click();
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a member can return to Chats from Settings and has no shield, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1", { role: "member" });
      try {
        await on(page, "Research");
        await settings(page).click();
        await on(page, "General");
        await sidebar(page).getByRole("link", { name: "Teams" }).waitFor();
        await expectSettled(() => admin(page).count()).toBe(0);
        await chats(page).click();
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`Bot admin opens from the top of Admin settings within the Admin frame, in ${name}`, async () => {
      const page = await open(browser(), "/admin", {
        role: "admin",
        botAdmin: true,
      });
      try {
        await on(page, "Admin overview");
        const panel = page.locator('[data-slot="section-panel"]');
        const bots = panel.getByRole("link", { name: "Bots", exact: true });
        await style(page);
        await bots.click();
        expect(await on(page, "Bot administration")).toBe("/bot-admin");
        await expectSettled(() =>
          panel.getByRole("heading", { name: "Admin settings" }).count(),
        ).toBe(1);
        await expectSettled(() => bots.getAttribute("aria-current")).toBe(
          "page",
        );
        await expectSettled(() =>
          panel.getByRole("link", { name: "People", exact: true }).count(),
        ).toBe(1);
        await expectSettled(() =>
          admin(page).getAttribute("aria-current"),
        ).toBe("page");
        await expectSettled(() =>
          page.locator('[data-slot="strip"]').count(),
        ).toBe(1);
        await panel
          .getByRole("link", { name: "Overview", exact: true })
          .click();
        expect(await on(page, "Admin overview")).toBe("/admin");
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
                // In a narrow window the sidebar is a sheet over the page, closed: open it.
                if (width < 768) {
                  await style(page);
                  await page
                    .getByRole("button", { name: "Show sidebar" })
                    .click();
                }
                await sidebar(page)
                  .getByRole("link", {
                    name: path === "/admin" ? "People" : "Teams",
                  })
                  .waitFor();
                await style(page);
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
