import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Sign in with Apple's button, in a real browser, in light and dark, wide and on a phone: on the
 * sign-in screen beside Google's, Microsoft's and Okta's, and behind Admin sign-in where an admin
 * requires SSO. And Admin's People page naming somebody who signed in with Apple. Drawn from
 * sign-in-with-apple.fixture.tsx, styled by the app's stylesheet.
 *
 * Apple's rules for a custom Sign in with Apple button (Human Interface Guidelines, Sign in with
 * Apple), measured on what the browser draws: a white fill with the logo and title both black, in
 * both themes and while hovered, focused or waiting on another button; never smaller than the
 * other buttons, at least 140 by 30, with at least a tenth of its height clear round it. And the
 * screen's own rules: the same height, width and corners as the buttons beside it, its logo in the
 * same column as theirs and its title centred as theirs are, and nothing scrolling sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/sign-in-with-apple-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-<theme>-<engine>-<width>.png. With
 * OPENBOT_APP_BEFORE=1 the screens are drawn as they were before Apple (no Apple offered) and only
 * photographed, for comparing against.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const before = process.env.OPENBOT_APP_BEFORE === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const PROVIDERS = before
  ? "google,microsoft,okta"
  : "google,apple,microsoft,okta";
const WHITE = "rgb(255, 255, 255)";
const BLACK = "rgb(0, 0, 0)";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "sign-in-with-apple.fixture.tsx")],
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
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  query: string,
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?${query}`, { waitUntil: "domcontentloaded" });
  if (query.startsWith("screen=people"))
    await page.getByText("Sam Ortiz").waitFor();
  else await page.getByRole("heading", { name: /^Sign in to / }).waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file), fullPage: true });
}

/** The Apple button's colours as drawn: its fill, its title, its logo, its outline and its opacity. */
function appleColours(page: Page) {
  return page.evaluate(() => {
    const apple = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Continue with Apple",
    );
    const logo = apple?.querySelector("[data-provider-mark=apple] path");
    if (!apple || !logo) throw new Error("no Apple button with its logo");
    const style = getComputedStyle(apple);
    return {
      fill: style.backgroundColor,
      title: style.color,
      logo: getComputedStyle(logo).fill,
      outline: style.borderTopColor,
      // The outline of the Google button beside it.
      besideOutline: [...document.querySelectorAll("button")]
        .filter((button) => button.textContent === "Continue with Google")
        .map((button) => getComputedStyle(button).borderTopColor)[0],
      opacity: style.opacity,
    };
  });
}

/** Every sign-in button: its box, its title's box and its logo's box, by its title. */
function buttons(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          }
        : null;
    };
    return [...document.querySelectorAll("button")]
      .filter((button) => button.textContent?.startsWith("Continue with "))
      .filter((button) => button.offsetParent !== null)
      .map((button) => {
        const [mark, title] = [...button.children];
        // The logo as drawn: Apple's path, the others' whole mark.
        const drawn = mark?.matches("[data-provider-mark=apple]")
          ? mark.querySelector("path")
          : mark;
        return {
          title: button.textContent ?? "",
          button: box(button),
          label: box(title),
          mark: box(mark),
          drawn: box(drawn),
          radius: getComputedStyle(button).borderTopLeftRadius,
        };
      });
  });
}

/** Whether the page scrolls sideways. */
function sideways(page: Page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth > innerWidth ||
      document.body.scrollWidth > innerWidth,
  );
}

describe.skipIf(!asked)("Sign in with Apple's button", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `${theme}-${engine}-${window.width}`;

        test(`on the sign-in screen it is white with a black logo and title, and lines up with the others, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(
            engine,
            theme,
            window,
            `screen=sign&providers=${PROVIDERS}`,
          );
          await shoot(page, `sign-${where}.png`);
          expect(await sideways(page)).toBe(false);
          const drawn = await buttons(page);
          if (before) {
            expect(drawn.map((one) => one.title)).toEqual([
              "Continue with Google",
              "Continue with Microsoft",
              "Continue with Okta",
            ]);
            await page.close();
            return;
          }
          expect(drawn.map((one) => one.title)).toEqual([
            "Continue with Google",
            "Continue with Apple",
            "Continue with Microsoft",
            "Continue with Okta",
          ]);

          // White, with the logo and title black, in both themes, outlined as the buttons beside it.
          const colours = await appleColours(page);
          expect(colours).toMatchObject({
            fill: WHITE,
            title: BLACK,
            logo: BLACK,
            opacity: "1",
          });
          expect(colours.outline).toBe(colours.besideOutline ?? "");

          // The same box as the others, never smaller, and at least Apple's 140 by 30.
          const google = drawn[0] as (typeof drawn)[number];
          const apple = drawn[1] as (typeof drawn)[number];
          for (const one of drawn) {
            expect(one.button?.height).toBe(google.button?.height);
            expect(one.button?.width).toBe(google.button?.width);
            expect(one.button?.left).toBe(google.button?.left);
            expect(one.radius).toBe(google.radius);
          }
          expect(apple.button?.width ?? 0).toBeGreaterThanOrEqual(140);
          expect(apple.button?.height ?? 0).toBeGreaterThanOrEqual(30);
          // A tenth of its height clear above and below it.
          const height = apple.button?.height ?? 0;
          const above = drawn[0]?.button?.bottom ?? 0;
          const below = drawn[2]?.button?.top ?? 0;
          expect((apple.button?.top ?? 0) - above).toBeGreaterThanOrEqual(
            height / 10,
          );
          expect(below - (apple.button?.bottom ?? 0)).toBeGreaterThanOrEqual(
            height / 10,
          );
          // Its title centred as the others' are.
          const middle = (b: { left: number; right: number } | null) =>
            b ? (b.left + b.right) / 2 : Number.NaN;
          expect(Math.abs(middle(apple.label) - middle(google.label))).toBe(0);
          // Its logo in the same column as the others', and about as tall as Google's G.
          expect(
            Math.abs(middle(apple.mark) - middle(google.mark)),
          ).toBeLessThan(0.5);
          expect(apple.mark?.width).toBe(google.mark?.width);
          expect(apple.drawn?.height ?? 0).toBeGreaterThan(14);
          expect(apple.drawn?.height ?? 0).toBeLessThanOrEqual(18);
          // The logo file is as tall as the inside of the button, as Apple asks.
          expect(apple.mark?.height ?? 0).toBeGreaterThanOrEqual(height - 2);

          // Hovered, it keeps its colours.
          await page
            .getByRole("button", { name: "Continue with Apple" })
            .hover();
          await still(page);
          expect(await appleColours(page)).toMatchObject({
            fill: WHITE,
            title: BLACK,
            logo: BLACK,
          });
          await shoot(page, `sign-hover-${where}.png`);

          // Focused from the keyboard, it keeps them too.
          await page.mouse.move(0, 0);
          await page.keyboard.press("Tab");
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe("Continue with Apple");
          await still(page);
          expect(await appleColours(page)).toMatchObject({
            fill: WHITE,
            title: BLACK,
            logo: BLACK,
          });

          // Waiting while another button opens its sign-in, it is never dimmed to grey.
          await page.evaluate(() => {
            for (const button of document.querySelectorAll("button"))
              button.setAttribute("disabled", "");
          });
          await still(page);
          expect(await appleColours(page)).toMatchObject({
            fill: WHITE,
            title: BLACK,
            logo: BLACK,
            opacity: "1",
          });
          await page.close();
        }, 60_000);

        test(`behind Admin sign-in, where an admin requires SSO, it is the same button, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(
            engine,
            theme,
            window,
            `screen=sign&sso=required&providers=${PROVIDERS}`,
          );
          await page.getByText("Admin sign-in").click();
          // Opened, the screen centres again, which can put a button under the pointer.
          await page.mouse.move(0, 0);
          await still(page);
          await shoot(page, `sign-admin-${where}.png`);
          expect(await sideways(page)).toBe(false);
          if (before) {
            await page.close();
            return;
          }
          await page
            .getByRole("button", { name: "Continue with Apple" })
            .waitFor();
          expect(await appleColours(page)).toMatchObject({
            fill: WHITE,
            title: BLACK,
            logo: BLACK,
          });
          const drawn = await buttons(page);
          for (const one of drawn) {
            expect(one.button?.height).toBe(drawn[0]?.button?.height);
            expect(one.button?.width).toBe(drawn[0]?.button?.width);
          }
          await page.close();
        }, 60_000);

        test(`People names somebody who signed in with Apple as Apple, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, "screen=people");
          await shoot(page, `people-${where}.png`);
          expect(await sideways(page)).toBe(false);
          const row = await page.evaluate(
            () =>
              [...document.querySelectorAll("[data-slot=item-description]")]
                .map((element) => element.textContent ?? "")
                .find((text) => text.startsWith("sam@")) ?? "",
          );
          if (!before) {
            expect(row).toContain("Apple · last signed in");
            expect(row).not.toContain("apple ·");
          }
          await page.close();
        }, 60_000);
      }
});
