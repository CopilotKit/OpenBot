import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { headOverlaps } from "./head-overlaps";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { drawnBox, style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * Settings in the new design holds the design's measurements, in light and dark, wide and at a
 * phone's width, in Chromium and WebKit, and behaves as the design's Settings does: Admin settings'
 * search with its other names, and Escape clearing it, then leaving.
 *
 * Drawn in a real browser from the app's own components (settings-frame-layout.fixture.tsx), with
 * the new design on. Each value is the design's geometry for its scenes "settings", "admin" and
 * "mobileAccount" (#settingsScroll, .botRail), or its settings stylesheet where the geometry doesn't
 * measure (the navigation, the rows, the switch, the search).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-frame-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * screen is saved as <scene>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };
const SCENES = { settings: "/settings", admin: "/admin" } as const;
/** The widths a head is held at: the design's desktop, a small laptop's and a phone's. */
const HEAD_SIZES = [WIDE, { width: 1024, height: 800 }, PHONE];
type Scene = keyof typeof SCENES;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "settings-frame-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The shell reaches the brand marks (Bot settings' model picker), read through Vite's glob.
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
  path: string,
  engine: string,
  theme: Theme,
  window: Window,
  ready = ".redesign-page [data-slot=page-title]",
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
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    // The stylesheet names the font beside the page (`./files/`), so a page deeper than one step
    // (`/settings/organizations`) asks for it under its own folder.
    if (at.includes("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page.locator(ready).first().waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

/** An element's box and the type it draws. */
async function look(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        x: round(rect.left),
        y: round(rect.top),
        width: round(rect.width),
        height: round(rect.height),
        size: style.fontSize,
        weight: style.fontWeight,
        padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom}`,
        radius: Number.parseFloat(style.borderTopLeftRadius),
        display: style.display,
      };
    });
}

describe.skipIf(!asked)("Settings in the new design", () => {
  for (const scene of Object.keys(SCENES) as Scene[])
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const page = await open(SCENES[scene], engine, theme, size);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `${phone && scene === "settings" ? "mobileAccount" : scene}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });

              // #settingsScroll: 376,130.4 1064 wide, padding 8 188 44 at 1440 (settings and admin);
              // 0,54 390 wide, padding 8 21.25 18 on a phone (mobileAccount).
              const scroll = await look(page, "[data-slot=page-scroll]");
              if (phone) {
                expect(scroll.x).toBe(0);
                expect(scroll.y).toBe(54);
                expect(scroll.width).toBe(390);
                expect(scroll.padding).toMatch(/^8px 21\.2\d*px 18px$/);
              } else {
                expect(scroll.x).toBe(376);
                expect(scroll.y).toBeCloseTo(130.4, 0);
                expect(scroll.width).toBe(1064);
                expect(scroll.padding).toBe("8px 188px 44px");
              }

              // The title: 28px at 615; 20px in a phone's one-row bar.
              const title = await look(page, "[data-slot=page-title]");
              expect([title.size, title.weight]).toEqual([
                phone ? "20px" : "28px",
                "615",
              ]);

              // The navigation (.setNav): the list's 310px at 1440 beside the 66px rail; none on a phone.
              const nav = await look(page, "nav[aria-label=Settings]");
              if (phone && scene === "settings") {
                expect(nav.display).toBe("none");
                // The phone's tab bar at the foot, Account current, and the page above it: the
                // design's #settingsScroll is 714px tall on a 844px phone.
                const account = page
                  .getByRole("navigation", { name: "OpenBot" })
                  .getByRole("button", { name: "Account" });
                await expectSettled(() =>
                  account.getAttribute("aria-current"),
                ).toBe("page");
                expect(scroll.height).toBe(714);
              } else if (phone) {
                expect(nav.display).toBe("none");
                /*
                 * Admin settings is a page opened from Settings: on a phone it has its Back at the top
                 * and the whole screen, with no tab bar, as every page under a tab's first screen does
                 * (phone-shell.tsx tabBarOnPage; the prototype draws the tabs on Settings' general
                 * page only). So no tab bar, and the page runs to the screen's foot.
                 */
                await expectSettled(() =>
                  page.getByRole("navigation", { name: "OpenBot" }).count(),
                ).toBe(0);
                expect(scroll.y + scroll.height).toBe(PHONE.height);
              } else {
                expect([nav.x, nav.width]).toEqual([66, 310]);
                // A 38px entry at 14px; the current one at 555.
                const current = await look(
                  page,
                  "nav[aria-label=Settings] [aria-current=page]",
                );
                expect([current.height, current.size, current.weight]).toEqual([
                  38,
                  "14px",
                  "555",
                ]);
              }

              // Rows (.setItem): 44px, 15px at 535, a 3px corner.
              const ROW =
                "[data-slot=page-body] a[data-slot=item]:not(.hidden, [data-pref=profile])";
              const row = await look(page, ROW);
              expect(row.height).toBe(phone ? 48 : 44);
              expect(row.radius).toBe(3);
              const rowTitle = await look(
                page,
                `${ROW} [data-slot=item-title]`,
              );
              expect([rowTitle.size, rowTitle.weight]).toEqual(["15px", "535"]);

              if (scene === "settings") {
                // The switch: 34 by 20; the segmented control's choices, 32px (38 on a phone).
                const toggle = await look(page, "[data-slot=switch]");
                expect([toggle.width, toggle.height]).toEqual([34, 20]);
                const choice = await look(page, "[data-slot=segmented-option]");
                expect(choice.height).toBe(phone ? 38 : 32);
                // A field: 40px, 14px (16 on a phone, which never zooms).
                const field = await look(page, "input#name");
                expect(field.height).toBe(40);
                expect(field.size).toBe(phone ? "16px" : "14px");
                // A phone's list holds what the navigation holds on a desktop.
                await expectSettled(() =>
                  page
                    .getByRole("link", { name: "Admin settings" })
                    .first()
                    .isVisible(),
                ).toBe(true);
              } else {
                // The search (.netSearch): 44px, 16px.
                const search = await look(
                  page,
                  "[data-slot=page-search] input",
                );
                expect([search.height, search.size]).toEqual([44, "16px"]);
              }
            } finally {
              await page.close();
            }
          }, 60_000);

  for (const engine of engines)
    test(`Admin settings' search and Escape in ${engine}`, async () => {
      const page = await open("/admin", engine, "light", WIDE);
      try {
        const search = page.getByRole("searchbox", {
          name: "Search admin settings",
        });
        const rows = page.locator("[data-slot=page-body] a[data-slot=item]");
        const all = await rows.count();
        // A row's other name finds it: "sso" is Identity providers' word, "mcp" Connectors'.
        await search.fill("mcp");
        await expectSettled(() => rows.count()).toBe(1);
        await expectSettled(() => rows.first().getAttribute("href")).toBe(
          "/admin/plugins",
        );
        // Every word must match; nothing left says so.
        await search.fill("mcp people");
        await expectSettled(() => rows.count()).toBe(0);
        await expectSettled(() => page.getByRole("status").count()).toBe(1);
        // Escape clears the search first, and stays on the page.
        await search.press("Escape");
        await expectSettled(() => rows.count()).toBe(all);
        await expectSettled(() => search.inputValue()).toBe("");
        expect(new URL(page.url()).pathname).toBe("/admin");
        // The window says where it is.
        expect(await page.title()).toBe("Admin settings · Settings · OpenBot");
        // Then Escape leaves Settings.
        await search.press("Escape");
        await page.waitForURL(`${ORIGIN}/`);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`every page starts right under its title in ${engine}, ${size.width}px`, async () => {
        // Whatever a page starts with (a titled section, a notice with today's own margin, the
        // person's row) sits at the top of the page's body: no margin of today's look counts.
        for (const path of [
          "/settings/every-bot",
          "/settings/notifications",
          "/settings/import",
          "/settings",
        ]) {
          const page = await open(path, engine, "light", size);
          try {
            const gap = await page.evaluate(() => {
              const body = document.querySelector("[data-slot=page-body]");
              const first = body?.firstElementChild;
              if (!body || !first) return null;
              return Math.round(
                first.getBoundingClientRect().top -
                  body.getBoundingClientRect().top,
              );
            });
            expect({ path, gap }).toEqual({ path, gap: 0 });
          } finally {
            await page.close();
          }
        }
      }, 60_000);

  for (const engine of engines)
    test(`the navigation marks only the current section in ${engine}`, async () => {
      // General's /settings is a prefix of every Settings page; only its own pages light it.
      const lit = {
        "/settings": ["General"],
        "/settings/notifications": ["Notifications"],
        "/settings/profile": ["General"],
        "/settings/help": ["General"],
        "/settings/components-gallery": ["General"],
        "/settings/setup": ["General"],
        "/settings/usage": ["Usage"],
        "/admin": ["Admin settings"],
        "/admin/plugins": ["Admin settings"],
      };
      for (const [path, names] of Object.entries(lit)) {
        const page = await open(path, engine, "light", WIDE);
        try {
          const current = await page
            .locator(
              "nav[aria-label=Settings] [aria-current=page] > span:first-of-type",
            )
            .allTextContents();
          expect({ path, current }).toEqual({ path, current: names });
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`General's own row, Help and Organization's count in ${engine}, ${size.width}px`, async () => {
        const phone = size.width === PHONE.width;
        const page = await open("/settings", engine, "light", size);
        try {
          // The person's row: initials in a 44px circle, the name at 16px/575, the address under it.
          const profile = page.locator(
            "[data-slot=page-body] a[data-pref=profile]",
          );
          await expectSettled(() => profile.getAttribute("href")).toBe(
            "/settings/profile",
          );
          await expectSettled(() => profile.textContent()).toContain(
            "avery@northstar.example",
          );
          const initials = await look(
            page,
            "[data-pref=profile] .profile-initials",
          );
          expect([initials.width, initials.height]).toEqual([44, 44]);
          await expectSettled(() =>
            page.locator("[data-pref=profile] .profile-initials").textContent(),
          ).toBe("AC");
          const name = await look(
            page,
            "[data-pref=profile] [data-slot=item-title]",
          );
          expect([name.size, name.weight]).toEqual(["16px", "575"]);
          // The next section, 29px under the row (22px on a phone).
          const below = await page.evaluate(() => {
            const row = document.querySelector("[data-pref=profile]");
            const next = row?.closest(
              "[data-slot=page-section]",
            )?.nextElementSibling;
            if (!row || !next) return null;
            return Math.round(
              next.getBoundingClientRect().top -
                row.getBoundingClientRect().bottom,
            );
          });
          expect(below).toBe(phone ? 22 : 29);

          // Help goes to Help.
          const help = page.locator("[data-slot=page-body] a[data-pref=help]");
          await expectSettled(() => help.getAttribute("href")).toBe(
            "/settings/help",
          );

          // Organization's count: the one invitation still waiting (the expired one isn't), in the
          // navigation on a desktop and in General's list on a phone.
          const organization = phone
            ? page.locator("[data-slot=page-body] a[data-pref=organization]")
            : page.locator(
                "nav[aria-label=Settings] [data-section=organization]",
              );
          const count = organization.getByRole("img", {
            name: "1 invitation waiting",
          });
          await expectSettled(() => count.isVisible()).toBe(true);
          await expectSettled(() => count.textContent()).toBe("1");

          // The profile row opens Your profile, under General.
          await profile.click();
          await page.waitForURL(`${ORIGIN}/settings/profile`);
          await expectSettled(() => page.title()).toBe(
            "Your profile · Settings · OpenBot",
          );
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    for (const gone of [false, true])
      test(`closing Settings gives focus back ${gone ? "to the page when its launcher is gone" : "to its launcher"} in ${engine}`, async () => {
        const page = await open("/", engine, "light", WIDE, "main");
        try {
          if (gone)
            await page.evaluate(() =>
              sessionStorage.setItem("launcher", "once"),
            );
          const launcher = page.getByRole("link", { name: "Open settings" });
          await launcher.focus();
          await launcher.press("Enter");
          await page.waitForURL(`${ORIGIN}/settings`);
          // Opening Settings puts focus on its title; Escape there leaves it.
          await expectSettled(() =>
            page.evaluate(() =>
              document.activeElement?.getAttribute("data-slot"),
            ),
          ).toBe("page-title");
          await page.keyboard.press("Escape");
          await page.waitForURL(`${ORIGIN}/`);
          // The launcher, drawn again, has focus; where it's gone, the first shown, non-inert
          // fallback (the message box, not the inert one) does.
          await expectSettled(() =>
            page.evaluate(
              () =>
                document.activeElement?.getAttribute("aria-label") ??
                document.activeElement?.textContent,
            ),
          ).toBe(gone ? "Message" : "Open settings");
        } finally {
          await page.close();
        }
      }, 60_000);

  /** The sections the navigation offers (wide), or General's list offers (phone), by id. */
  const SECTION_IDS = ["organization", "billing", "usage", "admin"];
  async function offered(page: Page, phone: boolean): Promise<string[]> {
    const selector = phone
      ? "[data-slot=page-body] a[data-pref]"
      : "nav[aria-label=Settings] [data-section]";
    const ids = await page
      .locator(selector)
      .evaluateAll((links) =>
        links.map(
          (link) =>
            link.getAttribute("data-section") ??
            link.getAttribute("data-pref") ??
            "",
        ),
      );
    return ids.filter((id) => SECTION_IDS.includes(id));
  }

  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`no section is offered that would send you back, in ${engine}, ${size.width}px`, async () => {
        // Organization and Billing need an organization (none in the personal edition), Admin
        // settings an admin: each page sends anybody else back to General, so offering it would
        // bounce. Usage counts runs on every OpenBot, token counts or not.
        const phone = size.width === PHONE.width;
        const cases: [string, string[]][] = [
          ["", ["organization", "billing", "usage", "admin"]],
          ["personal", ["usage", "admin"]],
          ["no-tokens", ["organization", "billing", "usage", "admin"]],
          ["alone", ["organization", "billing", "usage"]],
        ];
        for (const [as, sections] of cases) {
          const page = await open(
            as ? `/settings?as=${as}` : "/settings",
            engine,
            "light",
            size,
          );
          try {
            await expectSettled(() => offered(page, phone)).toEqual(sections);
          } finally {
            await page.close();
          }
        }
      }, 60_000);

  for (const engine of engines)
    test(`Setup, the gallery and Admin settings' rows and counts in ${engine}`, async () => {
      // An admin: Setup in Admin settings > Controls with what needs setup; none on General.
      let page = await open("/admin", engine, "light", WIDE);
      try {
        const setup = page.locator("[data-slot=page-body] a[data-pref=setup]");
        await expectSettled(() => setup.getAttribute("href")).toBe(
          "/settings/setup",
        );
        await expectSettled(() =>
          setup.locator("[data-slot=row-count]").textContent(),
        ).toBe("2 need setup");
        // Bots counts its Bots; Connectors the requests waiting.
        await expectSettled(() =>
          page
            .locator("a[data-pref=bot-admin] [data-slot=row-count]")
            .textContent(),
        ).toBe("6");
        await expectSettled(() =>
          page
            .locator("a[data-pref=plugins] [data-slot=row-count]")
            .textContent(),
        ).toBe("2 requests");
        // The design's Controls and Organization groups.
        const group = (title: string) =>
          page.evaluate((title) => {
            const section = [
              ...document.querySelectorAll("[data-slot=page-section]"),
            ].find(
              (one) =>
                one.querySelector("[data-slot=page-section-title]")
                  ?.textContent === title,
            );
            return [...(section?.querySelectorAll("a[data-pref]") ?? [])].map(
              (row) => row.getAttribute("data-pref"),
            );
          }, title);
        await expectSettled(() => group("Controls")).toEqual(["setup"]);
        await expectSettled(() => group("Organization")).toEqual([
          "people",
          "billing",
          "usage",
        ]);
      } finally {
        await page.close();
      }
      page = await open("/settings", engine, "light", WIDE);
      try {
        await expectSettled(() =>
          page.locator("[data-slot=page-body] a[data-pref=setup]").count(),
        ).toBe(0);
      } finally {
        await page.close();
      }

      // Somebody running OpenBot alone who isn't an admin: Setup on General, with the same count.
      page = await open("/settings?as=alone", engine, "light", WIDE);
      try {
        const setup = page.locator("[data-slot=page-body] a[data-pref=setup]");
        await expectSettled(() => setup.getAttribute("href")).toBe(
          "/settings/setup",
        );
        await expectSettled(() => setup.textContent()).toContain(
          "2 need setup",
        );
      } finally {
        await page.close();
      }

      // Help lists the Components gallery.
      page = await open("/settings/help", engine, "light", WIDE);
      try {
        await expectSettled(() =>
          page
            .getByRole("link", { name: "Components gallery" })
            .getAttribute("href"),
        ).toBe("/settings/components-gallery");
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines) {
    test(`a slow Settings page gets focus on its own heading in ${engine}`, async () => {
      const page = await open("/settings", engine, "light", WIDE);
      try {
        await page.evaluate(() => sessionStorage.setItem("delay-profile", "1"));
        await page.route(`${ORIGIN}/profile-ready`, async (route) => {
          // Let the next paint run before the new page is available.
          await page.evaluate(
            () =>
              new Promise<void>((done) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => done()),
                ),
              ),
          );
          await route.fulfill({ status: 204 });
        });
        await page
          .locator('[data-slot="page-body"] a[data-pref=profile]')
          .press("Enter");
        await page.waitForURL(`${ORIGIN}/settings/profile`);
        await expectSettled(() => page.title()).toBe(
          "Your profile · Settings · OpenBot",
        );
        await expectSettled(() =>
          page.locator('[data-slot="page-title"]:focus').count(),
        ).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);
    for (const size of [WIDE, PHONE]) {
      test(`the switch keeps its hit area when the checkmark appears in ${engine} at ${size.width}px`, async () => {
        const page = await open("/settings", engine, "dark", size);
        try {
          const toggle = page.getByRole("switch", { name: "Share usage data" });
          await toggle.scrollIntoViewIfNeeded();
          const hits = () =>
            toggle.evaluate((el) => {
              const box = el.getBoundingClientRect();
              const x = box.left + box.width / 2,
                y = box.top + box.height / 2;
              // Near all four edges, outside the painted 34 by 20 track.
              return [
                [0, -21],
                [0, 21],
                [-21, 0],
                [21, 0],
              ].map(([dx, dy]) =>
                el.contains(
                  document.elementFromPoint(x + (dx ?? 0), y + (dy ?? 0)),
                ),
              );
            });
          for (const checked of [true, false]) {
            await expectSettled(() => toggle.getAttribute("aria-checked")).toBe(
              String(checked),
            );
            await expectSettled(hits).toEqual([true, true, true, true]);
            await toggle.press("Space");
          }
          await expectSettled(() => toggle.getAttribute("aria-checked")).toBe(
            "true",
          );
        } finally {
          await page.close();
        }
      }, 120_000);
    }
  }

  for (const engine of engines)
    test(`Notifications draws the Proactivity switch, Morning brief and Checks across Bots in ${engine}`, async () => {
      const page = await open("/settings/notifications", engine, "light", WIDE);
      try {
        await expectSettled(() => page.title()).toBe(
          "Notifications · Settings · OpenBot",
        );
        await expectSettled(() =>
          page
            .getByRole("switch", { name: "Proactivity for all your Bots" })
            .count(),
        ).toBe(1);
        const hrefs = () =>
          page
            .locator("[data-slot=page-body] a[href]")
            .evaluateAll((links) =>
              links.map((link) => link.getAttribute("href")),
            );
        await expectSettled(hrefs).toEqual(
          expect.arrayContaining([
            "/settings/notifications/brief",
            "/settings/notifications/checks",
          ]),
        );
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`the plan entry draws the free runs as a ring in ${engine}`, async () => {
      const page = await open("/settings", engine, "light", WIDE);
      try {
        const entry = page.locator(".bot-rail [data-settings-opener=billing]");
        await expectSettled(() => entry.getAttribute("aria-description")).toBe(
          "212 of 500 free runs used",
        );
        // 212 of 500 is 42.4 of the ring, in the rail's 32px where the card's 20px and margins were.
        await expectSettled(() =>
          entry
            .locator(".runs-ring circle + circle")
            .getAttribute("stroke-dasharray"),
        ).toBe("42.4 100");
        const ring = await look(page, ".bot-rail .runs-ring");
        expect([ring.width, ring.height]).toEqual([32, 32]);
      } finally {
        await page.close();
      }
    }, 60_000);

  // A head's action (Usage's Export CSV) keeps the title in the page's column and the search where
  // it is on a page without one: it once pushed the title to x 496 against the column's 564.
  for (const engine of engines)
    test(`a Settings head keeps its title in its column, with an action or without, in ${engine}`, async () => {
      const wrong: string[] = [];
      for (const size of HEAD_SIZES) {
        const search: Record<string, number | null> = {};
        for (const path of ["/settings", "/admin", "/settings/usage/tokens"]) {
          const page = await open(path, engine, "light", size);
          try {
            if (path === "/settings/usage/tokens")
              await expectSettled(() =>
                page.locator("[data-slot=page-action]").count(),
              ).toBe(1);
            if (path === "/settings/usage/tokens" && size === WIDE) {
              // A classic scrollbar occupies the trailing gutter. It must neither
              // push the rows off the title nor take width from the column.
              const body = await drawnBox(
                page.locator("[data-slot=page-body]"),
              );
              const title = await drawnBox(
                page.locator("[data-slot=page-title]"),
              );
              const action = await drawnBox(
                page.locator("[data-slot=page-action]"),
              );
              const overflow = await page
                .locator("[data-slot=page-scroll]")
                .evaluate((view) => view.scrollWidth - view.clientWidth);
              expect(overflow).toBe(0);
              expect(body.width).toBe(688);
              expect(body.x).toBeCloseTo(title.x, 0);
              expect(body.x + body.width).toBeCloseTo(
                action.x + action.width,
                0,
              );
            }
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `head${path.replaceAll("/", "-")}-${engine}-${size.width}.png`,
                ),
              });
            for (const found of await headOverlaps(page, {
              scope: ".redesign-page",
              band: 150,
              titles: "[data-slot=page-title]",
            }))
              wrong.push(`${path} at ${size.width}: ${found}`);
            search[path] = await page.evaluate(() => {
              const box = document
                .querySelector(".redesign-page [data-slot=settings-search]")
                ?.getBoundingClientRect();
              return box ? Math.round(box.left) : null;
            });
          } finally {
            await page.close();
          }
        }
        expect({
          width: size.width,
          search: search["/settings/usage/tokens"],
        }).toEqual({ width: size.width, search: search["/settings"] });
      }
      expect(wrong).toEqual([]);
    }, 120_000);

  // A text box is the design's 88px (106 on a phone), not a one-line field's 40; what went wrong
  // and a delete are the settings page's danger colour, the delete filled with the canvas on it.
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        test(`text boxes and danger in ${engine}, ${theme}, ${size.width}px`, async () => {
          const phone = size.width === PHONE.width;
          const page = await open("/settings", engine, theme, size);
          try {
            const drawn = await page.evaluate(() => {
              const color = (value: string) => {
                const probe = document.createElement("span");
                probe.style.color = value;
                document.body.append(probe);
                const said = getComputedStyle(probe).color;
                probe.remove();
                return said;
              };
              const css = (selector: string) => {
                const element = document.querySelector(selector);
                return element ? getComputedStyle(element) : null;
              };
              const box = document
                .querySelector("textarea#instructions")
                ?.getBoundingClientRect();
              return {
                danger: color("var(--page-danger)"),
                canvas: color("var(--background)"),
                textBox: box ? Math.round(box.height) : null,
                textBoxEdge: css("textarea#instructions")?.borderTopColor,
                error: css("[data-slot=field-error]")?.color,
                fill: css("[data-button-variant=destructive]")?.backgroundColor,
                ink: css("[data-button-variant=destructive]")?.color,
              };
            });
            expect(drawn.textBox).toBe(phone ? 106 : 88);
            expect(drawn.danger).toBe(
              theme === "light" ? "rgb(178, 38, 54)" : "rgb(255, 152, 164)",
            );
            expect(drawn.textBoxEdge).toBe(drawn.danger);
            expect(drawn.error).toBe(drawn.danger);
            expect(drawn.fill).toBe(drawn.danger);
            expect(drawn.ink).toBe(drawn.canvas);
            if (shots) {
              await page
                .locator("textarea#instructions")
                .scrollIntoViewIfNeeded();
              await page.screenshot({
                path: join(
                  shots,
                  `text-box-${engine}-${theme}-${size.width}.png`,
                ),
              });
            }
          } finally {
            await page.close();
          }
        }, 60_000);

  // A phone's Settings list ends as the design's does: Switch organization, which lists the
  // person's organizations with the current one checked, then Sign out. Neither on a desktop,
  // where the rail's account menu holds them.
  for (const engine of engines)
    for (const size of [WIDE, PHONE])
      test(`the list's end, Switch organization and Sign out, in ${engine}, ${size.width}px`, async () => {
        const phone = size.width === PHONE.width;
        const page = await open("/settings", engine, "light", size);
        try {
          const switchRow = page.locator(
            "[data-slot=page-body] [data-pref=switch-organization]",
          );
          const signOut = page.getByRole("button", { name: "Sign out" });
          await expectSettled(() => switchRow.isVisible()).toBe(phone);
          await expectSettled(() => signOut.isVisible()).toBe(phone);
          if (!phone) return;
          // The two are the last rows of the list, Sign out last.
          const last = await page.evaluate(() => {
            const sections = [
              ...document.querySelectorAll(
                "[data-slot=page-body] [data-slot=page-section]",
              ),
            ].filter((section) => section.querySelector("[data-pref]"));
            return [
              ...(sections.at(-1)?.querySelectorAll("[data-pref]") ?? []),
            ].map((row) => row.getAttribute("data-pref"));
          });
          expect(last).toEqual(["switch-organization", "sign-out"]);
          // Drawn as the list's rows are: the same left edge and 48px pitch as Organization's.
          const rows = await page.evaluate(() =>
            ["organization", "switch-organization", "sign-out"].map((pref) => {
              const box = document
                .querySelector(`[data-slot=page-body] [data-pref=${pref}]`)
                ?.getBoundingClientRect();
              return box
                ? [Math.round(box.left), Math.round(box.height)]
                : null;
            }),
          );
          expect(rows).toEqual([rows[0], rows[0], rows[0]]);
          expect(rows[0]?.[1]).toBe(48);
          if (shots) {
            await switchRow.scrollIntoViewIfNeeded();
            await page.screenshot({
              path: join(shots, `mobileAccount-end-${engine}-390.png`),
            });
          }
          // Switch organization opens its own page, Northstar ticked.
          await switchRow.click();
          await page.waitForURL(`${ORIGIN}/settings/organizations`);
          const option = (id: string) =>
            page.locator(`[data-slot=page-body] [data-organization-id=${id}]`);
          await expectSettled(() =>
            option("default").getAttribute("aria-current"),
          ).toBe("true");
          // Choosing Personal switches the server to it, and the app lands at home there.
          await option("own").click();
          await page.waitForURL(`${ORIGIN}/`);
          // Back on the page, the one worked in now is Personal.
          await page.goBack();
          await page.waitForURL(`${ORIGIN}/settings/organizations`);
          await expectSettled(() =>
            option("own").getAttribute("aria-current"),
          ).toBe("true");
          await expectSettled(() =>
            option("default").getAttribute("aria-current"),
          ).toBe(null);
        } finally {
          await page.close();
        }
      }, 60_000);

  // Switch organization, the design's `organizations` page on a phone: the organizations, the one
  // worked in ticked and doing nothing, each other one a row that works in it; then, under the
  // current organization's name, Organization settings, Invite members (an admin of a shared one)
  // and Your invitations with how many wait. Back goes to General.
  for (const engine of engines)
    for (const theme of THEMES)
      test(`Switch organization's page in ${engine}, ${theme}, 390px`, async () => {
        const page = await open(
          "/settings/organizations",
          engine,
          theme,
          PHONE,
        );
        try {
          if (shots)
            await page.screenshot({
              path: join(shots, `organizations-${engine}-${theme}-390.png`),
            });
          expect(await broken(page)).toEqual({ sideways: false, cut: [] });
          await expectSettled(() =>
            page
              .getByRole("heading", { name: "Switch organization" })
              .isVisible(),
          ).toBe(true);
          const drawn = await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                "[data-slot=page-body] [data-slot=item]",
              ),
            ].map((row) => ({
              words: row.textContent?.trim(),
              tag: row.localName,
              current: row.getAttribute("aria-current"),
              height: Math.round(row.getBoundingClientRect().height),
              // Drawn as General's rows: the design's 15px at 535.
              weight: getComputedStyle(
                row.querySelector("[data-slot=item-title]") ?? row,
              ).fontWeight,
            })),
          );
          // In the design's own font, not a fallback drawn heavier.
          expect(
            await page.evaluate(() =>
              document.fonts.check("535 15px 'Inter Variable'"),
            ),
          ).toBe(true);
          expect(drawn.map((row) => row.weight)).toEqual(
            drawn.map(() => "535"),
          );
          expect(drawn.map(({ weight: _, ...row }) => row)).toEqual([
            { words: "Northstar", tag: "div", current: "true", height: 48 },
            { words: "Personal", tag: "button", current: null, height: 48 },
            {
              words: "Organization settings",
              tag: "a",
              current: null,
              height: 48,
            },
            { words: "Invite members", tag: "a", current: null, height: 48 },
            { words: "Your invitations1", tag: "a", current: null, height: 48 },
          ]);
          // The second list is under the organization's name.
          await expectSettled(() =>
            page
              .locator("[data-slot=page-body] [data-slot=page-section]")
              .nth(1)
              .getByText("Northstar", { exact: true })
              .isVisible(),
          ).toBe(true);
          // Back goes to General.
          await expectSettled(() =>
            page.locator(".settings-back").first().getAttribute("href"),
          ).toBe("/settings");
        } finally {
          await page.close();
        }
      }, 60_000);
});
