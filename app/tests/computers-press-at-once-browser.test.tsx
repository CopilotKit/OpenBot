import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import {
  asked,
  bot,
  type ComputerRow,
  deferred,
  engines,
  type FolderGrant,
  launch,
  open,
  PHONE,
  pressToVisible,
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
 * Admin → Computers in a real browser, pressing Stop browser, Update computer and a folder's
 * Revoke with the server's answer held.
 *
 * Found by David: "anything you do takes 4 or 5 seconds for anything to show up on the screen".
 * Each press said "Working…" or "Revoking…" until the server answered AND every list on the page
 * had been read again. And Revoke was one press for the whole page: a second folder's Revoke took
 * the first one's "Revoking…" away while it was still out, and its button came back on.
 *
 * Now each press shows it is out at once and only on its own row, and the row says what the server
 * did the moment it answers: a stopped browser not running, an updated computer with nothing left
 * to update, a revoked folder gone. Never before: a stop or a revoke the server refuses leaves the
 * row as it was, with the server's own sentence.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/computers-press-at-once-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. OPENBOT_APP_SHOTS=<dir>
 * saves the page before and after each press, light and dark, wide and on a phone.
 */

const SAM = "Sam Lee's computer";
const PRIYA = "Priya Natarajan's computer";

const COMPUTERS: ComputerRow[] = [
  {
    id: "person:sam",
    computer: "person:sam",
    kind: "person",
    personId: "sam",
    person: { name: "Sam Lee", email: "sam.lee@northwind.example" },
    running: true,
    startedAt: "2026-12-06T08:30:00.000Z",
    egress: null,
    updateAvailable: true,
  },
  {
    id: "person:priya",
    computer: "person:priya",
    kind: "person",
    personId: "priya",
    person: {
      name: "Priya Natarajan",
      email: "priya.natarajan@northwind.example",
    },
    running: true,
    startedAt: "2026-12-06T09:10:00.000Z",
    egress: "proxy.northwind.example",
  },
];

const GRANTS: FolderGrant[] = [
  {
    id: "grant-invoices",
    botId: "general",
    actorId: "dana",
    displayName: "Invoices 2026",
    revoked: false,
  },
  {
    id: "grant-receipts",
    botId: "general",
    actorId: "dana",
    displayName: "Receipts",
    revoked: false,
  },
];

const BOTS = [bot("general", "General Assistant")];

beforeAll(launch, 120_000);
afterAll(shutDown);

function seeded(): Server {
  return server({
    computers: COMPUTERS.map((row) => ({ ...row })),
    grants: GRANTS.map((grant) => ({ ...grant })),
    bots: BOTS,
  });
}

async function computers(
  state: Server,
  engine: string,
  look: {
    theme?: "light" | "dark";
    window?: { width: number; height: number };
  } = {},
) {
  return open(state, {
    engine,
    path: "/admin/computers",
    ready: SAM,
    ...look,
  });
}

/** The row of the computers list that names `title`. */
const row = (page: Page, title: string) =>
  page.locator("[data-slot=item]").filter({ hasText: title });

/** The box one folder is drawn in, under its Bot. */
const folder = (page: Page, name: string) =>
  page.locator("div.rounded-md").filter({ hasText: name }).last();

/**
 * A folder's Revoke asks first: the press opens the confirm and sends nothing. Answers the confirm,
 * styled for its own classes, which weren't on the page when it was first styled.
 */
async function askToRevoke(page: Page, name: string) {
  await folder(page, name).getByRole("button", { name: "Revoke" }).click();
  const asked = page.getByRole("dialog");
  await asked.getByRole("button", { name: "Revoke" }).waitFor();
  await style(page);
  return asked;
}

describe.skipIf(!asked)("pressing on Admin, Computers answers at once", () => {
  for (const engine of engines) {
    test(`Stop browser says the browser stopped when the server does, in ${engine}`, async () => {
      const state = seeded();
      const page = await computers(state, engine);
      try {
        const write = deferred();
        state.write = () => write.promise;
        await row(page, SAM)
          .getByRole("button", { name: "Stop browser" })
          .click();
        // Out at once, on its own row only.
        await row(page, SAM)
          .getByRole("button", { name: "Working…" })
          .waitFor();
        await expectSettled(() =>
          row(page, PRIYA)
            .getByRole("button", { name: "Stop browser" })
            .isDisabled(),
        ).toBe(false);
        // Still running until the server says otherwise.
        await expectSettled(() => row(page, SAM).innerText()).toContain(
          "Browser running since",
        );
        // The server stops it, and the list's read again is held: the row says so on the answer.
        const read = deferred();
        state.read = () => read.promise;
        write.release();
        await row(page, SAM)
          .getByText("No browser running", { exact: false })
          .waitFor();
        await expectSettled(() =>
          row(page, SAM)
            .getByRole("button", { name: "Stop browser" })
            .isDisabled(),
        ).toBe(true);
        await expectSettled(() => row(page, PRIYA).innerText()).toContain(
          "Browser running since",
        );
        read.release();
        expect(state.writes).toEqual([
          "POST /api/v2/organizations/default/computers/stop",
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`Update computer is gone from the row when the server has updated it, in ${engine}`, async () => {
      const state = seeded();
      const page = await computers(state, engine);
      try {
        await row(page, SAM)
          .getByRole("button", { name: "Update computer" })
          .click();
        // The dialog's own classes, styled as the app's build styles them.
        await page.getByRole("button", { name: "Update it" }).waitFor();
        await style(page);
        const read = deferred();
        state.read = () => read.promise;
        await page.getByRole("button", { name: "Update it" }).click();
        await row(page, SAM)
          .getByRole("button", { name: "Update computer" })
          .waitFor({ state: "detached" });
        await expectSettled(() => row(page, SAM).innerText()).not.toContain(
          "Update available",
        );
        read.release();
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a refused stop leaves the computer running and says why, in ${engine}`, async () => {
      const state = seeded();
      const page = await computers(state, engine);
      try {
        state.refuse = {
          status: 409,
          detail: "Sam Lee's computer is restoring a saved copy right now.",
        };
        await row(page, SAM)
          .getByRole("button", { name: "Stop browser" })
          .click();
        await page
          .getByText("Sam Lee's computer is restoring a saved copy right now.")
          .waitFor();
        await expectSettled(() => row(page, SAM).innerText()).toContain(
          "Browser running since",
        );
        await expectSettled(() =>
          row(page, SAM)
            .getByRole("button", { name: "Stop browser" })
            .isDisabled(),
        ).toBe(false);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`each folder's Revoke waits on its own, and the folder goes when the server says so, in ${engine}`, async () => {
      const state = seeded();
      const page = await computers(state, engine);
      try {
        const write = deferred();
        state.write = () => write.promise;
        // Each Revoke asks first. Confirmed, it goes on when the confirm is closed while it is out,
        // so a second folder can be revoked beside it.
        for (const name of ["Invoices 2026", "Receipts"]) {
          const asked = await askToRevoke(page, name);
          await asked.getByRole("button", { name: "Revoke" }).click();
          await asked.getByRole("button", { name: "Revoking…" }).waitFor();
          await asked.getByRole("button", { name: "Cancel" }).click();
          await asked.waitFor({ state: "detached" });
        }
        // Both out, each on its own folder, neither pressable again.
        // clock: a look for something that may not come, so it stops looking after this long.
        await page
          .getByRole("button", { name: "Revoking…" })
          .nth(1)
          .waitFor({ timeout: 2_000 })
          .catch(() => undefined);
        const shown = [];
        for (const name of ["Invoices 2026", "Receipts"]) {
          const button = folder(page, name).locator("button");
          shown.push({
            name,
            says: (await button.textContent())?.trim(),
            off: await button.isDisabled(),
          });
        }
        expect(shown).toEqual([
          { name: "Invoices 2026", says: "Revoking…", off: true },
          { name: "Receipts", says: "Revoking…", off: true },
        ]);
        // Still there: the folder is the Bot's until the server has revoked it.
        await expectSettled(() =>
          page.getByText("Invoices 2026").isVisible(),
        ).toBe(true);
        const read = deferred();
        state.read = () => read.promise;
        write.release();
        for (const name of ["Invoices 2026", "Receipts"])
          await page.getByText(name).waitFor({ state: "detached" });
        read.release();
        expect(state.writes.sort()).toEqual([
          "DELETE /api/v2/organizations/default/people/me/host-access/grants/grant-invoices",
          "DELETE /api/v2/organizations/default/people/me/host-access/grants/grant-receipts",
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a refused revoke keeps the folder and says why, in ${engine}`, async () => {
      const state = seeded();
      const page = await computers(state, engine);
      try {
        state.refuse = {
          status: 409,
          detail: "OpenBot Desktop is reading that folder right now.",
        };
        const asked = await askToRevoke(page, "Invoices 2026");
        await asked.getByRole("button", { name: "Revoke" }).click();
        // Said in the confirm, which stays open, and only there.
        await asked
          .getByText("OpenBot Desktop is reading that folder right now.")
          .waitFor();
        await expectSettled(() =>
          page
            .getByText("OpenBot Desktop is reading that folder right now.")
            .count(),
        ).toBe(1);
        // Closed, the folder is still there and can be revoked again.
        await asked.getByRole("button", { name: "Cancel" }).click();
        await asked.waitFor({ state: "detached" });
        await expectSettled(() =>
          folder(page, "Invoices 2026")
            .getByRole("button", { name: "Revoke" })
            .isDisabled(),
        ).toBe(false);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a stop and a revoke show within the server's own time, in ${engine}`, async () => {
      const state = seeded();
      const page = await computers(state, engine);
      try {
        // As every slice times a press: the write and the read again each take a second and a half.
        state.write = () => sleep(1_500);
        state.read = () => sleep(1_500);
        await page.evaluate(() => {
          const rows = [...document.querySelectorAll("[data-slot=item]")];
          const sam = rows.find((one) =>
            one.textContent?.includes("Sam Lee's computer"),
          );
          const stop = [...(sam?.querySelectorAll("button") ?? [])].find(
            (button) => button.textContent?.trim() === "Stop browser",
          );
          stop?.setAttribute("data-press", "stop");
        });
        const stop = await pressToVisible(
          page,
          "[data-press=stop]",
          `[...document.querySelectorAll("[data-slot=item]")].some((row) => row.textContent.includes("Sam Lee's computer") && row.textContent.includes("No browser running"))`,
        );
        // A folder's Revoke asks first: timed from the confirm's own Revoke.
        await (await askToRevoke(page, "Invoices 2026"))
          .getByRole("button", { name: "Revoke" })
          .evaluate((button) => button.setAttribute("data-press", "revoke"));
        const revoke = await pressToVisible(
          page,
          "[data-press=revoke]",
          `!document.body.innerText.includes("Invoices 2026")`,
        );
        console.log(
          `computers: stop ${Math.round(stop)} ms press to stopped, revoke ${Math.round(revoke)} ms press to gone`,
        );
        expect(stop).toBeLessThan(2_500);
        expect(revoke).toBeLessThan(2_500);
      } finally {
        await page.close();
      }
    }, 60_000);

    for (const theme of THEMES)
      for (const window of [WIDE, PHONE])
        test(`Admin, Computers before and after its presses, ${engine}, ${theme}, ${window.width}px`, async () => {
          const state = seeded();
          const page = await computers(state, engine, { theme, window });
          const name = `${engine}-${theme}-${window.width}`;
          try {
            await shoot(page, `computers-${name}`);
            const write = deferred();
            state.write = () => write.promise;
            await row(page, SAM)
              .getByRole("button", { name: "Stop browser" })
              .click();
            const asked = await askToRevoke(page, "Invoices 2026");
            await shoot(page, `computers-revoke-asks-${name}`);
            await asked.getByRole("button", { name: "Revoke" }).click();
            await asked.getByRole("button", { name: "Revoking…" }).waitFor();
            // Closed while the revoke is out, so the shot shows the folder's own row waiting.
            await asked.getByRole("button", { name: "Cancel" }).click();
            await asked.waitFor({ state: "detached" });
            await folder(page, "Invoices 2026").scrollIntoViewIfNeeded();
            await shoot(page, `computers-pending-${name}`);
            write.release();
            await page
              .getByText("Invoices 2026")
              .waitFor({ state: "detached" });
            await row(page, SAM)
              .getByText("No browser running", { exact: false })
              .waitFor();
            await row(page, SAM).scrollIntoViewIfNeeded();
            await shoot(page, `computers-done-${name}`);
          } finally {
            await page.close();
          }
        }, 60_000);
  }
});
