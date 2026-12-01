import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { DeleteAccountDialog } from "@/components/settings/delete-account";
import { Button } from "@/components/ui/button";
import {
  accountDeletionDeps,
  beingDeleted,
  deletionResumed,
  deletionToResume,
  onBeingDeletedChange,
} from "@/lib/account-deletion/being-deleted";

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
    <div className="flex h-dvh w-full flex-col items-center justify-center">
      <div className="flex w-full max-w-82 flex-col items-center p-4">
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
      <DeleteAccountDialog
        onBeingDeletedPage
        onOpenChange={setDeleting}
        open={deleting}
      />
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
