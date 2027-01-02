import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { IconChevronRight, IconKey, IconPlus } from "@/components/icons";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { revokeCredentialMutationOptions } from "@/lib/credentials/mutations";
import {
  type CredentialStatus,
  credentialListQueryOptions,
} from "@/lib/credentials/queries";
import { loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { queryClient } from "@/query-client";

/**
 * Admin's keys and tokens for this deployment. The personal edition shows the same list as the
 * Vault's Keys section (`components/vault/vault-page.tsx`).
 */
export function CredentialsPage() {
  const paths = useManagePaths();
  // A key, as the personal edition's Vault and its Add key page call it, wherever this page shows.
  const noun = paths.edition === "personal" ? "key" : "credential";
  /*
   * The new design's Vault (scene "organization-vault") adds from a row of its own above Saved
   * credentials, rather than from the page's head.
   */
  const drawn = useRedesignDrawn();
  if (drawn)
    return (
      <PageShell title={paths.credentialsLabel}>
        <p className="text-muted-foreground text-sm">
          Manage this organization’s keys and tokens. You can't view a saved
          secret again.
        </p>
        <PageSection>
          <PageRows>
            <Item render={<Link {...paths.newCredential()} />} size="sm">
              <ItemMedia variant="icon">
                <IconPlus className="size-4" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Add {noun}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
        <PageSection title={`Saved ${noun}s`}>
          <CredentialsList />
        </PageSection>
      </PageShell>
    );
  return (
    <PageShell
      action={
        // Its own screen, `credentials_.new.tsx`, which says why the form is not on this page.
        <PageAddButton link={paths.newCredential()}>Add {noun}</PageAddButton>
      }
      description="Manage this organization’s keys and tokens. You can't view a saved secret again."
      title={paths.credentialsLabel}
    >
      <PageSection title={`Saved ${noun}s`}>
        <CredentialsList />
      </PageSection>
    </PageShell>
  );
}

/** The saved keys and tokens, each with Revoke, or an empty state that offers to add one. */
export function CredentialsList() {
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  const noun = personal ? "key" : "credential";
  const credentials = useQuery(credentialListQueryOptions());
  const revokeCredential = useMutation(
    revokeCredentialMutationOptions(queryClient),
  );
  /** The one asked about before it is revoked, kept while the dialog closes so its title holds. */
  const [revoking, setRevoking] = useState<CredentialStatus | null>(null);
  const [asking, setAsking] = useState(false);

  if (credentials.isPending) return null;
  if (credentials.error)
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {loadFailure(
          credentials.error,
          `Couldn't load ${noun}s. Try again in a moment.`,
        )}
      </p>
    );
  if (credentials.data.length === 0)
    return (
      <PageEmpty
        action={
          <Button
            render={(props) => <Link {...props} {...paths.newCredential()} />}
            size="sm"
            variant="outline"
          >
            <IconPlus />
            Add {noun}
          </Button>
        }
        icon={IconKey}
        title={`No ${noun}s yet`}
      >
        {personal
          ? "Keys and tokens for your models and connectors are kept here."
          : "Keys and tokens for models and connectors are kept here."}
      </PageEmpty>
    );
  return (
    <PageRows>
      {credentials.data.map((credential, index) => (
        <StaggerItem index={index} key={credential.id}>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{credential.provider}</ItemTitle>
              <ItemDescription>
                {credential.kind} · {credential.keyId} ·{" "}
                {credential.revokedAt ? "revoked" : "active"}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                disabled={
                  Boolean(credential.revokedAt) || revokeCredential.isPending
                }
                onClick={() => {
                  revokeCredential.reset();
                  setRevoking(credential);
                  setAsking(true);
                }}
                size="sm"
                variant="outline"
              >
                Revoke
              </Button>
            </ItemActions>
          </Item>
          {index !== credentials.data.length - 1 && <Separator />}
        </StaggerItem>
      ))}
      <ConfirmDialog
        action="Revoke"
        error={revokeCredential.error}
        onConfirm={() => {
          if (!revoking) return;
          revokeCredential.mutate(revoking.id, {
            onSuccess: () => setAsking(false),
          });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={revokeCredential.isPending}
        pendingAction="Revoking…"
        title={`Revoke the ${revoking?.provider ?? ""} ${noun}?`}
      >
        <p>
          Anything that uses this {noun} stops working right away. You can't
          undo this.
        </p>
      </ConfirmDialog>
    </PageRows>
  );
}
