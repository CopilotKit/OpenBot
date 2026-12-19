import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { BUNDLE_ORIGIN, browserBuild, loadedWithEntry } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * THE USAGE PIXEL: WHEREVER USAGE DATA IS ON. OPENBOT CLOUD AND OPENBOT DESKTOP ALWAYS; AN OPENBOT A
 * COMPANY RUNS ITSELF UNLESS ITS ADMIN TURNED USAGE DATA OFF.
 *
 * The signed-in app's `<UsagePixel />` in a real browser, reading the real deployment answer through
 * the app's own client, each kind of OpenBot answered as its server answers it (`usagePixel`, decided
 * by the server). Every request the page makes is watched:
 *
 * 1. An OpenBot whose admin turned usage data off (`usagePixel: false`), and a server from before the
 *    field: no request to Scarf at all, and the pixel's own file is never even fetched.
 * 2. OpenBot Cloud, and a company's own OpenBot with usage data on (the default), where consent
 *    allows: exactly one request to Scarf's pixel for the load, drawn twice, with the app's origin
 *    and never the page's path. None in a GDPR region, where the time zone names no place, or with
 *    Global Privacy Control, as open.bot's own pixel.
 * 3. OpenBot Desktop's window: one where Desktop says usage data is sent (every release build now),
 *    none where an older Desktop says its switch is off.
 * 4. What the page loads at once never names Scarf: only the pixel's own chunk does.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/usage-pixel-browser.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const SCARF = "static.scarf.sh";
const PIXEL = "test-app-pixel";
/** Where a person in the United States is, as far as the page can tell. */
const NEW_YORK = "America/New_York";

/** One kind of OpenBot: where its app is opened, and what its server says. */
type Kind = { origin: string; usagePixel?: boolean };
const SELF_HOSTED: Kind = {
  origin: "https://openbot.example.com",
  usagePixel: true,
};
const TURNED_OFF: Kind = {
  origin: "https://openbot.example.com",
  usagePixel: false,
};
const OLDER_SERVER: Kind = { origin: "https://openbot.example.com" };
const CLOUD: Kind = { origin: "https://my.open.bot", usagePixel: true };
const DESKTOP: Kind = { origin: "http://127.0.0.1:3010", usagePixel: true };

/** A deployment answer as a server of this kind gives it. */
function deployment(kind: Kind) {
  return {
    edition: kind === DESKTOP ? "personal" : "team",
    localEvaluation: kind === DESKTOP,
    generativeUi: true,
    selfHostBanner: false,
    transcription: false,
    voice: false,
    durableHistory: true,
    authProviders: [],
    ssoConfigured: false,
    ssoRequired: false,
    builtInBots: true,
    isolatedBots: false,
    botComputers: true,
    ...(kind.usagePixel === undefined ? {} : { usagePixel: kind.usagePixel }),
  };
}

/** A transparent 1x1 GIF, as Scarf's pixel answers. */
const GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

let script = "";
let atOnce: string[] = [];
let pixelChunk = "";
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "usage-pixel-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  // What the page loads with its entry: the entry and what it imports statically. The build's
  // public path is `BUNDLE_ORIGIN/<build>/`, as the entry's own imports of its chunks name it.
  const publicPath = new RegExp(
    `${BUNDLE_ORIGIN.replace(/[.]/g, "\\.")}/[^/"']+/`,
  ).exec(script)?.[0];
  if (!publicPath) throw new Error("the entry imports no chunk");
  const loaded = await loadedWithEntry(built.outputs, publicPath);
  atOnce = [...loaded.values()];
  for (const output of built.outputs)
    if (
      output.kind === "chunk" &&
      (await output.text()).includes(SCARF) &&
      !loaded.has(output.path.replace(/^\.\//, ""))
    )
      pixelChunk = output.path.replace(/^\.\//, "");
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await playwright[engine].launch(
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Opened = {
  page: Page;
  /** Every request the page made, by address, in order. */
  requests: string[];
  /** Each request to Scarf, with the Referer it carried. */
  scarf: { url: URL; referer: string | undefined }[];
};

/**
 * The fixture opened as an app of this kind, on a Bot's address (an ID and a query that must never
 * leave), with the page's settings. Settled: the page has read the deployment and decided.
 */
async function open(
  engine: string,
  kind: Kind,
  {
    timezoneId = NEW_YORK,
    privacyControl = false,
    desktop,
  }: {
    timezoneId?: string;
    privacyControl?: boolean;
    desktop?: "on" | "off";
  } = {},
): Promise<Opened> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const options: BrowserContextOptions = { timezoneId };
  const context = await browser.newContext(options);
  atTestEnd(() => context.close());
  if (privacyControl)
    // As a browser that sends Global Privacy Control says so to a page.
    await context.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
        get: () => true,
        configurable: true,
      }),
    );
  const requests: string[] = [];
  const scarf: Opened["scarf"] = [];
  context.on("request", (request) => requests.push(request.url()));
  await context.route(`https://${SCARF}/**`, async (route) => {
    scarf.push({
      url: new URL(route.request().url()),
      referer: (await route.request().allHeaders()).referer,
    });
    return route.fulfill({ contentType: "image/gif", body: GIF });
  });
  await context.route(`${kind.origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/^\/api\/v2\/organizations\/[^/]+\/deployment$/.test(path))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(deployment(kind)),
      });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, body: "" });
    if (path === "/fixture.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
    });
  });
  const page = await context.newPage();
  const query = new URLSearchParams({
    q: "private-search",
    pixel: PIXEL,
    ...(desktop ? { desktop } : {}),
  });
  await page.goto(`${kind.origin}/bots/bot_8f3a9c2e?${query}`);
  // The page draws nothing, so its body is never "visible": waited for as set, not as seen.
  await page.waitForSelector('body[data-usage-pixel="settled"]', {
    state: "attached",
  });
  return { page, requests, scarf };
}

/** Whatever the page asks of Scarf, or of the pixel's own file, after it settled. */
async function settledRequests(opened: Opened) {
  // An image request leaves as its address is set; give the browser its moment to report it.
  await opened.page.waitForLoadState("networkidle");
  return {
    scarf: opened.scarf,
    toScarf: opened.requests.filter((url) => new URL(url).host === SCARF),
    pixelFile: opened.requests.filter(
      (url) => pixelChunk !== "" && url.endsWith(`/${pixelChunk}`),
    ),
    deploymentRead: opened.requests.some((url) =>
      /\/api\/v2\/organizations\/[^/]+\/deployment$/.test(
        new URL(url).pathname,
      ),
    ),
  };
}

describe.skipIf(!asked)("the usage pixel", () => {
  test("what the page loads at once never names Scarf: only the pixel's own chunk, loaded on demand", () => {
    expect(pixelChunk).not.toBe("");
    for (const text of atOnce) expect(text.includes(SCARF)).toBe(false);
  });

  for (const engine of engines) {
    for (const [name, kind] of [
      ["an OpenBot whose admin turned usage data off", TURNED_OFF],
      ["a server from before the field", OLDER_SERVER],
    ] as const)
      test(`${engine}: ${name} sends nothing to Scarf and never fetches the pixel's file`, async () => {
        const seen = await settledRequests(await open(engine, kind));
        expect(seen.deploymentRead).toBe(true);
        expect(seen.toScarf).toEqual([]);
        expect(seen.pixelFile).toEqual([]);
      }, 60_000);

    test(`${engine}: OpenBot Cloud counts the load once, with its origin and never the page's path`, async () => {
      const opened = await open(engine, CLOUD);
      await waitUntil(() => opened.scarf.length > 0, "a request to Scarf");
      const seen = await settledRequests(opened);
      expect(seen.toScarf).toHaveLength(1);
      const [sent] = seen.scarf;
      expect(sent?.url.origin).toBe(`https://${SCARF}`);
      expect(sent?.url.pathname).toBe("/a.png");
      expect(sent?.url.searchParams.get("x-pxid")).toBe(PIXEL);
      expect(sent?.url.searchParams.get("Page")).toBe(`${CLOUD.origin}/`);
      // Nothing of the page's address beyond its origin: not the Bot's ID, not the query.
      expect(sent?.url.toString()).not.toContain("bot_8f3a9c2e");
      expect(sent?.url.toString()).not.toContain("private-search");
      if (sent?.referer !== undefined)
        expect(sent.referer).toBe(`${CLOUD.origin}/`);
    }, 60_000);

    test(`${engine}: a company's own OpenBot with usage data on counts the load once, with its origin`, async () => {
      const opened = await open(engine, SELF_HOSTED);
      await waitUntil(() => opened.scarf.length > 0, "a request to Scarf");
      const seen = await settledRequests(opened);
      expect(seen.toScarf).toHaveLength(1);
      expect(seen.scarf[0]?.url.searchParams.get("Page")).toBe(
        `${SELF_HOSTED.origin}/`,
      );
      expect(seen.scarf[0]?.url.toString()).not.toContain("bot_8f3a9c2e");
    }, 60_000);

    for (const [name, settings] of [
      ["in a GDPR region (Berlin)", { timezoneId: "Europe/Berlin" }],
      ["in the UK", { timezoneId: "Europe/London" }],
      ["where the time zone names no place (UTC)", { timezoneId: "UTC" }],
      ["with Global Privacy Control", { privacyControl: true }],
    ] as const)
      test(`${engine}: OpenBot Cloud sends nothing ${name}`, async () => {
        const seen = await settledRequests(await open(engine, CLOUD, settings));
        expect(seen.deploymentRead).toBe(true);
        expect(seen.toScarf).toEqual([]);
        expect(seen.pixelFile).toEqual([]);
      }, 60_000);

    test(`${engine}: OpenBot Desktop's window counts the load once where Desktop says usage data is sent`, async () => {
      const opened = await open(engine, DESKTOP, { desktop: "on" });
      await waitUntil(() => opened.scarf.length > 0, "a request to Scarf");
      const seen = await settledRequests(opened);
      expect(seen.toScarf).toHaveLength(1);
      expect(seen.scarf[0]?.url.searchParams.get("Page")).toBe(
        `${DESKTOP.origin}/`,
      );
    }, 60_000);

    test(`${engine}: OpenBot Desktop's window sends nothing where an older Desktop says its switch is off`, async () => {
      const seen = await settledRequests(
        await open(engine, DESKTOP, { desktop: "off" }),
      );
      expect(seen.deploymentRead).toBe(true);
      expect(seen.toScarf).toEqual([]);
      expect(seen.pixelFile).toEqual([]);
    }, 60_000);
  }
});
