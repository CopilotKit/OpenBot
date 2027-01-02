import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import {
  inSettings,
  SETTINGS_SECTIONS,
  sectionOf,
  settingsOwnParent,
  settingsParent,
} from "../src/components/settings-frame/places";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { type Asked, NOON, type World } from "./inbox-scene";
import { still } from "./page-still";
import { styler } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

// It starts a browser: 5x its slowest test, never under 30 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

/**
 * EVERY SETTINGS AND ADMIN PAGE OPENS WHERE ITS LINK POINTS, IN THE NEW DESIGN.
 *
 * Seen on staging: Every Bot, Account access, Billing, Estimate, Monthly spend, Invite, a member's
 * page, a kind of update and Usage's tokens, opened from a link, a bookmark or a reload, all landed
 * on General (or the page above them). Each is a page only the new design has, and each sent itself
 * away when it first drew and found the new design not drawn yet: the server's answer was still on
 * its way, and the mark on `<html>` went on only after the page had drawn. A link within the app
 * never showed it, so no test that clicks its way to a page could.
 *
 * So every address is opened here the way a link or a reload opens it, a new page load each, in the
 * whole app on its real route tree (inbox-app.fixture.tsx) against a stand-in for the API at the
 * fetch boundary that offers the new design (inbox-scene.ts). The addresses are not a list of our
 * own: they are every page of Settings a person is sent to, from the route list that names every
 * route file (app/src/routes/-screen-guide.json: a screen, or a page of one), each that Settings
 * claims by its address or its places list (settings-frame/places.ts), so a page of Settings at an
 * address of its own (Connectors, Your invitations) is in. An old address, which only redirects,
 * and a frame or gate, which is no page, are left out by the list itself. Opened by its address,
 * each must land exactly where a link within the app lands (the same address, title, frame and
 * section), in the new design: what a page does with the stand-in's data (a Bot's tab that moves to
 * Bot settings, a directory for a provider this server doesn't run) is the same either way, and only
 * a difference is the bug. Wherever it lands that Settings claims, it sits in Settings' frame (its
 * navigation) with its own section current (`aria-current="page"`), not in the conversations'
 * frame: seen on staging for Your invitations and Connectors. The pages staging named must also stay
 * at their own address and draw their title (a level-1 heading).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/fresh-load-every-settings-page-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves Every Bot, Account access, Billing and Usage's tokens,
 * fresh-loaded at 1440x900, as fresh-load-<page>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

type Entry =
  | { screen: string | readonly string[] }
  | { partOf: string; why: string }
  | { oldAddress: true }
  | { notAScreen: string };

/**
 * What a route's parameter is filled with: what the stand-in server has, or a value the page names
 * by itself (a kind of update, a provider). A route whose parameter is missing here fails, so a new
 * one is named here, never skipped.
 */
const PARAMS: Record<string, string> = {
  agentId: "campaign",
  botId: "campaign",
  change: "stop",
  computer: "computer",
  importId: "import",
  index: "0",
  invitationId: "invitation",
  key: "composio-gmail",
  kind: "progress",
  name: "chart",
  personId: "mira",
  provider: "anthropic",
  request: "request",
  setting: "public-links",
  slug: "skill",
  source: "chatgpt",
  teamId: "team",
  tool: "tool",
};

/**
 * Routes that open in one edition only, behind a gate of their own that sends anybody else away
 * (`_personal`: the personal edition's). The stand-in is a team's OpenBot, so those are not opened.
 */
const OTHER_EDITION = /\/_personal(\/|\.tsx$)/;

/** A route file's path segments, as TanStack Router's file naming builds its address. */
function segmentsOf(file: string): string[] {
  const parts = file.replace(/\.tsx?$/, "").split("/");
  return (
    parts
      // A pathless layout (`_authed`, `_app`, `_personal`) and a folder's own `route` and `index` add nothing.
      .filter((part, at) => !(part.startsWith("_") && at < parts.length - 1))
      .flatMap((part) => part.split("."))
      .filter((part) => part !== "route" && part !== "index" && part !== "")
      // `billing_.estimate`: the trailing `_` only stops nesting.
      .map((part) => part.replace(/_$/, ""))
  );
}

/** Where one route's parameter takes other words than PARAMS gives: Admin's sync is of enterprise plans. */
const PARAMS_FOR: Record<string, Record<string, string>> = {
  "_authed/admin/history-sync_.$source.tsx": { source: "chatgpt-enterprise" },
};

/** A route file's address, each parameter filled from PARAMS. */
function addressOf(file: string): string {
  const segments = segmentsOf(file).map((part) => {
    if (!part.startsWith("$")) return part;
    const value = PARAMS_FOR[file]?.[part.slice(1)] ?? PARAMS[part.slice(1)];
    if (value === undefined)
      throw new Error(`${file}: no value for ${part} in PARAMS`);
    return value;
  });
  return `/${segments.join("/")}`;
}

const ROUTES = (
  JSON.parse(
    readFileSync(join(APP, "src", "routes", "-screen-guide.json"), "utf8"),
  ) as { routes: Record<string, Entry> }
).routes;

/** Every address with no parameter the app has a route for: what `sectionOf` asks exists. */
const STATIC = new Set(
  Object.keys(ROUTES)
    .filter((file) => file.startsWith("_authed/"))
    .map(segmentsOf)
    .filter((segments) => !segments.some((part) => part.startsWith("$")))
    .map((segments) => `/${segments.join("/")}`),
);
const exists = (path: string) => STATIC.has(path);

/**
 * Every page of Settings a person is sent to, from the route list: every screen, or page of one,
 * that Settings claims, by its address (`inSettings`: /settings, /admin and any other it lists) or
 * by its places list (`sectionOf`: a section's own address, or a page whose Back is a Settings
 * page). So a page of Settings at an address of its own is in, with no list of ours to keep.
 */
function settingsPages(): { file: string; address: string }[] {
  return Object.entries(ROUTES)
    .filter(
      ([file, entry]) =>
        file.startsWith("_authed/") &&
        ("screen" in entry || "partOf" in entry) &&
        !OTHER_EDITION.test(file),
    )
    .filter(([file]) => {
      // Claimed by where it sits, whatever its parameters are filled with.
      const sitting = `/${segmentsOf(file)
        .map((part) => (part.startsWith("$") ? "any" : part))
        .join("/")}`;
      return inSettings(sitting) || sectionOf(sitting, exists) !== undefined;
    })
    .map(([file]) => ({ file, address: addressOf(file) }));
}

const PAGES = settingsPages();

/** Pages named for the screenshots, including the full-width editor. */
const SHOWN = [
  "/admin/components/new",
  "/settings/every-bot",
  "/settings/account-access",
  "/settings/billing",
  "/settings/usage/tokens",
];

/** Billing and the pages opened from it, which the design puts under Billing (Billing, Payment, Invoices). */
const BILLING_PAGES = [
  "/settings/billing",
  "/settings/billing/estimate",
  "/settings/organization/invoices",
];

/** Every page staging found sent away: each must stay at its address and draw its title. */
const STAGING = [
  ...SHOWN,
  "/settings/billing/estimate",
  "/settings/organization/invoices",
  "/admin/spend",
  "/settings/organization/invite",
  "/settings/organization/members/mira",
  "/settings/notifications/progress",
];

let script: string;
const browsers: [string, Browser][] = [];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "inbox-app.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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

/** The app's whole stylesheet (page-style.ts), once the page is still. */
const restyle = styler({ settle: "still" });

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    "chromium",
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** A tab on the app, as a person's browser is: every address is the app, answered by the stand-in. */
async function tab(
  deployment?: World["deployment"],
  more: Partial<World> = {},
): Promise<Page> {
  const browser = browsers[0]?.[1];
  if (!browser) throw new Error("no chromium");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  atTestEnd(() => page.close());
  // The stand-in's day, stated: some pages say dates.
  await page.clock.setFixedTime(new Date(NOON));
  const world: World = {
    scene: "inbox",
    usedUp: false,
    redesign: true,
    /*
     * Everything a Settings or Admin page needs the server to offer, or its address sends it to the
     * page above: Bot admin, token counts (Usage's tokens), the organization's instructions.
     */
    offers: {
      botAdmin: true,
      tokenUsage: true,
      organizationInstructions: true,
    },
    ...(deployment ? { deployment } : {}),
    ...more,
  };
  await page.addInitScript((given) => {
    (window as unknown as { inboxWorld: unknown }).inboxWorld = given;
    /*
     * Everything the page drew, from its first draw: each address and Settings section it showed,
     * in order, so a frame that picks a section (or a page) first and corrects it after is seen,
     * however soon it corrects. Read in a microtask after every change to the document.
     */
    const drawn: string[] = [];
    (window as unknown as { drawnTrail: string[] }).drawnTrail = drawn;
    const note = () => {
      const nav = document.querySelector(".settings-nav");
      const current = [
        ...document.querySelectorAll<HTMLElement>(
          '.settings-nav [aria-current="page"]',
        ),
      ]
        .map((item) => item.dataset.section ?? "")
        .join(",");
      const now = `${location.pathname} ${nav ? `[${current}]` : "(no settings frame)"}`;
      if (drawn.at(-1) !== now) drawn.push(now);
    };
    new MutationObserver(note).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-current"],
    });
  }, world);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  return page;
}

/** Each address and Settings section the page drew since it loaded, in order (see `tab`). */
function drawnTrail(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...(window as unknown as { drawnTrail: string[] }).drawnTrail,
  ]);
}

function last(trail: string[]): string | undefined {
  return trail[trail.length - 1];
}

/** Where the page stands: its address, whether the new design is drawn, and its title. */
function standing(page: Page) {
  return page.evaluate(() => {
    const titles = [...document.querySelectorAll("h1")].filter(
      (heading) => (heading as HTMLElement).offsetParent !== null,
    );
    return {
      address: location.pathname,
      redesign: document.documentElement.hasAttribute("data-redesign"),
      titled: titles.length > 0,
      // Settings' frame: its own navigation, in the frame's second column.
      settingsFrame: document.querySelector(".settings-nav") !== null,
      // The navigation's current entry, by its section: `aria-current="page"`.
      current: [
        ...document.querySelectorAll<HTMLElement>(
          '.settings-nav [aria-current="page"]',
        ),
      ].map((item) => item.dataset.section ?? ""),
      // The page's Back in Settings' bar: where it goes, and what it says.
      back: (() => {
        const link =
          document.querySelector<HTMLAnchorElement>("a.settings-back");
        return link
          ? {
              to: new URL(link.href).pathname,
              label: link.textContent?.trim() ?? "",
            }
          : null;
      })(),
    };
  });
}

/** The section address `sectionOf` is asked about: one with no parameter, or the section's own. */
const SECTION_ADDRESSES = new Map(
  SETTINGS_SECTIONS.flatMap((section) =>
    section.to.filter(exists).map((to) => [to, section.id] as const),
  ),
);

/**
 * The section the design lights for a page, read from Settings' tables as the design's prototype
 * reads its own (`activeSection`: follow the page's parents up to a section): a section's own
 * address is that section; any other page is its parent's (`settingsParent`, the PARENTS table);
 * a page with no parent listed, the section whose address is the longest prefix of its own.
 */
function designSection(address: string): string {
  const own = SECTION_ADDRESSES.get(address);
  if (own) return own;
  const parent = settingsParent(address)?.linkProps.to;
  if (typeof parent === "string" && parent !== address)
    return designSection(parent);
  const prefix = [...SECTION_ADDRESSES.keys()]
    .filter((to) => to !== "/settings" && address.startsWith(`${to}/`))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? (SECTION_ADDRESSES.get(prefix) as string) : "(no section)";
}

describe.skipIf(!asked)(
  "every Settings and Admin page, opened by its address",
  () => {
    test("the route list names the pages staging found sent away", () => {
      const addresses = PAGES.map((one) => one.address);
      for (const address of [
        ...STAGING,
        "/settings/organizations",
        "/invitations",
        "/connections",
      ])
        expect(addresses).toContain(address);
    });

    for (const { file, address } of PAGES)
      test(`${address} (${file}) opened by its address lands where a link in the app does, in Settings' frame`, async () => {
        const page = await tab();
        page.on("pageerror", (error) => console.error(address, error));

        // A move within the app, as a link in it goes: from Settings' first page, then there.
        await page.goto(`${ORIGIN}/settings`);
        await still(page);
        await page.evaluate(
          (href) =>
            (
              window as unknown as {
                appRouter: { navigate(to: { href: string }): Promise<void> };
              }
            ).appRouter.navigate({ href }),
          address,
        );
        await still(page);
        // at once: the page and its reads are still; this is where the move left the person.
        const moved = await standing(page);

        // A new page load, as a link from outside or a bookmark opens it.
        await page.goto(`${ORIGIN}${address}`);
        await still(page);
        // at once: the page and its reads are still; this is where the link left the person.
        const loaded = await standing(page);
        // at once: the page is still; everything it drew on the way is kept.
        const trail = await drawnTrail(page);

        // The same page, frame and section either way, in the new design.
        expect({ ...loaded, redesign: true }).toEqual(moved);
        expect(loaded.redesign).toBe(true);
        // Staging's pages, by name: they stay, and draw their own title (a level-1 heading).
        if (STAGING.includes(address)) {
          expect(loaded.address).toBe(address);
          // at once: the page is still; its heading is drawn or it isn't.
          expect(
            await page.getByRole("heading", { level: 1 }).first().isVisible(),
          ).toBe(true);
        }
        /*
         * A page that stays at its address draws there from its first draw: never another page, and
         * never another section of Settings' frame first that is corrected after.
         */
        if (loaded.address === address)
          expect(trail.filter((one) => one !== last(trail))).toEqual(
            trail.filter(
              (one) =>
                one.startsWith(`${address} `) &&
                one.endsWith("(no settings frame)"),
            ),
          );

        // A reload lands in the same place, as drawn from the first.
        await page.reload();
        await still(page);
        // at once: the page and its reads are still; this is where the reload left the person.
        expect(await standing(page)).toEqual(loaded);
        // at once: the page is still; everything it drew on the way is kept.
        const reloaded = await drawnTrail(page);
        expect(last(reloaded)).toBe(last(trail));
        // The server here refuses app-setup. The directory must still have its
        // own heading and a way back, without loading an unconfirmed provider.
        const directory =
          /^\/(connections\/browse|admin\/plugins)\/(arcade|composio)$/.test(
            address,
          );
        if (directory) {
          expect(loaded.address).toBe(address);
          expect(loaded.titled).toBe(true);
          expect(loaded.back).toEqual({
            to: address.startsWith("/connections/")
              ? "/connections"
              : "/admin/plugins",
            label: "Connectors",
          });
          await expectSettled(() =>
            page.locator(".redesign-page").getByRole("alert").count(),
          ).toBe(1);
          const reads = await page.evaluate(() =>
            (window as unknown as { inboxAsked: Asked[] }).inboxAsked.map(
              ({ path }) => path,
            ),
          );
          expect(reads.some((path) => path.endsWith("/app-setup"))).toBe(true);
          expect(reads.some((path) => path.endsWith("/app-directory"))).toBe(
            false,
          );
        }
        if (address === "/admin/components/new") {
          expect(loaded.back).toEqual({
            to: "/admin/components",
            label: "UI components",
          });
          await expectSettled(() =>
            page.evaluate(
              () =>
                document.activeElement ===
                document.querySelector("h1[data-slot=page-title]"),
            ),
          ).toBe(true);
        }
        // Billing's pages, by name (seen landing on Organization): they light Billing, and go back to it.
        if (BILLING_PAGES.includes(address)) {
          expect(loaded.current).toEqual(["billing"]);
          // Billing itself is a section's own page: its Back leaves Settings.
          if (address !== "/settings/billing")
            expect(loaded.back).toEqual({
              to: "/settings/billing",
              label: "Billing",
            });
        }
        // Wherever it lands that Settings claims, it is in Settings' frame, its section current.
        if (
          inSettings(loaded.address) ||
          sectionOf(loaded.address, exists) !== undefined
        )
          expect({
            settingsFrame: loaded.settingsFrame,
            current: loaded.current,
          }).toEqual({
            settingsFrame: true,
            // As the design lights it: the section its parents lead up to.
            current: [designSection(loaded.address)],
          });
        /*
         * Its Back goes to the parent Settings names for it (the PARENTS table), with the parent's
         * name: always when the table names the page itself (Invoices, Estimate), and whenever the
         * page goes back to that parent.
         */
        const parent = settingsParent(loaded.address);
        if (loaded.address === address && parent) {
          const to = parent.linkProps.to as string;
          const back = loaded.back;
          if (settingsOwnParent(address) || back?.to === to)
            expect(back).toEqual({ to, label: parent.label });
          // Else its own Back: a nearer page, or where it was opened from (`usePageBack`).
          else expect(back).not.toBeNull();
        }
        if (shots && (SHOWN.includes(address) || directory)) {
          mkdirSync(shots, { recursive: true });
          await restyle(page);
          await page.screenshot({
            path: join(
              shots,
              `fresh-load-${address.split("/").slice(2).join("-")}.png`,
            ),
            animations: "disabled",
          });
        }
      }, 120_000);

    // Only an answer from the server can choose the classic design here. With no
    // remembered answer, a failed read keeps the link intact and asks again.
    test("when the design's answer fails, the retry opens the requested page without a detour", async () => {
      const address = "/settings/every-bot";
      const page = await tab("fails");
      await page.goto(`${ORIGIN}${address}`);
      const waiting = page.locator('[data-slot="back-in-a-moment"]');
      await waiting.getByRole("status").waitFor();
      await waiting.getByRole("button", { name: "Try again" }).waitFor();
      expect(new URL(page.url()).pathname).toBe(address);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await restyle(page);
        await page.screenshot({
          path: join(shots, "fresh-load-design-read-fails.png"),
          animations: "disabled",
        });
      }
      // The server recovers. Let the page itself ask again.
      await page.evaluate(() => {
        delete (window as unknown as { inboxWorld: World }).inboxWorld
          .deployment;
      });
      await expectSettled(async () => {
        const { address, redesign, settingsFrame, titled } =
          await standing(page);
        return { address, redesign, settingsFrame, titled };
      }).toEqual({
        address,
        redesign: true,
        settingsFrame: true,
        titled: true,
      });
      expect(
        (await drawnTrail(page)).every((step) =>
          step.startsWith(`${address} `),
        ),
      ).toBe(true);
    }, 120_000);

    test("when the design's answer is missing on an older server, Every Bot goes to classic Settings", async () => {
      const page = await tab("older");
      await page.goto(`${ORIGIN}/settings/every-bot`);
      await expectSettled(async () => {
        const { address, redesign, titled } = await standing(page);
        return {
          address,
          redesign,
          navigation: await page.evaluate(
            () =>
              document.querySelector('a[href="/settings/notifications"]') !==
              null,
          ),
          titled,
        };
      }).toEqual({
        address: "/settings",
        redesign: false,
        navigation: true,
        titled: true,
      });
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await restyle(page);
        await page.screenshot({
          path: join(shots, "fresh-load-design-read-older.png"),
          animations: "disabled",
        });
      }
    }, 120_000);

    /*
     * An organization no card pays for (no plan yet): each of Billing's screens, opened by its
     * address, stays on it under Billing, saying there is nothing there yet, as the design has it.
     * Today's design has no such screens and sends them to the Organization page; the new one must
     * not (Cancel plan did, found in the staging walk).
     */
    for (const [address, title, empty, shot] of [
      [
        "/settings/organization/invoices",
        "Invoices",
        "No invoices yet",
        "invoices",
      ],
      [
        "/settings/organization/cancel-plan",
        "Cancel plan",
        "There's no plan to cancel here",
        "cancel-plan",
      ],
    ] as const)
      test(`${title}, for an organization with no plan, opens on its own empty page under Billing`, async () => {
        const page = await tab(undefined, { usedUp: true });
        await page.goto(`${ORIGIN}${address}`);
        // The first visit after the trial ends opens a modal. Its background
        // is hidden from assistive technology until the person dismisses it.
        await restyle(page);
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Not now" })
          .click();
        await still(page);
        await expectSettled(async () => {
          const standsAt = await standing(page);
          return {
            address: standsAt.address,
            current: standsAt.current,
            back: standsAt.back,
            title: await page
              .getByRole("heading", { name: title, level: 1 })
              .isVisible(),
            // The page's empty state (shadcn's Empty), and what it says: nothing there yet.
            empty: await page
              .locator('[data-slot="empty-title"]')
              .allTextContents(),
          };
        }).toEqual({
          address,
          current: ["billing"],
          back: { to: "/settings/billing", label: "Billing" },
          title: true,
          empty: [empty],
        });
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `fresh-load-${shot}-no-plan.png`),
            animations: "disabled",
          });
        }
      }, 120_000);
  },
);
