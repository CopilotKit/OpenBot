import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { DeleteAccountDialog } from "@/components/settings/delete-account";
import { Button } from "@/components/ui/button";
import {
  accountDeletionDeps,
  accountDeletionPage,
  deletionResumed,
  deletionToResume,
  onBeingDeletedChange,
} from "@/lib/account-deletion/being-deleted";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { queryClient } from "@/query-client";

/** How the page leaves for sign-in (lib/account-deletion/being-deleted.ts). A test replaces it. */
export { accountDeletionDeps };

/**
 * What somebody whose account is being deleted sees, in place of every screen: a deletion they
 * confirmed stopped partway, and every request but finishing it is refused until it is done. There
 * is nothing to cancel. Finish deleting sends it again, with the same confirmation as Settings
 * (their address, the phrase, a recent sign-in: Sign in again comes back here, with the dialog
 * open). Sign out is always there.
 *
 * In the sign-in screen's own layout, as the page for an organization that holds the person out is.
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
  return (
    <div className="flex min-h-dvh w-full flex-col items-center">
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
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
      <DeleteAccountDialog
        onBeingDeletedPage
        onOpenChange={setDeleting}
        open={deleting}
      />
    </div>
  );
}

/**
 * What somebody sees once their account is deleted, from Settings or from Finish deleting: that it
 * is deleted, and Done. The account and every sign-in it had are gone already; Done finishes the
 * sign-out here and goes to sign-in, unless the sign-out goes somewhere itself (OpenBot Desktop's
 * setup, a hosted OpenBot's sign-out). A sign-out the server refuses still goes to sign-in.
 */
export function AccountDeletedPage() {
  const navigate = useNavigate();
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const done = async () => {
    const out = await signOut.mutateAsync().catch(() => ({ leaving: false }));
    if (!out.leaving) accountDeletionDeps.openSignIn(navigate);
  };
  return (
    <div className="flex min-h-dvh w-full flex-col items-center">
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-balance text-center font-medium text-2xl tracking-tight">
          Your account is deleted.
        </h1>
        <div className="mt-8 flex w-full flex-col gap-2">
          <Button
            className="h-10 w-full tracking-tight"
            disabled={signOut.isPending}
            onClick={() => void done()}
            size="lg"
          >
            {signOut.isPending ? "Signing out…" : "Done"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The signed-in app, until the person's account is found to be being deleted while it is open
 * (lib/account-deletion/being-deleted.ts): from then, the being-deleted page in place of every
 * screen, and once it is deleted from here, the page that says so.
 */
export function BeingDeletedGate({ children }: { children: ReactNode }) {
  const page = useSyncExternalStore(
    onBeingDeletedChange,
    accountDeletionPage,
    accountDeletionPage,
  );
  if (page === "deleted") return <AccountDeletedPage />;
  return page === "being-deleted" ? <BeingDeletedPage /> : children;
}
