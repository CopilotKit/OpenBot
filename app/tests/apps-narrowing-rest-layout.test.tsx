import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import type { AppsLockDownPreview } from "@/lib/api/generated/model";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The two narrowings that say first who loses a connector where the server says
 * `appsNarrowingPreviewAllChanges`, in a real browser, beside the dialogs they share the count with
 * (open-apps-lock-down-layout.test.tsx, apps-narrowing-layout.test.tsx): Stop giving Notion to every
 * Bot? (Every Bot turned off) and Make RevOps data just yours? (Just me picked for a server added by
 * its address). Drawn in the app's stylesheet, light and dark, at a laptop's width and a phone's:
 * nothing scrolls sideways, the body never runs under the buttons, and the confirm button is there to
 * press once the count is in.
 *
 * Each preview is of one connector, so its list is always one name: no long-list state here.
 * Every Bot has no "before": a server that doesn't say the count turns it off at once, with no dialog.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/apps-narrowing-rest-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as narrowing-<dialog>-<state>-<engine>-<theme>-<width>.png.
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
const PREVIEW_PATH =
  "/api/v2/organizations/default/settings/apps/narrowing-preview";
/** How long one step of opening a dialog may take before the test says which step never came. */
const STEP_MS = 15_000;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "apps-narrowing-rest-layout.fixture.tsx"),
    ],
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

/** Tailwind's compiler for the app's stylesheet, as the app's build has it: made once per file. */
let compiler: ReturnType<typeof compile> | undefined;

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  if (!compiler) {
    const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
    const entry = join(APP, "src", "styles.css");
    compiler = compile(readFileSync(entry, "utf8"), {
      base: dirname(entry),
      loadStylesheet: async (id, base) => {
        const path =
          id === "tailwindcss"
            ? join(tailwind, "index.css")
            : id.startsWith(".")
              ? join(base, id)
              : packageStylesheet(id);
        return {
          path,
          base: dirname(path),
          content: readFileSync(path, "utf8"),
        };
      },
    });
  }
  return (await compiler).build(classes);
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
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Window = { width: number; height: number };
type Kind = "everybot" | "justme";
/** `before` is a server that doesn't say `appsNarrowingPreviewAllChanges`: Just me as it was. */
type State = "before" | "count" | "failed";

/** What the server answers previewAppsNarrowing with in each state, or the status it fails with. */
const PREVIEW: Record<Kind, AppsLockDownPreview | number> = {
  everybot: { bots: 14, apps: [{ id: "notion", name: "Notion", bots: 14 }] },
  justme: {
    bots: 3,
    apps: [{ id: "revops", name: "RevOps data", bots: 3 }],
  },
};

/** The app's stylesheet for every class now on the page, and its fonts. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
}

/** Each dialog's name and its confirm button's. */
const DIALOG: Record<Kind, { name: string; confirm: string }> = {
  everybot: { name: "Stop giving Notion to every Bot?", confirm: "Turn off" },
  justme: {
    name: "Make RevOps data just yours?",
    confirm: "Make it just mine",
  },
};

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  kind: Kind,
  state: State,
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
    const path = new URL(route.request().url()).pathname;
    if (path === "/narrowing-rest.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === PREVIEW_PATH && state !== "before") {
      const preview = state === "failed" ? 500 : PREVIEW[kind];
      return typeof preview === "number"
        ? route.fulfill({
            status: preview,
            contentType: "application/problem+json",
            body: JSON.stringify({
              title: "Something went wrong",
              status: preview,
            }),
          })
        : route.fulfill({ json: preview });
    }
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/narrowing-rest.js"></script></body></html>`,
    });
  });
  await page.goto(
    `${ORIGIN}/?dialog=${kind}${state === "before" ? "" : "&preview=1"}`,
    { timeout: STEP_MS },
  );
  const shown = DIALOG[kind];
  const dialog = page.getByRole("dialog", { name: shown.name });
  // Playwright's own timeout error names the locator it waited for: the step that never came.
  await dialog.waitFor({ timeout: STEP_MS });
  // The confirm button waits for the count; once it can be pressed, the dialog says all it will say.
  await expectSettled(() =>
    dialog.getByRole("button", { name: shown.confirm }).isEnabled(),
  ).toBe(true);
  await style(page);
  // Styled after it was drawn, the dialog slides to the middle and fades in: measured once still.
  await still(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Where the dialog's body ends (or its header, with no body), and where its buttons start. */
function bodyAndFooter(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const above =
      dialog?.querySelector('[data-slot="dialog-body"]') ??
      dialog?.querySelector('[data-slot="dialog-header"]');
    const footer = dialog?.querySelector('[data-slot="dialog-footer"]');
    if (!above || !footer || !dialog) return null;
    return {
      bodyBottom: Math.round(above.getBoundingClientRect().bottom),
      footerTop: Math.round(footer.getBoundingClientRect().top),
      footerBottom: Math.round(footer.getBoundingClientRect().bottom),
      windowHeight: innerHeight,
    };
  });
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const CASES: [Kind, State][] = [
  ["everybot", "count"],
  ["everybot", "failed"],
  ["justme", "before"],
  ["justme", "count"],
  ["justme", "failed"],
];

describe.skipIf(!asked)("the count before the rest of the narrowings", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS)
        for (const [kind, state] of CASES) {
          const name = `${kind}-${state}-${engine}-${theme}-${window.width}`;
          test(`${kind} is drawn ${state}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, kind, state);
            try {
              await shoot(page, `narrowing-${name}`);
              const dialog = page.getByRole("dialog");
              if (state === "failed")
                await expectSettled(() =>
                  dialog.getByRole("alert").isVisible(),
                ).toBe(true);
              // The count is said where the server says it, and nothing is claimed where it doesn't.
              await expectSettled(() =>
                dialog.locator('[data-slot="dialog-body"]').count(),
              ).toBe(state === "before" ? 0 : 1);
              await expectSettled(() =>
                page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
              const parts = await bodyAndFooter(page);
              if (!parts) throw new Error("no dialog body or footer");
              // The body never runs under the buttons, and the buttons are on screen.
              if (parts.bodyBottom > parts.footerTop)
                throw new Error(
                  `body ends at ${parts.bodyBottom}, under buttons at ${parts.footerTop}`,
                );
              if (parts.footerBottom > parts.windowHeight)
                throw new Error(
                  `buttons end at ${parts.footerBottom}, below the window at ${parts.windowHeight}`,
                );
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});
