import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import {
  IconDeviceDesktop,
  IconShieldKey,
  IconSquareLock,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  counted,
  SettingsLinkRow,
} from "@/components/settings/settings-link-row";
import { Separator } from "@/components/ui/separator";
import { apiKeyListQueryOptions } from "@/lib/api-keys/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignRefused,
} from "@/lib/deployment/queries";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { SESSIONS_PATH } from "@/lib/sessions/paths";
import { sessionListQueryOptions } from "@/lib/sessions/queries";

export const Route = createFileRoute("/_authed/settings/account-access")({
  component: AccountAccessPage,
});

/**
 * ACCOUNT ACCESS, in the new design: what can get into the person's account and sign in for them,
 * each a row with how many it holds: the Vault's saved logins, where they are signed in, and their
 * API keys. Only the new design has this page; today's Settings lists the three in its sidebar.
 */
function AccountAccessPage() {
  const drawn = useRedesignDrawn();
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  // The personal edition signs nobody in, so it has no sessions to list.
  const signsIn = edition === "team";
  const logins = useQuery({ ...savedLoginsQueryOptions(), enabled: drawn }).data
    ?.logins;
  const sessions = useQuery({
    ...sessionListQueryOptions(),
    enabled: drawn && signsIn,
  }).data;
  const keys = useQuery({ ...apiKeyListQueryOptions(), enabled: drawn }).data;
  const notOffered = useRedesignRefused();

  // Opened afresh, the page waits for the frame to draw rather than leaving (useRedesignRefused).
  if (notOffered) return <Navigate replace to="/settings" />;
  if (!drawn) return null;

  return (
    <PageShell phoneTitle="Account access" title="Account access">
      <PageSection>
        <PageRows>
          <SettingsLinkRow
            icon={IconSquareLock}
            link={{ to: "/settings/vault" }}
            title="Vault"
            value={logins ? counted(logins.length, "login") : undefined}
          />
          {signsIn ? (
            <>
              <Separator />
              <SettingsLinkRow
                icon={IconDeviceDesktop}
                link={{ to: SESSIONS_PATH }}
                title="Sessions"
                value={
                  sessions?.state === "ready"
                    ? sessions.sessions.length
                    : undefined
                }
              />
            </>
          ) : null}
          <Separator />
          <SettingsLinkRow
            icon={IconShieldKey}
            link={{ to: "/settings/api-keys" }}
            title="API keys"
            value={keys?.state === "ready" ? keys.apiKeys.length : undefined}
          />
        </PageRows>
      </PageSection>
    </PageShell>
  );
}
