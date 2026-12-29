import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { parse } from "yaml";
import { ListApiKeysResponse } from "@/lib/api/generated/api-keys/api-keys.zod";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { GetServiceTermsResponse } from "@/lib/api/generated/people/people.zod";
import { resumeUrlFor, signInReturnPath } from "@/lib/auth/resume";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Signing in brings a person back to the page they opened, not to home.
 *
 * Reported from OpenBot Desktop connected to OpenBot Cloud: Settings, API keys says keys are
 * managed in the browser and offers Open in browser. A browser that isn't signed in opened
 * `/settings/api-keys`, went through sign-in, and landed on home. The signed-in gate sent it to
 * `/sign` with nothing of where it was going, so every way in came back to the origin.
 *
 * In a real browser, Chromium and WebKit, through the app's own gate (`_authed`), its own sign-in
 * screen (`/sign`) and its own API keys page, and the whole round trip each sign-in makes over
 * real HTTP, with real redirects and a real session cookie:
 *
 * - OpenBot Cloud: the app's link to `/api/auth/hosted/sign-in?returnTo=`, the server on to Ops'
 *   handoff page (another origin, where the person signs in), Ops back to the server's callback with
 *   a one-time code, and the callback on to the return address Ops handed back at the exchange,
 *   only when it is on the app's own origin (the server's `returnAddress`).
 * - Every other OpenBot: Better Auth's social sign-in (`POST /api/auth/sign-in/social` with
 *   `callbackURL`), the provider's page (another origin), and Better Auth's callback on to
 *   `callbackURL`, only on a trusted origin, as Better Auth checks it.
 *
 * A return address that is not a path on this app (another site, `//host`) is refused, and the
 * person lands on home, as anybody does who opened home or no page in particular.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/sign-in-returns-there.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> the page each sign-in lands on is saved as
 * sign-in-lands-<way>-<case>-<engine>.png.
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
const ORGANIZATION = "/api/v2/organizations/default";
const ME = `${ORGANIZATION}/people/me`;
const SESSION_COOKIE = "openbot.session_token";

type Example = { value: Record<string, unknown> };
const spec = parse(
  readFileSync(join(APP, "..", "api", "openapi.yaml"), "utf8"),
) as { components: { examples: Record<string, Example> } };
const NO_TERMS = spec.components.examples.ServiceTermsNoneExample?.value;
if (!NO_TERMS) throw new Error("the spec has no ServiceTermsNoneExample");

type Way = "hosted" | "better-auth";

const redirect = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 302, headers: { location, ...headers } });

const page = (body: string) =>
  new Response(`<!doctype html><html lang="en"><body>${body}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const escapeAttribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/**
 * One OpenBot's server, the hosted sign-in's Ops, and a social sign-in's provider: three servers
 * on 127.0.0.1, so three origins, answering signing in as the real ones do.
 */
class FakeServers {
  /** Every return address the app asked a sign-in for, as the server received it. */
  asked: string[] = [];
  /** Every hosted sign-in's whole query, as the server received it. */
  signInQueries: URLSearchParams[] = [];
  /** Ops' handoffs, by code: the return address each was issued with, handed back at the exchange. */
  private handoffs = new Map<string, string | null>();
  /** Better Auth's states, by state: the `callbackURL` each sign-in started with. */
  private states = new Map<string, string>();
  private sessions = new Set<string>();
  private servers: ReturnType<typeof Bun.serve>[] = [];
  origin = "";
  ops = "";
  provider = "";

  constructor(
    readonly way: Way,
    private readonly script: string,
  ) {}

  start() {
    const serve = (
      fetch: (request: Request) => Response | Promise<Response>,
    ) => {
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
      this.servers.push(server);
      return `http://127.0.0.1:${server.port}`;
    };
    this.origin = serve((request) => this.openbot(request));
    this.ops = serve((request) => this.opsPage(request));
    this.provider = serve((request) => this.providerPage(request));
    return this;
  }

  stop() {
    for (const server of this.servers) server.stop(true);
  }

  /** A session this server opened, as its cookie, for a browser that is signed in already. */
  session(): { name: string; value: string; url: string } {
    const value = `session-${this.sessions.size + 1}`;
    this.sessions.add(value);
    return { name: SESSION_COOKIE, value, url: this.origin };
  }

  private signedIn(request: Request): boolean {
    const cookies = request.headers.get("cookie") ?? "";
    return cookies
      .split(";")
      .map((cookie) => cookie.trim().split("="))
      .some(
        ([name, value]) =>
          name === SESSION_COOKIE && this.sessions.has(value ?? ""),
      );
  }

  /** Opens a session and answers with the redirect that carries its cookie. */
  private signIn(location: string) {
    const { value } = this.session();
    return redirect(location, {
      "set-cookie": `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax`,
    });
  }

  /**
   * The return address the server sends a person to once they are signed in: an address on the
   * app's own origin, else the app itself. The server's
   * `returnAddress`, and Better Auth's trusted-origin check on `callbackURL`, both come to this for
   * an app served at one origin.
   */
  private returnAddress(wanted: string | null | undefined): string {
    if (!wanted) return this.origin;
    return this.onThisOrigin(wanted)
      ? new URL(wanted, this.origin).href
      : this.origin;
  }

  private onThisOrigin(address: string): boolean {
    try {
      return new URL(address, this.origin).origin === this.origin;
    } catch {
      return false;
    }
  }

  private async openbot(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/screens.js")
      return new Response(this.script, {
        headers: { "content-type": "text/javascript" },
      });
    if (path.startsWith("/files/")) {
      const font = join(
        // The app's own face (app/src/styles.css); Inter is no longer installed, so this served
        // no font at all and the page was measured in the browser's fallback.
        packageDir("@fontsource-variable/inter"),
        "files",
        path.split("/").pop() ?? "",
      );
      return existsSync(font)
        ? new Response(Bun.file(font))
        : new Response(null, { status: 404 });
    }
    if (!path.startsWith("/api/"))
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    return this.api(request, url);
  }

  private async api(request: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    const method = request.method;

    // OpenBot Cloud: on to Ops' handoff start, with this server's callback and the return address.
    if (path === "/api/auth/hosted/sign-in" && this.way === "hosted") {
      const returnTo = url.searchParams.get("returnTo");
      this.asked.push(returnTo ?? "");
      this.signInQueries.push(new URLSearchParams(url.search));
      const start = new URL(`${this.ops}/intelligence/handoff`);
      start.searchParams.set("destinationApp", "openbot");
      start.searchParams.set(
        "targetUrl",
        `${this.origin}/api/auth/hosted/callback`,
      );
      start.searchParams.set("returnToUrl", this.returnAddress(returnTo));
      return redirect(start.href);
    }
    // Back from Ops: the code is redeemed, the session opened, and on to the return address Ops kept.
    if (path === "/api/auth/hosted/callback" && this.way === "hosted") {
      const code = url.searchParams.get("handoffCode") ?? "";
      if (!this.handoffs.has(code))
        return redirect(`${this.origin}/api/auth/error`);
      const returnToUrl = this.handoffs.get(code);
      this.handoffs.delete(code);
      return this.signIn(this.returnAddress(returnToUrl));
    }
    // Better Auth's social sign-in: the provider's page, remembering where to come back to.
    if (
      path === "/api/auth/sign-in/social" &&
      method === "POST" &&
      this.way === "better-auth"
    ) {
      const { callbackURL } = (await request.json()) as {
        callbackURL?: string;
      };
      this.asked.push(callbackURL ?? "");
      // Better Auth refuses a callbackURL on an origin it does not trust.
      if (callbackURL && !this.onThisOrigin(callbackURL))
        return Response.json(
          { message: "Invalid callbackURL" },
          { status: 403 },
        );
      const state = `state-${this.states.size + 1}`;
      this.states.set(state, callbackURL ?? "/");
      return Response.json({
        url: `${this.provider}/o/oauth2/auth?state=${state}`,
        redirect: true,
      });
    }
    // Back from the provider: the session opened, and on to the callbackURL the sign-in started with.
    if (path === "/api/auth/callback/google" && this.way === "better-auth") {
      const state = url.searchParams.get("state") ?? "";
      const callbackURL = this.states.get(state);
      if (callbackURL === undefined)
        return redirect(`${this.origin}/api/auth/error`);
      this.states.delete(state);
      return this.signIn(this.returnAddress(callbackURL));
    }

    if (path === `${ORGANIZATION}/deployment`)
      return Response.json(
        GetDeploymentResponse.parse({
          ...getGetDeploymentResponseMock(),
          authProviders: this.way === "hosted" ? [] : ["google"],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: this.way === "hosted",
        }),
      );
    if (!this.signedIn(request))
      return Response.json(
        {
          type: "https://open.bot/errors/auth-unauthenticated",
          title: "Authentication is required.",
          status: 401,
          detail: "Authentication required.",
          code: "AUTH_UNAUTHENTICATED",
          category: "auth",
          retryable: false,
          requestId: "req_test",
          traceId: "trace_test",
        },
        {
          status: 401,
          headers: { "content-type": "application/problem+json" },
        },
      );
    if (path === ME && method === "GET")
      return Response.json({
        person: personBody({
          id: "travis",
          name: "Travis Reed",
          email: "travis@example.com",
          role: "member",
          onboarding: { step: 1, completedAt: "2026-11-01T09:00:00.000Z" },
        }),
        openbotVersion: "v1.2.3",
      });
    if (path === `${ME}/terms`)
      return Response.json(GetServiceTermsResponse.parse(NO_TERMS));
    if (path === `${ME}/api-keys` && method === "GET")
      return Response.json(
        ListApiKeysResponse.parse({ apiKeys: [], nextCursor: null }),
      );
    if (path === `${ME}/approval-preferences`)
      return Response.json({
        enabled: false,
        autoReview: false,
        hostCommands: "ask",
        effectiveHostCommands: "ask",
      });
    if (path === `${ME}/preferences`)
      return Response.json({
        messageListEmphasis: "thread",
        selfHostBannerDismissed: false,
        narration: null,
        skin: "openbot",
        proactive: "on",
      });
    return Response.json(
      { detail: "Not found." },
      {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      },
    );
  }

  /**
   * Ops' handoff start: the person signs in to CopilotKit here, and Ops issues a one-time code,
   * keeping the return address, and sends the browser to the target with it.
   */
  private opsPage(request: Request): Response {
    const url = new URL(request.url);
    if (url.pathname === "/intelligence/handoff/continue") {
      const target = url.searchParams.get("targetUrl") ?? "";
      const code = `code-${this.handoffs.size + 1}`;
      this.handoffs.set(code, url.searchParams.get("returnToUrl"));
      const back = new URL(target);
      back.searchParams.set("handoffCode", code);
      return redirect(back.href);
    }
    const next = new URL(`${this.ops}/intelligence/handoff/continue`);
    for (const [key, value] of url.searchParams)
      next.searchParams.set(key, value);
    return page(
      `<h1>Sign in to CopilotKit</h1><a href="${escapeAttribute(next.href)}">Continue as travis@example.com</a>`,
    );
  }

  /** The provider's page: the person picks their account, and it sends the browser to Better Auth's callback. */
  private providerPage(request: Request): Response {
    const url = new URL(request.url);
    const back = new URL(`${this.origin}/api/auth/callback/google`);
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    back.searchParams.set("code", "provider-code");
    return page(
      `<h1>Choose an account</h1><a href="${escapeAttribute(back.href)}">Continue as travis@example.com</a>`,
    );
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
    entrypoints: [join(import.meta.dir, "sign-in-returns-there.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The gate's module brings the app behind it, whose chat loads a map library only when a Bot
    // draws a map. Nothing here does.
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

/**
 * A browser opening `path` on this OpenBot, signed out unless `signedIn`, and the servers behind
 * it. `run` gets both; the page and the servers are closed after it.
 */
async function withBrowser(
  way: Way,
  engine: string,
  path: string,
  run: (page: Page, servers: FakeServers) => Promise<void>,
  signedIn = false,
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const servers = new FakeServers(way, script).start();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  if (signedIn) await context.addCookies([servers.session()]);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  try {
    await page.goto(`${servers.origin}${path}`);
    await run(page, servers);
  } finally {
    await context.close();
    servers.stop();
  }
}

/** Sign in on the sign-in screen, the way this OpenBot offers, as the person would. */
async function signIn(page: Page, way: Way) {
  if (way === "hosted") {
    await page
      .getByRole("heading", { level: 1, name: "Sign in to OpenBot" })
      .waitFor();
    await page
      .getByRole("link", { name: "Sign in or start a free trial" })
      .click();
    await page
      .getByRole("heading", { name: "Sign in to CopilotKit" })
      .waitFor();
  } else {
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await page.getByRole("heading", { name: "Choose an account" }).waitFor();
  }
  await page
    .getByRole("link", { name: "Continue as travis@example.com" })
    .click();
}

/** The page they landed on, styled as the app draws it, saved when shots are asked for. */
async function shoot(page: Page, name: string) {
  if (!shots) return;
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
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Where the browser is now, without the origin. */
const landed = (page: Page) => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}`;
};
const apiKeysPage = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "API keys" }).waitFor();
const home = (page: Page) => page.locator("[data-app-home]").waitFor();

describe("the page sign-in brings somebody back to", () => {
  test("a path on this app, its query and fragment included", () => {
    expect(signInReturnPath("/settings/api-keys")).toBe("/settings/api-keys");
    expect(signInReturnPath("/settings/api-keys?from=desktop#keys")).toBe(
      "/settings/api-keys?from=desktop#keys",
    );
    expect(signInReturnPath("/channel/c_1?message=m%202")).toBe(
      "/channel/c_1?message=m%202",
    );
  });

  test("nothing that leaves the app, and not home or sign-in itself", () => {
    for (const outside of [
      "https://evil.test/steal",
      "http://openbot.test/settings",
      "//evil.test/steal",
      "/\\evil.test",
      "/\t/evil.test",
      "/\n/evil.test",
      "javascript:alert(1)",
      "settings/api-keys",
      "",
      "/",
      "/sign",
      "/sign?next=%2Fsettings",
      `/${"a".repeat(2001)}`,
      undefined,
      42,
    ])
      expect(signInReturnPath(outside)).toBeUndefined();
  });

  test("an app's flow first, then the page, then the origin", () => {
    const origin = "https://my.open.bot";
    expect(resumeUrlFor(origin, "f 1", "/settings/api-keys")).toBe(
      `${origin}/api/plugins/arcade/verify?flow_id=f%201`,
    );
    expect(resumeUrlFor(origin, undefined, "/settings/api-keys?from=x")).toBe(
      `${origin}/settings/api-keys?from=x`,
    );
    expect(resumeUrlFor(origin, undefined, "//evil.test/steal")).toBe(origin);
    expect(resumeUrlFor(origin, undefined, undefined)).toBe(origin);
  });
});

describe.skipIf(!asked)("Signing in lands on the page that was opened", () => {
  for (const way of ["hosted", "better-auth"] as const)
    for (const engine of engines) {
      test(`${way}: /settings/api-keys opened signed out, signed in, on /settings/api-keys with its query, in ${engine}`, async () => {
        await withBrowser(
          way,
          engine,
          "/settings/api-keys?from=desktop",
          async (page, servers) => {
            await signIn(page, way);
            // Wherever sign-in lands, the API keys page or home, it is seen before it is judged.
            await Promise.race([apiKeysPage(page), home(page)]);
            await shoot(page, `sign-in-lands-${way}-api-keys-${engine}`);
            expect(landed(page)).toBe("/settings/api-keys?from=desktop");
            await apiKeysPage(page);
            // The way in was asked to come back to that page, on this app.
            expect(servers.asked).toEqual([
              `${servers.origin}/settings/api-keys?from=desktop`,
            ]);
          },
        );
      }, 90_000);

      /*
       * A page too long to carry: home with 1,000 Chinese characters handed to its box, 9,000 once
       * encoded. The sign-in is asked to come back to home with a short handle, and home opens with
       * every word. It was refused as a return path, so the person landed on home with none.
       */
      test(`${way}: home with a long non-Latin ?ask= opened signed out comes back with its words, through a short return address, in ${engine}`, async () => {
        const ask = "请把上周的销售数据整理成表格并发给团队"
          .repeat(60)
          .slice(0, 1000);
        await withBrowser(
          way,
          engine,
          `/?ask=${encodeURIComponent(ask)}`,
          async (page, servers) => {
            await page.waitForURL(`${servers.origin}/sign**`);
            await signIn(page, way);
            await home(page);
            await page.locator("[data-app-ask]").waitFor();
            await shoot(page, `sign-in-lands-${way}-long-ask-${engine}`);
            await expectSettled(() =>
              page.locator("[data-app-ask]").textContent(),
            ).toBe(ask);
            expect(new URL(page.url()).searchParams.get("ask")).toBe(ask);
            expect(new URL(page.url()).searchParams.has("openbot-return")).toBe(
              false,
            );
            expect(servers.asked).toHaveLength(1);
            expect(servers.asked[0]?.length).toBeLessThanOrEqual(2048);
            expect(servers.asked[0]).toMatch(
              new RegExp(`^${servers.origin}/\\?openbot-return=[0-9a-f]{18}$`),
            );
          },
        );
      }, 90_000);

      if (way === "hosted") {
        /*
         * A visitor from an ad: the website's own link into OpenBot Cloud (the fixture its link builder
         * is tested against), through the app's own gate and sign-in screen. The hosted sign-in gets
         * every ft_ field as the link carried it, and the person lands on home without them.
         */
        test(`hosted: the website's ad link opened signed out hands its 15 ft_ fields to the sign-in as sent and lands without them, in ${engine}`, async () => {
          const link = new URL(
            JSON.parse(
              readFileSync(
                join(import.meta.dir, "fixtures/open-bot-cloud-link.json"),
                "utf8",
              ),
            ).link,
          );
          const request = JSON.parse(
            readFileSync(
              join(import.meta.dir, "fixtures/hosted-sign-in-request.json"),
              "utf8",
            ),
          ) as { query: Record<string, string> };
          await withBrowser(
            way,
            engine,
            `/${link.search}`,
            async (page, servers) => {
              await page.waitForURL(`${servers.origin}/sign**`);
              await signIn(page, way);
              await home(page);
              expect(landed(page)).toBe("/?ref=openbot.co");
              expect(servers.signInQueries).toHaveLength(1);
              const { returnTo, ...fields } = request.query;
              expect(
                Object.fromEntries(
                  [...(servers.signInQueries[0] ?? [])].filter(
                    ([name]) => name !== "returnTo",
                  ),
                ),
              ).toEqual(fields);
              expect(servers.asked).toEqual([
                `${servers.origin}/?ref=openbot.co`,
              ]);
              expect(returnTo).toBe("https://my.open.bot/?ref=openbot.co");
            },
          );
        }, 90_000);

        /*
         * The router reads every search value as JSON and writes it back: an 18-digit campaign id
         * came back in quotes, `1.0` as `"1.0"`, a name given twice as a list. The gate hands the
         * click on as the address carried it.
         */
        test(`hosted: ad values the router would rewrite (an 18-digit id, 1.0, a list, a name given twice) reach the sign-in as sent, in ${engine}`, async () => {
          await withBrowser(
            way,
            engine,
            "/settings/api-keys?from=hello%20there&ft_utm_campaign=120212345678901234&ft_utm_content=1.0&ft_utm_term=%5B1%2C%202%5D&ft_referrer_host=%22quoted%22&ft_gclid=Test-a&ft_gclid=Test-b",
            async (page, servers) => {
              await page.waitForURL(`${servers.origin}/sign**`);
              await signIn(page, way);
              await apiKeysPage(page);
              // The page they opened, without the click (the router writes its own address).
              const at = new URL(page.url());
              expect(at.pathname).toBe("/settings/api-keys");
              expect(at.searchParams.get("from")).toBe("hello there");
              expect(
                [...at.searchParams.keys()].some((name) =>
                  name.startsWith("ft_"),
                ),
              ).toBe(false);
              const sent = servers.signInQueries[0];
              expect(sent?.get("ft_utm_campaign")).toBe("120212345678901234");
              expect(sent?.get("ft_utm_content")).toBe("1.0");
              expect(sent?.get("ft_utm_term")).toBe("[1, 2]");
              expect(sent?.get("ft_referrer_host")).toBe('"quoted"');
              expect(sent?.getAll("ft_gclid")).toEqual(["Test-a"]);
              // The rest of the page comes back as the router wrote it, without the click.
              expect(servers.asked).toHaveLength(1);
              const returnTo = new URL(servers.asked[0] ?? "");
              expect(returnTo.pathname).toBe("/settings/api-keys");
              expect(returnTo.searchParams.get("from")).toBe("hello there");
              expect(
                [...returnTo.searchParams.keys()].some((name) =>
                  name.startsWith("ft_"),
                ),
              ).toBe(false);
            },
          );
        }, 90_000);

        /*
         * A landing too long to carry: five campaign tags at the website's own 150-character cap in
         * Chinese are 6,845 characters once encoded. The gate takes the click off before it parks
         * anything and keeps it in the tab for the sign-in screen: the hosted sign-in gets every
         * field, fitted to the click's budget, and the person lands back with no ft_ pair. Before, the whole query was parked: the
         * sign-in got no click and the person came back with all of it, ft_hutk included.
         */
        const chineseTag = "春季促销人工智能代理".repeat(15);
        const longClick = {
          ft_utm_source: chineseTag,
          ft_utm_medium: chineseTag,
          ft_utm_campaign: chineseTag,
          ft_utm_term: chineseTag,
          ft_utm_content: chineseTag,
          ft_gclid: "Test_Click-1",
        };
        // Over the click's 4,096 on the sign-in's address: term and content cut first, then the rest; no tag left out.
        const fittedLongClick = {
          ...longClick,
          ft_utm_source: chineseTag.slice(0, 128),
          ft_utm_medium: chineseTag.slice(0, 128),
          ft_utm_campaign: chineseTag.slice(0, 128),
          ft_utm_term: chineseTag.slice(0, 30),
          ft_utm_content: chineseTag.slice(0, 30),
        };
        /** The click's part of the hosted sign-in's address, as the server received it. */
        const clickPart = (servers: FakeServers) =>
          sentFields(servers)
            .map(([name, value]) => `&${name}=${encodeURIComponent(value)}`)
            .join("").length;
        const sentFields = (servers: FakeServers) =>
          (servers.signInQueries[0]
            ? [...servers.signInQueries[0]]
            : []
          ).filter(([name]) => name !== "returnTo");
        const noClickOn = (address: string) =>
          [...new URL(address).searchParams.keys()].filter(
            (name) => name.startsWith("ft_") || name === "openbot-return",
          );
        test(`hosted: five 150-character Chinese campaign tags, too long to carry, reach the sign-in fitted to its budget with the click id, and the page comes back without them, in ${engine}`, async () => {
          const landing = `/settings/api-keys?from=hello%20there&${new URLSearchParams({ ...longClick, ft_hutk: "0123456789abcdef0123456789abcdef" })}`;
          expect(landing.length).toBeGreaterThan(6800);
          await withBrowser(way, engine, landing, async (page, servers) => {
            await page.waitForURL(`${servers.origin}/sign**`);
            await signIn(page, way);
            await apiKeysPage(page);
            expect(Object.fromEntries(sentFields(servers))).toEqual(
              fittedLongClick,
            );
            expect(clickPart(servers)).toBeLessThanOrEqual(4096);
            expect(sentFields(servers)).toHaveLength(6);
            // The rest of the page, as the router wrote it, and nothing else.
            expect(servers.asked).toHaveLength(1);
            const returnTo = new URL(servers.asked[0] ?? "");
            expect(returnTo.pathname).toBe("/settings/api-keys");
            expect([...returnTo.searchParams]).toEqual([
              ["from", "hello there"],
            ]);
            expect(new URL(page.url()).searchParams.get("from")).toBe(
              "hello there",
            );
            expect(noClickOn(page.url())).toEqual([]);
          });
        }, 90_000);

        test(`hosted: home with long words and a click too long to carry: the words come back through a short return address, the click goes to the sign-in, no ft_ pair comes back, in ${engine}`, async () => {
          // 300 characters, 2,700 once encoded: too long to carry on its own (the test's server refused 1,000 with the tags).
          const ask = "请把上周的销售数据整理成表格并发给团队"
            .repeat(20)
            .slice(0, 300);
          await withBrowser(
            way,
            engine,
            `/?ask=${encodeURIComponent(ask)}&${new URLSearchParams({ ...longClick, ft_hutk: "0123456789abcdef0123456789abcdef" })}`,
            async (page, servers) => {
              await page.waitForURL(`${servers.origin}/sign**`);
              await signIn(page, way);
              await home(page);
              await page.locator("[data-app-ask]").waitFor();
              await expectSettled(() =>
                page.locator("[data-app-ask]").textContent(),
              ).toBe(ask);
              expect(Object.fromEntries(sentFields(servers))).toEqual(
                fittedLongClick,
              );
              expect(clickPart(servers)).toBeLessThanOrEqual(4096);
              expect(servers.asked[0]).toMatch(
                new RegExp(
                  `^${servers.origin}/\\?openbot-return=[0-9a-f]{18}$`,
                ),
              );
              expect(new URL(page.url()).searchParams.get("ask")).toBe(ask);
              expect(noClickOn(page.url())).toEqual([]);
            },
          );
        }, 90_000);

        test(`hosted: one 2,000-character campaign tag reaches the sign-in cut to 150, never left out, in ${engine}`, async () => {
          const tag = "spring-sale-".repeat(170).slice(0, 2000);
          await withBrowser(
            way,
            engine,
            `/?ft_utm_term=${tag}&ft_gclid=Test_Click-1`,
            async (page, servers) => {
              await page.waitForURL(`${servers.origin}/sign**`);
              await signIn(page, way);
              await home(page);
              expect(Object.fromEntries(sentFields(servers))).toEqual({
                ft_utm_term: tag.slice(0, 150),
                ft_gclid: "Test_Click-1",
              });
              expect(servers.asked).toEqual([servers.origin]);
              expect(noClickOn(page.url())).toEqual([]);
            },
          );
        }, 90_000);

        /*
         * A browser leaves a backslash bare on its address. The click's values are written again
         * percent-encoded, so the page and the click both go on; a bare one would make the whole
         * return path unsafe and land the person on home with nothing handed on.
         */
        test(`hosted: a click value with a backslash reaches the sign-in, and the page they opened comes back, in ${engine}`, async () => {
          await withBrowser(
            way,
            engine,
            "/settings/api-keys?from=x&ft_utm_term=a\\b&ft_gclid=Test_Click-1",
            async (page, servers) => {
              await page.waitForURL(`${servers.origin}/sign**`);
              await signIn(page, way);
              await apiKeysPage(page);
              expect(Object.fromEntries(sentFields(servers))).toEqual({
                ft_utm_term: "a\\b",
                ft_gclid: "Test_Click-1",
              });
              expect(new URL(page.url()).searchParams.get("from")).toBe("x");
              expect(noClickOn(page.url())).toEqual([]);
            },
          );
        }, 90_000);

        /*
         * A click kept for a sign-in that happened elsewhere (a middle-click, another tab) ends as
         * soon as somebody is signed in here, so no later sign-in in this tab is handed it.
         */
        /*
         * Home with 2,000 characters in its box and a short click: once the click is off, the rest
         * is longer than a `?next=` takes though it fits with the origin. It is parked, so the box
         * comes back with every word and the click still goes.
         */
        test(`hosted: home with 2,000 characters in its box and a short click comes back with its words and hands the click on, in ${engine}`, async () => {
          const ask = "a".repeat(2000);
          await withBrowser(
            way,
            engine,
            `/?ask=${ask}&ft_utm_campaign=spring-sale`,
            async (page, servers) => {
              await page.waitForURL(`${servers.origin}/sign**`);
              await signIn(page, way);
              await home(page);
              await page.locator("[data-app-ask]").waitFor();
              await expectSettled(() =>
                page.locator("[data-app-ask]").textContent(),
              ).toBe(ask);
              expect(Object.fromEntries(sentFields(servers))).toEqual({
                ft_utm_campaign: "spring-sale",
              });
              expect(noClickOn(page.url())).toEqual([]);
            },
          );
        }, 90_000);

        test(`hosted: a signed-in visit forgets a kept click, in ${engine}`, async () => {
          await withBrowser(
            way,
            engine,
            "/settings/api-keys",
            async (page) => {
              await apiKeysPage(page);
              const kept = await page.evaluate(async () => {
                sessionStorage.setItem(
                  "openbot-sign-up-click",
                  JSON.stringify({
                    returnTo: location.origin,
                    attribution: { ft_gclid: "Kept" },
                    at: Date.now(),
                  }),
                );
                // biome-ignore lint/suspicious/noExplicitAny: the app's router, as the page holds it
                const router: any = (self as any).__TSR_ROUTER__;
                await router.navigate({
                  to: "/settings/api-keys",
                  search: { from: "again" },
                });
                return sessionStorage.getItem("openbot-sign-up-click");
              });
              expect(kept).toBeNull();
            },
            true,
          );
        }, 90_000);

        /*
         * Signed in on a page that came with a click, then signed out, then a navigation inside the
         * app to the same page with another query: that visit hands the sign-in no click. Today the
         * router updates the address before the gate reads it, so this holds even without the
         * gate's same-page check; it guards that order, and the unit test pins an address that lags.
         */
        for (const viewTransition of [false, true])
          test(`hosted: a navigation to the same page with another query after a click landing hands on no stale click${viewTransition ? ", with a view transition" : ""}, in ${engine}`, async () => {
            await withBrowser(
              way,
              engine,
              "/settings/api-keys?ft_gclid=OLD&ft_utm_campaign=120212345678901234&ft_hutk=H",
              async (page, servers) => {
                await apiKeysPage(page);
                await page.context().clearCookies();
                await page.evaluate(async (viewTransition) => {
                  // biome-ignore lint/suspicious/noExplicitAny: the app's router, as the page holds it
                  const router: any = (self as any).__TSR_ROUTER__;
                  router.options.context.queryClient.clear();
                  await router.navigate({
                    to: "/settings/api-keys",
                    search: { from: "new" },
                    viewTransition,
                  });
                }, viewTransition);
                await page.waitForURL(`${servers.origin}/sign**`);
                await signIn(page, way);
                await apiKeysPage(page);
                expect(sentFields(servers)).toEqual([]);
                expect(servers.asked).toEqual([
                  `${servers.origin}/settings/api-keys?from=new`,
                ]);
              },
              true,
            );
          }, 90_000);
      }

      if (way === "better-auth")
        /*
         * An OpenBot a company runs itself signs nobody in through OpenBot Cloud, so an ad click is
         * neither taken off nor kept: a long landing is parked whole and comes back as it was.
         */
        test(`better-auth: a long landing with ft_ fields comes back whole and nothing of it is kept, in ${engine}`, async () => {
          const tag = "春季促销人工智能代理".repeat(15);
          const landing = `/settings/api-keys?from=x&${new URLSearchParams({ ft_utm_source: tag, ft_utm_medium: tag, ft_gclid: "Test_Click-1" })}`;
          await withBrowser(way, engine, landing, async (page, servers) => {
            await page.waitForURL(`${servers.origin}/sign**`);
            expect(
              await page.evaluate(() =>
                sessionStorage.getItem("openbot-sign-up-click"),
              ),
            ).toBeNull();
            await signIn(page, way);
            await apiKeysPage(page);
            const at = new URL(page.url());
            expect(at.searchParams.get("from")).toBe("x");
            expect(at.searchParams.get("ft_utm_source")).toBe(tag);
            expect(at.searchParams.get("ft_gclid")).toBe("Test_Click-1");
          });
        }, 90_000);

      test(`${way}: home opened signed out lands on home, as before, in ${engine}`, async () => {
        await withBrowser(way, engine, "/", async (page, servers) => {
          await page.waitForURL(`${servers.origin}/sign`);
          await signIn(page, way);
          await home(page);
          expect(landed(page)).toBe("/");
          expect(servers.asked).toEqual([servers.origin]);
        });
      }, 90_000);

      for (const [name, outside] of [
        ["another site", "https://evil.test/steal"],
        ["another host's //address", "//evil.test/steal"],
      ])
        test(`${way}: ${name} as the return path is refused and lands on home, in ${engine}`, async () => {
          await withBrowser(
            way,
            engine,
            `/sign?next=${encodeURIComponent(outside)}`,
            async (page, servers) => {
              await signIn(page, way);
              await home(page);
              expect(landed(page)).toBe("/");
              // Never asked to go anywhere but this app's own home.
              expect(servers.asked).toEqual([servers.origin]);
              if (outside.startsWith("https"))
                await shoot(page, `sign-in-lands-${way}-outside-${engine}`);
            },
          );
        }, 90_000);
    }

  for (const engine of engines)
    test(`somebody already signed in who opens a sign-in link goes straight on to the page, in ${engine}`, async () => {
      await withBrowser(
        "hosted",
        engine,
        `/sign?next=${encodeURIComponent("/settings/api-keys?from=desktop")}`,
        async (page, servers) => {
          await apiKeysPage(page);
          expect(landed(page)).toBe("/settings/api-keys?from=desktop");
          expect(servers.asked).toEqual([]);
        },
        true,
      );
    }, 90_000);
});
