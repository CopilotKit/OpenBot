import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * An artifact a person's sign-in may not see is not "deleted".
 *
 * OpenBot Desktop, the phone app and the CLI sign in with a token that keeps the permissions it was
 * first given, through every refresh. One given before artifacts had permissions of their own is
 * refused 403 on every artifact read, and the card in the conversation said the artifact "was
 * deleted, or it isn't shared with you any more" while it was there all along (Eli, 1 Dec, on
 * Desktop). The server answers not found (404) for an artifact the person can't open, so only a 404
 * is gone; the refusal says the sign-in can't see artifacts.
 *
 * In a real browser, with the app's own card and Artifacts page, its client and its stylesheet. The
 * server is stood in for at the network, answering what the real one sends: the refusal as the API's
 * problem (403, PERMISSION_DENIED, the guard's sentence as `detail`), and not found as the artifact
 * routes answer it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-sign-in-refusal-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as artifact-sign-in-refusal-<engine>-<theme>.png.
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
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const ARTIFACTS =
  /^\/api\/v2\/organizations\/[^/]+\/artifacts(?:\/([^/]+))?(?:\/.*)?$/;

/** The API's problem, as api/problem.ts on the server writes one. */
function problem(
  status: number,
  code: string,
  title: string,
  category: string,
  detail: string,
) {
  return {
    status,
    contentType: "application/problem+json",
    body: JSON.stringify({
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title,
      status,
      detail,
      code,
      category,
      retryable: false,
      requestId: "req_test",
      traceId: "0".repeat(31).concat("1"),
    }),
  };
}

/** What the server's sign-in guard answers an app's token without the artifacts' permission. */
const SIGN_IN_REFUSED = problem(
  403,
  "PERMISSION_DENIED",
  "Permission denied.",
  "permission",
  "This sign-in can't see your artifacts. Sign in again and allow it.",
);
/** What the artifact routes answer for one that isn't there or isn't the person's. */
const NOT_FOUND = problem(
  404,
  "ARTIFACT_NOT_FOUND",
  "Artifact not found.",
  "not_found",
  "Couldn't find that artifact.",
);

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "artifact-sign-in-refusal.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

async function open(engine: string, theme: Theme) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 800, height: 1200 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screen.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    const artifact = ARTIFACTS.exec(path);
    // The one that isn't there; every other artifact read is refused the sign-in, the list too.
    if (artifact)
      return route.fulfill(
        artifact[1] === "gone-1" ? NOT_FOUND : SIGN_IN_REFUSED,
      );
    if (path.startsWith("/api/"))
      return route.fulfill(
        problem(404, "NOT_FOUND", "Not found.", "not_found", "Not found."),
      );
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screen.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  return page;
}

describe.skipIf(!asked)("an artifact the sign-in may not see", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      test(`is said as the sign-in's, and only not found as gone, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme);
        try {
          const refused = page.getByTestId("refused");
          const gone = page.getByTestId("gone");
          const list = page.getByTestId("page").getByRole("alert");
          await refused
            .getByText("This sign-in can't see your artifacts. Sign in again.")
            .waitFor({ timeout: 15_000 });
          await gone
            .getByText(
              "“Launch plan” was deleted, or it isn't shared with you any more. Ask its owner to share it again.",
            )
            .waitFor({ timeout: 15_000 });
          await list.waitFor({ timeout: 15_000 });

          await expectSettled(() => refused.innerText()).not.toContain(
            "was deleted",
          );
          await expectSettled(() => list.innerText()).toBe(
            "This sign-in can't see your artifacts. Sign in again.",
          );
          // The same note as a card that is gone, only its words differ.
          const note = (testId: string) =>
            page
              .getByTestId(testId)
              .locator("[data-slot=artifact-card]")
              .evaluate((element) => ({
                role: element.getAttribute("role"),
                className: element.className,
              }));
          expect(await note("refused")).toEqual(await note("gone"));

          if (shots) {
            const classes = await page.evaluate(() =>
              [...document.querySelectorAll("[class]")].flatMap((element) => [
                ...element.classList,
              ]),
            );
            await page.addStyleTag({
              content: await stylesheet([...new Set(classes)]),
            });
            await page.evaluate(() => document.fonts.ready);
            await still(page);
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `artifact-sign-in-refusal-${engine}-${theme}.png`,
              ),
            });
          }
        } finally {
          await page.close();
        }
      }, 120_000);
});
