import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { addStyle } from "./page-style";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A private sign-in handed to the person, in a real browser, in the app's stylesheet: the card in
 * the conversation, its dialog, and the Bot's browser opened beside the conversation. Heidi's
 * HubSpot account signs in with Google (8 December): the request was taken over, "Open the Bot's
 * browser" left the conversation, and once the request's time passed the card had nothing to press.
 * sign-in-take-over.test.tsx holds the behaviour; this drives it with a real mouse.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/sign-in-take-over-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as sign-in-take-over-<step>-<engine>-<theme>-<width>.png.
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
const WIDTHS = {
  desktop: { width: 1100, height: 760 },
  phone: { width: 390, height: 844 },
} as const;
const GOOGLE =
  "app-na2.hubspot.com signs you in with Google. Take over to finish signing in there.";
const REFUSED =
  "The site still shows a password field, so the login was probably not accepted.";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "sign-in-take-over.fixture.tsx")],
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

async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

async function open(
  engine: string,
  theme: "light" | "dark",
  width: keyof typeof WIDTHS,
  state: "login" | "taken" | "refused" | "fresh" | "ended" | "back" | "app",
  /** A phone's touch screen: taps, not a mouse. */
  touch = false,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WIDTHS[width],
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 3 } : {}),
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // The live screen's socket connects and sends no frame.
  await page.routeWebSocket(/.*/, () => {});
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/sign-in-take-over.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/sign-in-take-over.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?state=${state}&theme=${theme}`);
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `sign-in-take-over-${step}-${name}.png`),
  });
}

/**
 * The Bot's browser open full size with the person at its wheel, the sign-in dialog gone and the conversation still
 * where it was: "I've signed in" is on the screen itself.
 */
async function driving(page: Page, name: string, step: string) {
  const screen = page.getByRole("dialog", { name: "The Bot's screen" });
  await screen.getByRole("button", { name: "I've signed in" }).waitFor();
  await page
    .getByRole("dialog", { name: /^Sign in to / })
    .waitFor({ state: "hidden" });
  await style(page);
  await shoot(page, step, name);
  // The conversation stays.
  expect(new URL(page.url()).pathname).toBe("/");
  await expectSettled(() => page.getByText("The Bot's own page").count()).toBe(
    0,
  );
  await expectSettled(() => page.getByText("Sign in by hand").count()).toBe(0);
  return screen;
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

describe.concurrent.skipIf(!asked)(
  "A private sign-in handed to the person",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const width of ["desktop", "phone"] as const) {
          const name = `${engine}-${theme}-${width}`;

          test(`a sign-in the Bot's connected app made unneeded reads as that, with nothing to press, in ${name}`, async () => {
            const page = await open(engine, theme, width, "app");
            try {
              await page.getByText("No sign-in needed").waitFor({
                timeout: 15_000,
              });
              await style(page);
              await shoot(page, "connected-app", name);
              expect(await sideways(page)).toBe(false);
              await expectSettled(() =>
                page.getByText("Sign-in did not complete").count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Open private sign-in" })
                  .count(),
              ).toBe(0);
            } finally {
              await page.close();
            }
          }, 90_000);

          test(`taken over for Google: the card keeps its control, and the Bot's browser opens beside the conversation, in ${name}`, async () => {
            const page = await open(engine, theme, width, "taken");
            try {
              const openForm = page.getByRole("button", {
                name: "Open private sign-in",
              });
              await openForm.waitFor({ timeout: 15_000 });
              await style(page);
              await shoot(page, "card", name);
              expect(await sideways(page)).toBe(false);

              await openForm.click();
              const dialog = page.getByRole("dialog");
              await dialog
                .getByRole("button", { name: "I've signed in" })
                .waitFor();
              await style(page);
              await shoot(page, "dialog", name);
              await expectSettled(() => dialog.getByText(GOOGLE).count()).toBe(
                1,
              );
              for (const control of [
                "Cancel",
                "Open the Bot's browser",
                "I've signed in",
              ])
                await expectSettled(() =>
                  dialog.getByRole("button", { name: control }).isVisible(),
                ).toBe(true);

              await dialog
                .getByRole("button", { name: "Open the Bot's browser" })
                .click();
              await driving(page, name, "browser-open");
            } finally {
              await page.close();
            }
          }, 90_000);

          /*
           * Sam (10 December, OpenBot Desktop): "Take over to sign in" went to a step of its own, and from there to a
           * small picture with "Take control" still to press. One press now: the Bot's browser full size, the person
           * at its wheel, and "I've signed in" on it.
           */
          test(`Take over to sign in opens the Bot's browser full size with the person at the wheel, in ${name}`, async () => {
            const page = await open(engine, theme, width, "login");
            try {
              const openForm = page.getByRole("button", {
                name: "Open private sign-in",
              });
              await openForm.click({ timeout: 15_000 });
              const dialog = page.getByRole("dialog");
              await dialog.getByLabel("Password").waitFor();
              await style(page);
              await shoot(page, "login", name);
              await dialog
                .getByRole("button", { name: "Take over to sign in" })
                .click();
              const screen = await driving(page, name, "taken-over");
              // Saying so there hands the wheel back, which finishes the sign-in, and goes back to the conversation.
              await screen
                .getByRole("button", { name: "I've signed in" })
                .click();
              await screen.waitFor({ state: "hidden" });
              await page
                .getByRole("complementary", { name: "Computer" })
                .getByRole("button", { name: "Take control" })
                .waitFor();
              await style(page);
              await shoot(page, "handed-back", name);
            } finally {
              await page.close();
            }
          }, 90_000);

          test(`a refused login is said once in the dialog, in ${name}`, async () => {
            const page = await open(engine, theme, width, "refused");
            try {
              await page
                .getByRole("button", { name: "Open private sign-in" })
                .click({ timeout: 15_000 });
              const dialog = page.getByRole("dialog");
              await dialog.getByLabel("Password").waitFor();
              // Styled before the press: unstyled, the dialog's inert layer lies over its buttons.
              await style(page);
              await dialog.getByLabel("Password").fill("wrong-password");
              await dialog.getByRole("button", { name: /^Sign in$/ }).click();
              // The refusal under the form comes back with the submit. The request already carries the
              // same words as its outcome, so a second copy over the form would be drawn by then.
              await dialog.locator("form").getByRole("alert").waitFor();
              await style(page);
              await shoot(page, "refused", name);
              await expectSettled(() => dialog.getByText(REFUSED).count()).toBe(
                1,
              );
            } finally {
              await page.close();
            }
          }, 90_000);

          /*
           * W.build's Outlook sign-in (9 December): nothing refused yet, the person presses Sign in, the
           * server refuses and keeps the refusal as the request's outcome. The dialog showed it twice,
           * over the form and under it. Pressed again, and left open past a poll, it is still once.
           */
          test(`a first refusal is said once, however often it is pressed and read again, in ${name}`, async () => {
            const page = await open(engine, theme, width, "fresh");
            try {
              await page
                .getByRole("button", { name: "Open private sign-in" })
                .click({ timeout: 15_000 });
              const dialog = page.getByRole("dialog");
              await dialog.getByLabel("Password").waitFor();
              await style(page);
              await shoot(page, "fresh-before", name);
              for (const attempt of [1, 2]) {
                await dialog.getByLabel("Password").fill(`wrong-${attempt}`);
                await dialog.getByRole("button", { name: /^Sign in$/ }).click();
                await dialog.getByText(REFUSED).first().waitFor();
                await dialog
                  .getByRole("button", { name: /^Sign in$/ })
                  .waitFor();
                // Past the form's own poll of the request, which brings the outcome back.
                await page.waitForTimeout(3_500);
                await expectSettled(() =>
                  dialog.getByText(REFUSED).count(),
                ).toBe(1);
                await expectSettled(() =>
                  dialog.getByRole("alert").count(),
                ).toBe(1);
              }
              await style(page);
              await shoot(page, "fresh-refused", name);
            } finally {
              await page.close();
            }
          }, 90_000);

          /*
           * THE WAY BACK FROM A TAKE-OVER. Taking over was a one-way door: once pressed, the person
           * could only sign in by hand or cancel. Here they take over, go back, and sign in on the
           * private form after all, on a phone's touch screen with taps and on a desktop with a mouse.
           */
          test(`a take-over goes back to the private sign-in, which then signs in, in ${name}`, async () => {
            const touch = width === "phone";
            const page = await open(engine, theme, width, "back", touch);
            const press = (target: ReturnType<Page["getByRole"]>) =>
              touch ? target.tap() : target.click();
            const presses = () =>
              page.evaluate(
                () =>
                  (window as unknown as { signInPresses: string[] })
                    .signInPresses,
              );
            try {
              const openForm = page.getByRole("button", {
                name: "Open private sign-in",
              });
              await openForm.waitFor({ timeout: 15_000 });
              await style(page);
              await press(openForm);
              const dialog = page.getByRole("dialog");
              await dialog.getByLabel("Password").waitFor();
              await style(page);
              await press(
                dialog.getByRole("button", { name: "Take over to sign in" }),
              );

              // One press into the Bot's browser (#3444); the way back is on that screen, beside why they hold it.
              const screen = await driving(page, name, "back-taken-over");
              const back = screen.getByRole("button", {
                name: "Back to private sign-in",
              });
              await expectSettled(() => back.isVisible()).toBe(true);
              await expectSettled(() =>
                screen
                  .getByRole("button", { name: "I've signed in" })
                  .isVisible(),
              ).toBe(true);
              expect(await sideways(page)).toBe(false);

              // Back: the screen closes, and the private sign-in opens again at the login.
              await press(back);
              await screen.waitFor({ state: "hidden" });
              await dialog.getByLabel("Password").waitFor();
              await style(page);
              await shoot(page, "back-form-again", name);
              await expectSettled(() =>
                dialog.getByRole("button", { name: "I've signed in" }).count(),
              ).toBe(0);
              expect(await sideways(page)).toBe(false);

              await dialog
                .getByRole("textbox", { name: "Username or email" })
                .fill("me@example.com");
              await dialog.getByLabel("Password").fill("the-password");
              await press(dialog.getByRole("button", { name: /^Sign in$/ }));
              await page.getByLabel("Password").waitFor({ state: "detached" });
              await style(page);
              await shoot(page, "back-signed-in", name);
              expect(await presses()).toEqual([
                "take-over",
                "back-to-form",
                "submit",
              ]);
            } finally {
              await page.close();
            }
          }, 90_000);

          test(`a sign-in no longer open says it ended, with nothing left waiting, in ${name}`, async () => {
            const page = await open(engine, theme, width, "ended");
            try {
              // Once the card has read the list, a request that is no longer open ends it.
              await page
                .getByText("Sign-in ended")
                .waitFor({ timeout: 15_000 });
              await style(page);
              await shoot(page, "ended", name);
              await expectSettled(() =>
                page.getByText("Sign-in ended").count(),
              ).toBe(1);
              await expectSettled(() =>
                page.getByText("Waiting for you to sign in").count(),
              ).toBe(0);
              expect(await sideways(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 90_000);
        }
  },
);
