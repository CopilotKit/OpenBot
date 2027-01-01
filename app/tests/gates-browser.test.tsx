import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page, Request } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { problemBody } from "./conversations-api";
import {
  asked,
  cutOff,
  engines,
  FakeServer,
  go,
  LOOKS,
  type Look,
  NORTHWIND,
  OWN,
  open,
  shoot,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";

/**
 * THE PAGES BEFORE THE APP, IN THE NEW DESIGN: the first visit's card, and nothing of the app
 * behind it.
 *
 * Here, in a real browser, with the real sign-in page, the real page an unsupported version lands
 * on, and the real signed-in gate with its page for an organization the person isn't in, at the
 * desktop width and a phone's, light and dark:
 *
 *   - sign-in draws the card in each way it can be set up (providers and a company account, a
 *     company account required with the admin's own sign-in kept, nothing set up yet, OpenBot by
 *     CopilotKit's sign-in), and today's page where the server doesn't offer the new design before
 *     sign-in;
 *   - the version page draws the same card;
 *   - a link to an organization the person isn't in is the access-lost card: it never names the
 *     organization the link does, it offers each of their own organizations to work in (when they
 *     have more than one) and Go back (when there is somewhere to go back to), and the app's rails
 *     are never drawn behind it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/gates-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as gates-<step>-<engine>-<width>-<theme>.png.
 */

/** An organization the person isn't in, named only by the link. */
const ELSEWHERE = "org_elsewhere";

/** What OpenBot offers for signing in, as `deployment` answers it. */
type SignIn = {
  authProviders?: string[];
  ssoConfigured?: boolean;
  ssoRequired?: boolean;
  hostedSignIn?: boolean;
  redesignBeforeSignIn?: boolean;
};

/** The test's OpenBot: nobody signed in, or Dana, in Northwind and her own organization, or only her own. */
class Server extends FakeServer {
  signedOut = false;
  onlyOwn = false;
  signIn: SignIn = { redesignBeforeSignIn: true };

  override answer(request: Request) {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/deployment"))
      return {
        status: 200,
        json: {
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          edition: "team",
          authProviders: [],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
          ...this.signIn,
        },
      };
    if (this.signedOut && path.startsWith("/api/v2/"))
      return {
        status: 401,
        json: problemBody(401, "Sign in to continue.", "UNAUTHORIZED"),
        contentType: "application/problem+json",
      };
    return super.answer(request);
  }

  override organizations() {
    const listed = super.organizations();
    return this.onlyOwn
      ? {
          ...listed,
          organizations: listed.organizations.filter(
            (one) => one.id === OWN.id,
          ),
        }
      : listed;
  }
}

function signedOut(signIn: SignIn): Server {
  const server = new Server();
  server.signedOut = true;
  server.signIn = signIn;
  return server;
}

/** The card, and where the page put it. */
const card = (page: Page) => page.locator("[data-first-visit][data-gate]");

async function drawn(page: Page) {
  return page.evaluate(() => {
    const found = document.querySelector("[data-first-visit][data-gate]");
    const box = found?.getBoundingClientRect();
    return {
      gate: found?.getAttribute("data-gate") ?? null,
      redesign: document.documentElement.hasAttribute("data-redesign"),
      box: box && {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      },
      // The app's rails and frame: never behind a gate.
      rails: document.querySelectorAll(
        '[data-sidebar], [data-slot="sidebar"], [data-slot="page-shell"]',
      ).length,
    };
  });
}

/** The card where the first visit draws it: centred on the desktop, the whole window on a phone. */
function expectPlaced(
  box: { x: number; y: number; width: number; height: number } | undefined,
  look: Look,
) {
  expect(box).toBeDefined();
  if (!box) return;
  if (look.width >= 1024) {
    expect(box.width).toBe(884);
    expect(box.height).toBe(632);
    expect(Math.abs(box.x - (look.width - 884) / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y - (look.height - 632) / 2)).toBeLessThanOrEqual(1);
  } else {
    expect(box).toEqual({ x: 0, y: 0, width: look.width, height: look.height });
  }
}

const heading = (page: Page) => card(page).getByRole("heading", { level: 1 });

beforeAll(async () => {
  if (asked) await start("gates.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("the pages before the app, in the new design", () => {
  for (const engine of engines)
    for (const look of LOOKS) {
      test(`sign-in is the first visit's card, in each way it is set up, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const ways: [string, SignIn, (page: Page) => Promise<void>][] = [
          [
            "sign-in",
            {
              authProviders: ["google", "microsoft"],
              ssoConfigured: true,
              redesignBeforeSignIn: true,
            },
            async (page) => {
              await expectSettled(() =>
                card(page)
                  .getByRole("button", {
                    name: /Continue with (Google|Microsoft)/,
                  })
                  .count(),
              ).toBe(2);
              await expectSettled(() =>
                card(page).getByRole("textbox").count(),
              ).toBe(1);
            },
          ],
          [
            "sign-in-sso-required",
            {
              authProviders: ["google"],
              ssoConfigured: true,
              ssoRequired: true,
              redesignBeforeSignIn: true,
            },
            async (page) => {
              // Said under the heading, and the admin's own way in kept.
              await expectSettled(() =>
                card(page).getByRole("status").count(),
              ).toBe(1);
              await expectSettled(() =>
                card(page).locator("details[data-admin-sign-in]").count(),
              ).toBe(1);
            },
          ],
          [
            "sign-in-not-set-up",
            { redesignBeforeSignIn: true },
            async (page) => {
              await expectSettled(() =>
                card(page).getByRole("status").count(),
              ).toBe(1);
              await expectSettled(() =>
                card(page).getByRole("button").count(),
              ).toBe(0);
            },
          ],
          [
            "sign-in-hosted",
            { hostedSignIn: true, redesignBeforeSignIn: true },
            async (page) => {
              // OpenBot by CopilotKit's ways in under the heading; the business offer at the foot.
              await expectSettled(() =>
                card(page).locator("[data-gate-ways] a").count(),
              ).toBeGreaterThan(0);
              await expectSettled(() =>
                card(page).locator(".fv-actions [data-slot='button']").count(),
              ).toBe(1);
            },
          ],
        ];
        for (const [step, signIn, check] of ways) {
          const page = await open(engine, look, signedOut(signIn), "/sign");
          try {
            await heading(page).waitFor({ timeout: 15_000 });
            await shoot(page, "gates", step, engine, look);
            const seen = await drawn(page);
            expect(seen.gate).toBe("sign-in");
            expect(seen.redesign).toBe(true);
            expect(seen.rails).toBe(0);
            expectPlaced(seen.box, look);
            await check(page);
            expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          } finally {
            await page.close();
          }
        }
      }, 120_000);

      test(`the version page is the same card, and sign-in is today's page where the server doesn't offer the new design, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const page = await open(
          engine,
          look,
          signedOut({ redesignBeforeSignIn: true }),
          "/support-ended",
        );
        try {
          await heading(page).waitFor({ timeout: 15_000 });
          await shoot(page, "gates", "support-ended", engine, look);
          const seen = await drawn(page);
          expect(seen.gate).toBe("support-ended");
          expectPlaced(seen.box, look);
        } finally {
          await page.close();
        }
        const today = await open(
          engine,
          look,
          signedOut({ authProviders: ["google"] }),
          "/sign",
        );
        try {
          await today
            .getByRole("button", { name: /Continue with Google/ })
            .waitFor({ timeout: 15_000 });
          const seen = await drawn(today);
          expect(seen.gate).toBeNull();
          expect(seen.redesign).toBe(false);
        } finally {
          await today.close();
        }
      }, 60_000);

      test(`a link to an organization the person isn't in is the access-lost card, with their organizations and the way back, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        server.active = NORTHWIND.id;
        const page = await open(engine, look, server, "/bots");
        try {
          await page
            .locator('[data-slot="organization-routine"]')
            .filter({ hasText: /\S/ })
            .waitFor({ timeout: 15_000 });
          await go(page, `/bots?organization=${ELSEWHERE}`);
          await heading(page).waitFor({ timeout: 15_000 });
          await shoot(page, "gates", "access-lost", engine, look);
          const seen = await drawn(page);
          expect(seen.gate).toBe("access-lost");
          expect(seen.rails).toBe(0);
          expectPlaced(seen.box, look);
          // Nothing of what the link points to: not its organization, not the page's own words.
          const words = (await page.locator("body").innerText()) ?? "";
          expect(words).not.toContain(ELSEWHERE);
          expect(words).not.toContain("Northwind check");
          expect(server.switched).toEqual([]);
          // Each of theirs, the one they work in marked.
          const choices = page.getByRole("navigation", {
            name: "Your organizations",
          });
          await expectSettled(() => choices.getByRole("button").count()).toBe(
            2,
          );
          await expectSettled(() =>
            choices
              .locator(`[data-organization-choice="${NORTHWIND.id}"]`)
              .getAttribute("aria-current"),
          ).toBe("true");
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          // Go back: to the page they came from, in the organization they work in.
          await card(page).getByRole("button", { name: "Go back" }).click();
          await expectSettled(() => new URL(page.url()).pathname).toBe("/bots");
          await expectSettled(() => card(page).count()).toBe(0);
          await expectSettled(() =>
            page.locator('[data-slot="organization-routine"]').textContent(),
          ).toBe("Northwind check");
          // Their other organization: works in it, and goes home.
          await go(page, `/bots?organization=${ELSEWHERE}`);
          await heading(page).waitFor({ timeout: 15_000 });
          await choices
            .locator(`[data-organization-choice="${OWN.id}"]`)
            .click();
          await expectSettled(() => server.switched).toEqual([OWN.id]);
          await expectSettled(() => new URL(page.url()).pathname).toBe("/");
          await expectSettled(() =>
            page.locator('[data-slot="organization-routine"]').textContent(),
          ).toBe("Morning briefing");
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`the access-lost card, opened straight from a link by somebody in one organization, offers only the way home, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        server.onlyOwn = true;
        server.active = OWN.id;
        const page = await open(
          engine,
          look,
          server,
          `/bots?organization=${ELSEWHERE}`,
        );
        try {
          await heading(page).waitFor({ timeout: 15_000 });
          await shoot(page, "gates", "access-lost-one", engine, look);
          await expectSettled(() =>
            page
              .getByRole("navigation", { name: "Your organizations" })
              .count(),
          ).toBe(0);
          await expectSettled(() =>
            card(page).getByRole("button", { name: "Go back" }).count(),
          ).toBe(0);
          await card(page).locator('a[href="/"]').click();
          await expectSettled(() =>
            page.locator('[data-slot="organization-routine"]').textContent(),
          ).toBe("Morning briefing");
          expect(
            new URL(page.url()).searchParams.get("organization"),
          ).toBeNull();
        } finally {
          await page.close();
        }
      }, 60_000);
    }
});
