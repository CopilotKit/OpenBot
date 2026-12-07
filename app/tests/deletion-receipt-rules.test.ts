import { expect, test } from "bun:test";
import {
  type AccountDeletionReceipt,
  receiptFinished,
  receiptGroups,
  receiptIdOf,
  receiptReadAgainMs,
} from "@/lib/account-deletion/receipt";
import { ClientError } from "@/lib/client";

/**
 * The rules an account deletion's receipt is shown by (lib/account-deletion/receipt.ts), on the
 * receipt the API's own example gives (api/openapi/accounts.yaml, AccountDeletionReceiptExample),
 * plus what a later OpenBot may send: an outcome or a state this app doesn't know.
 */

const EXAMPLE: AccountDeletionReceipt = {
  id: "3q2-7wEXAMPLEreceipt0g",
  status: "deleted",
  startedAt: "2026-12-06T18:00:00Z",
  finishedAt: "2026-12-06T18:00:04Z",
  expiresAt: "2027-01-05T18:00:04Z",
  systems: [
    {
      system: "account",
      name: "Your OpenBot account",
      outcome: "deleted",
      detail: "Your account, sign-ins and API keys are deleted.",
    },
    {
      system: "plan",
      name: "Your plan",
      outcome: "deleted",
      detail: "Your plan is cancelled. You won't be charged again.",
    },
    {
      system: "conversations",
      name: "Conversations",
      outcome: "anonymized",
      detail:
        "Conversations only you were in are deleted. In 2 conversations others are in, what you said stays for them, shown as from Deleted user.",
    },
    {
      system: "connected_apps",
      name: "Apps",
      outcome: "kept",
      detail:
        "Your app connections are ended in OpenBot. Slack may still list OpenBot as allowed. Remove it in its own settings.",
    },
    {
      system: "stripe",
      name: "Stripe (payments)",
      outcome: "kept",
      detail:
        "Customer deleted. Invoices and payments are kept for as long as tax law requires.",
    },
    {
      system: "posthog",
      name: "PostHog (product analytics)",
      outcome: "skipped",
      detail: "Not done: this service hasn't been asked to delete your data.",
    },
    {
      system: "backups",
      name: "Backups",
      outcome: "kept",
      detail: "Backups keep a copy for up to 35 days, then it's deleted.",
    },
  ],
};

const names = (receipt: AccountDeletionReceipt) =>
  receiptGroups(receipt).map((group) => [
    group.title,
    group.systems.map((system) => system.name),
  ]);

test("a finished receipt is grouped by outcome, deleted first, each group in the server's order", () => {
  expect(names(EXAMPLE)).toEqual([
    ["Deleted", ["Your OpenBot account", "Your plan"]],
    ["Kept without your name", ["Conversations"]],
    ["Kept", ["Apps", "Stripe (payments)", "Backups"]],
    ["Not deleted", ["PostHog (product analytics)"]],
  ]);
});

test("an outcome this app doesn't know is never shown as deleted: it goes under Other, with its detail", () => {
  const later = {
    ...EXAMPLE,
    systems: [
      ...EXAMPLE.systems,
      {
        system: "archive_vault",
        name: "Archive vault",
        outcome: "sealed",
        detail: "Sealed for 7 days, then destroyed.",
      },
    ],
  };
  const groups = receiptGroups(later);
  const deleted = groups.find((group) => group.kind === "deleted");
  expect(deleted?.systems.map((system) => system.name)).not.toContain(
    "Archive vault",
  );
  const other = groups.find((group) => group.kind === "other");
  expect(other?.systems).toEqual([
    {
      system: "archive_vault",
      name: "Archive vault",
      outcome: "sealed",
      detail: "Sealed for 7 days, then destroyed.",
    },
  ]);
  // A word that only looks like a known outcome is not one.
  expect(
    receiptGroups({
      ...EXAMPLE,
      systems: [{ ...EXAMPLE.systems[0], outcome: "toString" }],
    })[0]?.kind,
  ).toBe("other");
});

test("while it is finishing, what is still being deleted comes first; a state this app doesn't know reads as finishing", () => {
  const finishing = {
    ...EXAMPLE,
    status: "deleting",
    finishedAt: null,
    expiresAt: null,
    systems: EXAMPLE.systems.map((system) =>
      system.system === "account" ? { ...system, outcome: "pending" } : system,
    ),
  };
  expect(receiptGroups(finishing)[0]?.title).toBe("Still being deleted");
  expect(receiptFinished(finishing)).toBe(false);
  expect(receiptFinished({ ...EXAMPLE, status: "erasing_backups" })).toBe(
    false,
  );
  expect(receiptFinished(EXAMPLE)).toBe(true);
});

test("read again every 3 seconds while finishing, every 15 after the first minute, once a minute while an outside service finishes, and never once nothing is left", () => {
  const finishing = { ...EXAMPLE, status: "deleting" };
  expect(receiptReadAgainMs(finishing, 0)).toBe(3_000);
  expect(receiptReadAgainMs(finishing, 19)).toBe(3_000);
  expect(receiptReadAgainMs(finishing, 20)).toBe(15_000);
  const outsideStillGoing = {
    ...EXAMPLE,
    systems: [
      ...EXAMPLE.systems,
      {
        system: "hubspot",
        name: "HubSpot (email list)",
        outcome: "pending",
        detail: "Asked to delete your contact. Waiting for HubSpot.",
      },
    ],
  };
  expect(receiptReadAgainMs(outsideStillGoing, 50)).toBe(60_000);
  expect(receiptReadAgainMs(EXAMPLE, 3)).toBe(false);
  expect(receiptReadAgainMs(undefined, 0)).toBe(false);
});

test("the receipt id a refusal carries, and none from one that carries none", () => {
  const incomplete = new ClientError(
    "Your account is partly deleted. Try again to finish deleting it.",
    503,
    "ACCOUNT_DELETION_INCOMPLETE",
    {
      code: "ACCOUNT_DELETION_INCOMPLETE",
      receiptId: "3q2-7wEXAMPLEreceipt0g",
    },
  );
  expect(receiptIdOf(incomplete)).toBe("3q2-7wEXAMPLEreceipt0g");
  const older = new ClientError(
    "Partly deleted.",
    503,
    "ACCOUNT_DELETION_INCOMPLETE",
    {
      code: "ACCOUNT_DELETION_INCOMPLETE",
    },
  );
  expect(receiptIdOf(older)).toBeUndefined();
  expect(
    receiptIdOf(new ClientError("x", 503, undefined, { receiptId: 42 })),
  ).toBeUndefined();
  expect(receiptIdOf(new Error("no body"))).toBeUndefined();
});
