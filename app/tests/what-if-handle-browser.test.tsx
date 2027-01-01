import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page, Request } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import {
  asked,
  engines,
  FakeServer,
  open,
  shoot,
  start,
  stop,
  style,
} from "./organization-notices-browser";
import type { ServedOrganization } from "./organizations-served";
import { test } from "./renderer-crash";
import answers from "./what-if.fixture.json";

/**
 * "Try a change" on an Audit row's "Why?" hands the row's action to What would happen by a short
 * handle, in a real browser, Chromium and WebKit, and the page starts from that action.
 *
 * Caught by a merge-queue run: the handle is twelve random hex digits, and about one in 280 is all
 * digits. The router reads every search value as JSON, so an all-digit handle was a number: the link
 * wrote it JSON-quoted (`?from=%22331770463824%22`), and the bare address, as an older tab's link or a
 * pasted one has it, failed the page's search check and showed "Something went wrong!" in place of the
 * action. A handle now starts with a letter, and the page reads `from` as the text it was.
 *
 * Here the handle's random part is all digits every run: the link, the page it opens, a reload of
 * that page, and the bare all-digit address an older tab kept.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/what-if-handle-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each page is saved as what-if-handle-<step>-<engine>-1440-light.png.
 */
const LOOK = { width: 1440, height: 900, theme: "light" } as const;
const DIGITS = "331770463824";
const KEY = "openbot-what-if-handover";

/** OpenBot's what-if answers, as the server gave them for the same OpenBot (what-if.fixture.json). */
class WhatIfServer extends FakeServer {
  checked: unknown[] = [];
  /** The admin's organization, the one the fixture works in ("default"), as the server lists it. */
  override active = "default";
  override organizations(): ServedOrganization[] {
    return [
      { id: "default", slug: "default", name: "Northwind", role: "admin" },
    ];
  }

  override answer(request: Request) {
    const path = new URL(request.url()).pathname;
    const rest = path.match(/^\/api\/v2\/organizations\/[^/]+(\/.*)$/)?.[1];
    if (rest === `/what-if/explanations/${answers.event.id}`)
      return { status: 200, json: answers.explained };
    if (rest === "/what-if/vocabulary")
      return { status: 200, json: answers.vocabulary };
    if (rest === "/what-if/check" && request.method() === "POST") {
      this.checked.push(request.postDataJSON());
      return { status: 200, json: answers.checked };
    }
    return super.answer(request);
  }
}

/** The what-if page, started from the row's action, checked, with nothing of an error screen. */
async function startsFromTheAction(page: Page, server: WhatIfServer) {
  await page.getByRole("heading", { name: "What would happen" }).waitFor();
  await page.getByText("Sales", { exact: true }).first().waitFor();
  await expectSettled(() =>
    page.getByText("Something went wrong").count(),
  ).toBe(0);
  await style(page);
  const before = server.checked.length;
  await page.getByRole("button", { name: "Check" }).click();
  await page.getByText("What happens", { exact: true }).waitFor();
  expect(server.checked.slice(before)).toEqual([
    { action: answers.explained.action },
  ]);
}

beforeAll(async () => {
  if (asked) await start("what-if-handle.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("Try a change, with an all-digit handle", () => {
  for (const engine of engines)
    test(`opens What would happen from the row's action, after a reload and from a bare older link, in ${engine}`, async () => {
      const server = new WhatIfServer();
      const page = await open(engine, LOOK, server, "/");
      try {
        await page.evaluate((digits) => {
          (
            window as unknown as {
              openbotHandover: { random: () => string };
            }
          ).openbotHandover.random = () => digits;
        }, DIGITS);
        await page.getByRole("button", { name: "Why?" }).click();
        const tryIt = page
          .locator('a[href^="/admin/what-if"]')
          .filter({ hasText: "Try a change" });
        await tryIt.waitFor();
        await style(page);
        await shoot(page, "what-if-handle", "why", engine, LOOK);
        await expectSettled(() => tryIt.getAttribute("href")).toBe(
          `/admin/what-if?from=w${DIGITS}`,
        );

        await tryIt.click();
        await page.waitForURL(`**/admin/what-if?from=w${DIGITS}`);
        await startsFromTheAction(page, server);
        await shoot(page, "what-if-handle", "opened", engine, LOOK);

        // The tab keeps the action, so a reload starts from it again.
        await page.reload();
        await startsFromTheAction(page, server);

        // A tab from before kept an all-digit handle and its link wrote it bare.
        await page.evaluate(
          ({ key, digits, action }) =>
            sessionStorage.setItem(
              key,
              JSON.stringify({
                handle: digits,
                action: JSON.stringify(action),
              }),
            ),
          { key: KEY, digits: DIGITS, action: answers.explained.action },
        );
        await page.goto(`http://openbot.test/admin/what-if?from=${DIGITS}`);
        await startsFromTheAction(page, server);
        await shoot(page, "what-if-handle", "bare", engine, LOOK);
      } finally {
        await page.close();
      }
    }, 60_000);
});
