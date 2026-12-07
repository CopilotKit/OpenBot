import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { IconSearch } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  accountDeletionDeps,
  receiptDone,
  signsOutAfterReceipt,
} from "@/lib/account-deletion/being-deleted";
import { accountDeletionReceiptQueryOptions } from "@/lib/account-deletion/queries";
import {
  type AccountDeletionReceipt,
  receiptDate,
  receiptFinished,
  receiptGroups,
  receiptPath,
} from "@/lib/account-deletion/receipt";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { ClientError } from "@/lib/client";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * What deleting an account did, per system: each line under what became of it (deleted, kept
 * without your name, kept and why, still being deleted, not deleted, or something this app doesn't
 * know yet), in the server's own words. Then how to keep it: its address, which opens it again with
 * no sign-in until it expires.
 *
 * Drawn the same wherever it shows: the page a receipt's address opens, right after deleting
 * (`actions`: Done), and the being-deleted page while a deletion is still finishing (`actions`:
 * Finish deleting and Sign out). While it is finishing it is read again by itself, so a line moves
 * from still being deleted to done as it happens, and once the account is gone the page says so.
 */
export function DeletionReceiptView({
  actions,
  receipt,
}: {
  actions?: ReactNode;
  receipt: AccountDeletionReceipt;
}) {
  const finished = receiptFinished(receipt);
  const groups = receiptGroups(receipt);
  return (
    <PageShell
      description={
        finished
          ? `Deleted on ${receiptDate(receipt.finishedAt ?? receipt.startedAt)}. Here's what happened to everything OpenBot held about you.`
          : "Some of it is done and some is still being deleted. OpenBot finishes it by itself."
      }
      title={
        finished ? "Your account is deleted" : "Your account is being deleted"
      }
    >
      {/* The page's own buttons, under its title: two of them don't fit beside it on a phone. */}
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      {groups.map((group) => (
        <PageSection
          count={group.systems.length}
          description={group.description}
          key={group.kind}
          title={group.title}
        >
          <PageRows>
            {group.systems.map((system, index) => (
              <Fragment key={`${system.system}:${system.name}`}>
                <Item data-outcome={group.kind} size="sm">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
                      {system.name}
                    </ItemTitle>
                    {/* The server's words in full: here the text is the point. */}
                    <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
                      {system.detail}
                    </ItemDescription>
                  </ItemContent>
                </Item>
                {index !== group.systems.length - 1 && <Separator />}
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ))}
      <KeepReceipt receipt={receipt} />
    </PageShell>
  );
}

/** Where the receipt can be opened again, and the link to copy. */
function KeepReceipt({ receipt }: { receipt: AccountDeletionReceipt }) {
  const address = `${window.location.origin}${receiptPath(receipt.id)}`;
  return (
    <PageSection
      description={
        receipt.expiresAt
          ? `You can open this receipt again until ${receiptDate(receipt.expiresAt)}, without signing in. Bookmark this page or copy its link.`
          : "You can open this receipt again for 30 days after your account is deleted, without signing in. Bookmark this page or copy its link."
      }
      title="Keep this receipt"
    >
      <PageRows>
        <Item size="sm">
          <ItemContent className="min-w-0">
            <ItemTitle>Receipt link</ItemTitle>
            <ItemDescription className="line-clamp-none break-all">
              {address}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <CopyButton label="Copy receipt link" text={address} />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * The page a receipt's address opens (routes/account-deletion-receipts.$receiptId.tsx). Nobody is
 * signed in to read it. Right after deleting, from this page, Done signs out: until then the page
 * hadn't, so OpenBot Desktop and a hosted OpenBot, which leave the page when they sign out, don't
 * take the receipt away before it is read.
 */
export function DeletionReceiptPage({ receiptId }: { receiptId: string }) {
  const receipt = useQuery(accountDeletionReceiptQueryOptions(receiptId));
  const signsOut = signsOutAfterReceipt();

  if (receipt.isPending) return null;
  // A receipt already in hand stays on screen when reading it again fails: it is still what happened.
  if (!receipt.data)
    return (
      <PageShell title="Account deletion receipt">
        {receipt.error instanceof ClientError &&
        receipt.error.status === 404 ? (
          <PageEmpty icon={IconSearch} title="Receipt not found">
            {receipt.error.said ??
              "This receipt isn't here. Receipts are kept for 30 days."}
          </PageEmpty>
        ) : (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(receipt.error)}
          </p>
        )}
      </PageShell>
    );
  return (
    <DeletionReceiptView
      actions={signsOut ? <DoneButton /> : undefined}
      receipt={receipt.data}
    />
  );
}

/**
 * Done with the receipt of an account that is gone: signed out, then the sign-in screen, unless the
 * sign-out already went somewhere else (OpenBot Desktop's setup, a hosted OpenBot's sign-out). The
 * account is gone, so a sign-out the server refuses still goes to sign-in.
 */
export function DoneButton() {
  const navigate = useNavigate();
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const done = async () => {
    const out = await signOut.mutateAsync().catch(() => ({ leaving: false }));
    receiptDone();
    if (!out.leaving) accountDeletionDeps.openSignIn(navigate);
  };
  return (
    <Button disabled={signOut.isPending} onClick={() => void done()} size="lg">
      {signOut.isPending ? "Signing out…" : "Done"}
    </Button>
  );
}
