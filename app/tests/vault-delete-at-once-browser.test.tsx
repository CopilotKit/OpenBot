import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import {
  asked,
  deferred,
  engines,
  launch,
  open,
  PHONE,
  pressToVisible,
  type SavedLoginRow,
  type Server,
  server,
  shoot,
  shutDown,
  sleep,
  style,
  THEMES,
  WIDE,
} from "./answers-at-once-vault-computers";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * Deleting a saved login in Settings → Vault, in a real browser, with the server's answer held.
 *
 * Found by David: "anything you do takes 4 or 5 seconds for anything to show up on the screen". A
 * delete waited for the server and then for the whole list to be read again before the row left,
 * and while it waited every row's delete was switched off, not only the one pressed.
 *
 * Now the pressed row's delete waits alone, the row leaves the moment the server says it is
 * deleted (the list's read again behind the screen), and a refusal leaves the row with the
 * server's own sentence under the list.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/vault-delete-at-once-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. OPENBOT_APP_SHOTS=<dir>
 * saves the Vault before and after a delete, light and dark, wide and on a phone.
 */

const LOGINS: SavedLoginRow[] = [
  login("login-1", "https://billing.northwind-partners.example", "dana"),
  login("login-2", "https://expenses.example.com", "dana.whitfield"),
  login("login-3", "https://portal.fernhill.example", "finance-ops"),
];

function login(id: string, origin: string, username: string): SavedLoginRow {
  return {
    id,
    origin,
    username,
    createdAt: "2026-11-02T09:00:00.000Z",
    updatedAt: "2026-11-02T09:00:00.000Z",
    lastUsedAt: id === "login-1" ? "2026-12-01T10:00:00.000Z" : null,
  };
}

const deleteFor = (origin: string) => `Delete login for ${origin}`;
const FIRST = LOGINS[0]?.origin as string;
const SECOND = LOGINS[1]?.origin as string;

beforeAll(launch, 120_000);
afterAll(shutDown);

/**
 * A saved login's Delete asks first: the row's press opens the confirm and sends nothing, and the
 * confirm's own Delete deletes it. With `close`, the confirm is closed while the delete is out, so
 * the rows behind it can be read; the delete goes on.
 */
async function confirmDelete(
  page: Page,
  state: Server,
  origin: string,
  { close = false } = {},
) {
  const before = state.writes.length;
  await page.getByRole("button", { name: deleteFor(origin) }).click();
  const asked = page.getByRole("dialog");
  await asked.getByRole("button", { name: "Delete" }).waitFor();
  // Styled for the confirm's classes too, which weren't on the page when it was first styled.
  await style(page);
  expect(state.writes.slice(before)).toEqual([]);
  await asked.getByRole("button", { name: "Delete" }).click();
  if (close) {
    await asked.getByRole("button", { name: "Deleting…" }).waitFor();
    await asked.getByRole("button", { name: "Cancel" }).click();
    await asked.waitFor({ state: "detached" });
  }
}

async function vault(state: Server, engine: string) {
  return open(state, {
    engine,
    path: "/settings/vault",
    ready: FIRST,
  });
}

describe.skipIf(!asked)("deleting a saved login answers at once", () => {
  for (const engine of engines) {
    test(`only the pressed row waits, and it leaves when the server says so, in ${engine}`, async () => {
      const state = server({ logins: [...LOGINS] });
      const page = await vault(state, engine);
      try {
        const write = deferred();
        state.write = () => write.promise;
        await confirmDelete(page, state, FIRST, { close: true });
        // Waiting on the server: the pressed row's delete is off, and every other row's is not.
        await page
          .locator(`[aria-label="${deleteFor(FIRST)}"]:disabled`)
          .waitFor();
        await expectSettled(() =>
          page.getByRole("button", { name: deleteFor(SECOND) }).isDisabled(),
        ).toBe(false);
        // The server deletes it, and the list's read again is held: the row leaves on the answer.
        const read = deferred();
        state.read = () => read.promise;
        write.release();
        await page.getByText(FIRST).waitFor({ state: "detached" });
        await expectSettled(() => page.getByText(SECOND).isVisible()).toBe(
          true,
        );
        read.release();
        expect(state.writes).toEqual([
          "DELETE /api/v2/organizations/default/people/me/saved-logins/login-1",
        ]);
        expect(state.unanswered).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a refused delete keeps the row and says why, in ${engine}`, async () => {
      const state = server({ logins: [...LOGINS] });
      const page = await vault(state, engine);
      try {
        state.refuse = {
          status: 409,
          detail: "That login is in use by a sign-in right now.",
        };
        await confirmDelete(page, state, FIRST);
        // Said in the confirm, which stays open; closed, the row is still there.
        const asked = page.getByRole("dialog");
        await asked
          .getByRole("alert")
          .filter({ hasText: "That login is in use by a sign-in right now." })
          .waitFor();
        await asked.getByRole("button", { name: "Cancel" }).click();
        await asked.waitFor({ state: "detached" });
        await expectSettled(() => page.getByText(FIRST).isVisible()).toBe(true);
        await expectSettled(() =>
          page.getByRole("button", { name: deleteFor(FIRST) }).isDisabled(),
        ).toBe(false);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a delete shows within the server's own time, in ${engine}`, async () => {
      const state = server({ logins: [...LOGINS] });
      const page = await vault(state, engine);
      try {
        // As every slice times a press: the write and the read again each take a second and a half.
        state.write = () => sleep(1_500);
        state.read = () => sleep(1_500);
        // Timed from the confirm's own Delete: the row's only asks.
        await page.getByRole("button", { name: deleteFor(FIRST) }).click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Delete" })
          .evaluate((button) => button.setAttribute("data-press", "delete"));
        const ms = await pressToVisible(
          page,
          "[data-press=delete]",
          `!document.body.innerText.includes(${JSON.stringify(FIRST)})`,
        );
        console.log(`vault delete: ${Math.round(ms)} ms press to row gone`);
        expect(ms).toBeLessThan(2_500);
      } finally {
        await page.close();
      }
    }, 60_000);

    for (const theme of THEMES)
      for (const window of [WIDE, PHONE])
        test(`the Vault before and after a delete, ${engine}, ${theme}, ${window.width}px`, async () => {
          const state = server({ logins: [...LOGINS] });
          const page = await open(state, {
            engine,
            path: "/settings/vault",
            ready: FIRST,
            theme,
            window,
          });
          try {
            await shoot(page, `vault-${engine}-${theme}-${window.width}`);
            const write = deferred();
            state.write = () => write.promise;
            await confirmDelete(page, state, FIRST, { close: true });
            await shoot(
              page,
              `vault-pending-${engine}-${theme}-${window.width}`,
            );
            write.release();
            await page.getByText(FIRST).waitFor({ state: "detached" });
            await shoot(
              page,
              `vault-deleted-${engine}-${theme}-${window.width}`,
            );
            expect(state.unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
  }
});
