/**
 * The receipt of an account deletion (getAccountDeletionReceipt, api/openapi/accounts.yaml): for each
 * system that held something of the person's, what became of it. Read with no sign-in, by its random
 * id, for 30 days after the account is gone, so the page that shows it is outside the signed-in app
 * (routes/account-deletion-receipts.$receiptId.tsx).
 *
 * Every word a person reads about a system is the server's own (`name`, `detail`), shown as it is.
 * The app adds only the headings it groups them under. An outcome or a state this app doesn't know is
 * read the way the API says to read it: an outcome as something other than deleted, shown with its
 * detail, and a state as still deleting.
 *
 * Imports nothing of the app, so the being-deleted page, the delete dialog and the tests can all use it.
 */
import type {
  AccountDeletionReceipt,
  AccountDeletionReceiptSystem,
} from "@/lib/api/generated/model";

export type { AccountDeletionReceipt, AccountDeletionReceiptSystem };

/**
 * The groups a receipt's lines are shown under, one per outcome the API names, and `other` for an
 * outcome this app doesn't know yet. Never is an unknown outcome put under `deleted`.
 */
export type ReceiptGroupKind =
  | "pending"
  | "deleted"
  | "anonymized"
  | "kept"
  | "skipped"
  | "other";

export type ReceiptGroup = {
  kind: ReceiptGroupKind;
  title: string;
  description: string;
  systems: AccountDeletionReceiptSystem[];
};

const KNOWN: Record<string, ReceiptGroupKind> = {
  deleted: "deleted",
  anonymized: "anonymized",
  kept: "kept",
  pending: "pending",
  skipped: "skipped",
};

/** The heading and the one sentence under it, for each group. */
const WORDS: Record<ReceiptGroupKind, { title: string; description: string }> =
  {
    pending: {
      title: "Still being deleted",
      description:
        "OpenBot is still deleting these. This page updates by itself.",
    },
    deleted: {
      title: "Deleted",
      description: "These are gone for good, or there was nothing to delete.",
    },
    anonymized: {
      title: "Kept without your name",
      description: "Other people still need these, so your name is taken off.",
    },
    kept: {
      title: "Kept",
      description:
        "These are kept for a reason. Each one says why and for how long.",
    },
    skipped: {
      title: "Not deleted",
      description: "These weren't deleted. Each one says why.",
    },
    other: {
      title: "Other",
      description: "Each of these says what happened.",
    },
  };

/** Which group a line goes under: its outcome, or `other` for one this app doesn't know. */
export function receiptGroupOf(
  system: Pick<AccountDeletionReceiptSystem, "outcome">,
): ReceiptGroupKind {
  return Object.hasOwn(KNOWN, system.outcome)
    ? (KNOWN[system.outcome] as ReceiptGroupKind)
    : "other";
}

/**
 * Whether the account is gone. `deleted` only: a state this app doesn't know is read as still
 * deleting, as the API says.
 */
export function receiptFinished(receipt: AccountDeletionReceipt): boolean {
  return receipt.status === "deleted";
}

/** Whether any line is still being done, so the receipt is worth reading again. */
export function receiptHasPending(receipt: AccountDeletionReceipt): boolean {
  return receipt.systems.some((system) => receiptGroupOf(system) === "pending");
}

/**
 * The receipt's lines under their headings, each group in the order the server listed its lines,
 * empty groups left out. While the deletion is still finishing, what is still being done comes
 * first: it is what the person is waiting on. Once the account is gone, what was deleted comes first,
 * and anything still being done (an outside service finishing its part) comes after what was kept.
 */
export function receiptGroups(receipt: AccountDeletionReceipt): ReceiptGroup[] {
  const order: ReceiptGroupKind[] = receiptFinished(receipt)
    ? ["deleted", "anonymized", "kept", "pending", "skipped", "other"]
    : ["pending", "deleted", "anonymized", "kept", "skipped", "other"];
  return order
    .map((kind) => ({
      kind,
      ...WORDS[kind],
      systems: receipt.systems.filter(
        (system) => receiptGroupOf(system) === kind,
      ),
    }))
    .filter((group) => group.systems.length > 0);
}

/** The first reads of a deletion still finishing come this often. */
const SOON_MS = 3_000;
/** How many reads come that soon before they slow down. */
const SOON_READS = 20;
/** Then this often, while it is still finishing. */
const LATER_MS = 15_000;
/** Once the account is gone and an outside service is still doing its part: this often. */
const FINISHING_MS = 60_000;

/**
 * How long until the receipt is read again, or false for never: often while the deletion is still
 * finishing, slower after the first minute, and once a minute once the account is gone while an
 * outside service is still doing its part (its line moves from still being deleted to done between
 * two reads). A receipt with nothing left to do is never read again. Reads stop while the page is out
 * of sight, as every read in the app does.
 */
export function receiptReadAgainMs(
  receipt: AccountDeletionReceipt | undefined,
  readsSoFar: number,
): number | false {
  if (!receipt) return false;
  if (!receiptFinished(receipt))
    return readsSoFar < SOON_READS ? SOON_MS : LATER_MS;
  return receiptHasPending(receipt) ? FINISHING_MS : false;
}

/** The page's address for a receipt, from this window's own origin: what the person keeps. */
export function receiptPath(receiptId: string): string {
  return `/account-deletion-receipts/${encodeURIComponent(receiptId)}`;
}

/**
 * The receipt's id a refusal carries: a deletion that stopped partway (503), or one another request
 * is finishing (409). Undefined from a server from before receipts, and for every other refusal.
 */
export function receiptIdOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const body = (error as { body?: unknown }).body;
  if (typeof body !== "object" || body === null) return undefined;
  const id = (body as { receiptId?: unknown }).receiptId;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/** A date in the person's own words: "6 Dec 2026". */
export function receiptDate(at: string): string {
  return new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
