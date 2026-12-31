import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Request } from "playwright-core";
import { compile } from "tailwindcss";
import type {
  ArtifactPolicy,
  ArtifactSharing,
} from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { answerAccountMenu, personBody } from "./accounts-api";
import {
  CAPABILITIES_PATH,
  deploymentBody,
  NETWORK_POLICIES_PATH,
  SETTINGS_PATH,
  settingsBody,
} from "./admin-settings-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Admin, Artifacts and an artifact's Share dialog, in a real browser.
 *
 * An admin reads the policy, turns public links off through its confirmation, and opens the
 * version-history dialog; Admin, Permissions is drawn in the same frame to compare against. An
 * owner opens the Share dialog for an artifact shared with a person and a team, with an outside
 * invitation and a request for access, and long names. Every step in light and dark, in a wide
 * window and at a phone's width: the page never scrolls sideways, every control is whole inside the
 * window, a row's words are never under its actions, and a dialog fits the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-sharing-screens-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as <step>-<engine>-<theme>-<width>.png.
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
const ARTIFACT = "6Qm2vX9kLp4Rt8Wz1Nc7Hb";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana@northwind.example",
  image: null,
};

class World {
  /**
   * OpenBot Desktop: the personal edition, with no public address, so the server says public links
   * and outside invitations are unavailable, and the link is the app's own.
   */
  constructor(readonly desktop = false) {}

  policy: ArtifactPolicy = {
    publicLinks: true,
    outsideInvites: true,
    connectedApps: true,
    retentionDays: null,
    publicLinksAvailable: true,
  };
  collaboration = { presence: true, appsInPages: true };
  writes: { method: string; path: string; body: unknown }[] = [];
  /** Every API path the page asked, in order. */
  asked: string[] = [];
  /**
   * Every request the page made that this server has no answer for, as `METHOD /path`. Each test
   * expects none. A read left unanswered fails late, after its retry about a second on, and what it
   * draws then moves the screen: Working together's "Couldn't load" pushed Version history down
   * under a press on Earlier versions, which never opened (WebKit on CI).
   */
  unanswered: string[] = [];

  sharing(): ArtifactSharing {
    const shared = this.everywhere();
    return this.desktop
      ? {
          ...shared,
          url: `http://127.0.0.1:3000/artifacts/${ARTIFACT}`,
          visibility: "private",
          effectiveVisibility: "private",
          // Nobody else on one person's computer to have shared it with or asked for it.
          people: [],
          teams: [],
          invites: [],
          accessRequests: [],
          policy: { publicLinks: "unavailable", outsideInvites: "unavailable" },
        }
      : shared;
  }

  private everywhere(): ArtifactSharing {
    return {
      artifactId: ARTIFACT,
      organizationId: "default",
      url: `https://artifacts.open.bot/${ARTIFACT}`,
      visibility: "organization",
      effectiveVisibility: "organization",
      owner: DANA,
      access: {
        role: "owner",
        source: "owner",
        canEdit: true,
        canShare: true,
        canChangeVisibility: true,
        canDelete: true,
      },
      people: [
        {
          person: {
            id: "alex",
            name: "Alexandra Konstantinopoulou-Whitfield",
            email: "alexandra.konstantinopoulou-whitfield@northwind.example",
            image: null,
          },
          role: "editor",
          grantedBy: DANA.id,
          grantedAt: "2026-11-30T10:00:00Z",
        },
        {
          person: {
            id: "sam",
            name: "Sam Ortiz",
            email: "sam@northwind.example",
            image: null,
          },
          role: "viewer",
          grantedBy: DANA.id,
          grantedAt: "2026-11-30T10:01:00Z",
        },
      ],
      teams: [
        {
          team: {
            id: "team_success",
            name: "Customer Success and Renewals, North America",
            memberCount: 12,
          },
          role: "viewer",
          grantedBy: DANA.id,
          grantedAt: "2026-11-30T10:05:00Z",
        },
      ],
      invites: [
        {
          id: "inv_1",
          email: "priya@harbor-legal.example",
          role: "viewer",
          status: "pending",
          invitedBy: DANA.id,
          createdAt: "2026-11-30T10:10:00Z",
          expiresAt: "2026-12-07T10:10:00Z",
          acceptedAt: null,
        },
      ],
      accessRequests: [
        {
          id: "req_1",
          person: {
            id: "tom",
            name: "Tom Becker",
            email: "tom@northwind.example",
            image: null,
          },
          role: "editor",
          message: "I'm preparing the board update and need the numbers.",
          createdAt: "2026-11-30T11:00:00Z",
        },
      ],
      policy: {
        publicLinks: this.policy.publicLinks ? "allowed" : "off",
        outsideInvites: "allowed",
      },
    };
  }

  async answer(request: Request): Promise<{ status: number; json?: unknown }> {
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    this.asked.push(path);
    if (path === `${ORGANIZATION}/settings/artifacts`) {
      if (method === "PATCH") {
        const body = request.postDataJSON() as Partial<ArtifactPolicy>;
        this.writes.push({ method, path, body });
        this.policy = { ...this.policy, ...body };
      }
      return { status: 200, json: this.policy };
    }
    if (path === `${ORGANIZATION}/artifacts/${ARTIFACT}/sharing`)
      return { status: 200, json: this.sharing() };
    if (path === `${ORGANIZATION}/deployment`)
      return {
        status: 200,
        // OpenBot Desktop is single-user mode, which the deployment says as `localEvaluation`.
        json: deploymentBody({
          edition: this.desktop ? "personal" : "team",
          localEvaluation: this.desktop,
        }),
      };
    // One person and no teams: the real server mounts no teams there, so the address is not found.
    if (this.desktop && path === `${ORGANIZATION}/teams`)
      return { status: 404, json: { detail: "Not found." } };
    if (path === `${ORGANIZATION}/people/me`)
      return {
        status: 200,
        json: {
          person: personBody({ ...DANA, role: "admin" }),
          openbotVersion: "v1.2.0",
        },
      };
    if (path === `${ORGANIZATION}/teams`)
      return {
        status: 200,
        json: {
          teams: [
            {
              id: "team_sales",
              name: "Sales",
              description: null,
              parentTeamId: null,
              source: "openbot",
              memberCount: 4,
              role: null,
              canManage: true,
              canMove: true,
              canDelete: true,
              createdAt: "2026-11-15T09:12:40.000Z",
            },
          ],
          canCreate: true,
          nextCursor: null,
        },
      };
    if (path === SETTINGS_PATH)
      return { status: 200, json: settingsBody({ settings: {} }) };
    if (path === CAPABILITIES_PATH)
      return { status: 200, json: { capabilities: [], nextCursor: null } };
    if (path === NETWORK_POLICIES_PATH)
      return { status: 200, json: { networkPolicies: [], nextCursor: null } };
    // Working together, the section of Admin, Artifacts between Sharing and Version history.
    if (path === `${ORGANIZATION}/settings/artifact-collaboration`) {
      if (method === "PATCH")
        this.collaboration = {
          ...this.collaboration,
          ...(request.postDataJSON() as object),
        };
      return { status: 200, json: this.collaboration };
    }
    // Admin's rail: no request waiting, and no managed updates, in the server's own words.
    if (path === `${ORGANIZATION}/app-access-requests`)
      return {
        status: 200,
        json: { appAccessRequests: [], nextCursor: null },
      };
    if (path === `${ORGANIZATION}/management`)
      return {
        status: 404,
        json: {
          type: "https://open.bot/errors/management-unavailable",
          title: "Managed updates aren't available here.",
          status: 404,
          detail: "Managed updates aren't available for this OpenBot.",
          code: "MANAGEMENT_UNAVAILABLE",
          category: "not_found",
          retryable: false,
          requestId: "req_test",
          traceId: "trace_test",
        },
      };
    const accountMenu = answerAccountMenu(method, path);
    if (accountMenu)
      return { status: accountMenu.status, json: await accountMenu.json() };
    this.unanswered.push(`${method} ${path}`);
    return { status: 404, json: { detail: "Not found." } };
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "artifact-sharing-screens.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  world: World,
  path: string,
  engine: string,
  theme: Theme,
  window: Window,
  ready: (page: Page) => Promise<unknown>,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, pathname.split("/").pop() ?? "");
    if (pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (pathname.startsWith("/api/")) {
      const { status, json } = await world.answer(route.request());
      return json === undefined
        ? route.fulfill({ status })
        : route.fulfill({ status, json });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await ready(page);
  await restyle(page);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(element).visibility !== "hidden" &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const dialog = document.querySelector("[data-slot=dialog-content]");
    const scope: Element = dialog ?? document.body;
    const cut = [
      ...scope.querySelectorAll(
        "button, a, input, [role=checkbox], [role=switch]",
      ),
    ]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    const overlapping: string[] = [];
    for (const row of scope.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
      const card = row.getBoundingClientRect();
      if (buttons.right > card.right + 0.5 || buttons.left < card.left - 0.5)
        overlapping.push(`${title.textContent?.trim()} (outside its row)`);
    }
    const box = dialog?.getBoundingClientRect();
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      dialogInside: box
        ? inside(box) && box.top >= 0 && box.bottom <= innerHeight + 0.5
        : true,
    };
  });
}

const FINE = { sideways: false, cut: [], overlapping: [], dialogInside: true };

/**
 * What sits behind an open dialog and how its title reads: the backdrop is drawn, covers the whole
 * window and is what a point beside the dialog lands on (so it is above the panel the dialog opened
 * from, dimming it), and the title is whole, wrapped rather than cut short with an ellipsis.
 */
async function behindTheDialog(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector("[data-slot=dialog-content]");
    const title = dialog?.querySelector("[data-slot=dialog-title]");
    if (!dialog || !title) throw new Error("no dialog open");
    const overlay = document.querySelector("[data-slot=dialog-overlay]");
    const box = dialog.getBoundingClientRect();
    const around = [
      [2, 2],
      [innerWidth - 2, 2],
      [2, innerHeight - 2],
      [innerWidth - 2, innerHeight - 2],
    ].filter(
      ([x, y]) =>
        x < box.left || x > box.right || y < box.top || y > box.bottom,
    );
    const backdrop = overlay?.getBoundingClientRect();
    const words = title.getBoundingClientRect();
    return {
      backdrop: overlay !== null,
      coversWindow: backdrop
        ? backdrop.left <= 0 &&
          backdrop.top <= 0 &&
          backdrop.right >= innerWidth &&
          backdrop.bottom >= innerHeight
        : false,
      onTop:
        around.length > 0 &&
        around.every(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return overlay !== null && hit !== null && overlay.contains(hit);
        }),
      titleWhole:
        title.scrollWidth <= title.clientWidth + 0.5 &&
        words.left >= box.left - 0.5 &&
        words.right <= box.right + 0.5,
      titleText: title.textContent,
      bodySideways: [
        ...dialog.querySelectorAll("[data-slot=dialog-body]"),
      ].some((body) => body.scrollWidth > body.clientWidth + 0.5),
    };
  });
}

async function look(page: Page, name: string) {
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `${name}.png`) });
  }
  expect(await measured(page)).toEqual(FINE);
}

describe.skipIf(!asked)("artifact sharing screens", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE]) {
        const tag = `${engine}-${theme}-${window.width}`;

        test(`an admin turns public links off and opens version history, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/artifacts",
            engine,
            theme,
            window,
            // The page whole, as a person sees it: Sharing, and Working together under it, whose
            // row sits above Version history, so nothing lands later and moves Earlier versions.
            async (one) => {
              await one.getByText("Outside invitations").waitFor();
              await one.getByText("Show who has an artifact open").waitFor();
            },
          );
          try {
            await look(page, `admin-artifacts-${tag}`);
            await page.getByRole("switch", { name: "Public links" }).click();
            const confirm = page.getByRole("dialog", {
              name: "Turn off public links?",
            });
            await confirm.waitFor();
            await restyle(page);
            await look(page, `admin-artifacts-confirm-${tag}`);
            await confirm
              .getByRole("button", { name: "Turn off public links" })
              .click();
            await confirm.waitFor({ state: "detached" });
            await page
              .getByText(
                "Off. Artifacts open only to people in the organization and the people invited.",
              )
              .waitFor();
            expect(world.writes).toEqual([
              {
                method: "PATCH",
                path: `${ORGANIZATION}/settings/artifacts`,
                body: { publicLinks: false },
              },
            ]);
            await restyle(page);
            await look(page, `admin-artifacts-off-${tag}`);
            await page
              .getByRole("button", { name: /Earlier versions/ })
              .click();
            await page
              .getByRole("dialog", { name: "Earlier versions" })
              .waitFor();
            await restyle(page);
            await look(page, `admin-artifacts-retention-${tag}`);
            expect(world.unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`Admin, Permissions in the same frame for comparison, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/permissions",
            engine,
            theme,
            window,
            (one) => one.getByText("Permissions").first().waitFor(),
          );
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `admin-permissions-${tag}.png`),
              });
            }
            expect(world.unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`the Share dialog opened from the artifact panel dims the panel and shows its whole title, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/share-panel",
            engine,
            theme,
            window,
            (one) => one.getByRole("dialog", { name: /^Share “/ }).waitFor(),
          );
          try {
            await page.getByText("Dana Whitfield").waitFor();
            await restyle(page);
            await look(page, `share-panel-${tag}`);
            expect(await behindTheDialog(page)).toEqual({
              backdrop: true,
              coversWindow: true,
              onTop: true,
              titleWhole: true,
              titleText: "Share “Coffee subscription launch plan”",
              bodySideways: false,
            });
            expect(world.unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`an owner reads the Share dialog, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/share",
            engine,
            theme,
            window,
            (one) => one.getByText("Tom Becker").waitFor(),
          );
          try {
            await look(page, `share-dialog-${tag}`);
            // The rest of the body, scrolled to its end.
            await page
              .locator("[data-slot=dialog-body]")
              .evaluate((body) => body.scrollTo(0, body.scrollHeight));
            await still(page);
            await look(page, `share-dialog-end-${tag}`);
            // Somewhere with a public address offers anyone with the link, and outside invitations.
            await page
              .getByRole("combobox", { name: "Who can open it" })
              .click();
            await page
              .getByRole("option", { name: "Anyone with the link" })
              .waitFor();
            await page.keyboard.press("Escape");
            await page.getByLabel("Email address to invite").waitFor();
            await expectSettled(() =>
              page.locator("[data-slot=share-no-public-address]").count(),
            ).toBe(0);
            expect(world.unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`OpenBot Desktop's Share dialog offers nothing that reaches outside, and says why, in ${tag}`, async () => {
          const world = new World(true);
          const page = await open(
            world,
            "/share",
            engine,
            theme,
            window,
            (one) => one.getByText("Dana Whitfield").waitFor(),
          );
          try {
            const why = page.locator("[data-slot=share-no-public-address]");
            await why.waitFor();
            await expectSettled(() => why.textContent()).toBe(
              "This OpenBot runs only on your computer, so nobody else can open its links. To share with anyone, use OpenBot Cloud.",
            );
            // No invitations by email: neither the section nor its box.
            await expectSettled(() =>
              page.getByText("People outside the organization").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByLabel("Email address to invite").count(),
            ).toBe(0);
            // One person and no teams: nobody to add, so nothing offers to, and nothing asks the
            // server for the teams it doesn't have (that list was a 404 on every open).
            await expectSettled(() =>
              page.getByText("Share with people and teams").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByLabel("Add a person by name or email").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByText("Only you can open it.").count(),
            ).toBe(1);
            await still(page);
            expect(
              world.asked.filter(
                (path) =>
                  path === `${ORGANIZATION}/teams` ||
                  path.startsWith(`${ORGANIZATION}/people?`) ||
                  path === `${ORGANIZATION}/people`,
              ),
            ).toEqual([]);
            await look(page, `share-dialog-desktop-${tag}`);
            // The audience offers only who can open it here.
            await page
              .getByRole("combobox", { name: "Who can open it" })
              .click();
            await page.getByRole("option").first().waitFor();
            await restyle(page);
            await expectSettled(() =>
              page.getByRole("option").allTextContents(),
            ).toEqual(["Only people with access", "Everyone in Northwind"]);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `share-dialog-desktop-audience-${tag}.png`),
              });
            }
            expect(world.unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
