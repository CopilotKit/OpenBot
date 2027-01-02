import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request } from "playwright-core";
import { CreateOrganizationResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { expectSettled } from "../../tests/support/settled-read";
import { problemBody } from "./conversations-api";
import {
  asked,
  engines,
  FakeServer,
  LOOKS,
  type Look,
  NORTHWIND,
  OWN,
  open,
  shoot,
  start,
  stop,
  style,
} from "./organization-notices-browser";
import { MY_ORGANIZATIONS_PATH } from "./organizations-served";
import { test } from "./renderer-crash";

/**
 * A NEW ORGANIZATION IS WHERE THE PERSON WORKS THE MOMENT IT IS MADE, HOWEVER THE CREATE GOT THROUGH.
 *
 * The New organization dialog says "You switch to it as soon as it's created." On staging on 14 Dec
 * 2026 (twice), David made "Key loop test" from the account menu and was left in his own
 * organization: the new one was listed, and not active, until he picked it by hand. On a hosted
 * OpenBot making an organization carries the admin's proof from OpenBot by CopilotKit, which lasts an
 * hour; the server refused the create for renewal (401 `HOSTED_SIGN_IN_RENEWAL_REQUIRED`), the page
 * went through the hosted sign-in and back, and the create was sent again from what was kept of it
 * (lib/auth/renewal-replay.ts). It was made, but the dialog that would have switched to it was gone
 * with the page. Slack, Linear and Notion take you into a workspace you've just made (cited in the
 * pull request).
 *
 * Here, in a real browser, Chromium and WebKit, at a desktop's width and a phone's, through the real
 * signed-in gate, the real frame with its account menu, the real New organization dialog, and the
 * root's real renewal notices, with a real navigation through the hosted sign-in and back:
 *
 * - made straight away: the person works in it at once, with no reload;
 * - refused for renewal first, with the renewal's own window blocked: Continue on the offer in place,
 *   back from the round trip, the create sent again, the person works in it, with no reload of their
 *   own;
 *
 * and in both, the switcher's checked organization and the server's `active` flag name the new one,
 * its home's box is empty, and switching back finds the message left in the organization they left.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/new-organization-switch-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as new-organization-<step>-<engine>-<width>-<theme>.png.
 */

const PICTURE = readFileSync(
  join(import.meta.dir, "..", "src", "assets", "openbot-logo.png"),
);
const NORTHWIND_WORDS = "Send Northwind the freight summary by Friday";
const MADE = {
  id: "org_key_loop",
  slug: "key-loop-test",
  name: "Key loop test",
};
const SIGN_IN = "/api/auth/hosted/sign-in";

/**
 * The test's server: Dana works in Northwind and may make organizations. A made one answers every
 * read as a fresh organization does (as her own organization's routes, under its own id). With
 * `proofExpired`, a create is refused for renewal until the hosted sign-in has been through.
 */
class Server extends FakeServer {
  made = false;
  proofExpired = false;
  /** Each create asked for, by its Idempotency-Key, in order. */
  creates: (string | null)[] = [];

  override organizations() {
    return [
      ...super.organizations(),
      ...(this.made ? [{ ...MADE, role: "owner", personal: false }] : []),
    ];
  }

  override answer(request: Request) {
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === MY_ORGANIZATIONS_PATH && request.method() === "POST") {
      this.creates.push(request.headers()["idempotency-key"] ?? null);
      if (this.proofExpired)
        return {
          status: 401,
          json: problemBody(
            401,
            "Your sign-in needs renewing.",
            "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
          ),
          contentType: "application/problem+json",
          headers: { "OpenBot-Sign-In": SIGN_IN },
        };
      // A repeat (the same Idempotency-Key) answers the one already made.
      this.made = true;
      return {
        status: 201,
        json: CreateOrganizationResponse.parse({
          organization: {
            ...MADE,
            role: "owner",
            personal: false,
            active: false,
          },
        }),
      };
    }
    // The new organization answers as a fresh one: its own empty home, under its own id.
    if (this.made && path.startsWith(`/api/v2/organizations/${MADE.id}/`)) {
      const as = request.url().replace(`/${MADE.id}/`, `/${OWN.id}/`);
      return super.answer({
        url: () => as,
        method: () => request.method(),
        postDataJSON: () => request.postDataJSON(),
        headers: () => request.headers(),
      } as unknown as Request);
    }
    return super.answer(request);
  }
}

/**
 * The hosted sign-in, on the page's own origin: the person is still signed in at OpenBot by
 * CopilotKit, so the proof is renewed with no click and the browser goes back where it came from, by
 * a navigation of its own (Playwright can't answer a route with a redirect in WebKit).
 */
async function hostedSignIn(page: Page, server: Server) {
  await page.route(`**${SIGN_IN}?*`, (route) => {
    server.proofExpired = false;
    const url = new URL(route.request().url());
    const back = new URL(url.searchParams.get("returnTo") ?? "/", url.origin);
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><script>location.replace(${JSON.stringify(back.origin === url.origin ? back.href : url.origin)})</script>`,
    });
  });
}

beforeAll(async () => {
  if (asked) await start("new-organization-switch.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

const message = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label="Message"]');

/** Type `words` in home's box and attach `file`, and wait until both are on it. */
async function leaveDraft(page: Page, words: string, file: string) {
  await message(page).click();
  await page.keyboard.type(words);
  await page
    .locator('input[type="file"]')
    .setInputFiles([{ name: file, mimeType: "image/png", buffer: PICTURE }]);
  await draftShown(page, words, file);
}

/** Home's box holds `words` and `file`, and nothing else. */
async function draftShown(page: Page, words: string, file: string) {
  await page.getByRole("button", { name: `Remove ${file}` }).waitFor();
  await expectSettled(async () =>
    (await message(page).innerText()).trim(),
  ).toBe(words);
  await expectSettled(() =>
    page.getByRole("button", { name: /^Remove / }).count(),
  ).toBe(1);
}

/** Home's box is empty. */
async function emptyBox(page: Page) {
  await message(page).waitFor();
  await expectSettled(async () =>
    (await message(page).innerText()).trim(),
  ).toBe("");
  await expectSettled(() =>
    page.getByRole("button", { name: /^Remove / }).count(),
  ).toBe(0);
}

/** The account menu, open on its organization switcher, in the sidebar a phone opens. */
async function openSwitcher(page: Page) {
  const account = page.getByRole("button", { name: /^Dana Whitfield, / });
  // By the keyboard, as the menus offer it: what is being tested is the switch, not the menus' looks.
  if (!(await account.isVisible()))
    await page.getByRole("button", { name: "Show sidebar" }).press("Enter");
  await account.press("Enter");
  await page.locator('[data-slot="organization-switcher"]').press("ArrowRight");
  await page.getByRole("menuitemradio").first().waitFor();
}

/** The organization the switcher has checked, by name. */
async function checkedInSwitcher(page: Page): Promise<string[]> {
  return page
    .locator('[role="menuitemradio"][aria-checked="true"]')
    .evaluateAll((all) => all.map((one) => one.textContent?.trim() ?? ""));
}

/** Close the open menus, and a phone's sidebar with them. */
async function closeMenus(page: Page) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  if (await page.getByRole("button", { name: "Show sidebar" }).isVisible())
    return;
  await page.keyboard.press("Escape");
}

/** New organization, from the account menu's switcher: named `name`, and Create pressed. */
async function createFromMenu(
  page: Page,
  name: string,
  engine: string,
  look: Look,
) {
  await openSwitcher(page);
  await page.getByRole("menuitem", { name: "New organization" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "New organization" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await style(page);
  await shoot(page, "new-organization", "0-dialog", engine, look);
  // Enter creates, as the dialog offers it: the menus' and dialog's looks aren't what is tested.
  await dialog.getByRole("textbox", { name: "Name" }).press("Enter");
}

/** The account menu's switcher: choose `name`, and wait until the server works there. */
async function switchTo(page: Page, server: Server, id: string, name: string) {
  const before = server.switched.length;
  await openSwitcher(page);
  await page
    .locator('[role="menuitemradio"]')
    .filter({ hasText: name })
    .press("Enter");
  await expectSettled(() => server.switched.slice(before)).toEqual([id]);
}

/** The person's organizations as the server lists them, read from the page. */
async function listedActive(page: Page): Promise<string[]> {
  return page.evaluate(async (path) => {
    const answer = await fetch(path);
    const body = (await answer.json()) as {
      organizations: { id: string; active: boolean }[];
    };
    return body.organizations.filter((one) => one.active).map((one) => one.id);
  }, MY_ORGANIZATIONS_PATH);
}

/** The person works in the new organization: the server, the switcher and home all say so. */
async function workingInTheNewOne(page: Page, server: Server) {
  await expectSettled(() => server.active).toBe(MADE.id);
  expect(await listedActive(page)).toEqual([MADE.id]);
  // The page's own name for where the person works.
  await page
    .getByRole("button", { name: `Dana Whitfield, ${MADE.name}` })
    .or(page.getByRole("button", { name: "Show sidebar" }))
    .first()
    .waitFor();
  await openSwitcher(page);
  await expectSettled(() => checkedInSwitcher(page)).toEqual([MADE.name]);
  await closeMenus(page);
  await expectSettled(() =>
    page.getByRole("dialog", { name: "New organization" }).count(),
  ).toBe(0);
  await expectSettled(() => new URL(page.url()).pathname).toBe("/");
  await emptyBox(page);
}

async function markVisit(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { sameVisit: boolean }).sameVisit = true;
  });
}

/** No load of the page since `markVisit`. */
async function stillTheSamePage(page: Page) {
  expect(
    await page.evaluate(
      () => (window as unknown as { sameVisit?: boolean }).sameVisit === true,
    ),
  ).toBe(true);
}

/** A desktop's width and a phone's, in the light: what changes here is where, not how it looks. */
const WIDTHS: Look[] = LOOKS.filter((look) => look.theme === "light");

describe.skipIf(!asked)("a new organization is where the person works", () => {
  for (const engine of engines)
    for (const look of WIDTHS) {
      const name = `${engine}, ${look.width}`;

      test(`made from the account menu, the person works in it at once, in ${name}`, async () => {
        const server = new Server();
        const page = await open(engine, look, server, "/");
        try {
          await markVisit(page);
          await leaveDraft(page, NORTHWIND_WORDS, "brief.png");
          await shoot(page, "new-organization", "1-before", engine, look);

          await createFromMenu(page, MADE.name, engine, look);
          await workingInTheNewOne(page, server);
          await shoot(page, "new-organization", "2-made", engine, look);
          await stillTheSamePage(page);

          // Back in the one they left: its message is still there.
          await switchTo(page, server, NORTHWIND.id, NORTHWIND.name);
          await draftShown(page, NORTHWIND_WORDS, "brief.png");
          await stillTheSamePage(page);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`made after a sign-in renewal, the person works in it once back, in ${name}`, async () => {
        const server = new Server();
        const page = await open(engine, look, server, "/");
        try {
          await hostedSignIn(page, server);
          await leaveDraft(page, NORTHWIND_WORDS, "brief.png");
          server.proofExpired = true;

          // Pop-ups blocked: the renewal's own window doesn't open, so the page makes the trip.
          await page.addInitScript(() => {
            window.open = () => null;
          });
          await page.evaluate(() => {
            window.open = () => null;
          });

          await createFromMenu(page, MADE.name, engine, look);
          // Asked in place; Continue takes the page through the hosted sign-in and back.
          // A high-priority toast is announced once by a live region. Base UI exposes
          // its controls to the keyboard and accessibility tree on F6.
          await page.locator('[data-slot="toast-action"]').waitFor();
          await page.keyboard.press("F6");
          const next = engine === "webkit" ? "Alt+Tab" : "Tab";
          await page.keyboard.press(next);
          await page.keyboard.press(next);
          await expectSettled(() =>
            page
              .getByRole("button", { name: "Continue" })
              .and(page.locator(":focus"))
              .count(),
          ).toBe(1);
          await page.keyboard.press("Enter");
          // The create is sent again, once, with its own key.
          await expectSettled(() => server.creates.length).toBe(2);
          expect(server.creates[1]).toBe(server.creates[0]);
          await style(page);
          await markVisit(page);
          await workingInTheNewOne(page, server);
          await shoot(page, "new-organization", "3-renewed", engine, look);

          await switchTo(page, server, NORTHWIND.id, NORTHWIND.name);
          await draftShown(page, NORTHWIND_WORDS, "brief.png");
          await stillTheSamePage(page);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`inside OpenBot Desktop's window, made on Try again after a renewal in the browser, the window works in it and Desktop is told, in ${name}`, async () => {
        const server = new Server();
        const page = await open(engine, look, server, "/");
        try {
          const told = await asDesktopWindow(page);
          await style(page);
          await markVisit(page);
          await leaveDraft(page, NORTHWIND_WORDS, "brief.png");
          server.proofExpired = true;

          await createFromMenu(page, MADE.name, engine, look);
          // The renewal opens in the person's browser; the window stays, offering Try again.
          await expectSettled(
            () => told.filter((call) => call.name === "open_in_browser").length,
          ).toBe(1);
          await page
            .locator('[data-slot="toast-action"]')
            .getByText("Try again")
            .waitFor();
          // Renewed in the browser. Back in the window, Try again sends the create once more.
          server.proofExpired = false;
          await page
            .locator('[data-slot="toast-action"]')
            .getByText("Try again")
            .press("Enter");
          await expectSettled(() => server.creates.length).toBe(2);
          expect(server.creates[1]).toBe(server.creates[0]);

          await workingInTheNewOne(page, server);
          // Desktop names the new one on every request from now on, and keeps it for the next launch.
          expect(
            told
              .filter((call) => call.name === "set_organization")
              .map((call) => call.args),
          ).toEqual([{ organizationId: MADE.id }]);
          await shoot(page, "new-organization", "4-desktop", engine, look);
          await stillTheSamePage(page);

          await switchTo(page, server, NORTHWIND.id, NORTHWIND.name);
          await draftShown(page, NORTHWIND_WORDS, "brief.png");
          await stillTheSamePage(page);
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});

/**
 * Make `page` OpenBot Desktop's window on the OpenBot's own address (cookie mode): the desktop app is
 * Tauri's own IPC, stood in for by the page's `__TAURI_INTERNALS__` as desktop-window-sign-in.test.tsx
 * does, with the commands a Desktop that opens the browser and names the organization has, and Tauri's
 * refusal of any other. The page is loaded again as the window, before anything is done in it.
 * Answers every command the page asked, in order.
 */
async function asDesktopWindow(
  page: Page,
): Promise<{ name: string; args: unknown }[]> {
  const told: { name: string; args: unknown }[] = [];
  await page.exposeBinding(
    "__openbotDesktop",
    (_source, name: string, args: unknown) => {
      told.push({ name, args });
    },
  );
  await page.addInitScript(() => {
    const commands = ["connection", "open_in_browser", "set_organization"];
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
        if (name === "connection")
          return { mode: "connected", address: "https://my.open.bot" };
        return null;
      },
    };
  });
  await page.reload();
  await page
    .getByRole("button", { name: /^Dana Whitfield, |^Show sidebar$/ })
    .first()
    .waitFor();
  return told;
}
