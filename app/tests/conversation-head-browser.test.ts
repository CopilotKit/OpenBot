import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Route } from "playwright-core";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { drawnBox, styler } from "./page-style";
import { test } from "./renderer-crash";

const styled = styler({ settle: "still" });

/**
 * A conversation's head in the new design, drawn in a real browser: Chat options on a main chat,
 * Subthread options on a subthread, and a call's controls in the head while it connects. Light and
 * dark, a desktop window and a phone. Each menu is checked for its rows by role, and the call for
 * its controls; with OPENBOT_APP_SHOTS=<dir> each scene is saved for a look beside the design.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-head-browser.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://127.0.0.1:53431";

function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "conversation-head.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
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

let browser: Browser | undefined;
let script = "";

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

function answer(route: Route) {
  const path = new URL(route.request().url()).pathname;
  if (path.endsWith("/routines"))
    return route.fulfill({ json: { routines: [] } });
  return route.fulfill({
    status: 404,
    contentType: "application/problem+json",
    json: { type: "about:blank", title: "Not found", status: 404 },
  });
}

const SCENES = {
  main: { menu: "Chat options" },
  sub: { menu: "Subthread options" },
  call: { menu: null },
} as const;
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("a conversation's head", () => {
  for (const [scene, { menu }] of Object.entries(SCENES))
    for (const theme of ["light", "dark"] as const)
      for (const size of SIZES)
        test(`${scene}, ${theme}, ${size.width}px`, async () => {
          if (!browser) throw new Error("no browser");
          const context = await browser.newContext({
            viewport: size,
            reducedMotion: "reduce",
            colorScheme: theme,
          });
          const page = await context.newPage();
          page.on("pageerror", (error) => console.error(error));
          const inter = join(packageDir("@fontsource-variable/inter"), "files");
          await page.route(`${ORIGIN}/**`, (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/head.js")
              return route.fulfill({
                contentType: "text/javascript",
                body: script,
              });
            const font = join(inter, path.split("/").pop() ?? "");
            if (path.startsWith("/files/") && existsSync(font))
              return route.fulfill({ path: font });
            if (path.startsWith("/api/")) return answer(route);
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en" class="${theme}" data-redesign style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/head.js"></script></body></html>`,
            });
          });
          try {
            await page.goto(`${ORIGIN}/?scene=${scene}`);
            const options = page.getByRole("button", {
              name: "Conversation options",
            });
            await options.waitFor({ timeout: 15_000 });
            await styled(page);
            if (scene === "main") {
              // Call as the design draws it: 32px with its word on a computer, the handset alone in a
              // 44px square on a phone (prototype #startCall).
              const call = page.getByRole("button", { name: "Call" });
              const box = await drawnBox(call);
              const worded = await call
                .locator("span")
                .evaluate((word) => getComputedStyle(word).display !== "none");
              if (size.width > 820) {
                expect(box?.height).toBe(32);
                expect(worded).toBe(true);
              } else {
                expect([box?.width, box?.height]).toEqual([44, 44]);
                expect(worded).toBe(false);
              }
            }
            if (menu) {
              await options.click();
              const open = page.getByRole("menu", { name: menu });
              await open.waitFor();
              const rows = await open.getByRole("menuitem").allTextContents();
              if (scene === "main") {
                expect(rows).toContain("New Subthread");
                expect(rows.some((row) => /Delete|Move to/.test(row))).toBe(
                  false,
                );
              } else {
                expect(rows).toContain("Delete subthread");
                expect(rows).toContain("Move to…");
                // Delete's words and icon are the menu row's own `alert`, which this menu's
                // stylesheet leaves alone (menu-alert-browser.test.ts pins the token itself).
                const remove = open.getByRole("menuitem", {
                  name: "Delete subthread",
                });
                const colors = await Promise.all(
                  [remove, remove.locator("svg").first()].map((each) =>
                    each.evaluate((element) => getComputedStyle(element).color),
                  ),
                );
                const alert = await page.evaluate(() => {
                  const probe = document.createElement("span");
                  probe.style.color = "var(--alert)";
                  document.body.append(probe);
                  const color = getComputedStyle(probe).color;
                  probe.remove();
                  return color;
                });
                expect(colors).toEqual([alert, alert]);
              }
            } else {
              const call = page.getByRole("region", {
                name: "Voice call with Growth Analyst",
              });
              await call.waitFor();
              // Waits for the settled call: exactly one End button (a locator wait is strict, so two fail).
              await call
                .getByRole("button", { name: "End voice call" })
                .waitFor();
            }
            await styled(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `head-${scene}-${theme}-${size.width}.png`),
              });
            }
          } finally {
            await context.close();
          }
        }, 60_000);
});
