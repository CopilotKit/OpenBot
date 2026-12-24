import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A CODE CHANGE IN A CONVERSATION IS DRAWN AS A DIFF, IN A REAL BROWSER, AT A PHONE'S WIDTH AND A
 * DESKTOP'S, IN LIGHT AND IN DARK.
 *
 * Found in Sam's run (2026-12-09): a Bot working on a pull request sent its change as a .diff.txt
 * download, and the person saw a file name instead of the change. The conversation is the real
 * transcript, bundled from diff-in-chat.fixture.tsx with the app's own stylesheet, with `send_file`'s
 * renderer registered as the app registers it:
 *
 * - The Bot's ```diff is a diff: named for its file, its added and removed rows counted, with Copy
 *   and Download, and no wider than the conversation's column.
 * - The .diff the Bot sent is drawn in its card, folded after its first rows, and opens on a press.
 * - The patch the person attached opens from its tile as the same diff, in a dialog.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/diff-in-chat-browser.test.ts
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine OpenBot Desktop
 * draws with on a Mac. With OPENBOT_APP_SHOTS=<dir> each case is saved as
 * diff-in-chat-<engine>-<theme>-<width>[-<part>].png.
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
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

/** The whole change the Bot sent: two files, the second long enough to fold. */
const BOT_DIFF = [
  "diff --git a/src/components/pricing-table.tsx b/src/components/pricing-table.tsx",
  "index 4f1c2aa..9b0e7d1 100644",
  "--- a/src/components/pricing-table.tsx",
  "+++ b/src/components/pricing-table.tsx",
  "@@ -42,7 +42,9 @@ export function PricingTable({ plans }: PricingTableProps) {",
  "   return (",
  '     <section className="grid gap-6 md:grid-cols-3">',
  "       {plans.map((plan) => (",
  "-        <PlanCard key={plan.name} plan={plan} />",
  "+        <PlanCard",
  "+          highlighted={plan.name === recommended}",
  "+          key={plan.id}",
  "+          plan={plan}",
  "+        />",
  "       ))}",
  "     </section>",
  "   );",
  "diff --git a/src/components/pricing-table.test.tsx b/src/components/pricing-table.test.tsx",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/components/pricing-table.test.tsx",
  "@@ -0,0 +1,22 @@",
  ...Array.from({ length: 22 }, (_, line) =>
    line === 0
      ? '+import { render, screen } from "@testing-library/react";'
      : `+  expect(screen.getAllByRole("article")[${line}]).toHaveAttribute("data-highlighted", "${line === 1}");`,
  ),
].join("\n");

const PERSON_PATCH = [
  "--- a/src/lib/plans.ts",
  "+++ b/src/lib/plans.ts",
  "@@ -8,6 +8,7 @@ export type Plan = {",
  "   id: string;",
  "   name: string;",
  "   price: number;",
  "+  recommended?: boolean;",
  " };",
].join("\n");

const ATTACHMENTS: Record<string, string> = {
  "bot-diff": BOT_DIFF,
  "person-patch": PERSON_PATCH,
};

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "diff-in-chat.fixture.tsx")],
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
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

const browsers = new Map<string, Browser>();
let script = "";
let css = "";

/** The conversation, styled from the first frame, once the diff and the card's rows are drawn. */
async function open(
  browser: Browser,
  theme: "light" | "dark",
  size: { width: number; height: number },
): Promise<Page> {
  const page = await browser.newPage({
    viewport: size,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const id = /\/attachments\/([^/?#]+)$/.exec(path)?.[1];
    const text = id === undefined ? undefined : ATTACHMENTS[id];
    if (text !== undefined)
      // As the server serves a text attachment: its type, as a download, never a page.
      return route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/x-diff",
          "content-disposition": "attachment",
          "x-content-type-options": "nosniff",
          "content-length": String(Buffer.byteLength(text)),
        },
        body: request.method() === "HEAD" ? "" : text,
      });
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.locator('[data-message-id="asked"]').first().waitFor();
  await still(page);
  return page;
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({ channel: "chromium" }),
    );
  // A first pass, to know which classes the stylesheet needs: the dialog's too, opened once.
  const first = browsers.get(engines[0] ?? "chromium");
  if (!first) throw new Error("no browser");
  const page = await open(first, "light", SIZES[0]);
  try {
    const opens = page.getByRole("button", { name: "Open pr22-pricing.patch" });
    // Absent before diffs were drawn, where this file is run for the screenshots to compare with.
    if ((await opens.count()) > 0) {
      await opens.click();
      await page
        .getByRole("dialog")
        .locator('[data-diff-row="add"]')
        .first()
        .waitFor();
    }
    css = await stylesheet(
      await page.evaluate(() => [
        ...new Set(
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        ),
      ]),
    );
  } finally {
    await page.close();
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function rows(scope: Locator) {
  return {
    added: await scope.locator('[data-diff-row="add"]').count(),
    removed: await scope.locator('[data-diff-row="del"]').count(),
    hunks: await scope.locator('[data-diff-row="hunk"]').count(),
  };
}

/** Whether an element's box keeps inside the window, and the page never scrolls sideways. */
async function fits(element: Locator) {
  return element.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return (
      box.left >= -0.5 &&
      box.right <= window.innerWidth + 0.5 &&
      document.documentElement.scrollWidth <= window.innerWidth
    );
  });
}

async function shoot(target: Page | Locator, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await target.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("a code change in a conversation", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of SIZES)
        test(`${engine}, ${theme}, ${size.width}px: is drawn as a diff in the reply, the Bot's file and the person's patch`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, theme, size);
          const name = `diff-in-chat-${engine}-${theme}-${size.width}`;
          try {
            await shoot(page, name);

            // The ```diff in the Bot's reply.
            const shown = page.getByRole("region", {
              name: "Diff of src/components/pricing-table.tsx",
            });
            await shown.waitFor();
            await shown.scrollIntoViewIfNeeded();
            await shoot(shown, `${name}-reply`);
            expect(await rows(shown)).toEqual({
              added: 5,
              removed: 1,
              hunks: 1,
            });
            await expectSettled(() =>
              shown.getByRole("button", { name: "Copy diff" }).count(),
            ).toBe(1);
            await expectSettled(() =>
              shown
                .getByRole("button", {
                  name: "Download pricing-table.tsx.diff",
                })
                .count(),
            ).toBe(1);
            expect(await fits(shown)).toBe(true);

            // The .diff the Bot sent, drawn in its card and folded after its first rows.
            const card = page.getByRole("figure", {
              name: "File from the Bot: pr22-codex-website.diff",
            });
            await card.locator('[data-diff-row="add"]').first().waitFor();
            await card.scrollIntoViewIfNeeded();
            await shoot(card, `${name}-card`);
            expect(await fits(card)).toBe(true);
            await expectSettled(() =>
              card.locator('[data-diff-row="file"]').count(),
            ).toBe(2);
            const more = card.getByRole("button", {
              name: /^Show \d+ more lines$/,
            });
            await expectSettled(() => more.getAttribute("aria-expanded")).toBe(
              "false",
            );
            const folded = await rows(card);
            await more.click();
            await expectSettled(() =>
              card
                .getByRole("button", { name: "Show less" })
                .getAttribute("aria-expanded"),
            ).toBe("true");
            // Every row of both files once it is open: 5 + 22 added, 1 removed, 2 hunks.
            expect(await rows(card)).toEqual({
              added: 27,
              removed: 1,
              hunks: 2,
            });
            expect(folded.added).toBeLessThan(27);
            await expectSettled(() =>
              card.getByRole("button", { name: "Copy diff" }).count(),
            ).toBe(1);
            await expectSettled(() =>
              card
                .getByRole("button", {
                  name: "Download pr22-codex-website.diff",
                })
                .getAttribute("href"),
            ).toContain("/attachments/bot-diff");

            // The patch the person attached opens from its tile, as the same diff.
            const tile = page.getByRole("button", {
              name: "Open pr22-pricing.patch",
            });
            await tile.scrollIntoViewIfNeeded();
            await tile.click();
            const dialog = page.getByRole("dialog", {
              name: "pr22-pricing.patch",
            });
            await dialog.locator('[data-diff-row="add"]').first().waitFor();
            await still(page);
            await shoot(page, `${name}-dialog`);
            expect(await rows(dialog)).toEqual({
              added: 1,
              removed: 0,
              hunks: 1,
            });
            expect(await fits(dialog)).toBe(true);
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
          } finally {
            await page.close();
          }
        }, 60_000);
});
