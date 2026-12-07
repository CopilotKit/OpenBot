import { useQuery } from "@tanstack/react-query";
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { DeleteAccountDialog } from "@/components/settings/delete-account";
import {
  DeletionReceiptView,
  DoneButton,
} from "@/components/settings/deletion-receipt";
import { Button } from "@/components/ui/button";
import {
  accountDeletionDeps,
  beingDeleted,
  deletionResumed,
  deletionToResume,
  onBeingDeletedChange,
  rememberedReceipt,
  rememberReceipt,
} from "@/lib/account-deletion/being-deleted";
import {
  accountDeletionQueryOptions,
  accountDeletionReceiptQueryOptions,
} from "@/lib/account-deletion/queries";
import { receiptFinished } from "@/lib/account-deletion/receipt";

/** How the page leaves for sign-in (lib/account-deletion/being-deleted.ts). A test replaces it. */
export { accountDeletionDeps };

/**
 * What somebody whose account is being deleted sees, in place of every screen: a deletion they
 * confirmed stopped partway, and every request but finishing it is refused until it is done. There
 * is nothing to cancel. Finish deleting sends it again, with the same confirmation as Settings
 * (their address, the phrase, a recent sign-in: Sign in again comes back here, with the dialog
 * open). Sign out is always there.
 *
 * With the deletion's receipt (the id a refusal carried, or getAccountDeletion's), the page is the
 * receipt: what is done and what is still being deleted, per system, read again by itself until it
 * is finished, with Finish deleting and Sign out under its title. Once the account is gone it says
 * so, and Done signs out. From an OpenBot from before receipts, or when the receipt can't be read,
 * it is the sign-in screen's own layout, as the page for an organization that holds the person out is.
 */
export function BeingDeletedPage() {
  const signOut = useSignOut();
  const [deleting, setDeleting] = useState(false);
  // Back from signing in again to finish deleting: the dialog opens where they left it, once.
  useEffect(() => {
    if (!deletionToResume()) return;
    deletionResumed();
    setDeleting(true);
  }, []);
  // The deletion's receipt: the one a refusal carried, else the one the server says it is filling in.
  const deletion = useQuery({ ...accountDeletionQueryOptions(), retry: false });
  const receiptId = rememberedReceipt() ?? deletion.data?.receiptId;
  // Kept for Finish deleting: a sign-in that ends with its request (the deletion finished) opens it.
  useEffect(() => rememberReceipt(receiptId), [receiptId]);
  const receipt = useQuery({
    ...accountDeletionReceiptQueryOptions(receiptId ?? ""),
    enabled: receiptId !== undefined,
  });
  const dialog = (
    <DeleteAccountDialog
      onBeingDeletedPage
      onOpenChange={setDeleting}
      open={deleting}
    />
  );

  // Nothing until it is known whether there is a receipt to show: the page that has one is not this one.
  if (receiptId === undefined ? deletion.isPending : receipt.isPending)
    return null;
  if (receipt.data) {
    const finished = receiptFinished(receipt.data);
    return (
      <div className="min-h-dvh w-full bg-background text-foreground">
        <DeletionReceiptView
          actions={
            finished ? (
              // Gone while this page was open: nothing is left to finish, and the sign-in went with it.
              <DoneButton />
            ) : (
              <>
                <Button
                  onClick={() => setDeleting(true)}
                  size="lg"
                  variant="destructive"
                >
                  Finish deleting
                </Button>
                <Button
                  disabled={signOut.pending}
                  onClick={signOut.run}
                  size="lg"
                  variant="outline"
                >
                  {signOut.pending ? "Signing out…" : "Sign out"}
                </Button>
              </>
            )
          }
          receipt={receipt.data}
        />
        {dialog}
      </div>
    );
  }
  return (
    <div className="flex min-h-dvh w-full flex-col items-center">
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <AgentOrb size="56px" />
        <h1 className="mt-8 text-balance text-center font-medium text-2xl tracking-tight">
          Your account is being deleted.
        </h1>
        <div className="mt-8 flex w-full flex-col gap-2">
          <Button
            className="h-10 w-full tracking-tight"
            onClick={() => setDeleting(true)}
            size="lg"
            variant="destructive"
          >
            Finish deleting
          </Button>
          <Button
            className="h-10 w-full tracking-tight"
            disabled={signOut.pending}
            onClick={signOut.run}
            size="lg"
            variant="ghost"
          >
            {signOut.pending ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </div>
      {dialog}
    </div>
  );
}

/**
 * The signed-in app, until the person's account is found to be being deleted while it is open
 * (lib/account-deletion/being-deleted.ts): from then, the being-deleted page in place of every
 * screen.
 */
export function BeingDeletedGate({ children }: { children: ReactNode }) {
  const shown = useSyncExternalStore(
    onBeingDeletedChange,
    beingDeleted,
    beingDeleted,
  );
  return shown ? <BeingDeletedPage /> : children;
}
