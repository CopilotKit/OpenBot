import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A self-hosted OpenBot tells its admins when a newer release is out (Atai, #openbot-dogfooding;
 * "only for admins", David). The server looks and answers `getOpenBotUpdate`; the app asks only
 * where the deployment says it looks (`openbotUpdates`), only as an admin, and draws:
 *
 * - at the top of Admin's overview and of Managed updates, a notice naming the release this OpenBot
 *   runs and the newest one, with the release notes and the update steps for Helm and Docker
 *   Compose; in the warning tone when CopilotKit has said this release has a security problem;
 *   leading to Managed updates instead where managed upgrades install it;
 * - a small mark on the Admin entry of Settings' Personal / Admin switch.
 *
 * Nothing, and no request, for a member; nothing and no request where the deployment doesn't look
 * (OpenBot Cloud, OpenBot Desktop, the check turned off, a server older than the field). Nothing
 * where this OpenBot is current, or the server answers 404 UPDATE_CHECK_UNAVAILABLE.
 *
 * In a real browser, Chromium and WebKit, with Admin's and Settings' real frames and pages
 * (openbot-update-notice.fixture.tsx). The server is answered as api/openapi.yaml says it answers.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/openbot-update-notice-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves Admin's overview, Managed updates and Settings'
 * sidebar for each case, light and dark, wide and narrow.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const UPDATE_PATH = `${ORGANIZATION}/openbot-update`;
const RELEASE_NOTES = "https://open.bot/changelog";
/** The update steps for Helm and Docker Compose: docs/deployment.md's "Updating OpenBot". */
const UPDATE_STEPS_URL =
  "https://github.com/CopilotKit/OpenBot/blob/main/docs/deployment.md#updating-openbot";

type Role = "admin" | "member";

/** What the server answers `getOpenBotUpdate`, per api/openapi/admin-settings.yaml's examples. */
const BEHIND = {
  current: "1.2.10",
  latest: "1.2.18",
  updateAvailable: true,
  security: false,
  releaseNotesUrl: RELEASE_NOTES,
  checkedAt: "2026-12-11T09:00:00Z",
};
const SECURITY = { ...BEHIND, security: true };
const CURRENT = {
  ...BEHIND,
  current: "1.2.18",
  updateAvailable: false,
};
/** The server where it doesn't look after all: `OpenBotUpdateUnavailable`. */
const UNAVAILABLE = {
  type: "https://open.bot/errors/update-check-unavailable",
  title: "Update checks aren't available here.",
  status: 404,
  detail: "This OpenBot doesn't check for newer releases.",
  code: "UPDATE_CHECK_UNAVAILABLE",
  category: "not_found",
  retryable: false,
  requestId: "req_example",
};

type Case = {
  role: Role;
  /** The deployment's `openbotUpdates`; undefined is a server older than the field. */
  looks: boolean | undefined;
  update: typeof BEHIND | "unavailable";
  /** Managed updates connected with upgrades on. */
  managed?: boolean;
};

type Answer = { status: number; json: unknown; type?: string };

function answer(path: string, c: Case): Answer | undefined {
  switch (path) {
    case `${ORGANIZATION}/people/me`:
      return {
        status: 200,
        json: {
          person: personBody({
            id: "atai",
            name: "Atai Barkai",
            email: "atai@example.com",
            role: c.role,
          }),
          openbotVersion: "v1.2.10",
        },
      };
    case `${ORGANIZATION}/deployment`:
      return {
        status: 200,
        json: {
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          edition: "team",
          authProviders: [],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
          ...(c.looks === undefined ? {} : { openbotUpdates: c.looks }),
        },
      };
    case "/api/v2/people/me/organizations":
      return {
        status: 200,
        json: {
          organizations: [
            {
              id: "default",
              slug: "default",
              name: "Acme Freight",
              role: c.role,
              personal: false,
              active: true,
            },
          ],
          canCreate: true,
          nextCursor: null,
        },
      };
    case UPDATE_PATH:
      // The server refuses a member with 403 AdminOnly, but a member never asks.
      if (c.role !== "admin")
        return {
          status: 403,
          type: "application/problem+json",
          json: {
            type: "https://open.bot/errors/admin-only",
            title: "Only an admin can do this.",
            status: 403,
            code: "ADMIN_ONLY",
          },
        };
      if (c.update === "unavailable")
        return {
          status: 404,
          type: "application/problem+json",
          json: UNAVAILABLE,
        };
      return { status: 200, json: c.update };
    case `${ORGANIZATION}/management`:
      return {
        status: 200,
        json: c.managed
          ? {
              state: "connected",
              upgrades: "on",
              agentInstalledByChart: true,
              installId: "inst_7f3a",
              lastHeartbeatAt: "2026-12-11T09:00:00Z",
              agentVersion: "1.2.10",
              window: { weekday: 2, startUtc: "14:00", hours: 4 },
            }
          : { state: "not-connected" },
      };
    default:
      return undefined;
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "openbot-update-notice.fixture.tsx")],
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

type Opened = { page: Page; asks: () => number };

/** A new window opening `path` against a server that answers `c`, counting each ask for an update. */
async function open(
  browser: Browser,
  path: string,
  c: Case,
  {
    scheme = "light",
    width = 1000,
  }: { scheme?: "light" | "dark"; width?: number } = {},
): Promise<Opened> {
  const context = await browser.newContext({
    viewport: { width, height: 760 },
    colorScheme: scheme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  let asks = 0;
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === UPDATE_PATH) asks += 1;
      const found = answer(url.pathname, c);
      return found === undefined
        ? route.fulfill({
            status: 404,
            contentType: "application/problem+json",
            body: JSON.stringify({ status: 404, detail: "Not found." }),
          })
        : route.fulfill({
            status: found.status,
            contentType: found.type ?? "application/json",
            body: JSON.stringify(found.json),
          });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${scheme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return { page, asks: () => asks };
}

const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]').first();
const notice = (page: Page) => page.locator("[data-openbot-update]");
const link = (page: Page, which: string) =>
  page.locator(`[data-openbot-update-link="${which}"]`);
const adminTab = (page: Page) =>
  page.locator('[role="tab"]').filter({ hasText: "Admin" });

/** Admin's overview, drawn: its sections are listed in the rail and the page. */
async function onOverview(page: Page): Promise<void> {
  await sidebar(page).getByRole("link", { name: "People" }).waitFor();
  await page.locator("main, [data-slot='sidebar-inset']").first().waitFor();
}

/** Settings, drawn, with the person's role in: an admin's switch, or a member's Teams entry. */
async function onSettings(page: Page, role: Role): Promise<void> {
  await page.locator('[data-page="General"]').waitFor();
  if (role === "admin") await adminTab(page).waitFor();
  else await sidebar(page).getByRole("link", { name: "Teams" }).waitFor();
}

/** Until the page has asked for an update at least once: it may have asked before the page drew. */
async function answered(asks: () => number): Promise<void> {
  await waitUntil(() => asks() > 0, "the page to ask for an update");
}

/** The notice's links, as a person opening them reaches them: anchors with these addresses. */
async function href(page: Page, which: string): Promise<string | null> {
  const found = link(page, which);
  expect(await found.evaluate((element) => element.tagName)).toBe("A");
  return found.getAttribute("href");
}

describe.skipIf(!asked)(
  "A self-hosted OpenBot tells its admins a newer release is out",
  () => {
    for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
      const browser = () => {
        const found = engines.find(([engine]) => engine === name)?.[1];
        if (!found) throw new Error(`no ${name}`);
        return found;
      };

      test(`an admin of an OpenBot that is behind sees the release, the notes and the update steps, in ${name}`, async () => {
        const c: Case = { role: "admin", looks: true, update: BEHIND };
        const { page, asks } = await open(browser(), "/admin", c);
        try {
          await notice(page).waitFor();
          await expectSettled(() => notice(page).getAttribute("role")).toBe(
            "status",
          );
          await expectSettled(() =>
            notice(page).getAttribute("data-variant"),
          ).toBe("default");
          await expectSettled(() =>
            notice(page).getAttribute("data-openbot-update"),
          ).toBe("newer");
          const said = (await notice(page).textContent()) ?? "";
          expect(said).toContain("1.2.10");
          expect(said).toContain("1.2.18");
          expect(await href(page, "release-notes")).toBe(RELEASE_NOTES);
          expect(await href(page, "update-steps")).toBe(UPDATE_STEPS_URL);
          await expectSettled(() => link(page, "managed-updates").count()).toBe(
            0,
          );
          expect(asks()).toBeGreaterThan(0);

          // Managed updates says it too.
          await page.goto(`${ORIGIN}/admin/management`);
          await notice(page).waitFor();
          expect(await href(page, "update-steps")).toBe(UPDATE_STEPS_URL);

          // And the Admin entry carries the mark.
          await page.goto(`${ORIGIN}/settings`);
          await onSettings(page, "admin");
          // Attached, not visible: the bundle carries no stylesheet, so the mark has no size here.
          await adminTab(page)
            .locator("[data-openbot-update-dot]")
            .waitFor({ state: "attached" });
          await expectSettled(() =>
            adminTab(page)
              .locator("[data-openbot-update-dot]")
              .getAttribute("data-openbot-update-dot"),
          ).toBe("newer");
        } finally {
          await page.context().close();
        }
      }, 60_000);

      test(`a security problem is the warning notice and a warning mark, in ${name}`, async () => {
        const c: Case = { role: "admin", looks: true, update: SECURITY };
        const { page } = await open(browser(), "/admin", c);
        try {
          await notice(page).waitFor();
          await expectSettled(() => notice(page).getAttribute("role")).toBe(
            "alert",
          );
          await expectSettled(() =>
            notice(page).getAttribute("data-variant"),
          ).toBe("warning");
          await expectSettled(() =>
            notice(page).getAttribute("data-openbot-update"),
          ).toBe("security");
          expect(await href(page, "update-steps")).toBe(UPDATE_STEPS_URL);
          expect(await href(page, "release-notes")).toBe(RELEASE_NOTES);

          await page.goto(`${ORIGIN}/settings`);
          await onSettings(page, "admin");
          const dot = adminTab(page).locator("[data-openbot-update-dot]");
          await dot.waitFor({ state: "attached" });
          await expectSettled(() =>
            dot.getAttribute("data-openbot-update-dot"),
          ).toBe("security");
        } finally {
          await page.context().close();
        }
      }, 60_000);

      test(`where managed upgrades install it, the notice leads to Managed updates, in ${name}`, async () => {
        const c: Case = {
          role: "admin",
          looks: true,
          update: BEHIND,
          managed: true,
        };
        const { page } = await open(browser(), "/admin", c);
        try {
          await notice(page).waitFor();
          await link(page, "managed-updates").waitFor();
          expect(await href(page, "managed-updates")).toBe("/admin/management");
          await expectSettled(() => link(page, "update-steps").count()).toBe(0);
          await link(page, "managed-updates").click();
          await page.waitForURL(`${ORIGIN}/admin/management`);
          // On Managed updates itself, no link back to itself.
          await notice(page).waitFor();
          await expectSettled(() => link(page, "managed-updates").count()).toBe(
            0,
          );
        } finally {
          await page.context().close();
        }
      }, 60_000);

      test(`an admin of an OpenBot that is current sees nothing, in ${name}`, async () => {
        for (const update of [CURRENT, "unavailable"] as const) {
          const c: Case = { role: "admin", looks: true, update };
          const { page, asks } = await open(browser(), "/admin", c);
          try {
            await onOverview(page);
            await answered(asks);
            await still(page);
            expect(asks()).toBeGreaterThan(0);
            await expectSettled(() => notice(page).count()).toBe(0);
            await page.goto(`${ORIGIN}/settings`);
            await onSettings(page, "admin");
            await still(page);
            await expectSettled(() =>
              page.locator("[data-openbot-update-dot]").count(),
            ).toBe(0);
          } finally {
            await page.context().close();
          }
        }
      }, 60_000);

      test(`a member sees nothing and asks nothing, in ${name}`, async () => {
        const c: Case = { role: "member", looks: true, update: SECURITY };
        const { page, asks } = await open(browser(), "/settings", c);
        try {
          await onSettings(page, "member");
          await still(page);
          await page.goto(`${ORIGIN}/admin`);
          await onOverview(page);
          await still(page);
          await page.goto(`${ORIGIN}/admin/management`);
          await sidebar(page).getByRole("link", { name: "People" }).waitFor();
          await still(page);
          await expectSettled(() => notice(page).count()).toBe(0);
          await expectSettled(() =>
            page.locator("[data-openbot-update-dot]").count(),
          ).toBe(0);
          expect(asks()).toBe(0);
        } finally {
          await page.context().close();
        }
      }, 60_000);

      test(`where OpenBot doesn't look (Cloud, Desktop, turned off, an older server) an admin sees nothing and nothing is asked, in ${name}`, async () => {
        for (const looks of [false, undefined]) {
          const c: Case = { role: "admin", looks, update: SECURITY };
          const { page, asks } = await open(browser(), "/admin", c);
          try {
            await onOverview(page);
            await still(page);
            await page.goto(`${ORIGIN}/settings`);
            await onSettings(page, "admin");
            await still(page);
            await expectSettled(() => notice(page).count()).toBe(0);
            await expectSettled(() =>
              page.locator("[data-openbot-update-dot]").count(),
            ).toBe(0);
            expect(asks()).toBe(0);
          } finally {
            await page.context().close();
          }
        }
      }, 60_000);

      if (shots)
        for (const scheme of ["light", "dark"] as const)
          for (const width of [1000, 420])
            test(`shots: ${scheme}, ${width}px, in ${name}`, async () => {
              const cases: [string, Case][] = [
                ["newer", { role: "admin", looks: true, update: BEHIND }],
                ["security", { role: "admin", looks: true, update: SECURITY }],
                [
                  "managed",
                  {
                    role: "admin",
                    looks: true,
                    update: BEHIND,
                    managed: true,
                  },
                ],
                ["member", { role: "member", looks: true, update: SECURITY }],
                ["off", { role: "admin", looks: false, update: SECURITY }],
              ];
              for (const [label, c] of cases)
                for (const [screen, path] of [
                  ["overview", "/admin"],
                  ["management", "/admin/management"],
                  ["settings", "/settings"],
                ] as const) {
                  const { page } = await open(browser(), path, c, {
                    scheme,
                    width,
                  });
                  try {
                    if (screen === "settings")
                      await page.locator('[data-page="General"]').waitFor();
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
                    // Narrow, the sidebar is a sheet: open it for the Settings switch only.
                    if (width < 768 && screen === "settings") {
                      await style();
                      await page
                        .getByRole("button", { name: "Show sidebar" })
                        .click();
                    }
                    // Shots are also taken of the screens before this change, which draw neither.
                    const drawn = {
                      timeout: 5_000,
                      state: "attached",
                    } as const;
                    if (c.role === "admin" && c.looks && screen !== "settings")
                      await notice(page)
                        .waitFor(drawn)
                        .catch(() => undefined);
                    if (c.role === "admin" && c.looks && screen === "settings")
                      await page
                        .locator("[data-openbot-update-dot]")
                        .waitFor(drawn)
                        .catch(() => undefined);
                    if (screen !== "settings")
                      await page
                        .getByRole("heading", {
                          name:
                            screen === "overview" ? "Admin" : "Managed updates",
                          exact: true,
                        })
                        .waitFor();
                    await style();
                    await still(page);
                    mkdirSync(shots, { recursive: true });
                    await page.screenshot({
                      path: join(
                        shots,
                        `openbot-update-${label}-${screen}-${scheme}-${width}-${name}.png`,
                      ),
                    });
                  } finally {
                    await page.context().close();
                  }
                }
            }, 180_000);
    }
  },
);
