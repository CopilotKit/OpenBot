/**
 * The receipt of an account deletion on the phone (src/account-deletion.ts): sending the deletion again by itself
 * where the API says to, keeping the receipt a refusal carried, and grouping its lines as the web app does. Read
 * against the web app's own rules (app/src/lib/account-deletion/receipt.ts), so the two can't say different things.
 */
import { expect, test } from "bun:test";
import * as web from "../../app/src/lib/account-deletion/receipt";
import {
  type DeleteOutcome,
  deleteAccountSendingAgain,
  RECEIPT_WORDS,
  receiptAddress,
  receiptGroups,
  receiptIdOf,
  rememberedReceiptId,
} from "../src/account-deletion";
import type { AccountDeletionReceipt } from "../src/api/generated/model";

const RECEIPT_ID = "3q2-7wEXAMPLEreceipt0g";

/** A refusal as the app's API client throws it (src/api/request.ts): the sentence, status, code, Retry-After and body. */
const refused = (
  status: number,
  code: string,
  body: Record<string, unknown> = {},
  retryAfterMs?: number,
) =>
  Object.assign(new Error(`${code}`), {
    status,
    code,
    retryAfterMs,
    body: { code, ...body },
  });

const incomplete = (receipt = true) =>
  refused(
    503,
    "ACCOUNT_DELETION_INCOMPLETE",
    receipt ? { receiptId: RECEIPT_ID } : {},
    0,
  );

const RECEIPT: AccountDeletionReceipt = {
  id: RECEIPT_ID,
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
      system: "conversations",
      name: "Conversations",
      outcome: "anonymized",
      detail:
        "In 2 conversations others are in, what you said stays for them, shown as from Deleted user.",
    },
    {
      system: "stripe",
      name: "Stripe (payments)",
      outcome: "kept",
      detail:
        "Customer deleted. Invoices and payments are kept for as long as tax law requires.",
    },
    {
      system: "hubspot",
      name: "HubSpot (email list)",
      outcome: "pending",
      detail: "Asked to delete your contact. Waiting for HubSpot.",
    },
    {
      system: "posthog",
      name: "PostHog (product analytics)",
      outcome: "skipped",
      detail: "Not done: this service hasn't been asked to delete your data.",
    },
    {
      system: "archive_vault",
      name: "Archive vault",
      outcome: "sealed",
      detail: "Sealed for 7 days, then destroyed.",
    },
  ],
};

/** Sends answering each of `answers` in turn: a value is the answer, an Error is thrown. */
function server(answers: unknown[]) {
  const sent: number[] = [];
  const waited: number[] = [];
  return {
    sent,
    waited,
    send: async () => {
      sent.push(sent.length);
      const answer = answers[sent.length - 1];
      if (answer instanceof Error) throw answer;
      return answer as { receipt?: AccountDeletionReceipt };
    },
    wait: async (ms: number) => {
      waited.push(ms);
    },
  };
}

test("a deletion that stops partway is sent again by itself and its receipt comes with the answer", async () => {
  const fake = server([incomplete(), { status: "deleted", receipt: RECEIPT }]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toEqual({ kind: "deleted", receipt: RECEIPT });
  expect(fake.sent).toHaveLength(2);
  // The server's Retry-After (0 here), not a wait of the phone's own.
  expect(fake.waited).toEqual([0]);
});

test("still stopping partway after 3 times: the being-deleted page takes it, with the receipt the refusal carried", async () => {
  const fake = server([incomplete(), incomplete(), incomplete(), incomplete()]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toEqual({ kind: "finishing", receiptId: RECEIPT_ID });
  expect(fake.sent).toHaveLength(4);
  expect(rememberedReceiptId()).toBe(RECEIPT_ID);
});

test("from an OpenBot from before receipts, still stopping partway is the person's to press again", async () => {
  const fake = server([
    incomplete(false),
    incomplete(false),
    incomplete(false),
    incomplete(false),
  ]);
  const outcome = (await deleteAccountSendingAgain(
    fake.send,
    fake.wait,
  )) as Extract<DeleteOutcome, { kind: "refused" }>;
  expect(outcome.kind).toBe("refused");
  expect(outcome.refusal).toBe("incomplete");
});

test("another request finished it while this one waited, ending the sign-in: the receipt from its 409, not just sign-in", async () => {
  const fake = server([
    refused(409, "ACCOUNT_DELETION_UNDER_WAY", { receiptId: RECEIPT_ID }),
    refused(401, "UNAUTHENTICATED"),
  ]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toEqual({ kind: "gone", receiptId: RECEIPT_ID });
  // No Retry-After: 1 second, the first of 1, 2 and 4.
  expect(fake.waited).toEqual([1000]);
});

test("every other refusal is the screen's to say, at once, never sent again", async () => {
  const fake = server([refused(403, "REAUTHENTICATE")]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toMatchObject({ kind: "refused", refusal: "sign-in-again" });
  expect(fake.sent).toHaveLength(1);
});

test("the phone groups a receipt's lines as the web app does, under the same headings, and never an unknown outcome as deleted", () => {
  const phone = receiptGroups(RECEIPT);
  const onWeb = web.receiptGroups(RECEIPT);
  expect(
    phone.map((group) => [group.kind, group.title, group.systems]),
  ).toEqual(onWeb.map((group) => [group.kind, group.title, group.systems]));
  expect(phone.find((group) => group.kind === "other")?.systems[0]?.name).toBe(
    "Archive vault",
  );
  expect(
    phone
      .find((group) => group.kind === "deleted")
      ?.systems.map((system) => system.name),
  ).toEqual(["Your OpenBot account"]);
  // The same sentences, but for what is still being deleted: the phone reads it again on a pull, not on a timer.
  for (const group of onWeb)
    if (group.kind !== "pending")
      expect(RECEIPT_WORDS[group.kind].description).toBe(group.description);
  expect(RECEIPT_WORDS.pending.description).toContain("Pull down");
});

test("the receipt id comes from the refusal's body, and the address opens on the person's own OpenBot", () => {
  expect(receiptIdOf(incomplete())).toBe(RECEIPT_ID);
  expect(receiptIdOf(incomplete(false))).toBeUndefined();
  expect(receiptIdOf(new Error("no body"))).toBeUndefined();
  expect(receiptAddress("https://bot.example.com", RECEIPT_ID)).toBe(
    `https://bot.example.com/account-deletion-receipts/${RECEIPT_ID}`,
  );
});
