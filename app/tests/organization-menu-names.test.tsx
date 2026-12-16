import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * An organization's name reads whole in the account menu's organization switcher, and the switcher
 * and Help answer a click.
 *
 * Seen in an end-to-end test: the menu's row read "Ana Lindqvist's organizati..." with nothing to
 * show the rest. The menu was exactly as wide as the account row, so at the sidebar's narrowest a
 * person's own organization was cut. The menu now grows to its words, up to a limit and never past
 * the window, and a name still cut reads whole in a tooltip, on hover and when the row is
 * highlighted from the keyboard, as the account row's own tooltip does.
 *
 * The organizations moved from the menu's own list into a submenu, the switcher, which the
 * organization row opens; the person's own one reads "Personal" there. A pointer that moves from the
 * row onto a choice in the switcher must not close it on the way, which happy-dom cannot tell (it
 * lays nothing out), so the clicks are checked here.
 *
 * Rendered in a real Chromium, because where text is cut is the browser's layout to decide. The menu
 * is the real account row, organization row, switcher and Help with the app's stylesheet, opened
 * from the account's avatar at the foot of the sidebar's strip, as the strip opens it: to the
 * avatar's right, in a wide window, a narrow one, and a phone's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/organization-menu-names.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the open menu with a short and a long name, and the
 * tooltip, in Chromium and WebKit, light and dark, in each of those windows, as
 * organization-menu-<engine>-<theme>-<window>.png and organization-menu-...-tooltip.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

/** A wide window, a window narrow enough for the sidebar's sheet, and a phone's. */
const WINDOWS = [1440, 700, 390] as const;
/** An organization's name as long as the one seen cut. */
const ORGANIZATION = "Ana Lindqvist's organization";
/** Too long for the menu in any window: the menu stops at 24rem. */
const LONG_ORGANIZATION =
  "Alexandria Montgomery-Fitzwilliam's organization for northern research";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "organization-menu-names.fixture.tsx")],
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

let browser: Browser;
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // The menu and the tooltip are drawn only once open, so the classes are read from their source.
  const sources = [
    "components/ui/tooltip.tsx",
    "components/ui/dropdown-menu.tsx",
    "components/ui/sidebar.tsx",
    "components/app-sidebar/account-label.tsx",
    "components/app-sidebar/help-menu.tsx",
    "components/organizations/organization-avatar.tsx",
    "components/layout/openbot-version.tsx",
    "components/layout/strip.tsx",
    "components/organizations/organization-menu.tsx",
    "../tests/organization-menu-names.fixture.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`{}]+/),
  );
  css = await stylesheet([...new Set(sources)].sort());
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

type Look = {
  /** The window's width; the strip sits at its left edge. */
  window?: number;
  also?: string[];
  /** The stored name of the person's own organization, when not the one OpenBot gives it. */
  own?: string;
  theme?: "light" | "dark";
  /** Another browser to draw it in, for the screenshots. */
  on?: Browser;
};

/** The strip's account avatar, styled, for a person who shares `organization` too. */
async function open(
  organization: string,
  { window = 1440, also = [], own, theme = "light", on = browser }: Look = {},
): Promise<Page> {
  const page = await on.newPage({
    viewport: { width: window, height: 520 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/menu.js"></script></body></html>`,
      });
    if (path === "/menu.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  const query = new URLSearchParams({ organization });
  for (const name of also) query.append("also", name);
  if (own !== undefined) query.set("own", own);
  await page.goto(`${ORIGIN}/?${query}`);
  await page.addStyleTag({ content: css });
  await avatar(page).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** The account's avatar at the strip's foot, named for the person and where they work. */
function avatar(page: Page) {
  return page.getByRole("button", { name: "Sam Rivera, Acme" });
}

/** Open the account menu and, from its organization row, the switcher. */
async function openSwitcher(page: Page) {
  await avatar(page).click();
  await page.locator('[data-slot="organization-switcher"]').click();
  await row(page, "Acme").waitFor();
}

/** The switcher's row for `name`. */
function row(page: Page, name: string) {
  return page.locator('[role="menuitemradio"]').filter({ hasText: name });
}

/** Whether the row's name is cut, and where the menu sits in the window. */
async function measured(page: Page, name: string) {
  return row(page, name).evaluate((item, name) => {
    const line = [...item.querySelectorAll<HTMLElement>("span")].find(
      (span) => span.children.length === 0 && span.textContent === name,
    ) as HTMLElement;
    const menu = item.closest('[role="menu"]') as HTMLElement;
    const box = menu.getBoundingClientRect();
    return {
      cut: line.scrollWidth > line.clientWidth,
      menuInsideWindow: box.left >= 0 && box.right <= window.innerWidth,
    };
  }, name);
}

/**
 * From the keyboard: onto the avatar, open its menu, and into the switcher from the organization
 * row, which is the menu's first item. Acme, the first choice, is then highlighted.
 */
async function keyboardToSwitcher(page: Page) {
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page
    .locator('[data-slot="organization-switcher"]')
    .and(page.locator(":focus"))
    .waitFor();
  await page.keyboard.press("ArrowRight");
  await row(page, "Acme").and(page.locator(":focus")).waitFor();
}

/** What a choice in the menu left on the window (see the fixture). */
function chosen(page: Page) {
  return page.evaluate(() => {
    const kept = window as unknown as {
      __switchedTo?: string;
      __newOrganization?: boolean;
    };
    return {
      switchedTo: kept.__switchedTo ?? null,
      newOrganization: kept.__newOrganization ?? false,
    };
  });
}

/** What the tooltip says, once one shows; null when none shows. */
async function tooltip(page: Page): Promise<string | null> {
  // The open one: the avatar's own tooltip, from its keyboard focus, can still be fading out.
  const popup = page.locator('[data-slot="tooltip-content"][data-open]');
  try {
    // clock: a look for something that may not come, so it stops looking after this long.
    await popup.waitFor({ state: "visible", timeout: 3_000 });
  } catch {
    return null;
  }
  return popup.innerText();
}

describe.skipIf(!asked)("an organization's name in the account menu", () => {
  for (const window of WINDOWS) {
    test(`in a ${window}px window, ${ORGANIZATION} reads whole`, async () => {
      const page = await open(ORGANIZATION, { window });
      try {
        await openSwitcher(page);
        await row(page, ORGANIZATION).waitFor();
        expect(await measured(page, ORGANIZATION)).toEqual({
          cut: false,
          menuInsideWindow: true,
        });
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  for (const window of [WINDOWS[0], WINDOWS[2]]) {
    test(`in a ${window}px window, a name still cut reads whole on hover`, async () => {
      const page = await open(LONG_ORGANIZATION, { window });
      try {
        await openSwitcher(page);
        await row(page, LONG_ORGANIZATION).waitFor();
        expect(await measured(page, LONG_ORGANIZATION)).toEqual({
          cut: true,
          menuInsideWindow: true,
        });
        await row(page, LONG_ORGANIZATION).hover();
        expect(await tooltip(page)).toBe(LONG_ORGANIZATION);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`in a ${window}px window, a name still cut reads whole when the keyboard highlights its row`, async () => {
      const page = await open(LONG_ORGANIZATION, { window });
      try {
        // Onto the avatar, open its menu, into the switcher, and down from Acme to the next one.
        await keyboardToSwitcher(page);
        await page.keyboard.press("ArrowDown");
        const highlighted = row(page, LONG_ORGANIZATION);
        // The menu highlights a row by giving it focus.
        await highlighted.and(page.locator(":focus")).waitFor();
        expect(await tooltip(page)).toBe(LONG_ORGANIZATION);
        // The row's own name for assistive technology is the whole name: cutting it is only paint.
        await expectSettled(() => highlighted.textContent()).toBe(
          LONG_ORGANIZATION,
        );

        // On to the next row, and the tooltip goes with the highlight.
        await page.keyboard.press("ArrowDown");
        await page
          .locator('[data-slot="tooltip-content"]')
          .filter({ hasText: LONG_ORGANIZATION })
          .waitFor({ state: "hidden" });
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  test("a name that reads whole offers no tooltip", async () => {
    const page = await open(ORGANIZATION, { window: WINDOWS[2] });
    try {
      await openSwitcher(page);
      await row(page, ORGANIZATION).hover();
      expect(await tooltip(page)).toBeNull();
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const window of [WINDOWS[0], WINDOWS[2]]) {
    test(`in a ${window}px window, a click in the switcher chooses, and the person's own organization reads Personal`, async () => {
      const page = await open(ORGANIZATION, { window });
      try {
        await avatar(page).click();
        // The organization row sits under its label, between two dividers.
        const around = await page
          .locator('[data-slot="organization-switcher"]')
          .evaluate((row) => {
            const group = row.closest('[role="group"]') as HTMLElement;
            const label = document.getElementById(
              group.getAttribute("aria-labelledby") ?? "",
            );
            return {
              label: label?.textContent,
              before: group.previousElementSibling?.getAttribute("role"),
              after: group.nextElementSibling?.getAttribute("role"),
            };
          });
        expect(around).toEqual({
          label: "Current organization",
          before: "separator",
          after: "separator",
        });
        await page.keyboard.press("Escape");
        await openSwitcher(page);
        await expectSettled(() =>
          page.locator('[role="menuitemradio"]').allTextContents(),
        ).toEqual(["Acme", ORGANIZATION, "Personal"]);
        // Each with its avatar: initials in a square, and the person's own, round, for Personal.
        const avatars = await page
          .locator('[role="menuitemradio"] [data-slot="organization-avatar"]')
          .evaluateAll((all) =>
            all.map((one) => ({
              initials: getComputedStyle(one, "::before").content,
              // A circle's corners reach half its width (Tailwind's rounded-full computes to an
              // enormous radius); a square's stay under it.
              round:
                Number.parseFloat(getComputedStyle(one).borderRadius) >=
                (one as HTMLElement).offsetWidth / 2,
              // Its laid-out width, not its box mid-way through the menu scaling in.
              width: (one as HTMLElement).offsetWidth,
            })),
          );
        expect(avatars).toEqual([
          { initials: '"A"', round: false, width: 24 },
          { initials: '"AL"', round: false, width: 24 },
          { initials: '"SR"', round: true, width: 24 },
        ]);
        // The pointer crosses from the organization row onto the choice: the switcher stays open.
        await row(page, ORGANIZATION).click();
        expect(await chosen(page)).toEqual({
          switchedTo: "org_tested",
          newOrganization: false,
        });
        await page.getByRole("menu").first().waitFor({ state: "hidden" });

        await openSwitcher(page);
        await page.getByRole("menuitem", { name: "New organization" }).click();
        expect((await chosen(page)).newOrganization).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`in a ${window}px window, Help opens on a click and says the version`, async () => {
      const page = await open(ORGANIZATION, { window });
      try {
        await avatar(page).click();
        // At least 16rem wide, wider than the avatar row it used to match.
        const width = await page
          .getByRole("menu")
          .evaluate((menu) => (menu as HTMLElement).offsetWidth);
        expect(width).toBeGreaterThanOrEqual(256);
        await page.getByRole("menuitem", { name: "Help" }).click();
        const item = page.getByRole("menuitem", {
          name: "Get troubleshooting logs",
        });
        await item.waitFor();
        await item.hover();
        await expectSettled(() => item.isVisible()).toBe(true);
        await expectSettled(() =>
          page.locator('[data-slot="help-version"]').innerText(),
        ).toContain("v1.0.2");
        const box = await page
          .locator('[data-slot="help-version"]')
          .evaluate((line) => {
            const menu = line.closest('[role="menu"]') as HTMLElement;
            const rect = menu.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= globalThis.innerWidth;
          });
        expect(box).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  /*
   * Seen on OpenBot Cloud: a person's own organization was named after their company by the
   * sign-up ("CopilotKit", from their address's domain). OpenBot called it "Personal" and the
   * CopilotKit dashboard called it "CopilotKit", beside the company's own, so one organization
   * read as two. A name the person's own organization carries, other than the one it is given,
   * now shows beside "Personal".
   */
  test("the person's own organization keeps a name it was given elsewhere beside Personal", async () => {
    const page = await open(ORGANIZATION, {
      window: WINDOWS[0],
      own: "CopilotKit",
    });
    try {
      await openSwitcher(page);
      await expectSettled(() =>
        page.locator('[role="menuitemradio"]').allTextContents(),
      ).toEqual(["Acme", ORGANIZATION, "Personal · CopilotKit"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test.skipIf(!shots)(
    "screenshots of a named own organization in Chromium and WebKit, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      const { webkit } = await import("playwright-core");
      const engines: [string, Browser][] = [
        ["chromium", browser],
        ["webkit", await (webkit as BrowserType).launch()],
      ];
      try {
        for (const [engine, on] of engines)
          for (const theme of ["light", "dark"] as const)
            for (const window of [WINDOWS[0], WINDOWS[2]]) {
              const page = await open(ORGANIZATION, {
                window,
                own: "CopilotKit",
                theme,
                on,
              });
              try {
                await openSwitcher(page);
                await row(page, "Personal · CopilotKit").waitFor();
                await page.screenshot({
                  path: join(
                    shots,
                    `organization-menu-own-named-${engine}-${theme}-${window}.png`,
                  ),
                  clip: {
                    x: 0,
                    y: 0,
                    width: Math.min(window, 820),
                    height: 520,
                  },
                  animations: "disabled",
                });
              } finally {
                await page.close();
              }
            }
      } finally {
        await engines[1]?.[1].close();
      }
    },
    240_000,
  );

  test.skipIf(!shots)(
    "screenshots in Chromium and WebKit, light and dark, wide and narrow",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      const { webkit } = await import("playwright-core");
      const engines: [string, Browser][] = [
        ["chromium", browser],
        ["webkit", await (webkit as BrowserType).launch()],
      ];
      try {
        for (const [engine, on] of engines)
          for (const theme of ["light", "dark"] as const)
            for (const window of WINDOWS) {
              const page = await open(ORGANIZATION, {
                window,
                also: [LONG_ORGANIZATION],
                theme,
                on,
              });
              try {
                const name = `organization-menu-${engine}-${theme}-${window}`;
                await openSwitcher(page);
                // The pointer stays on the organization row: leaving the menus would close the switcher.
                await row(page, LONG_ORGANIZATION).waitFor();
                const clip = {
                  x: 0,
                  y: 0,
                  width: Math.min(window, 820),
                  height: 520,
                };
                await page.screenshot({
                  path: join(shots, `${name}.png`),
                  clip,
                  animations: "disabled",
                });
                await row(page, LONG_ORGANIZATION).hover();
                if (await tooltip(page))
                  await page.screenshot({
                    path: join(shots, `${name}-tooltip.png`),
                    clip,
                    // As it rests, not partway through fading in.
                    animations: "disabled",
                  });
              } finally {
                await page.close();
              }
              // And from the keyboard: onto the avatar, open its menu, down to the long name.
              const keyboard = await open(ORGANIZATION, {
                window,
                also: [LONG_ORGANIZATION],
                theme,
                on,
              });
              try {
                await keyboardToSwitcher(keyboard);
                await keyboard.keyboard.press("ArrowDown");
                await keyboard.keyboard.press("ArrowDown");
                await keyboard.keyboard.press("ArrowDown");
                await row(keyboard, LONG_ORGANIZATION)
                  .and(keyboard.locator(":focus"))
                  .waitFor();
                if (await tooltip(keyboard))
                  await keyboard.screenshot({
                    path: join(
                      shots,
                      `organization-menu-${engine}-${theme}-${window}-keyboard.png`,
                    ),
                    clip: {
                      x: 0,
                      y: 0,
                      width: Math.min(window, 820),
                      height: 520,
                    },
                    animations: "disabled",
                  });
              } finally {
                await keyboard.close();
              }
            }
      } finally {
        await engines[1]?.[1].close();
      }
    },
    240_000,
  );
});
