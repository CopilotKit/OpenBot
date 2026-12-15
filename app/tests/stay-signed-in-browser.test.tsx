import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { personBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * STAYING SIGNED IN THROUGH A BAD NETWORK, in a real browser. Reported as a P0: "OpenBot logged me
 * out when I had bad internet". A person stays signed in through no network and a captive portal,
 * and the page says once that it is offline and reconnecting, keeps what it shows, and carries on by
 * itself when the network is back: the same connection line OpenBot Desktop draws when the OpenBot
 * it is connected to doesn't answer. Only OpenBot's own 401 signs out.
 *
 * In Chromium and WebKit, through the app's own gate (`_authed`), its pending frame, its sign-in
 * screen and a home in its real frame, over real HTTP. The network fails the way the browser's own
 * does: Playwright takes the context offline, or fails the API's requests as a lost connection
 * (`internetdisconnected`), or answers them with a captive portal's page.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/stay-signed-in-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each state is saved as stay-signed-in-<case>-<engine>.png.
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
const ORGANIZATION = "/api/v2/organizations/org_acme";
const ME = `${ORGANIZATION}/people/me`;

const EVENTS = `${ORGANIZATION}/conversation-events`;
const WHEEL = `${ORGANIZATION}/computers/bot_1/control`;

/** One OpenBot on 127.0.0.1, answering as a signed-in person's or a signed-out visitor's. */
class FakeOpenBot {
  signedIn = true;
  private server: ReturnType<typeof Bun.serve<undefined>> | undefined;
  origin = "";
  /** Every request by its path, the conversation events socket's upgrades among them. */
  readonly asked = new Map<string, number>();
  private readonly sockets = new Set<Bun.ServerWebSocket<undefined>>();

  constructor(private readonly script: string) {}

  start() {
    this.server = Bun.serve<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) => {
        const path = new URL(request.url).pathname;
        this.asked.set(path, (this.asked.get(path) ?? 0) + 1);
        if (
          path === EVENTS &&
          this.signedIn &&
          request.headers.get("upgrade")?.toLowerCase() === "websocket" &&
          server.upgrade(request)
        )
          return undefined;
        return this.answer(request);
      },
      websocket: {
        open: (socket) => {
          this.sockets.add(socket);
        },
        close: (socket) => {
          this.sockets.delete(socket);
        },
        message: () => undefined,
      },
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
    return this;
  }

  /** How many times a path was asked for. */
  count(path: string): number {
    return this.asked.get(path) ?? 0;
  }

  /** The person is signed out elsewhere: every request is refused, and the open sockets end. */
  signOutElsewhere() {
    this.signedIn = false;
    for (const socket of this.sockets) socket.close(1001, "Going away");
  }

  stop() {
    this.server?.stop(true);
  }

  private answer(request: Request): Response {
    const path = new URL(request.url).pathname;
    if (path === "/screens.js")
      return new Response(this.script, {
        headers: { "content-type": "text/javascript" },
      });
    if (!path.startsWith("/api/"))
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    /*
     * Answered signed in or not, as OpenBot's `deployment` is (gate "anyone"): a tab that knows its
     * organization asks there, and the sign-in screen it lands on asks the same.
     */
    if (
      path === "/api/v2/organizations/default/deployment" ||
      path === `${ORGANIZATION}/deployment`
    )
      return Response.json(
        GetDeploymentResponse.parse({
          ...getGetDeploymentResponseMock(),
          edition: "team",
          authProviders: ["google"],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
          // No hints: the wheel is read on its pace, as an app reads it from a server that sends none.
          dataChanged: [],
        }),
      );
    const problem = (status: number, code: string, detail: string) =>
      Response.json(
        { status, code, detail },
        {
          status,
          headers: { "content-type": "application/problem+json" },
        },
      );
    if (!this.signedIn)
      return problem(401, "AUTH_UNAUTHENTICATED", "Authentication required.");
    if (path === "/api/v2/people/me/organizations")
      return Response.json(
        ListOrganizationsResponse.parse({
          organizations: [
            {
              id: "org_acme",
              slug: "acme",
              name: "Acme",
              role: "member",
              active: true,
              personal: false,
            },
          ],
          canCreate: false,
          nextCursor: null,
        }),
      );
    if (path === ME)
      return Response.json({
        person: personBody({
          id: "bea",
          name: "Bea Lund",
          email: "bea@example.com",
          role: "member",
          onboarding: null,
        }),
        openbotVersion: "v1.2.8",
      });
    if (path === `${ME}/terms`)
      return Response.json({
        current: null,
        accepted: null,
        acceptanceNeeded: false,
      });
    if (path === `${ME}/ai-connection`)
      return Response.json({
        connection: null,
        organization: { ready: false, provider: null },
        uses: "personal",
        required: true,
        available: true,
        signIns: [],
      });
    if (path === `${ORGANIZATION}/shortened-tool-names`)
      return Response.json({ names: {} });
    if (path === WHEEL)
      return Response.json({
        holder: "bot",
        since: "2026-12-02T14:00:00.000Z",
        requested: false,
        transitioning: false,
        resumeSnapshotRequired: false,
        recoveryRequired: false,
      });
    return problem(404, "NOT_FOUND", "Not found.");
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
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "stay-signed-in-browser.fixture.tsx")],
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
 * A browser on this OpenBot, for somebody who was signed in the last time it used OpenBot (the
 * flag that draws the app's frame while the gate's checks run). `before` runs before the page
 * opens, `run` after; the page and the server are closed after it.
 */
async function withBrowser(
  engine: string,
  run: (page: Page, openbot: FakeOpenBot) => Promise<void>,
  before: (page: Page, openbot: FakeOpenBot) => Promise<void> = async () =>
    undefined,
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const openbot = new FakeOpenBot(script).start();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  await context.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("openbot-was-signed-in", "1");
      sessionStorage.setItem("seeded", "1");
    }
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  try {
    await before(page, openbot);
    await page.goto(openbot.origin);
    await run(page, openbot);
  } finally {
    await context.close();
    openbot.stop();
  }
}

/** The page as it stands, styled as the app draws it, saved when shots are asked for. */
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

const line = (page: Page) =>
  page.getByRole("complementary", { name: "Connection" });
const home = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Home" });
const signInScreen = (page: Page) =>
  page.getByRole("heading", { name: /sign in to/i });

/** Holds for `ms`, checking all the while that the person was never signed out. */
async function neverSignedOut(page: Page, ms: number) {
  const until = Date.now() + ms;
  // Clock-bound on purpose: a hold proving the person stays signed in for the whole window, sampled
  // all the way through; it never waits for anything to happen.
  while (Date.now() < until) {
    await expectSettled(() => signInScreen(page).count()).toBe(0);
    await expectSettled(() =>
      page.getByRole("button", { name: /try again/i }).count(),
    ).toBe(0);
    expect(
      await page.evaluate(() => localStorage.getItem("openbot-was-signed-in")),
    ).toBe("1");
    await page.waitForTimeout(200);
  }
}

describe.skipIf(!asked)("Staying signed in through a bad network", () => {
  for (const engine of engines) {
    test(`load with no network: the line in the app's frame, never sign-in or the error screen, and in by itself, in ${engine}`, async () => {
      await withBrowser(
        engine,
        async (page, openbot) => {
          await line(page).waitFor();
          await expectSettled(() => line(page).textContent()).toBe(
            `You're offline, or ${new URL(openbot.origin).host} isn't answering. OpenBot will reconnect by itself.`,
          );
          await neverSignedOut(page, 1500);
          await shoot(page, `stay-signed-in-load-unreachable-${engine}`);

          // The network is back: in by itself, without a click or a reload.
          await page.unroute("**/api/**");
          await home(page).waitFor({ timeout: 15_000 });
          await line(page).waitFor({ state: "detached" });
          await expectSettled(() => signInScreen(page).count()).toBe(0);
        },
        async (page) => {
          await page.route("**/api/**", (route) =>
            route.abort("internetdisconnected"),
          );
        },
      );
    }, 60_000);

    test(`signed in, the browser goes offline: still signed in, the offline line, and back by itself, in ${engine}`, async () => {
      await withBrowser(engine, async (page) => {
        await home(page).waitFor();
        await page.context().setOffline(true);
        // A read the app makes while offline (coming back to the window) fails at the network.
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await line(page).waitFor();
        await expectSettled(() => line(page).textContent()).toBe(
          "You're offline. OpenBot will reconnect by itself.",
        );
        await neverSignedOut(page, 1500);
        // What was on screen stays.
        await expectSettled(() => home(page).count()).toBe(1);
        await shoot(page, `stay-signed-in-offline-${engine}`);

        await page.context().setOffline(false);
        await line(page).waitFor({ state: "detached", timeout: 15_000 });
        await expectSettled(() => home(page).count()).toBe(1);
        await expectSettled(() => signInScreen(page).count()).toBe(0);
      });
    }, 60_000);

    test(`a captive portal's page in place of OpenBot is never a sign-out, in ${engine}`, async () => {
      await withBrowser(
        engine,
        async (page) => {
          await line(page).waitFor();
          await neverSignedOut(page, 1500);
          await shoot(page, `stay-signed-in-portal-${engine}`);
          await page.unroute("**/api/**");
          await home(page).waitFor({ timeout: 15_000 });
        },
        async (page) => {
          await page.route("**/api/**", (route) =>
            route.fulfill({
              status: 200,
              contentType: "text/html",
              body: "<!doctype html><title>Wi-Fi</title><h1>Accept the terms to connect</h1>",
            }),
          );
        },
      );
    }, 60_000);

    /*
     * A TAB SIGNED OUT ELSEWHERE STOPS, AND SAYS SO. Cloud alert, 2 Dec 2026: one person's tab,
     * signed out since the afternoon, hammered OpenBot for hours and never told them. A browser
     * hides the 401 that refuses a WebSocket's upgrade, so the conversation events socket only saw
     * it close and reconnected every 30 seconds for ever, and the read of a computer's wheel took a
     * 401 for a missed read and asked again every second or two. Now the refused socket asks who is
     * signed in, the wheel's read stops on OpenBot's 401, and the tab goes to the sign-in screen.
     */
    test(`signed out elsewhere while open: the socket and the wheel's read stop, and the tab signs in, in ${engine}`, async () => {
      await withBrowser(
        engine,
        async (page, openbot) => {
          await home(page).waitFor();
          // Signed in: the socket is open, and the wheel has been read.
          await page.waitForFunction(
            () => document.querySelector("[data-wheel='bot']") !== null,
          );
          expect(openbot.count(EVENTS)).toBeGreaterThanOrEqual(1);

          openbot.signOutElsewhere();
          await signInScreen(page).waitFor({ timeout: 15_000 });
          expect(
            await page.evaluate(() =>
              localStorage.getItem("openbot-was-signed-in"),
            ),
          ).toBeNull();
          await shoot(page, `signed-out-elsewhere-sign-in-${engine}`);

          /*
           * Nothing goes on asking: not the socket, not the wheel, not who is signed in. Two minutes
           * of the page's clock, past every reconnect's longest wait (30 seconds) four times over and
           * the wheel's every-second read a hundred times, run at once.
           */
          const sockets = openbot.count(EVENTS);
          const wheel = openbot.count(WHEEL);
          const me = openbot.count(ME);
          await page.clock.runFor(120_000);
          // Let whatever those timers sent reach the server before it is counted.
          await still(page);
          expect(openbot.count(EVENTS)).toBe(sockets);
          expect(openbot.count(WHEEL)).toBe(wheel);
          expect(openbot.count(ME)).toBe(me);
          await expectSettled(() => signInScreen(page).count()).toBe(1);
        },
        // The page's clock, which still runs on its own until the test moves it on.
        async (page) => {
          await page.clock.install();
        },
      );
    }, 60_000);

    test(`OpenBot's own 401 still goes to the sign-in screen, in ${engine}`, async () => {
      await withBrowser(
        engine,
        async (page) => {
          await signInScreen(page).waitFor();
          expect(
            await page.evaluate(() =>
              localStorage.getItem("openbot-was-signed-in"),
            ),
          ).toBeNull();
        },
        async (_page, openbot) => {
          openbot.signedIn = false;
        },
      );
    }, 60_000);
  }
});
