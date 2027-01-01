import { useQuery } from "@tanstack/react-query";
import {
  PageAddButton,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { CredentialsList } from "@/components/manage/credentials-page";
import { useManagePaths } from "@/lib/manage-paths";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { SavedLogins } from "./saved-logins";

/**
 * The Vault: one place for the person's saved logins and keys. It sits beside the eight things a
 * Bot has, because no Bot sees what is in it (see `docs/how-openbot-works.md`).
 *
 * Two stores behind one page. Logins are the private sign-in form's, in both editions. Keys are
 * the personal edition's own: the team edition keeps an admin's keys under Admin, and a member
 * stores none.
 */
export function VaultPage() {
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  const drawn = useRedesignDrawn();
  // The same read the list makes, so the heading counts what the rows show.
  const count = useQuery(savedLoginsQueryOptions()).data?.logins.length ?? 0;
  const loginsTitle = count > 0 ? `Saved logins (${count})` : "Saved logins";
  return (
    <PageShell
      // Keys only: a login is saved while signing a Bot in. Its own screen, `vault_.new.tsx`.
      action={
        personal ? (
          <PageAddButton link={paths.newCredential()}>Add key</PageAddButton>
        ) : undefined
      }
      description={
        personal
          ? "Bots never see your saved logins and keys."
          : "Bots never see your saved website logins, and you approve each use."
      }
      title="Vault"
    >
      {/*
       * The team edition's Vault is its logins alone, one section, so it carries no heading: the
       * page title already names it. The personal edition's has keys too, so each part is named.
       */}
      {personal ? (
        <PageSection
          description="You approve each use of a login you saved while signing a Bot in."
          title={loginsTitle}
        >
          <SavedLogins />
        </PageSection>
      ) : (
        <PageSection>
          <SavedLogins />
        </PageSection>
      )}
      {personal ? (
        <PageSection
          description="Your connectors and models use these keys, and a saved key can't be viewed again."
          title="Keys"
        >
          <CredentialsList />
        </PageSection>
      ) : null}
      {/* The design says under the list how a saved login is used. */}
      {drawn ? (
        <p className="text-13 text-muted-foreground" data-page-note="">
          OpenBot fills the sign-in page. Your Bot never sees the login.
        </p>
      ) : null}
    </PageShell>
  );
}
