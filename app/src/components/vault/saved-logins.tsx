import { formatDate } from "@openbot/shared/time-text";
import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  IconDeviceDesktopOff,
  IconKey,
  IconLockOff,
  IconTrash,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  deleteSavedLoginMutationKey,
  deleteSavedLoginMutationOptions,
} from "@/lib/passwords/mutations";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The logins you saved from a private sign-in form, as the Vault's Logins section.
 *
 * The site and username only: a password is write-only, and this list can delete one but never show
 * it. A saved login is used only when you confirm it in a sign-in form.
 */
export function SavedLogins() {
  const logins = useQuery(savedLoginsQueryOptions());
  const noComputers = useNoBotComputers();
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  /*
   * The logins whose delete is out, each on its own row: one row's delete used to switch every
   * row's off until it was done.
   */
  const deleting = useMutationState({
    filters: { mutationKey: deleteSavedLoginMutationKey, status: "pending" },
    select: (write) => write.state.variables as string | undefined,
  });
  /** The login asked about before it is deleted, kept while the dialog closes. */
  const [forgetting, setForgetting] = useState<{
    id: string;
    origin: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  return (
    <>
      {logins.isPending ? null : logins.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            logins.error,
            "Couldn't load your saved logins. Try again in a moment.",
          )}
        </p>
      ) : !logins.data.passwordManager && logins.data.logins.length === 0 ? (
        /*
         * Off for one of two reasons, and the list alone can't tell them apart: an OpenBot with no
         * computers for Bots answers an empty list with the password manager off too. Which one it
         * is waits for the deployment's answer, so the wrong reason is never on screen.
         */
        noComputers === undefined ? null : noComputers ? (
          <PageEmpty
            icon={IconDeviceDesktopOff}
            title="Saved logins aren't available"
          >
            Saved logins need a computer for Bots, and this OpenBot has none. An
            admin can set computers up.
          </PageEmpty>
        ) : (
          <PageEmpty icon={IconLockOff} title="Saved logins are off">
            An admin turned them off. Your logins are kept but won't be offered.
          </PageEmpty>
        )
      ) : logins.data.logins.length === 0 ? (
        <PageEmpty icon={IconKey} title="No saved logins yet">
          Choose Save to Vault when you sign a Bot in to a website.
        </PageEmpty>
      ) : (
        <PageRows>
          {/*
           * Turned off with logins already saved: the server still lists them and deleting one is
           * not behind the switch, so the list stays, with what being off means above it.
           */}
          {logins.data.passwordManager ? null : (
            <>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Saved logins are off</ItemTitle>
                  <ItemDescription>
                    An admin turned them off. These logins won't be offered or
                    used. You can delete them.
                  </ItemDescription>
                </ItemContent>
              </Item>
              <Separator />
            </>
          )}
          {logins.data.logins.map((login, index) => (
            <div key={login.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
                    {login.origin}
                  </ItemTitle>
                  <ItemDescription>
                    {login.username}
                    {login.lastUsedAt
                      ? ` · last used ${formatDate(login.lastUsedAt)}`
                      : " · never used"}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    aria-label={`Delete login for ${login.origin}`}
                    size="sm"
                    variant="ghost"
                    disabled={deleting.includes(login.id)}
                    onClick={() => {
                      remove.reset();
                      setForgetting({ id: login.id, origin: login.origin });
                      setAsking(true);
                    }}
                  >
                    <IconTrash />
                  </Button>
                </ItemActions>
              </Item>
            </div>
          ))}
        </PageRows>
      )}
      {!asking && remove.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {failureSaid(remove.error)}
        </p>
      ) : null}
      <ConfirmDialog
        action="Delete"
        error={remove.error}
        onConfirm={() => {
          if (!forgetting) return;
          remove.mutate(forgetting.id, { onSuccess: () => setAsking(false) });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={forgetting !== null && deleting.includes(forgetting.id)}
        pendingAction="Deleting…"
        title={`Delete your login for ${forgetting?.origin ?? "this site"}?`}
      >
        <p>
          Bots can't sign in with it anymore. You can't undo this, but you can
          save it again the next time you sign a Bot in.
        </p>
      </ConfirmDialog>
    </>
  );
}
