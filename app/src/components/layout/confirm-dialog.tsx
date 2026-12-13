import { type ReactNode, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { failureSaid } from "@/lib/load-failure";

/**
 * Asked before an action that cuts off a key, a sign-in or a connection, or deletes something a
 * person made, the way an API key's Revoke has asked since it was built (settings/api-keys.tsx).
 *
 * A dialog is used here because it was asked for (openbot-screen-layout, Screens, Not Dialogs): the
 * leading products ask before a revoke or a disconnect and say what stops working (Stripe's Expire
 * key, Slack's Revoke on an app token, GitHub's Primer confirmation dialog).
 *
 * - The title is the question ("Revoke this Bot's key?").
 * - The body says what stops working, in the place's own words.
 * - The danger button is named for the action, never "OK" or "Confirm".
 * - Focus starts on Cancel, so a stray Enter never does it (Primer: focus goes to Cancel when the
 *   confirm is a danger button).
 * - A refusal is said inside the dialog, where the person asked, in the server's own words, and the
 *   dialog stays open so they can try again or cancel.
 *
 * Not for an action that is easily undone, or one that stops something in flight (Primer says the
 * same): unsharing, removing a rule, a reset, signing yourself out, and Stop or Cancel on a run go
 * at once.
 *
 * The dialog opens and closes on the caller's state, and the caller closes it when its write lands.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  action,
  pendingAction,
  pending,
  error,
  onConfirm,
  stacked = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The question, naming what it acts on. */
  title: string;
  /** What stops working, or what goes, once it is done. */
  children: ReactNode;
  /** The danger button's verb: Revoke, Disconnect, Remove, Sign out, Delete. */
  action: string;
  /** The same verb while it is under way: "Revoking…". */
  pendingAction: string;
  pending: boolean;
  /** The write's refusal, said in the dialog. */
  error?: { readonly message: string } | null | undefined;
  onConfirm: () => void;
  /**
   * Asked over another dialog (an artifact's Share): a heavier backdrop, so the dialog underneath
   * reads as background, as a snapshot's restore asks over its own dialog.
   */
  stacked?: boolean;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        initialFocus={cancel}
        overlayClassName={stacked ? "bg-black/30" : undefined}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 text-sm">
          {children}
          {error ? (
            <p className="text-destructive" role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            ref={cancel}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={onConfirm}
            size="sm"
            variant="destructive"
          >
            {pending ? pendingAction : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
