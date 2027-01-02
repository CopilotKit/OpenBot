import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { meBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";

/**
 * WHAT THE PERSON TYPED SURVIVES A HOSTED SIGN-IN RENEWAL, in a real browser. On a hosted OpenBot
 * an admin's change carries a proof that lasts an hour; once it has run out, OpenBot refuses the
 * change with 401 `HOSTED_SIGN_IN_RENEWAL_REQUIRED` and the page goes through the hosted sign-in and
 * back. The refused change is sent again on the way back (renewal-keeps-every-write.test.ts). This is
 * the rest of the page: the text typed into its fields and not saved yet is put back where it was,
 * as WCAG 2.2.5 (Re-authenticating) asks, and a field the change itself carried is not filled again.
 *
 * Organization settings, the app's own page and renewal notices, over real HTTP with a real
 * navigation through the server's hosted sign-in and a redirect back; the page is opened again from
 * nothing, as it is after the round trip. The search typed is as long as the field takes, in
 * Japanese and with an emoji, so what is kept is no toy.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/renewal-keeps-typing-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each state is saved, styled by the app's stylesheet, with fake data
 * only: renewal-0-before-<engine>.png (the Remove dialog, as before any renewal), the offer over it as
 * renewal-offer-<engine>-<width>.png (wide and on a phone), renewal-2-signed-in-again-<engine>.png
 * (the window back), and renewal-3-pop-ups-blocked-<engine>.png (back from the round trip).
 *
 * The way a person meets it first (renewal-stays-on-page.test.tsx has it through the app's own
 * code): the page never leaves. Continue opens the hosted sign-in in a real window of its own, which
 * comes back to this OpenBot signed in, tells the page and closes itself; the removal is then sent
 * again where it was made, once. Both ways back are walked: straight back, as when the person is
 * still signed in at OpenBot by CopilotKit, and through a sign-in page on another origin that
 * isolates itself from its opener (Cross-Origin-Opener-Policy: same-origin), as Google's sign-in
 * does, so the window can no longer reach the page that opened it and only the app's own channel
 * can carry the word back.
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

const ORGANIZATION = "/api/v2/organizations/default";
const PAGE = "/settings/organization";

const RENEWAL = {
  type: "https://open.bot/errors/hosted-sign-in-renewal-required",
  title: "Your sign-in needs renewing.",
  status: 401,
  detail: "Your sign-in needs renewing.",
  code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
  category: "auth",
  retryable: true,
  requestId: "req_test",
  traceId: "trace_test",
};

const member = (id: string, name: string, role: string, joined: number) => ({
  id,
  email: `${id}@acme.test`,
  name,
  image: null,
  role,
  joinedAt: `2026-11-0${joined}T09:00:00.000Z`,
  removable: id !== "dana",
  assignableRoles: id === "dana" ? [] : ["admin", "member"],
});

/** The search typed: as long as the field takes (200), Japanese with an emoji, so never a toy. */
const SEARCH = "山田太郎さんのチームの🚚配送担当者".repeat(20).slice(0, 200);

/** One hosted OpenBot on 127.0.0.1: the page, the API it reads, and its hosted sign-in. */
class HostedOpenBot {
  proofValid = false;
  removed: { key: string | null }[] = [];
  /** What each read of the members was searched for, as the page asked. */
  searched: string[] = [];
  /** Who is waiting to hear of a members read searched for some text (`searchedFor`). */
  private listeners: ((search: string) => void)[] = [];
  members = [
    member("dana", "Dana Whitfield", "owner", 1),
    member("sam", "Sam Ortiz", "member", 2),
    member("priya", "Priya Raman", "member", 3),
  ];
  private server: ReturnType<typeof Bun.serve> | undefined;
  private signInServer: ReturnType<typeof Bun.serve> | undefined;
  origin = "";
  /** The sign-in page of its own, on another origin, where the way back goes through one. */
  signInOrigin = "";

  /**
   * `throughSignInPage`: the hosted sign-in goes through a page on another origin that isolates
   * itself from its opener, then back to this OpenBot's callback, as a sign-in at a provider does.
   */
  constructor(
    private readonly script: string,
    private readonly throughSignInPage = false,
  ) {}

  start() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => this.answer(request),
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
    if (this.throughSignInPage) {
      this.signInServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => this.signInPage(request),
      });
      this.signInOrigin = `http://127.0.0.1:${this.signInServer.port}`;
    }
    return this;
  }

  stop() {
    this.server?.stop(true);
    this.signInServer?.stop(true);
  }

  /**
   * The provider's sign-in page: the person is signed in there, so it sends the browser on to this
   * OpenBot's callback by itself. It isolates itself from whoever opened it, as Google's does, so a
   * window that passes through it loses its opener.
   */
  private signInPage(request: Request): Response {
    const back = new URL(request.url).searchParams.get("back") ?? "/";
    const callback = new URL("/api/auth/hosted/callback", this.origin);
    callback.searchParams.set("returnTo", back);
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head><body><p>Signing you in…</p><script>location.replace(${JSON.stringify(callback.href)});</script></body></html>`,
      {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cross-origin-opener-policy": "same-origin",
        },
      },
    );
  }

  /** Back from the hosted sign-in with the proof renewed, to where the page asked, on this origin. */
  private renewed(returnTo: string | null): Response {
    this.proofValid = true;
    const back = new URL(returnTo ?? "/", this.origin);
    return new Response(null, {
      status: 302,
      headers: {
        location: back.origin === this.origin ? back.href : this.origin,
      },
    });
  }

  /** Who is waiting to hear of the `n`th removal sent. */
  private removals: { n: number; heard: () => void }[] = [];

  /** Settles once the page has sent the `n`th removal: the server hears it, so nothing waits on the clock. */
  removedTimes(n: number): Promise<void> {
    if (this.removed.length >= n) return Promise.resolve();
    return new Promise((resolve) => this.removals.push({ n, heard: resolve }));
  }

  private tell() {
    const due = this.removals.filter((one) => this.removed.length >= one.n);
    this.removals = this.removals.filter((one) => this.removed.length < one.n);
    for (const one of due) one.heard();
  }

  /**
   * Settles once the page has read the members searched for `text`, at or after the `from`th read:
   * the server hears it, so nothing waits on the clock.
   */
  searchedFor(text: string, from: number): Promise<void> {
    if (this.searched.slice(from).includes(text)) return Promise.resolve();
    return new Promise((resolve) => {
      const heard = (search: string) => {
        if (search !== text) return;
        this.listeners = this.listeners.filter((one) => one !== heard);
        resolve();
      };
      this.listeners.push(heard);
    });
  }

  private answer(request: Request): Response {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/app.js")
      return new Response(this.script, {
        headers: { "content-type": "text/javascript" },
      });
    // The hosted sign-in: the person is still signed in at OpenBot by CopilotKit, so the proof is
    // renewed with no click and the browser goes back to where it came from, on this origin; or,
    // through a provider's sign-in page first, and back by this OpenBot's callback.
    if (path === "/api/auth/hosted/sign-in") {
      const returnTo = url.searchParams.get("returnTo");
      if (!this.throughSignInPage) return this.renewed(returnTo);
      const page = new URL("/sign-in", this.signInOrigin);
      page.searchParams.set("back", returnTo ?? "/");
      return new Response(null, {
        status: 302,
        headers: { location: page.href },
      });
    }
    if (path === "/api/auth/hosted/callback")
      return this.renewed(url.searchParams.get("returnTo"));
    if (!path.startsWith("/api/"))
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    if (path === `${ORGANIZATION}/people/me`)
      return Response.json(
        meBody({
          user: {
            id: "dana",
            email: "dana@acme.test",
            name: "Dana Whitfield",
            role: "owner",
          },
        }),
      );
    // Read again once the removal is sent again, as everything the page shows is.
    if (path === "/api/v2/people/me/organizations")
      return Response.json(
        ListOrganizationsResponse.parse({
          organizations: [
            {
              id: "default",
              slug: "acme",
              name: "Acme Freight",
              role: "owner",
              personal: false,
              active: true,
            },
          ],
          canCreate: true,
          nextCursor: null,
        }),
      );
    if (path === `${ORGANIZATION}/deployment`)
      return Response.json(
        GetDeploymentResponse.parse({
          ...getGetDeploymentResponseMock(),
          edition: "team",
          hostedSignIn: true,
        }),
      );
    if (path === `${ORGANIZATION}/members` && request.method === "GET") {
      const search = url.searchParams.get("search") ?? "";
      this.searched.push(search);
      for (const heard of [...this.listeners]) heard(search);
      return Response.json({ members: this.members, nextCursor: null });
    }
    if (path === `${ORGANIZATION}/invitations` && request.method === "GET")
      return Response.json({ invitations: [], nextCursor: null });
    const removing = path.match(
      /^\/api\/v2\/organizations\/default\/members\/([^/]+)$/,
    );
    if (removing && request.method === "DELETE") {
      this.removed.push({ key: request.headers.get("idempotency-key") });
      if (!this.proofValid) {
        this.tell();
        return Response.json(RENEWAL, {
          status: 401,
          headers: {
            "content-type": "application/problem+json",
            "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
          },
        });
      }
      this.members = this.members.filter((one) => one.id !== removing[1]);
      this.tell();
      return new Response(null, { status: 204 });
    }
    return Response.json(
      { detail: "Not found." },
      { status: 404, headers: { "content-type": "application/problem+json" } },
    );
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "renewal-keeps-typing.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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

const APP = join(import.meta.dir, "..");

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

/**
 * The app's stylesheet, built by Tailwind for the classes on the page, as the app's build does, and
 * laid on the page: the offer is pressed and seen as a person meets it, over the dialog's backdrop.
 */
async function styled(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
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
  await page.addStyleTag({ content: compiler.build(classes) });
}

const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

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

const search = (page: Page) =>
  page.getByRole("searchbox", { name: "Search members" });

describe.skipIf(!asked)("Typing survives a hosted sign-in renewal", () => {
  for (const engine of engines)
    test(`a search typed and not saved is back after the round trip, and the removal it interrupted lands once, in ${engine}`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const openbot = new HostedOpenBot(script).start();
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      // Pop-ups blocked, so the renewal's own window doesn't open and the page makes the trip.
      await context.addInitScript(() => {
        window.open = () => null;
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error(error));
      try {
        await page.goto(`${openbot.origin}${PAGE}`);
        await page.getByRole("button", { name: "Remove Sam Ortiz" }).waitFor();

        // Typed as a person types, then left unsaved while they remove somebody.
        await search(page).click();
        await page.keyboard.insertText(SEARCH);
        await expectSettled(() => search(page).inputValue()).toBe(SEARCH);
        await page.getByRole("button", { name: "Remove Sam Ortiz" }).click();
        const opened = page.waitForURL(
          /openbot-renewed|\/settings\/organization$/,
          {
            waitUntil: "load",
          },
        );
        // Pressed from the keyboard: the page is drawn without the app's stylesheet, so the
        // dialog's backdrop lies over it unstyled.
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Remove" })
          .press("Enter");

        // Asked in place; with its own window blocked, Continue takes the page through the sign-in.
        await page.getByRole("button", { name: "Continue" }).press("Enter");

        // Away through the hosted sign-in and back, opened again from nothing.
        await opened;
        const readsBefore = openbot.searched.length;
        // Signed in again, and the held removal done: the success notice, not an error's or the
        // bare "signed in again" one, whatever its words.
        await page
          .locator('[data-slot="toast"][data-type="success"]')
          .first()
          .waitFor();
        expect(new URL(page.url()).pathname).toBe(PAGE);

        // The removal was refused once and sent again once, with the same key.
        expect(openbot.removed).toHaveLength(2);
        expect(openbot.removed[1]?.key).toBe(openbot.removed[0]?.key as string);
        expect(openbot.members.map((one) => one.id)).toEqual(["dana", "priya"]);

        // What was typed is where it was, as the page's own state holds it.
        await page.waitForFunction(
          (wanted) =>
            (
              document.querySelector(
                'input[aria-label="Search members"]',
              ) as HTMLInputElement | null
            )?.value === wanted,
          SEARCH,
        );
        await expectSettled(() => search(page).inputValue()).toBe(SEARCH);
        // The page's own state heard it: it searches the members for it again, as it did before.
        await openbot.searchedFor(SEARCH, readsBefore);
        expect(openbot.searched.slice(readsBefore)).toContain(SEARCH);
        // Kept only for the trip: nothing is left in the tab's storage.
        expect(
          await page.evaluate(() =>
            sessionStorage.getItem("openbot-renewal-typing"),
          ),
        ).toBeNull();
        if (shots) {
          // Back from the round trip with pop-ups blocked: what was typed is back, and it's done.
          mkdirSync(shots, { recursive: true });
          await styled(page);
          await still(page);
          await page.screenshot({
            path: join(shots, `renewal-3-pop-ups-blocked-${engine}.png`),
          });
        }
      } finally {
        await context.close();
        openbot.stop();
      }
    }, 90_000);

  for (const engine of engines)
    for (const way of ["straight back", "through a sign-in page"] as const)
      test(`the page never leaves: Continue opens the sign-in in a window of its own that comes back ${way}, tells the page and closes itself, and the removal lands once, in ${engine}`, async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const openbot = new HostedOpenBot(
          script,
          way === "through a sign-in page",
        ).start();
        const context = await browser.newContext({
          viewport: WIDE,
          reducedMotion: "reduce",
        });
        // The page's clock runs as the real one until it is paused, below, to look past the offer's
        // wait for the window.
        await context.clock.install();
        const page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        try {
          await page.goto(`${openbot.origin}${PAGE}`);
          await page
            .getByRole("button", { name: "Remove Sam Ortiz" })
            .waitFor();
          const address = new URL(page.url()).pathname;
          // A mark on this very document: a page that left, even to come back, has lost it.
          await page.evaluate(() => Object.assign(window, { samePage: true }));

          await search(page).click();
          await page.keyboard.insertText(SEARCH);
          await expectSettled(() => search(page).inputValue()).toBe(SEARCH);
          await styled(page);
          await page.getByRole("button", { name: "Remove Sam Ortiz" }).click();
          await page.getByRole("dialog").waitFor();
          await styled(page);
          const shoot = async (name: string) => {
            if (!shots || way !== "straight back") return;
            mkdirSync(shots, { recursive: true });
            await styled(page);
            await still(page);
            await page.screenshot({
              path: join(shots, `renewal-${name}-${engine}.png`),
            });
          };
          // The screen as it was before any renewal: the removal about to be confirmed.
          await shoot("0-before");
          await page
            .getByRole("dialog")
            .getByRole("button", { name: "Remove" })
            .click();

          // Asked in place, over the dialog that is still open, waiting on the removal.
          const proceed = page.getByRole("button", { name: "Continue" });
          await proceed.waitFor();
          await styled(page);
          if (shots && way === "straight back") {
            mkdirSync(shots, { recursive: true });
            for (const size of [WIDE, PHONE]) {
              await page.setViewportSize(size);
              await still(page);
              await page.screenshot({
                path: join(shots, `renewal-offer-${engine}-${size.width}.png`),
              });
            }
            await page.setViewportSize(WIDE);
          }

          // Pressed as a person presses it, pointer and all, over the dialog's backdrop.
          const opened = page.waitForEvent("popup");
          await proceed.click();
          const signIn = await opened;
          signIn.on("pageerror", (error) => console.error(error));
          // The window, back signed in, closes itself. If it can't, say what it shows.
          const closed = await signIn
            .waitForEvent("close", { timeout: 20_000 })
            .then(
              () => true,
              () => false,
            );
          if (!closed)
            console.error(
              `the sign-in window stayed open at ${signIn.url()}: ${await signIn
                .locator("body")
                .innerText()
                .catch(() => "")}`,
            );
          expect(closed).toBe(true);

          // The removal, sent again where it was made, and Sam's row gone as the page reads again.
          await openbot.removedTimes(2);
          await page
            .getByRole("dialog", { name: /^Remove Sam Ortiz/ })
            .waitFor({ state: "detached" });
          await expectSettled(() =>
            page.getByRole("button", { name: "Remove Sam Ortiz" }).count(),
          ).toBe(0);
          expect(openbot.removed).toHaveLength(2);
          expect(openbot.removed[1]?.key).toBe(
            openbot.removed[0]?.key as string,
          );
          expect(openbot.members.map((one) => one.id)).toEqual([
            "dana",
            "priya",
          ]);
          // Back signed in: the removal done, and the page says so.
          await page.getByText("You're signed in again.").first().waitFor();
          await shoot("2-signed-in-again");

          // The focus back on the page, past the offer's wait for a window that said nothing: the
          // window said it's done, so nothing is offered again.
          await page.bringToFront();
          const now = await page.evaluate(() => Date.now());
          await context.clock.pauseAt(now + 10);
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await context.clock.runFor(5_000);
          // at once: the page's clock is paused past the offer's wait, so nothing more is coming; an
          // offer made again would be here now, and a read that waited would only wait it out.
          expect(await proceed.count()).toBe(0);

          // The page never went anywhere, and what was typed is where it was.
          expect(await page.evaluate(() => "samePage" in window)).toBe(true);
          expect(new URL(page.url()).pathname).toBe(address);
          await expectSettled(() => search(page).inputValue()).toBe(SEARCH);
        } finally {
          await context.close();
          openbot.stop();
        }
      }, 90_000);
});
