import { useQuery } from "@tanstack/react-query";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { identityProviderWords } from "@/lib/identity-providers/words";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { ControlsSection } from "./controls-section";

/**
 * What the directory deactivating somebody does. Where people may create organizations
 * (`canCreate`, the server's verdict), it ends their membership of this organization alone; where
 * OpenBot keeps one, it ends their access to OpenBot.
 */
function deprovisioning(severalOrganizations: boolean): string {
  return severalOrganizations
    ? "Deprovisioning removes the person from this organization, disconnects the accounts they connected here and stops their computers. They keep any other organization they're in."
    : "Deprovisioning ends sessions, blocks the address, disconnects their connected accounts and stops their computers.";
}

/**
 * Admin, Identity providers: whether SSO is the only way in, and directory provisioning. `organizationOnly` outside
 * `default`, where requiring SSO is this organization's rule about its members.
 */
export function SignInSection({
  organizationOnly = false,
}: {
  organizationOnly?: boolean;
}) {
  const severalOrganizations = useOrganizationChoices()?.canCreate === true;
  // A hosted OpenBot: no social sign-in, and nothing here is set in an environment its admin holds.
  const hosted =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.hostedSignIn === true;
  const words = identityProviderWords(organizationOnly, hosted);
  return (
    <ControlsSection description={words.signInDescription} title="Sign-in">
      {({ data, setSetting, savingSetting, pressed }) => (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Require SSO</ItemTitle>
              {/* What is in force, as the server last said: never claimed before it is so. */}
              <ItemDescription>
                {data.settings.ssoRequired ? words.ssoOn : words.ssoOff}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* The pressed value at once, dimmed until the server has changed it. */}
              <Switch
                aria-label="Require SSO"
                checked={pressed("ssoRequired") ?? data.settings.ssoRequired}
                disabled={savingSetting("ssoRequired")}
                onCheckedChange={(checked) =>
                  setSetting("ssoRequired", checked)
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemContent>
              <ItemTitle>SCIM provisioning</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {data.scim.configured
                  ? `Directory base URL ${data.scim.baseUrl ?? "(set BETTER_AUTH_URL)"} with the SCIM_BEARER_TOKEN bearer token. ${deprovisioning(severalOrganizations)}`
                  : words.scimOff}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <span className="text-muted-foreground text-sm">
                {data.scim.configured ? "On" : "Off"}
              </span>
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
