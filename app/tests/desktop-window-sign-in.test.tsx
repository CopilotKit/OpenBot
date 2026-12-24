import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { parse } from "yaml";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { GetServiceTermsResponse } from "@/lib/api/generated/people/people.zod";
import {
  atTestEnd,
  endWaitsAfterAll,
  waitUntil,
} from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import handOff from "./fixtures/desktop-window-signed-in-address.json";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { addStyle } from "./page-style";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * OPENBOT DESKTOP'S WINDOW SIGNS IN AS A BROWSER DOES, on the OpenBot's own address with its own
 * session cookie (OpenBot 1.2.8, "the Desktop window signs in with a first-party session cookie").
 *
 * In Chromium and WebKit, through the app's own routes: the signed-in gate (`_authed`), the sign-in
 * screen (`/sign`) and `/desktop/signed-in`. The page is loaded at `http://openbot.test`, an address
 * that is not this computer's, as the window loads my.open.bot. The desktop app is Tauri's own IPC,
 * stood in for by the page's `__TAURI_INTERNALS__`, answering the commands a Desktop has and
 * refusing the others in Tauri's words. Every request to OpenBot is answered here, a session cookie
 * included.
 *
 * - `/desktop/signed-in#code=…&code_verifier=…&next=…`: the fragment is read and gone from the
 *   address before anything is asked, the code and verifier are posted from the page's own origin,
 *   and the window goes on to `next` only when it is a path on this app, once it told Desktop the
 *   code traded (`window_signed_in`). A refused code tells Desktop (`window_sign_in_failed`) and
 *   says the sign-in didn't finish. A Desktop without `window_signed_in`, or one that doesn't
 *   answer it, never holds the window there.
 * - The sign-in screen inside Desktop asks Desktop to sign in in the person's browser
 *   (`sign_in_with_browser`). A desktop app without the command signs in as it always did.
 * - OpenBot refusing the window (401) goes to the sign-in screen, as in a browser, and never asks
 *   Desktop to sign out. On the relay (127.0.0.1) Desktop is still asked, as before.
 * - Signing out signs out here, then asks Desktop to forget this address.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/desktop-window-sign-in.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> the screens are saved as desktop-window-<case>-<engine>.png.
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
const RELAY = "http://127.0.0.1:4999";
const ORGANIZATION = "/api/v2/organizations/default";
const ME = `${ORGANIZATION}/people/me`;
/** Where the page tells OpenBot which Desktop installation signed in (`recordDesktopInstallation`). */
const INSTALLATIONS = "/api/v2/people/me/desktop-installations";
const SESSION_COOKIE = "openbot.session_token";

type Example = { value: Record<string, unknown> };
const spec = parse(
  readFileSync(join(APP, "..", "api", "openapi.yaml"), "utf8"),
) as { components: { examples: Record<string, Example> } };
const NO_TERMS = spec.components.examples.ServiceTermsNoneExample?.value;
if (!NO_TERMS) throw new Error("the spec has no ServiceTermsNoneExample");

/** The commands a Desktop with cookie mode has. */
const NEW_DESKTOP = [
  "connection",
  "sign_out",
  "sign_in_with_browser",
  "window_sign_in_failed",
  "window_signed_in",
  "open_in_browser",
  "sign_in_refused",
];
/** A Desktop with cookie mode from before the page said the code traded (`window_signed_in`). */
const COOKIE_DESKTOP_BEFORE_TRADED = NEW_DESKTOP.filter(
  (command) => command !== "window_signed_in",
);
/** A Desktop from before cookie mode. */
const OLDER_DESKTOP = ["connection", "sign_out"];

type Way = "hosted" | "better-auth";
type Sent = {
  method: string;
  path: string;
  origin: string | undefined;
  body: unknown;
  /** The page's address when the request went out. */
  pageUrl: string;
  /** Whether it carried the window's session cookie. */
  withSession: boolean;
};

/** One OpenBot, answering every request the page makes to its address. */
class FakeOpenBot {
  sent: Sent[] = [];
  /** What the page wrote to its console. */
  console: string[] = [];
  /** OpenBot's requests and Desktop's commands (`desktop:<name>`), in the order they came. */
  order: string[] = [];
  signedIn = false;
  /** Whether the hosted sign-in's proof was renewed for the person (in their browser, say). */
  renewed = false;
  /** The Idempotency-Key of each admin write, as it arrived. */
  writes: string[] = [];
  /** What the window's code is answered with, one per request; the last one answers the rest. */
  redeem: { status: number; body: unknown }[] = [
    { status: 200, body: { ok: true } },
  ];
  /** Holds the code's answer until the test lets it go. */
  hold: Promise<void> = Promise.resolve();
  /**
   * Keeps the session cookie in the browser, as its answer's Set-Cookie does. Playwright's WebKit
   * keeps no cookie from an answer a test fulfils, so the browser is given it here as well.
   */
  keepCookie: () => Promise<void> = async () => {};
  /**
   * Whether the browser holds the session cookie for this address. Read from the browser's own
   * store: Playwright's WebKit shows a request it routes without the cookies it will carry.
   */
  holdsCookie: () => Promise<boolean> = async () => false;

  constructor(
    readonly way: Way,
    private readonly script: string,
  ) {}

  async handle(route: Route, page: Page) {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/screens.js")
      return route.fulfill({
        body: this.script,
        contentType: "text/javascript",
      });
    if (!path.startsWith("/api/"))
      return route.fulfill({
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        contentType: "text/html; charset=utf-8",
      });
    const headers = await request.allHeaders();
    const withSession = await this.holdsCookie();
    const method = request.method();
    this.order.push(path);
    this.sent.push({
      method,
      path,
      origin: headers.origin,
      body: request.postData() ? JSON.parse(request.postData() ?? "") : null,
      pageUrl: page.url(),
      withSession,
    });
    const json = (status: number, body: unknown, extra = {}) =>
      route.fulfill({
        status,
        contentType: "application/json",
        headers: extra,
        body: JSON.stringify(body),
      });

    if (path === "/api/auth/window/session" && method === "POST") {
      await this.hold;
      const answer = (this.redeem.length > 1
        ? this.redeem.shift()
        : this.redeem[0]) ?? { status: 200, body: { ok: true } };
      if (answer.status !== 200) return json(answer.status, answer.body);
      this.signedIn = true;
      await this.keepCookie();
      return json(200, answer.body, {
        "set-cookie": `${SESSION_COOKIE}=s1; Path=/; HttpOnly; SameSite=Lax`,
      });
    }
    if (path === "/api/auth/sign-out" && method === "POST") {
      this.signedIn = false;
      return json(200, { success: true });
    }
    // Desktop's sign-in in the person's browser, which hands Desktop its code.
    if (path === "/api/auth/window/sign-in")
      return route.fulfill({
        contentType: "text/html",
        body: "<h1>Back to OpenBot Desktop</h1>",
      });
    if (path === "/api/auth/hosted/sign-in")
      return route.fulfill({
        contentType: "text/html",
        body: "<h1>Sign in to CopilotKit</h1>",
      });
    if (path === "/api/auth/sign-in/social" && method === "POST")
      return json(200, { url: `${ORIGIN}/provider`, redirect: false });
    if (path === `${ORGANIZATION}/deployment`)
      return json(
        200,
        GetDeploymentResponse.parse({
          ...getGetDeploymentResponseMock(),
          authProviders: this.way === "hosted" ? [] : ["google"],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: this.way === "hosted",
        }),
      );
    if (!(this.signedIn && withSession))
      return route.fulfill({
        status: 401,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "https://open.bot/errors/auth-unauthenticated",
          title: "Authentication is required.",
          status: 401,
          detail: "Authentication required.",
          code: "AUTH_UNAUTHENTICATED",
          category: "auth",
          retryable: false,
          requestId: "req_test",
          traceId: "trace_test",
        }),
      });
    // An admin's write: refused until the hosted sign-in's proof is renewed, for the person, here.
    if (path === ME && method === "PATCH") {
      this.writes.push(headers["idempotency-key"] ?? "");
      if (!this.renewed)
        return route.fulfill({
          status: 401,
          contentType: "application/problem+json",
          headers: { "OpenBot-Sign-In": "/api/auth/hosted/sign-in" },
          body: JSON.stringify({
            title: "Your sign-in needs renewing.",
            status: 401,
            detail: "Your sign-in needs renewing.",
            code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
          }),
        });
      return json(200, { person: { id: "travis", name: "Travis R." } });
    }
    if (path === ME && method === "GET")
      return json(200, {
        person: personBody({
          id: "travis",
          name: "Travis Reed",
          email: "travis@example.com",
          role: "member",
          onboarding: { step: 1, completedAt: "2026-11-01T09:00:00.000Z" },
        }),
        openbotVersion: "v1.2.8",
      });
    // recordDesktopInstallation, as the server answers it with a session.
    if (path === INSTALLATIONS && method === "POST")
      return route.fulfill({ status: 204 });
    if (path === `${ME}/terms`)
      return json(200, GetServiceTermsResponse.parse(NO_TERMS));
    if (path === `${ME}/preferences`)
      return json(200, {
        messageListEmphasis: "thread",
        selfHostBannerDismissed: false,
        narration: null,
        skin: "openbot",
        proactive: "on",
      });
    return route.fulfill({
      status: 404,
      contentType: "application/problem+json",
      body: JSON.stringify({ detail: "Not found." }),
    });
  }

  asked(path: string) {
    return this.sent.filter((request) => request.path === path);
  }
}

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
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
    entrypoints: [join(import.meta.dir, "desktop-window-sign-in.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    external: ["maplibre-gl"],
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type DesktopCall = { name: string; args: unknown };

/**
 * OpenBot Desktop's window at `origin + path`, its desktop app having `commands`, and OpenBot
 * behind it. `run` gets the page, OpenBot, and every command the page asked Desktop.
 */
async function inWindow(
  options: {
    engine: string;
    way?: Way;
    origin?: string;
    path: string;
    /** The desktop app's commands, or null for the person's own browser, with no desktop app. */
    commands?: string[] | null;
    /** Commands the desktop app has but refuses, with what it says (`<kind>: <sentence>`). */
    refusals?: Record<string, string>;
    /** Commands the desktop app has and never answers. */
    unanswered?: string[];
    signedIn?: boolean;
    prepare?: (openbot: FakeOpenBot) => void;
    /** Something answering in OpenBot's place before the window opens, a captive portal say. */
    between?: (page: Page) => Promise<unknown>;
  },
  run: (
    page: Page,
    openbot: FakeOpenBot,
    calls: DesktopCall[],
  ) => Promise<void>,
) {
  const browser = browsers.get(options.engine);
  if (!browser) throw new Error(`no ${options.engine}`);
  const origin = options.origin ?? ORIGIN;
  const openbot = new FakeOpenBot(options.way ?? "hosted", script);
  options.prepare?.(openbot);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  // Closed when the test ends, however it ends: a wait that never ends never reaches the `finally`.
  atTestEnd(() => context.close());
  const calls: DesktopCall[] = [];
  await context.exposeBinding(
    "__openbotDesktop",
    (_source, name: string, args: unknown) => {
      calls.push({ name, args });
      openbot.order.push(`desktop:${name}`);
    },
  );
  await context.addInitScript(
    ({
      commands,
      refusals,
      unanswered,
    }: {
      commands: string[] | null;
      refusals: Record<string, string>;
      unanswered: string[];
    }) => {
      // How long the tab's history was when it first opened this OpenBot, kept across its pages.
      if (sessionStorage.getItem("test-history-start") === null)
        sessionStorage.setItem("test-history-start", String(history.length));
      if (commands === null) return;
      const record = (
        window as unknown as {
          __openbotDesktop: (name: string, args: unknown) => Promise<void>;
        }
      ).__openbotDesktop;
      (
        window as unknown as { __TAURI_INTERNALS__: unknown }
      ).__TAURI_INTERNALS__ = {
        transformCallback: () => 0,
        unregisterCallback: () => undefined,
        invoke: async (command: string, args?: unknown) => {
          const name = command.replace("plugin:openbot-desktop|", "");
          await record(name, args ?? null);
          // Tauri's own refusal of a command the app doesn't have (tauri/src/ipc/authority.rs).
          if (!commands.includes(name))
            throw `openbot-desktop.${name} not allowed. Command not found`;
          // The command's own refusal, in Desktop's words.
          const refusal = refusals[name];
          if (refusal !== undefined) throw refusal;
          if (unanswered.includes(name)) return new Promise(() => {});
          if (name === "connection")
            return { mode: "connected", address: "https://my.open.bot" };
          return null;
        },
      };
    },
    {
      commands: options.commands === undefined ? NEW_DESKTOP : options.commands,
      refusals: options.refusals ?? {},
      unanswered: options.unanswered ?? [],
    },
  );
  openbot.keepCookie = () =>
    context.addCookies([{ name: SESSION_COOKIE, value: "s1", url: origin }]);
  openbot.holdsCookie = async () =>
    (await context.cookies(origin)).some(
      (cookie) => cookie.name === SESSION_COOKIE && cookie.value === "s1",
    );
  if (options.signedIn) {
    openbot.signedIn = true;
    await openbot.keepCookie();
  }
  const page = await context.newPage();
  // The whole app is one script here, and a loaded machine takes a while to run it.
  page.setDefaultTimeout(90_000);
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => openbot.console.push(message.text()));
  await page.route(`${origin}/**`, (route) => openbot.handle(route, page));
  // Routed after OpenBot, so it answers first: what stands between the window and OpenBot.
  await options.between?.(page);
  try {
    // Not waiting for `load`: a case holds the page's own request for the code while it looks.
    await page.goto(`${origin}${options.path}`, { waitUntil: "commit" });
    await run(page, openbot, calls);
  } catch (error) {
    // What the window asked and saw, for a failure to be read.
    console.error(
      openbot.order.join("\n"),
      "\nlanded:",
      page.url(),
      "\ncookies:",
      JSON.stringify(await context.cookies()),
      "\npage:",
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(0, 400),
    );
    throw error;
  } finally {
    await context.close();
  }
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const landed = (page: Page) => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}${url.hash}`;
};
/** How many entries the tab's history gained since it first opened this OpenBot. */
const historyAdded = (page: Page) =>
  page.evaluate(
    () => history.length - Number(sessionStorage.getItem("test-history-start")),
  );
const named = (calls: DesktopCall[], name: string) =>
  calls.filter((call) => call.name === name);
const conversation = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Conversation" }).waitFor();
const home = (page: Page) => page.locator("[data-app-home]").waitFor();

const fragment = (next: string) =>
  `/desktop/signed-in#code=one-time-code&code_verifier=the-verifier&next=${encodeURIComponent(next)}`;

describe.concurrent.skipIf(!asked)(
  "/desktop/signed-in swaps the code for the window's cookie",
  () => {
    endWaitsAfterAll();
    for (const engine of engines) {
      test(`reads the fragment, takes it off the address, posts it, and goes on to next, in ${engine}`, async () => {
        let release = () => {};
        await inWindow(
          {
            engine,
            path: fragment("/channel/c_1?message=m1"),
            prepare: (openbot) => {
              openbot.hold = new Promise((done) => {
                release = done;
              });
            },
          },
          async (page, openbot, calls) => {
            // While the code is out: the address has no fragment, and no entry of the history does.
            await page.waitForFunction(() => location.hash === "");
            expect(landed(page)).toBe("/desktop/signed-in");
            expect(await historyAdded(page)).toBe(0);
            await shoot(page, `desktop-window-redeeming-${engine}`);
            release();
            await conversation(page);
            expect(landed(page)).toBe("/channel/c_1?message=m1");
            const [redeemed, ...again] = openbot.asked(
              "/api/auth/window/session",
            );
            expect(again).toEqual([]);
            expect(redeemed).toMatchObject({
              method: "POST",
              origin: ORIGIN,
              body: { code: "one-time-code", code_verifier: "the-verifier" },
            });
            expect(redeemed?.pageUrl).toBe(`${ORIGIN}/desktop/signed-in`);
            // The gate's own question went out with the session cookie the answer set.
            expect(openbot.asked(ME).length).toBeGreaterThan(0);
            // Replaced, never pushed: back doesn't return to the page with the code.
            expect(await historyAdded(page)).toBe(0);
            expect(named(calls, "window_sign_in_failed")).toEqual([]);
            // No installation id in this hand-off, so the page tells OpenBot of none.
            expect(openbot.asked(INSTALLATIONS)).toEqual([]);
            // Desktop is told the code traded, once, after the trade and before the app asks
            // anything: setup ends there, not before.
            expect(named(calls, "window_signed_in")).toEqual([
              { name: "window_signed_in", args: null },
            ]);
            const told = openbot.order.indexOf("desktop:window_signed_in");
            expect(told).toBeGreaterThan(
              openbot.order.indexOf("/api/auth/window/session"),
            );
            expect(told).toBeLessThan(openbot.order.indexOf(ME));
          },
        );
      }, 240_000);

      test(`with Desktop's installation id, tells OpenBot which installation signed in, once, after the trade, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: `${fragment("/channel/c_1?message=m1")}&installation_id=${handOff.installation_id}`,
          },
          async (page, openbot) => {
            await conversation(page);
            expect(landed(page)).toBe("/channel/c_1?message=m1");
            // Sent without waiting for its answer, so it may arrive just after the window lands.
            for (
              let i = 0;
              i < 50 && openbot.asked(INSTALLATIONS).length === 0;
              i += 1
            )
              await page.waitForTimeout(100);
            await page.waitForTimeout(300);
            expect(openbot.asked(INSTALLATIONS)).toHaveLength(1);
            const [recorded] = openbot.asked(INSTALLATIONS);
            expect(recorded).toMatchObject({
              method: "POST",
              origin: ORIGIN,
              body: { installationId: handOff.installation_id },
              pageUrl: `${ORIGIN}/desktop/signed-in`,
              // With the session the trade just set, and answered 204: nothing was logged as refused.
              withSession: true,
            });
            expect(
              openbot.console.filter((line) =>
                line.includes("The Desktop installation"),
              ),
            ).toEqual([]);
            // After the code was traded, never before it.
            expect(openbot.order.indexOf(INSTALLATIONS)).toBeGreaterThan(
              openbot.order.indexOf("/api/auth/window/session"),
            );
          },
        );
      }, 240_000);

      test(`a Desktop from before window_signed_in still goes on to next, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: fragment("/channel/c_1"),
            commands: COOKIE_DESKTOP_BEFORE_TRADED,
          },
          async (page, openbot, calls) => {
            await conversation(page);
            expect(landed(page)).toBe("/channel/c_1");
            expect(openbot.asked("/api/auth/window/session")).toHaveLength(1);
            // Asked, refused in Tauri's words, and the window went on regardless.
            expect(named(calls, "window_signed_in")).toHaveLength(1);
            expect(named(calls, "window_sign_in_failed")).toEqual([]);
          },
        );
      }, 240_000);

      test(`a Desktop that doesn't answer window_signed_in never holds the window, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: fragment("/channel/c_1"),
            unanswered: ["window_signed_in"],
          },
          async (page, openbot, calls) => {
            // Traded and told: the window waits for Desktop's answer before it goes on, as long
            // as it waits for none.
            await waitUntil(
              () =>
                openbot.asked("/api/auth/window/session").length === 1 &&
                named(calls, "window_signed_in").length === 1,
              "the code traded and Desktop told",
            );
            await page.waitForTimeout(1_000);
            expect(landed(page)).toBe("/desktop/signed-in");
            await conversation(page);
            expect(landed(page)).toBe("/channel/c_1");
            expect(named(calls, "window_signed_in")).toHaveLength(1);
          },
        );
      }, 240_000);

      for (const [name, outside] of [
        ["another site", "https://evil.test/steal"],
        ["another host's //address", "//evil.test/steal"],
        ["a backslash", "/\\evil.test"],
      ])
        test(`${name} as next lands on home, in ${engine}`, async () => {
          await inWindow(
            { engine, path: fragment(outside) },
            async (page, openbot) => {
              await home(page);
              expect(landed(page)).toBe("/");
              expect(openbot.asked("/api/auth/window/session")).toHaveLength(1);
            },
          );
        }, 240_000);

      test(`a refused code tells Desktop and says the sign-in didn't finish, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: fragment("/channel/c_1"),
            prepare: (openbot) => {
              openbot.redeem = [
                { status: 400, body: { error: "invalid_code" } },
              ];
            },
          },
          async (page, openbot, calls) => {
            await page
              .getByRole("heading", { level: 1, name: "Couldn't sign in" })
              .waitFor();
            expect(landed(page)).toBe("/desktop/signed-in");
            expect(named(calls, "window_sign_in_failed")).toEqual([
              {
                name: "window_sign_in_failed",
                args: { reason: "invalid_code" },
              },
            ]);
            // Not signed in, so the app behind the gate was never asked for, and Desktop was never
            // told the code traded.
            expect(openbot.asked(ME)).toEqual([]);
            expect(named(calls, "window_signed_in")).toEqual([]);
            await expectSettled(() =>
              page.getByRole("link", { name: "Sign in" }).getAttribute("href"),
            ).toBe("/sign");
            await shoot(page, `desktop-window-sign-in-failed-${engine}`);
          },
        );
      }, 240_000);

      test(`a code refused for where it came from is sent once more, and signs in, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: fragment("/channel/c_1"),
            prepare: (openbot) => {
              openbot.redeem = [
                { status: 403, body: { error: "invalid_origin" } },
                { status: 200, body: { ok: true } },
              ];
            },
          },
          async (page, openbot, calls) => {
            await conversation(page);
            expect(openbot.asked("/api/auth/window/session")).toHaveLength(2);
            expect(named(calls, "window_sign_in_failed")).toEqual([]);
          },
        );
      }, 240_000);

      test(`refused for where it came from twice, Desktop is told it was refused, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: fragment("/channel/c_1"),
            prepare: (openbot) => {
              openbot.redeem = [
                { status: 403, body: { error: "invalid_origin" } },
              ];
            },
          },
          async (page, openbot, calls) => {
            await page
              .getByRole("heading", { level: 1, name: "Couldn't sign in" })
              .waitFor();
            expect(openbot.asked("/api/auth/window/session")).toHaveLength(2);
            expect(named(calls, "window_sign_in_failed")).toEqual([
              { name: "window_sign_in_failed", args: { reason: "refused" } },
            ]);
            expect(named(calls, "window_signed_in")).toEqual([]);
          },
        );
      }, 240_000);

      test(`no code at all is a failed sign-in, and nothing is posted, in ${engine}`, async () => {
        await inWindow(
          { engine, path: "/desktop/signed-in" },
          async (page, openbot, calls) => {
            await page
              .getByRole("heading", { level: 1, name: "Couldn't sign in" })
              .waitFor();
            expect(openbot.asked("/api/auth/window/session")).toEqual([]);
            expect(named(calls, "window_sign_in_failed")).toHaveLength(1);
            expect(named(calls, "window_signed_in")).toEqual([]);
          },
        );
      }, 240_000);
    }
  },
);

describe.concurrent.skipIf(!asked)(
  "Signing in inside Desktop in cookie mode",
  () => {
    endWaitsAfterAll();
    for (const engine of engines) {
      test(`OpenBot Cloud's Sign in asks Desktop to sign in in the browser, with where to come back, in ${engine}`, async () => {
        await inWindow(
          { engine, way: "hosted", path: "/channel/c_1" },
          async (page, openbot, calls) => {
            // Refused, the window goes to the sign-in screen as a browser does.
            await page.waitForURL(`${ORIGIN}/sign?next=%2Fchannel%2Fc_1`);
            const button = page.getByRole("link", {
              name: "Sign in or start a free trial",
            });
            await button.waitFor();
            await shoot(page, `desktop-window-sign-screen-hosted-${engine}`);
            await button.click();
            await waitUntil(
              () => named(calls, "sign_in_with_browser").length > 0,
              "Desktop to be asked to sign in with the browser",
            );
            expect(named(calls, "sign_in_with_browser")).toEqual([
              { name: "sign_in_with_browser", args: { next: "/channel/c_1" } },
            ]);
            // The window stayed: the hosted sign-in is the browser's, not this window's.
            expect(openbot.asked("/api/auth/hosted/sign-in")).toEqual([]);
            expect(landed(page)).toBe("/sign?next=%2Fchannel%2Fc_1");
            await expectSettled(() => button.textContent()).toBe(
              "Sign in or start a free trial",
            );
          },
        );
      }, 240_000);

      test(`a provider's button asks Desktop to sign in in the browser, in ${engine}`, async () => {
        await inWindow(
          { engine, way: "better-auth", path: "/sign" },
          async (page, openbot, calls) => {
            await page
              .getByRole("button", { name: "Continue with Google" })
              .click();
            await waitUntil(
              () => named(calls, "sign_in_with_browser").length > 0,
              "Desktop to be asked to sign in with the browser",
            );
            expect(named(calls, "sign_in_with_browser")).toEqual([
              { name: "sign_in_with_browser", args: {} },
            ]);
            expect(openbot.asked("/api/auth/sign-in/social")).toEqual([]);
          },
        );
      }, 240_000);

      test(`an older Desktop without the command signs in as before, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            way: "hosted",
            path: "/sign?next=%2Fchannel%2Fc_1",
            commands: OLDER_DESKTOP,
          },
          async (page, openbot, calls) => {
            await page
              .getByRole("link", { name: "Sign in or start a free trial" })
              .click();
            await page
              .getByRole("heading", { name: "Sign in to CopilotKit" })
              .waitFor();
            expect(named(calls, "sign_in_with_browser")).toHaveLength(1);
            expect(openbot.asked("/api/auth/hosted/sign-in")).toHaveLength(1);
          },
        );
        await inWindow(
          {
            engine,
            way: "better-auth",
            path: "/sign",
            commands: OLDER_DESKTOP,
          },
          async (page, openbot) => {
            await page
              .getByRole("button", { name: "Continue with Google" })
              .click();
            await waitUntil(
              () => openbot.asked("/api/auth/sign-in/social").length > 0,
              "the window to ask OpenBot to sign in",
            );
            expect(openbot.asked("/api/auth/sign-in/social")).toHaveLength(1);
          },
        );
      }, 240_000);

      test(`Desktop's reason a sign-in didn't go through shows where the screen says why, in ${engine}`, async () => {
        const refusals = {
          sign_in_with_browser:
            "sign-in-cancelled: The sign-in was closed before it finished. Sign in again to keep going.",
        };
        await inWindow(
          { engine, way: "hosted", path: "/sign", refusals },
          async (page, openbot) => {
            const button = page.getByRole("link", {
              name: "Sign in or start a free trial",
            });
            await button.click();
            await page
              .getByRole("alert")
              .getByText(
                "The sign-in was closed before it finished. Sign in again to keep going.",
              )
              .waitFor();
            // Only the sentence: never Desktop's kind, and never the window leaving.
            await expectSettled(() =>
              page.getByRole("alert").first().textContent(),
            ).not.toContain("sign-in-cancelled");
            expect(openbot.asked("/api/auth/hosted/sign-in")).toEqual([]);
            await expectSettled(() => button.textContent()).toBe(
              "Sign in or start a free trial",
            );
            await shoot(
              page,
              `desktop-window-sign-in-refused-hosted-${engine}`,
            );
          },
        );
        await inWindow(
          { engine, way: "better-auth", path: "/sign", refusals },
          async (page, openbot) => {
            await page
              .getByRole("button", { name: "Continue with Google" })
              .click();
            await page
              .getByRole("alert")
              .getByText(
                "The sign-in was closed before it finished. Sign in again to keep going.",
              )
              .waitFor();
            expect(openbot.asked("/api/auth/sign-in/social")).toEqual([]);
            await shoot(
              page,
              `desktop-window-sign-in-refused-google-${engine}`,
            );
          },
        );
      }, 240_000);
    }
  },
);

describe.concurrent.skipIf(!asked)(
  "OpenBot ending the window's session",
  () => {
    endWaitsAfterAll();
    for (const engine of engines) {
      test(`a 401 in cookie mode goes to the sign-in screen and never asks Desktop to sign out, in ${engine}`, async () => {
        await inWindow(
          { engine, path: "/channel/c_1" },
          async (page, _openbot, calls) => {
            await page.waitForURL(`${ORIGIN}/sign?next=%2Fchannel%2Fc_1`);
            await page
              .getByRole("heading", {
                level: 1,
                name: "Sign in to OpenBot",
              })
              .waitFor();
            expect(named(calls, "sign_out")).toEqual([]);
            expect(named(calls, "sign_in_refused")).toEqual([]);
            // Still asked at boot: Desktop tells a real OpenBot page from the webview's error page by it.
            expect(named(calls, "connection").length).toBeGreaterThan(0);
          },
        );
      }, 240_000);

      test(`on the relay a 401 still asks Desktop about the refused sign-in, as before, in ${engine}`, async () => {
        await inWindow(
          { engine, origin: RELAY, path: "/channel/c_1" },
          async (page, _openbot, calls) => {
            await page.waitForURL(`${RELAY}/sign?next=%2Fchannel%2Fc_1`);
            // Desktop holds the relay's sign-in, so it is the one asked (`sign_in_refused`), which ended it.
            expect(named(calls, "sign_in_refused")).toHaveLength(1);
          },
        );
      }, 240_000);

      test(`a captive portal in OpenBot's place shows the connection line and never signs out, in ${engine}`, async () => {
        let portal = true;
        await inWindow(
          {
            engine,
            path: "/channel/c_1",
            signedIn: true,
            between: (page) =>
              page.route(`${ORIGIN}/api/**`, (route) =>
                portal
                  ? route.fulfill({
                      status: 200,
                      contentType: "text/html",
                      body: "<!doctype html><title>Wi-Fi</title><h1>Accept the terms to connect</h1>",
                    })
                  : route.fallback(),
              ),
          },
          async (page, _openbot, calls) => {
            await page
              .getByRole("complementary", { name: "Connection" })
              .waitFor();
            await shoot(page, `desktop-window-captive-portal-${engine}`);
            // Never the sign-in screen, and Desktop is never asked to end anything.
            expect(landed(page)).toBe("/channel/c_1");
            expect(named(calls, "sign_out")).toEqual([]);
            expect(named(calls, "sign_in_refused")).toEqual([]);

            // OpenBot answers again: in by itself, still signed in.
            portal = false;
            await conversation(page);
            expect(landed(page)).toBe("/channel/c_1");
          },
        );
      }, 240_000);

      test(`signing out signs out here, then asks Desktop to forget the address, in ${engine}`, async () => {
        await inWindow(
          { engine, path: "/settings", signedIn: true },
          async (page, openbot, calls) => {
            await page.getByRole("button", { name: "Sign out" }).click();
            await waitUntil(
              () => named(calls, "sign_out").length > 0,
              "Desktop to be asked to sign out",
            );
            expect(named(calls, "sign_out")).toHaveLength(1);
            expect(openbot.asked("/api/auth/sign-out")).toHaveLength(1);
            // Signed out here first, then Desktop forgets the address.
            expect(
              openbot.order.indexOf("/api/auth/sign-out"),
            ).toBeGreaterThanOrEqual(0);
            expect(openbot.order.indexOf("/api/auth/sign-out")).toBeLessThan(
              openbot.order.indexOf("desktop:sign_out"),
            );
            // Never the hosted sign-out, which would leave the window for another site.
            expect(openbot.asked("/api/auth/hosted/sign-out")).toEqual([]);
          },
        );
      }, 240_000);
    }
  },
);

/** Where Desktop's sign-in starts in the person's browser, as the server sends a signed-out one to sign in first. */
const WINDOW_SIGN_IN_START =
  "/api/auth/window/sign-in?code_challenge=abc&code_challenge_method=S256&state=s1&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Fcallback";

describe.concurrent.skipIf(!asked)(
  "Desktop's sign-in in the person's own browser",
  () => {
    endWaitsAfterAll();
    for (const engine of engines) {
      test(`signed in already, the sign-in screen opens the server's window sign-in as a page, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            commands: null,
            signedIn: true,
            path: `/sign?next=${encodeURIComponent(WINDOW_SIGN_IN_START)}`,
          },
          async (page, openbot) => {
            await page
              .getByRole("heading", { name: "Back to OpenBot Desktop" })
              .waitFor();
            expect(landed(page)).toBe(WINDOW_SIGN_IN_START);
            expect(openbot.asked("/api/auth/window/sign-in")).toHaveLength(1);
          },
        );
      }, 240_000);

      test(`signed out, signing in comes back to the server's window sign-in, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            way: "better-auth",
            commands: null,
            path: `/sign?next=${encodeURIComponent(WINDOW_SIGN_IN_START)}`,
          },
          async (page, openbot) => {
            await page
              .getByRole("button", { name: "Continue with Google" })
              .click();
            await waitUntil(
              () => openbot.asked("/api/auth/sign-in/social").length > 0,
              "the window to ask OpenBot to sign in",
            );
            expect(openbot.asked("/api/auth/sign-in/social")[0]?.body).toEqual(
              expect.objectContaining({
                callbackURL: `${ORIGIN}${WINDOW_SIGN_IN_START}`,
              }),
            );
          },
        );
      }, 240_000);
    }
  },
);

/**
 * The offer's Try again, by the toast's own action slot. Not by role: Base UI keeps a high-priority
 * toast `aria-hidden` until it has the focus, and says it through its own live region instead.
 */
const tryAgain = (page: Page) =>
  page.locator('[data-slot="toast-action"]').getByText("Try again");
/** The renewal's offer inside the window, once it shows: the error notice with an action. */
const offer = (page: Page) =>
  page
    .locator('[data-slot="toast"][data-type="error"]')
    .filter({ has: page.locator('[data-slot="toast-action"]') });
/** The success notice once the renewal finished the held write, whatever its words. */
const renewedAndDone = (page: Page) =>
  page.locator('[data-slot="toast"][data-type="success"]');
describe.concurrent.skipIf(!asked)(
  "A hosted sign-in renewal inside Desktop in cookie mode",
  () => {
    endWaitsAfterAll();
    for (const engine of engines) {
      test(`opens in the person's browser, keeps the window, and sends the write once when the window has the focus again, in ${engine}`, async () => {
        await inWindow(
          { engine, path: "/settings", signedIn: true },
          async (page, openbot, calls) => {
            await page.getByRole("button", { name: "Save name" }).click();
            await offer(page).waitFor();
            // Opened in the person's browser, at this OpenBot's renewal, coming back to this page.
            const opened = named(calls, "open_in_browser");
            expect(opened).toHaveLength(1);
            const url = new URL(
              (opened[0]?.args as { url?: string } | undefined)?.url ?? "",
            );
            expect(`${url.origin}${url.pathname}`).toBe(
              `${ORIGIN}/api/auth/hosted/sign-in`,
            );
            expect(url.searchParams.get("returnTo")).toStartWith(
              `${ORIGIN}/settings`,
            );
            // The window stayed: it never went to the hosted sign-in itself.
            expect(landed(page)).toBe("/settings");
            expect(openbot.asked("/api/auth/hosted/sign-in")).toEqual([]);
            await shoot(page, `desktop-window-renewal-offered-${engine}`);

            // Renewed in the browser; back in the window, it asks again.
            openbot.renewed = true;
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await renewedAndDone(page).waitFor();
            // The write went out twice in all: refused once, then sent once more with its own key.
            expect(openbot.writes).toEqual(["key-1", "key-1"]);
            expect(named(calls, "open_in_browser")).toHaveLength(1);
          },
        );
      }, 240_000);

      test(`Try again before the browser is done keeps the offer and the write, then sends it once, in ${engine}`, async () => {
        await inWindow(
          { engine, path: "/settings", signedIn: true },
          async (page, openbot, calls) => {
            await page.getByRole("button", { name: "Save name" }).click();
            await offer(page).waitFor();
            await tryAgain(page).click();
            await waitUntil(
              () => openbot.writes.length === 2,
              () => `two writes to OpenBot (so far ${openbot.writes.length})`,
            );
            await offer(page).waitFor();
            // Not opened in the browser a second time so soon after the first.
            expect(named(calls, "open_in_browser")).toHaveLength(1);
            expect(landed(page)).toBe("/settings");

            openbot.renewed = true;
            await tryAgain(page).click();
            await renewedAndDone(page).waitFor();
            expect(openbot.writes).toEqual(["key-1", "key-1", "key-1"]);
          },
        );
      }, 240_000);

      test(`a desktop app that can't open the browser renews in the window, as before, in ${engine}`, async () => {
        await inWindow(
          {
            engine,
            path: "/settings",
            signedIn: true,
            commands: NEW_DESKTOP.filter(
              (command) => command !== "open_in_browser",
            ),
          },
          async (page, openbot) => {
            await page.getByRole("button", { name: "Save name" }).click();
            await page
              .getByRole("heading", { name: "Sign in to CopilotKit" })
              .waitFor();
            expect(openbot.asked("/api/auth/hosted/sign-in")).toHaveLength(1);
          },
        );
      }, 240_000);
    }
  },
);
