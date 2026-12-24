import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request } from "playwright-core";
import {
  asked,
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
import { expectSettled } from "../../tests/support/settled-read";

/**
 * AN UNSENT MESSAGE STAYS WITH ITS ORGANIZATION, AND IS THERE AGAIN THE MOMENT THE PERSON IS BACK IN
 * IT, HOWEVER THEY GOT THERE.
 *
 * Found on staging on 14 Dec 2026: David deleted an organization in Settings > Organization, OpenBot
 * moved him to his own, and home's box there was empty. The message he had left in it, five files
 * and its words, came back only once he reloaded the page. Every move between organizations dropped
 * the signed-in person the app had read (query-client.ts drops each organization's answers), and the
 * box, which reads its draft once as it opens, opened in that moment: it knew neither where its draft
 * was kept nor where to keep what was typed next.
 *
 * Slack keeps an unsent message per conversation in each workspace and shows it again on the way
 * back; so do Teams, Discord and Gemini (cited in the pull request). Here, in a real browser,
 * Chromium and WebKit, through the real signed-in gate, the real frame and its account menu, and the
 * real Settings > Organization page:
 *
 * - switching in the account menu: each organization's home box keeps its own words and file, and
 *   shows them again, with no reload, every time the person switches back;
 * - being removed from the organization they are in: OpenBot moves them to their own, whose box has
 *   their message in it at once;
 * - deleting the organization they are in: the same.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-draft-organization-switch-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as composer-draft-org-<step>-<engine>-<width>-<theme>.png.
 */

const PICTURE = readFileSync(
  join(import.meta.dir, "..", "src", "assets", "openbot-logo.png"),
);
const NORTHWIND_WORDS = "Send Northwind the freight summary by Friday";
const OWN_WORDS = "Draft my notes for the quarterly review";
/** How the account menu names the person's own organization. */
const PERSONAL = "Personal";
const REMOVED_NOTICE =
  "You're no longer a member of Northwind Freight. You're now working in Dana's organization.";

/** The test's server: Dana owns Northwind, may delete it, and the runtime answers its first call. */
class Server extends FakeServer {
  deleted = false;

  override organizations() {
    const listed = super.organizations();
    return {
      ...listed,
      organizations: listed.organizations
        .filter((one) => !(this.deleted && one.id === NORTHWIND.id))
        .map((one) =>
          one.id === NORTHWIND.id ? { ...one, role: "owner" as const } : one,
        ),
    };
  }

  override answer(request: Request) {
    const path = new URL(request.url()).pathname;
    if (path === "/api/copilotkit/info")
      return {
        status: 200,
        json: {
          version: "fixture",
          agents: {},
          mode: "intelligence",
          telemetryDisabled: true,
        },
      };
    if (
      path === `/api/v2/organizations/${NORTHWIND.id}/profile` &&
      request.method() === "DELETE"
    ) {
      this.deleted = true;
      this.removed = "404";
      return { status: 204, json: null };
    }
    return super.answer(request);
  }
}

beforeAll(async () => {
  if (asked) await start("composer-draft-organization-switch.fixture.tsx");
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
    .setInputFiles([
      file.endsWith(".png")
        ? { name: file, mimeType: "image/png", buffer: PICTURE }
        : { name: file, mimeType: "text/plain", buffer: Buffer.from(words) },
    ]);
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

/**
 * The account menu's switcher, at the strip's foot (in the sidebar a phone opens): choose `name`, and
 * wait until the app works there.
 */
async function switchTo(page: Page, server: Server, id: string, name: string) {
  const before = server.switched.length;
  const account = page.getByRole("button", { name: /^Dana Whitfield, / });
  // By the keyboard, as the menus offer it: what is being tested is the switch, not the menus' looks,
  // which this page styles only for what it drew when it opened.
  const phone = !(await account.isVisible());
  if (phone)
    await page.getByRole("button", { name: "Show sidebar" }).press("Enter");
  await account.press("Enter");
  await page.locator('[data-slot="organization-switcher"]').press("ArrowRight");
  await page
    .locator('[role="menuitemradio"]')
    .filter({ hasText: name })
    .press("Enter");
  await expectSettled(() => server.switched.slice(before)).toEqual([id]);
  // The strip names where they work now. A phone's sidebar closes with the switch.
  await (phone
    ? page.getByRole("button", { name: "Show sidebar" })
    : page.getByRole("button", { name: `Dana Whitfield, ${name}` })
  ).waitFor();
}

/** The person is in their own organization, at home, with no reload since the page opened. */
async function stillTheSamePage(page: Page) {
  expect(
    await page.evaluate(
      () => (window as unknown as { sameVisit?: boolean }).sameVisit === true,
    ),
  ).toBe(true);
}

async function markVisit(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { sameVisit: boolean }).sameVisit = true;
  });
}

const DESKTOP: Look[] = LOOKS.filter((look) => look.width === 1440);

describe.skipIf(!asked)("an unsent message follows its organization", () => {
  for (const engine of engines)
    for (const look of DESKTOP) {
      const name = `${engine}, ${look.theme}`;

      test(`switching in the account menu and back shows each organization's own message, in ${name}`, async () => {
        const server = new Server();
        const page = await open(engine, look, server, "/");
        try {
          await markVisit(page);
          await leaveDraft(page, NORTHWIND_WORDS, "brief.png");
          await shoot(page, "composer-draft-org", "1-northwind", engine, look);

          // Their own organization: its own box, empty, and what is typed there is its own.
          await switchTo(page, server, OWN.id, PERSONAL);
          await emptyBox(page);
          await leaveDraft(page, OWN_WORDS, "notes.txt");
          await shoot(page, "composer-draft-org", "2-own", engine, look);

          // Back: Northwind's message and picture, at once, and not the other's.
          await switchTo(page, server, NORTHWIND.id, NORTHWIND.name);
          await draftShown(page, NORTHWIND_WORDS, "brief.png");
          await shoot(page, "composer-draft-org", "3-back", engine, look);

          // And their own again: kept too.
          await switchTo(page, server, OWN.id, PERSONAL);
          await draftShown(page, OWN_WORDS, "notes.txt");
          await stillTheSamePage(page);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`deleting the organization they are in shows their own organization's message at once, in ${name}`, async () => {
        const server = new Server();
        server.active = OWN.id;
        const page = await open(engine, look, server, "/");
        try {
          await markVisit(page);
          await leaveDraft(page, OWN_WORDS, "notes.txt");
          await switchTo(page, server, NORTHWIND.id, NORTHWIND.name);
          await emptyBox(page);

          await go(page, "/settings/organization");
          await page
            .getByRole("button", { name: "Delete organization" })
            .click();
          const dialog = page.getByRole("dialog");
          await dialog.getByRole("textbox").fill(NORTHWIND.name);
          await dialog.getByRole("textbox").press("Enter");

          await expectSettled(() => server.switched.at(-1)).toBe(OWN.id);
          await page
            .getByRole("button", { name: `Dana Whitfield, ${PERSONAL}` })
            .waitFor();
          expect(new URL(page.url()).pathname).toBe("/");
          await draftShown(page, OWN_WORDS, "notes.txt");
          await shoot(page, "composer-draft-org", "4-deleted", engine, look);
          await stillTheSamePage(page);
        } finally {
          await page.close();
        }
      }, 90_000);
    }

  // Moved by the server: removed from the organization while in it. In a phone's window too.
  for (const engine of engines)
    for (const look of LOOKS)
      test(`removed from the organization they are in, their own organization's message is there at once, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        server.active = OWN.id;
        const page = await open(engine, look, server, "/");
        try {
          await markVisit(page);
          await leaveDraft(page, OWN_WORDS, "notes.txt");
          await switchTo(page, server, NORTHWIND.id, NORTHWIND.name);
          await emptyBox(page);
          // An admin removes them; the next read about Northwind is refused.
          server.removed = "404";
          await go(page, "/settings/organization");

          await page.getByText(REMOVED_NOTICE, { exact: true }).waitFor();
          await draftShown(page, OWN_WORDS, "notes.txt");
          await shoot(page, "composer-draft-org", "5-removed", engine, look);
          await stillTheSamePage(page);
        } finally {
          await page.close();
        }
      }, 90_000);
});
