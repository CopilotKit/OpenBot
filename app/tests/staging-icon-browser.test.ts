import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import type { Browser, Route } from "playwright-core";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * OPENBOT CLOUD'S STAGING COPY SHOWS ITS ICON IN GREY, AND NOTHING ELSE DOES.
 *
 * Asked for on 4 Dec 2026: `my-staging.open.bot` and `my.open.bot` looked the same in a tab and as
 * an app added to a phone's Home Screen, so people took one for the other. Now the staging copy's
 * tab, Home Screen and installed-app icons are the same orb in grey (src/lib/page-icon.ts), as
 * Chrome Canary or VS Code Insiders is a variant of the same icon. OpenBot Cloud and a self-hosted
 * OpenBot keep the orb in color: the same build runs on all three, so it is decided in the page.
 *
 * The app as `vite build` ships it, opened at each name in a real browser, the page's requests
 * answered from the build (its API as for somebody signed out). Chromium and WebKit:
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/staging-icon-browser.test.ts
 *
 * It runs `vite build` first (about a minute); OPENBOT_APP_DIST=<dir> uses a build already made.
 * With OPENBOT_APP_SHOTS=<dir> each icon the page names is saved as staging-icon-<host>-<rel>.<ext>.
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

const LIVE = {
  icon: "/favicon.ico",
  "apple-touch-icon": "/apple-touch-icon.png",
  manifest: "/manifest.webmanifest",
};
const GREY = {
  icon: "/favicon-staging.ico",
  "apple-touch-icon": "/apple-touch-icon-staging.png",
  manifest: "/manifest-staging.webmanifest",
};

/** Each name the page is opened at, and the icons it should name there. */
const HOSTS = {
  // OpenBot Cloud's staging copy, also typed with capitals.
  "my-staging.open.bot": GREY,
  "My-Staging.Open.Bot": GREY,
  // OpenBot Cloud itself.
  "my.open.bot": LIVE,
  // A self-hosted OpenBot, and one whose name merely has the staging copy's in it.
  "openbot.example.com": LIVE,
  "my-staging.open.bot.example.com": LIVE,
} as const;

const TYPES: Record<string, string> = {
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

let dist = "";
let made: string | undefined;
const browsers: Partial<Record<(typeof engines)[number], Browser>> = {};

beforeAll(async () => {
  if (!asked) return;
  dist = process.env.OPENBOT_APP_DIST ?? "";
  if (!dist) {
    made = mkdtempSync(join(tmpdir(), "openbot-staging-icon-"));
    dist = made;
    const build = Bun.spawn(
      [
        "bun",
        "--bun",
        "node_modules/vite/bin/vite.js",
        "build",
        "--outDir",
        dist,
        "--emptyOutDir",
        "--logLevel",
        "error",
      ],
      { cwd: APP, stdout: "inherit", stderr: "inherit" },
    );
    if ((await build.exited) !== 0) throw new Error("vite build failed");
  }
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers[engine] = await playwright[engine].launch();
}, 600_000);

afterAll(async () => {
  for (const browser of Object.values(browsers)) await browser?.close();
  if (made) rmSync(made, { recursive: true, force: true });
}, BROWSER_TEARDOWN_MS);

/** The built app at any name, its API answered as somebody signed out would be answered. */
async function answer(route: Route) {
  const path = new URL(route.request().url()).pathname;
  if (path.startsWith("/api/"))
    return route.fulfill({
      status: 401,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "https://open.bot/errors/auth-unauthenticated",
        title: "Authentication is required.",
        status: 401,
        detail: "Authentication required.",
        code: "AUTH_UNAUTHENTICATED",
      }),
    });
  const file = normalize(join(dist, path));
  if (
    file.startsWith(`${dist}${sep}`) &&
    !path.endsWith("/") &&
    existsSync(file)
  ) {
    const extension = file.slice(file.lastIndexOf("."));
    return route.fulfill({
      contentType: TYPES[extension] ?? "application/octet-stream",
      body: readFileSync(file),
    });
  }
  return route.fulfill({
    contentType: "text/html",
    body: readFileSync(join(dist, "index.html")),
  });
}

describe.skipIf(!asked)("the page's icons, by the name it is opened at", () => {
  for (const engine of engines)
    for (const [host, expected] of Object.entries(HOSTS))
      test(`${engine}: at ${host}, the page names the ${expected === GREY ? "grey" : "usual"} icons, and they load`, async () => {
        const browser = browsers[engine];
        if (!browser) throw new Error(`no ${engine}`);
        const context = await browser.newContext({ serviceWorkers: "block" });
        try {
          await context.route("**/*", (route) => {
            const url = new URL(route.request().url());
            if (url.hostname !== host.toLowerCase()) return route.abort();
            return answer(route);
          });
          const page = await context.newPage();
          await page.goto(`https://${host}/`);
          // The app has started: the icons are decided before it draws anything.
          await page.waitForFunction(
            () => document.getElementById("root")?.firstChild != null,
          );

          const named = await page.evaluate(() =>
            [...document.head.querySelectorAll("link[rel]")]
              .map((link) => ({
                rel: link.getAttribute("rel") ?? "",
                href: link.getAttribute("href") ?? "",
              }))
              .filter(({ rel }) =>
                ["icon", "apple-touch-icon", "manifest"].includes(rel),
              ),
          );
          expect(named).toEqual(
            Object.entries(expected).map(([rel, href]) => ({ rel, href })),
          );

          // Each loads from the page's own address. With a query: Playwright never routes a request
          // for `/favicon.ico` itself, and fails it, so the page asks for the same file by another URL.
          for (const [rel, href] of Object.entries(expected)) {
            const loaded = await page.evaluate(async (href) => {
              const response = await fetch(`${href}?loaded`);
              const body = new Uint8Array(await response.arrayBuffer());
              return {
                status: response.status,
                type: response.headers.get("content-type"),
                bytes: [...body],
              };
            }, href);
            expect(`${href} ${loaded.status} ${loaded.type}`).toBe(
              `${href} 200 ${TYPES[href.slice(href.lastIndexOf("."))]}`,
            );
            if (rel === "manifest") {
              const manifest = JSON.parse(
                new TextDecoder().decode(new Uint8Array(loaded.bytes)),
              );
              for (const icon of manifest.icons as { src: string }[])
                expect(icon.src.endsWith("-staging.png")).toBe(
                  expected === GREY,
                );
            }
            if (shots && engine === "chromium") {
              mkdirSync(shots, { recursive: true });
              await Bun.write(
                join(
                  shots,
                  `staging-icon-${host.toLowerCase()}-${rel}${href.slice(href.lastIndexOf("."))}`,
                ),
                new Uint8Array(loaded.bytes),
              );
            }
          }
        } finally {
          await context.close();
        }
      }, 60_000);
});
