import { createFileRoute } from "@tanstack/react-router";
import { DeletionReceiptPage } from "@/components/settings/deletion-receipt";

/**
 * A deleted account's receipt, at the address the person keeps: what the deletion did, per system
 * (getAccountDeletionReceipt). Not behind sign-in: the account is gone by the time anybody opens it,
 * and the id in the address, random and shown only to the person, is all reading it takes. Kept by
 * OpenBot for 30 days after the deletion finishes; after that, and for an id that never was, the page
 * says it isn't here.
 *
 * Right after deleting, the delete dialog opens it here, in the same window, and its Done signs out
 * (lib/account-deletion/being-deleted.ts).
 */
export const Route = createFileRoute("/account-deletion-receipts/$receiptId")({
  component: function AccountDeletionReceiptRoute() {
    const { receiptId } = Route.useParams();
    return (
      <div className="min-h-dvh bg-background text-foreground">
        <DeletionReceiptPage receiptId={receiptId} />
      </div>
    );
  },
});
