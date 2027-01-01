import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { meBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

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
 * With OPENBOT_APP_SHOTS=<dir> the page back from the round trip is saved as
 * renewal-keeps-typing-<engine>.png.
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
  origin = "";

  constructor(private readonly script: string) {}

  start() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => this.answer(request),
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
    return this;
  }

  stop() {
    this.server?.stop(true);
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
    // renewed with no click and the browser goes back to where it came from, on this origin.
    if (path === "/api/auth/hosted/sign-in") {
      this.proofValid = true;
      const back = new URL(
        url.searchParams.get("returnTo") ?? "/",
        this.origin,
      );
      return new Response(null, {
        status: 302,
        headers: {
          location: back.origin === this.origin ? back.href : this.origin,
        },
      });
    }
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
      if (!this.proofValid)
        return Response.json(RENEWAL, {
          status: 401,
          headers: {
            "content-type": "application/problem+json",
            "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
          },
        });
      this.members = this.members.filter((one) => one.id !== removing[1]);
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
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `renewal-keeps-typing-${engine}.png`),
          });
        }
      } finally {
        await context.close();
        openbot.stop();
      }
    }, 90_000);
});
