import { afterAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * EVERY RADIO, CHECKBOX AND SWITCH HAS A NAME, IN A REAL BROWSER.
 *
 * Base UI draws each of these controls as a `<span role="radio">` (or checkbox, or switch) with a
 * hidden `<input>` beside it. A label, beside it with `htmlFor` or around it, labels the hidden
 * input; the span a person and a screen reader meet gets the label's name only because Base UI
 * looks the label up after each render and points `aria-labelledby` at it (its
 * `useAriaLabelledBy`). Base UI's docs say so: "renders a <span> element by default to support
 * enclosing labels", and, for a label beside it, prefer a native button
 * (https://base-ui.com/react/components/checkbox, /radio-group and /switch, "Rendering as a native
 * button"). shadcn's Base UI field examples label them with `FieldLabel htmlFor` and an `id` on
 * the control (https://ui.shadcn.com/docs/components/base/field).
 *
 * The unit tests run in happy-dom, which names a control its own way, so a Base UI upgrade or a new
 * primitive that lost that lookup would pass them and leave every choice nameless to a screen
 * reader. This reads each name from a real browser's own accessibility tree (Playwright's aria
 * snapshot): every way a screen labels one of these, with the primitives as they are
 * (control-names.fixture.tsx), and Allowed models as a real screen.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/control-names-browser.test.ts
 *
 * Chromium, as CI's app-browser job runs it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = ["chromium"] as const;

const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "control-names.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("every radio, checkbox and switch", () => {
  for (const name of engines)
    test(`in ${name}: each one has the name its label gives it`, async () => {
      const playwright = await import("playwright-core");
      const browser =
        name === "chromium"
          ? await playwright.chromium.launch({ channel: "chromium" })
          : await playwright.webkit.launch();
      browsers.push(browser);
      const page = await browser.newPage();
      page.on("pageerror", (error) => console.error(error));
      await page.route(`${ORIGIN}/**`, (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/app.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: script,
          });
        // Allowed models' saved choice: only some, so both choices are drawn.
        if (url.pathname.endsWith("/bots/growth/models"))
          return route.fulfill({
            json: {
              botId: "growth",
              defaultModel: "openai/gpt-6.1-terra",
              allowed: "some",
              models: ["openai/gpt-6.1-terra"],
              chosenHere: true,
            },
          });
        if (url.pathname.startsWith("/api/"))
          return route.fulfill({ status: 404, json: { code: "NOT_FOUND" } });
        if (url.pathname.includes("."))
          return route.fulfill({ status: 404, body: "" });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
        });
      });
      await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
      // Allowed models has read its choice.
      await page
        .locator('[data-bot-allowed-models] [role="radio"]')
        .first()
        .waitFor({ state: "attached" });
      // No stylesheet here: give each control the box the app's stylesheet gives it, so the
      // browser's tree holds it as a person meets it.
      await page.addStyleTag({
        content:
          '[role="radio"], [role="checkbox"], [role="switch"] { display: inline-block; width: 16px; height: 16px; }',
      });

      const controls = page.locator(
        '[role="radio"], [role="checkbox"], [role="switch"]',
      );
      const named: string[] = [];
      for (let index = 0; index < (await controls.count()); index++) {
        const control = controls.nth(index);
        const where = await control.evaluate(
          (element) =>
            element.closest("[data-case]")?.getAttribute("data-case") ?? "",
        );
        // The browser's own line for it: `- radio "Radio beside" [checked]`, quoted name or none.
        const line = (await control.ariaSnapshot()).split("\n")[0] ?? "";
        named.push(`${where}: ${line.replace(/ \[.*$/, "")}`);
      }
      expect(named).toEqual([
        'Beside: - radio "Radio beside"',
        'Beside: - checkbox "Checkbox beside"',
        'Beside: - switch "Switch beside"',
        'Around: - radio "Radio around"',
        'Around: - checkbox "Checkbox around"',
        'Around: - switch "Switch around"',
        'Card: - radio "Radio card Its line."',
        'Card: - checkbox "Checkbox card"',
        'Card: - switch "Switch card"',
        'Named: - checkbox "Checkbox named"',
        'Named: - switch "Switch named"',
        'Allowed models: - radio "All accessible models Every model your organization and teams allow."',
        'Allowed models: - radio "Only specific models Pick which ones."',
        // With no model catalogue here, a model is named by its id.
        'Allowed models: - checkbox "Allow openai/gpt-6.1-terra"',
      ]);
    }, 120_000);
});
