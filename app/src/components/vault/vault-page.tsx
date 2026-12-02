import { IconPlus } from "@/components/icons";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { CredentialsList } from "@/components/manage/credentials-page";
import { Button } from "@/components/ui/button";
import { useManagePaths } from "@/lib/manage-paths";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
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
  // The same read the list makes, so the heading counts what the rows show.
  const count = useQuery(savedLoginsQueryOptions()).data?.logins.length ?? 0;
  const loginsTitle = count > 0 ? `Saved logins (${count})` : "Saved logins";
  return (
    <PageShell
      description={
        personal
          ? "Your saved logins and keys are kept here. Bots never see them."
          : "Your saved website logins are kept here. Bots never see them, and you approve each use."
      }
      title="Vault"
    >
      {/*
       * A heading with a count over the rows. The team edition's Vault is its logins alone, so
       * there the heading shows only over rows: an empty state says what it needs on its own.
       */}
      {personal ? (
        <PageSection
          description="Website logins you saved when signing a Bot in. You approve each use."
          title={loginsTitle}
        >
          <SavedLogins />
        </PageSection>
      ) : (
        <PageSection {...(count > 0 ? { title: loginsTitle } : {})}>
          <SavedLogins />
        </PageSection>
      )}
      {personal ? (
        <PageSection
          action={
            // Its own screen, `vault_.new.tsx`, which says why the form is not on this page.
            <Button
              render={(props) => <Link {...props} {...paths.newCredential()} />}
              size="sm"
              variant="ghost"
            >
              <IconPlus />
              Add key
            </Button>
          }
          description="API keys and tokens your apps and models use. A saved key can't be viewed again."
          title="Keys"
        >
          <CredentialsList />
        </PageSection>
      ) : null}
    </PageShell>
  );
}
