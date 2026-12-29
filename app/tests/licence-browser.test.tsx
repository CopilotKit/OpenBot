import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { AUDIT_PATH, auditPageBody } from "./audit-api";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { licenceApprovals, MESSAGE, TODAY } from "./licence.calls";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The license of an OpenBot a company runs itself, as its admin sees it in a real browser and in the
 * app's own stylesheet: the bar over a conversation, the Bot's cards for it, and Admin's License page
 * (licence.fixture.tsx). Who is told and when is licence-status.test.tsx's; here it is that a person
 * can read and press all of it, at a laptop's width and in a narrow window, light and dark, and that
 * closing the bar lasts through a reload and not into the next day.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/licence-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

type Licence = Record<string, unknown> & { kind: string; expiresAt: string };
const TRIAL: Licence = {
  kind: "trial",
  expiresAt: "2027-01-04T17:00:00.000Z",
  daysLeft: 13,
  warnFrom: "2026-12-05T17:00:00.000Z",
  sharingRequired: true,
  canRequestMoreTime: true,
};
/** A paid key issued for 30 days, as they are: warned of from two weeks before its end. */
const PAID_10_DAYS: Licence = {
  ...TRIAL,
  kind: "paid",
  expiresAt: "2027-01-01T17:00:00.000Z",
  daysLeft: 10,
  warnFrom: "2026-12-18T17:00:00.000Z",
  sharingRequired: false,
};
const PAID_20_DAYS: Licence = {
  ...PAID_10_DAYS,
  expiresAt: "2027-01-11T17:00:00.000Z",
  daysLeft: 20,
  warnFrom: "2026-12-28T17:00:00.000Z",
};
/** The same of a year's plan, on an OpenBot that renews its key by itself. */
const PAID_RENEWS: Licence = {
  ...PAID_10_DAYS,
  expiresAt: "2027-01-21T17:00:00.000Z",
  daysLeft: 30,
  warnFrom: "2027-01-07T17:00:00.000Z",
  renewsItself: true,
};
const PAID_ENDED: Licence = {
  ...PAID_10_DAYS,
  expiresAt: "2026-12-19T09:00:00.000Z",
  daysLeft: 0,
  warnFrom: "2026-12-05T09:00:00.000Z",
};
const ENDED: Licence = {
  ...TRIAL,
  expiresAt: "2026-12-19T09:00:00.000Z",
  daysLeft: 0,
};

/** A server from before it said anything of its license: OpenBot as it looked before this. */
const NOT_SAID = null;

/** The trail's row for a request, as the server writes it, beside a setting that did change. */
const TRAIL = [
  { id: "sent", payload: { sent: true } },
  { id: "not-sent", payload: { sent: false, outcome: "failed" } },
  { id: "skill", payload: { change: "skill_installed" }, targetType: "skill" },
].map(({ id, payload, targetType = "licence" }, index) => ({
  id,
  actorUserId: "priya",
  initiatorKind: "person",
  initiatorId: null,
  eventType: "configuration.changed",
  targetType,
  targetId: targetType === "licence" ? "default" : "weekly-report",
  payload: { change: "licence_extension_requested", ...payload },
  createdAt: new Date(Date.parse(TODAY) - (index + 1) * 60_000).toISOString(),
}));

function answer(path: string, licence: Licence | null): unknown {
  switch (path) {
    case AUDIT_PATH:
      return auditPageBody(TRAIL);
    case `${ORGANIZATION}/people/me`:
      return {
        person: personBody({
          id: "priya",
          name: "Priya Nair",
          email: "priya.nair@northwind.example",
          role: "admin",
        }),
        openbotVersion: "v1.3.3",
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
        ...(licence ? { licenceStatus: true } : {}),
      };
    case "/api/v2/people/me/organizations":
      return {
        organizations: [
          {
            id: "default",
            slug: "default",
            name: "Northwind",
            role: "admin",
            personal: false,
            active: true,
          },
        ],
        canCreate: true,
        nextCursor: null,
      };
    case `${ORGANIZATION}/licence`:
      return licence ?? undefined;
    case `${ORGANIZATION}/licence/extension-requests`:
      return { status: "sent" };
    case `${ORGANIZATION}/management`:
      return { state: "not-connected" };
    default:
      return undefined;
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "licence.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
}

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
  const name =
    (id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]) ?? id;
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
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

type Look = { scheme?: "light" | "dark"; width?: number; height?: number };

async function open(
  browser: Browser,
  path: string,
  licence: Licence | null,
  { scheme = "light", width = 1280, height = 800 }: Look = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: scheme,
    reducedMotion: "reduce",
    timezoneId: "America/New_York",
    locale: "en-US",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.clock.setFixedTime(new Date(TODAY));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (pathname.startsWith("/api/")) {
      const approvals = approvalInboxResponse(pathname, {
        requests: licenceApprovals(),
      });
      const json = approvals
        ? await approvals.json()
        : answer(pathname, licence);
      return route.fulfill({
        status: json === undefined ? 404 : 200,
        contentType: "application/json",
        body: JSON.stringify(json ?? { status: 404, detail: "Not found." }),
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${scheme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Style what is on the page now, as the app's build styles it. */
async function dress(page: Page): Promise<void> {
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

const bar = (page: Page) =>
  page.getByRole("complementary", { name: "OpenBot license" });

/** Everything pressable in the bar, as many as there should be, whole inside the window. */
async function pressesInside(
  page: Page,
  width: number,
  count: number,
): Promise<void> {
  const presses = await bar(page).getByRole("button").all();
  const links = await bar(page).getByRole("link").all();
  expect(presses.length + links.length).toBe(count);
  for (const press of [...presses, ...links]) {
    const box = await press.boundingBox();
    if (!box) throw new Error("a press in the bar has no box");
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
}

/** Nothing scrolls sideways: not the page, and not a card. */
async function nothingSideways(page: Page): Promise<void> {
  const wide = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll<HTMLElement>(
        "[data-settings-card], [data-slot=sidebar-inset], pre",
      ),
    ]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map((element) => element.tagName),
  );
  expect(wide).toEqual([]);
}

describe.skipIf(!asked)("The license, for an admin", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`the bar leads to Admin's License page, and closing it lasts for the day, in ${name}`, async () => {
      const page = await open(browser(), "/", TRIAL);
      try {
        await bar(page).getByRole("link", { name: "Put in a new key" }).click();
        await page.waitForURL(`${ORIGIN}/admin/license`);
        await page
          .getByRole("heading", { name: "License", level: 1 })
          .waitFor();
        await page
          .locator('[data-slot="sidebar"]')
          .first()
          .getByRole("link", { name: "License" })
          .waitFor();

        await page.goto(ORIGIN);
        await bar(page).getByRole("button", { name: "Dismiss" }).click();
        await bar(page).waitFor({ state: "detached" });
        await page.reload();
        // The conversation's card shows the page has drawn, with the license read.
        await page
          .getByRole("link", { name: "Open License" })
          .first()
          .waitFor();
        await still(page);
        await expectSettled(() => bar(page).count()).toBe(0);
        await page.clock.setFixedTime(
          new Date(Date.parse(TODAY) + 24 * 60 * 60 * 1000),
        );
        await page.reload();
        await bar(page).waitFor();
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`the waiting request shows every word that is sent, and each card says what came of it, in ${name}`, async () => {
      const page = await open(browser(), "/", TRIAL);
      try {
        const waiting = page.getByRole("region", {
          name: "Waiting for your approval",
        });
        await waiting.getByText(MESSAGE).waitFor();
        await waiting
          .getByText("Your name and email address, and which license this is.")
          .waitFor();
        // Asked every time: there is no standing answer to give.
        await expectSettled(() =>
          waiting.getByRole("radio", { name: /always/i }).count(),
        ).toBe(0);
        const states = await page
          .locator("[data-settings-card]")
          .evaluateAll((cards) =>
            cards.map((card) => card.getAttribute("data-state")),
          );
        expect(states).toEqual([
          "done",
          "done",
          "refused",
          "done",
          "done",
          "done",
        ]);
        // A paid key's card: what isn't known to renew says the plan may run longer, and what does
        // says that nothing is needed. Only one card says each.
        const saying = (words: string) =>
          page.locator("[data-settings-card]").filter({ hasText: words });
        await expectSettled(() =>
          saying("Your plan may run longer than this key.").count(),
        ).toBe(1);
        await expectSettled(() =>
          saying("There's nothing you need to do.").count(),
        ).toBe(1);
        await saying("There's nothing you need to do.")
          .getByText("Renews by itself", { exact: true })
          .waitFor();
        // The card of a license that has ended says who to write to for a new key.
        await expectSettled(() =>
          page
            .locator("[data-settings-card]")
            .getByRole("link", { name: "sales@copilotkit.ai" })
            .getAttribute("href"),
        ).toBe("mailto:sales@copilotkit.ai");
        // A trial's kind stands out, and a paid key's with 20 of its 30 days left doesn't.
        const badge = (kind: string) =>
          page
            .locator("[data-settings-card]")
            .getByText(kind, { exact: true })
            .first()
            .getAttribute("class");
        await expectSettled(() => badge("Trial")).toContain("warning");
        await expectSettled(() => badge("Paid")).not.toContain("warning");
        for (const link of await page
          .getByRole("link", { name: "Open License" })
          .all())
          await expectSettled(() => link.getAttribute("href")).toBe(
            "/admin/license",
          );
      } finally {
        await page.context().close();
      }
    }, 60_000);

    for (const scheme of ["light", "dark"] as const)
      for (const width of [1280, 390])
        test(`all of it fits, ${scheme}, ${width}px, in ${name}`, async () => {
          const save = async (page: Page, label: string) => {
            if (!shots) return;
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `license-${label}-${scheme}-${width}-${name}.png`,
              ),
            });
          };
          for (const [label, licence] of [
            ["trial", TRIAL],
            ["paid-10-days", PAID_10_DAYS],
            ["paid-ended", PAID_ENDED],
            ["ended", ENDED],
          ] as const) {
            const page = await open(browser(), "/", licence, { scheme, width });
            try {
              await bar(page).waitFor();
              await dress(page);
              // Once it has ended, the address to write to for a new key as well.
              await pressesInside(page, width, label.endsWith("ended") ? 4 : 3);
              await nothingSideways(page);
              await save(page, `bar-${label}`);
              if (label !== "trial") continue;
              await bar(page)
                .getByRole("button", { name: "Ask for more time" })
                .click();
              const dialog = page.getByRole("dialog");
              await dialog.getByRole("textbox").fill(MESSAGE);
              await dress(page);
              await save(page, "ask");
              await dialog
                .getByRole("button", { name: "Send request" })
                .click();
              await dialog.getByRole("button", { name: "Done" }).waitFor();
              await dress(page);
              await save(page, "ask-sent");
              await dialog.getByRole("button", { name: "Done" }).click();
              await dialog.waitFor({ state: "detached" });
              await still(page);
              await save(page, "bar-asked");
            } finally {
              await page.context().close();
            }
          }

          // A 30-day paid key with 20 days left: nothing over the conversation, and License says when.
          const quiet = await open(browser(), "/", PAID_20_DAYS, {
            scheme,
            width,
          });
          try {
            const read = quiet.waitForResponse((response) =>
              response.url().endsWith("/licence"),
            );
            await quiet.reload();
            await read;
            await quiet
              .getByRole("link", { name: "Open License" })
              .first()
              .waitFor();
            await dress(quiet);
            await expectSettled(() => bar(quiet).count()).toBe(0);
            await save(quiet, "bar-paid-20-days");
          } finally {
            await quiet.context().close();
          }

          // The conversation whole: a window tall enough for every card.
          const chat = await open(browser(), "/", TRIAL, {
            scheme,
            width,
            height: 3000,
          });
          try {
            // All of it drawn before it is styled: the bar and the request's buttons come last.
            await bar(chat).waitFor();
            await chat
              .getByRole("button", { name: "Allow once", exact: true })
              .waitFor();
            await still(chat);
            await dress(chat);
            await nothingSideways(chat);
            await save(chat, "cards");
          } finally {
            await chat.context().close();
          }

          for (const [label, licence] of [
            ["trial", TRIAL],
            ["ended", ENDED],
            ["paid-20-days", PAID_20_DAYS],
            ["paid-renews", PAID_RENEWS],
            ["paid-10-days", PAID_10_DAYS],
            ["paid-ended", PAID_ENDED],
          ] as const) {
            const page = await open(browser(), "/admin/license", licence, {
              scheme,
              width,
              height: 1100,
            });
            try {
              await page
                .getByRole("button", { name: "Copy the upgrade command" })
                .waitFor();
              await dress(page);
              await nothingSideways(page);
              await save(page, `page-${label}`);
            } finally {
              await page.context().close();
            }
          }

          // On Activity a request reads as one, sent or not, and never as a setting changed.
          const trail = await open(browser(), "/admin/audit", TRIAL, {
            scheme,
            width,
            height: 1100,
          });
          try {
            const asks = trail
              .getByRole("row")
              .filter({ hasText: "Ask for more time on the license" });
            await asks.first().waitFor();
            await dress(trail);
            await expectSettled(() => asks.count()).toBe(2);
            await asks.nth(0).getByText("Sent", { exact: true }).waitFor();
            await asks.nth(1).getByText("Did not happen").waitFor();
            await save(trail, "activity");
          } finally {
            await trail.context().close();
          }
          if (!shots) return;
          for (const [label, licence] of [
            ["", TRIAL],
            ["-before", NOT_SAID],
          ] as const) {
            const overview = await open(browser(), "/admin", licence, {
              scheme,
              width,
              height: 2400,
            });
            try {
              await overview
                .getByRole("link", {
                  name: licence ? /^License/ : /^AI providers/,
                })
                .first()
                .waitFor({ state: "attached" });
              await dress(overview);
              await save(overview, `overview${label}`);
            } finally {
              await overview.context().close();
            }
          }
          const before = await open(browser(), "/", NOT_SAID, {
            scheme,
            width,
          });
          try {
            await before
              .getByRole("button", { name: "Allow once", exact: true })
              .waitFor({ state: "attached" });
            await dress(before);
            await expectSettled(() => bar(before).count()).toBe(0);
            await save(before, "bar-before");
          } finally {
            await before.context().close();
          }
        }, 120_000);
  }
});
