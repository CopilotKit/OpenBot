import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import {
  bundle,
  ORIGIN,
  packageDir,
  stylesheet,
} from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { addStyle } from "./page-style";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * The step a site asks for after the password, in a real browser and the app's stylesheet: in the
 * conversation's sign-in dialog, in a phone-wide window, and on the form's own page. Atai's LinkedIn
 * sign-in on 1.2.14 took the password, emailed a code, and the card never moved to a step that
 * asked for it. sign-in-code-after-password.test.tsx holds the behaviour; this drives it with a real
 * mouse and keyboard, and holds each step's layout.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/sign-in-steps-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as sign-in-steps-<step>-<view>-<engine>-<theme>.png.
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

/** The conversation in a phone-wide window, where the column is narrowest; the page on a desktop. */
const WINDOWS = {
  chat: { width: 390, height: 844 },
  page: { width: 1100, height: 760 },
} as const;
type View = keyof typeof WINDOWS;

/** Each step and the heading it shows. */
const STEPS: [string, string][] = [
  ["code-email", "Enter the code linkedin.com emailed you"],
  ["code-sms", "Enter the code linkedin.com texted you"],
  ["code-app", "Enter the code from your authenticator app"],
  ["code", "Enter the verification code"],
  ["link", "Open the link linkedin.com emailed you"],
  ["approve", "Approve the sign-in on your phone"],
  ["other", "Finish the step linkedin.com asked for"],
];

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("sign-in-steps.fixture.tsx");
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
  view: View,
  step: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WINDOWS[view],
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/sign-in-steps.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/sign-in-steps.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?step=${step}&view=${view}&theme=${theme}`);
  return page;
}

/** Where the form is: the dialog the card opens, or the page itself. */
async function theForm(page: Page, view: View): Promise<Locator> {
  if (view === "page") return page.locator("body");
  const button = page.getByRole("button", { name: "Open private sign-in" });
  await button.waitFor({ timeout: 15_000 });
  await style(page);
  await button.click();
  return page.getByRole("dialog");
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `sign-in-steps-${name}.png`) });
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

/** Whether every control in `form` lies inside the window, none cut off at its edge. */
const allInside = (form: Locator) =>
  form.evaluate((element) =>
    [...element.querySelectorAll("button, input")].every((control) => {
      const box = control.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth + 0.5;
    }),
  );

const posted = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { posted: { path: string; body: unknown }[] })
        .posted,
  );

describe.concurrent.skipIf(!asked)(
  "The step a site asks for after the password",
  () => {
    endWaitsAfterAll();
    for (const engine of engines) {
      for (const theme of ["light", "dark"] as const)
        for (const view of ["chat", "page"] as const)
          for (const [step, heading] of STEPS) {
            const name = `${step}-${view}-${engine}-${theme}`;
            test(`${step} shows its own step, with a way through, in the ${view} in ${engine} ${theme}`, async () => {
              const page = await open(engine, theme, view, step);
              try {
                const form = await theForm(page, view);
                await form
                  .getByRole("heading", { name: heading })
                  .waitFor({ timeout: 15_000 });
                await style(page);
                await shoot(page, name);
                expect(await sideways(page)).toBe(false);
                expect(await allInside(form)).toBe(true);
                // The site already has the password: it is never asked for again.
                await expectSettled(() =>
                  form.getByLabel("Password").count(),
                ).toBe(0);
                for (const control of [/Take over to finish/, /^Cancel$/])
                  await expectSettled(() =>
                    form.getByRole("button", { name: control }).isVisible(),
                  ).toBe(true);
              } finally {
                await page.close();
              }
            }, 90_000);
          }

      test(`an emailed link pasted in the conversation's dialog opens in the Bot's browser and signs in, in ${engine}`, async () => {
        const page = await open(engine, "light", "chat", "link");
        try {
          const form = await theForm(page, "chat");
          const field = form.getByLabel("Sign-in link");
          await field.waitFor({ timeout: 15_000 });
          await style(page);
          const LINK =
            "https://www.linkedin.com/checkpoint/lg/login-submit?token=abc";
          await field.fill(LINK);
          await form
            .getByRole("button", { name: /Open in the Bot's browser/ })
            .click();
          await form.getByRole("heading", { name: "Signed in" }).waitFor();
          expect(await posted(page)).toEqual([
            {
              path: "/api/v2/organizations/default/people/me/sign-in-requests/request-1/check",
              body: { link: LINK },
            },
          ]);
          await expectSettled(() =>
            form.getByLabel("Sign-in link").count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`an approval on the phone moves on by itself on the form's own page, in ${engine}`, async () => {
        const page = await open(engine, "light", "page", "approve");
        try {
          await page
            .getByRole("heading", { name: "Approve the sign-in on your phone" })
            .waitFor({ timeout: 15_000 });
          // Approved on the phone between the first look and the second: nobody presses anything.
          await page
            .getByRole("heading", { name: "Signed in" })
            .waitFor({ timeout: 20_000 });
          const looks = await posted(page);
          expect(looks.map((look) => look.body)).toEqual([{}, {}]);
          await page.waitForTimeout(6_000);
          expect(await posted(page)).toHaveLength(2);
        } finally {
          await page.close();
        }
      }, 90_000);
    }
  },
);
