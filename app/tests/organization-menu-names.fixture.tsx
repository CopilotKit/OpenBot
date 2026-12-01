import { IconLogout, IconSettings } from "@/components/icons";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import {
  AccountMenu,
  AccountRow,
  accountMenuClassName,
  accountMenuItemClassName,
} from "@/components/app-sidebar/account-label";
import { HelpMenu } from "@/components/app-sidebar/help-menu";
import { Strip } from "@/components/layout/strip";
import { OrganizationMenuItems } from "@/components/organizations/organization-menu";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import {
  type DeploymentCapabilities,
  deploymentCapabilitiesQueryOptions,
} from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  type OwnOrganizations,
  ownOrganizationsQueryOptions,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * The account menu as the sidebar's strip opens it, as a page of its own for
 * organization-menu-names.test.tsx to bundle and load in a browser: the strip at the window's left
 * edge with the account's avatar at its foot, and the menu it opens to its right, with the real
 * account row, the real organization row and its switcher, Help, and the menu's own spacing
 * (`StripAccount` in components/app-sidebar/section-strip.tsx). The person works in "Acme"; right
 * under it in the switcher is `?organization=<name>`, which they share, then their own
 * organization, then each `?also=<name>`, one more they share.
 *
 * What a choice in the switcher does is kept on the window, for the test to read:
 * `__switchedTo` (an organization's id) and `__newOrganization`.
 */
const params = new URLSearchParams(location.search);
const tested = params.get("organization") ?? "Northwind";
const shared = params.getAll("also");
const chosen = window as unknown as {
  __switchedTo?: string;
  __newOrganization?: boolean;
};

setCurrentOrganization("org_acme");
queryClient.setQueryData(deploymentCapabilitiesQueryOptions().queryKey, {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
} satisfies DeploymentCapabilities);
queryClient.setQueryData(ownOrganizationsQueryOptions().queryKey, {
  organizations: [
    { id: "org_acme", slug: "acme", name: "Acme", personal: false },
    { id: "org_tested", slug: "tested", name: tested, personal: false },
    {
      id: "org_own",
      slug: "own",
      name: "Sam Rivera's organization",
      personal: true,
    },
    ...shared.map((name, index) => ({
      id: `org_${index}`,
      slug: `shared-${index}`,
      name,
      personal: false,
    })),
  ].map((organization) => ({ ...organization, role: "owner", active: true })),
  canCreate: true,
  currentId: "org_acme",
} as OwnOrganizations);
queryClient.setQueryData(currentUserQueryOptions().queryKey, {
  id: "person",
  email: "sam@example.com",
  name: "Sam Rivera",
  role: "admin",
  onboarding: null,
  openbotVersion: "v1.0.2",
} as AuthenticatedUser);

function StripWithAccount() {
  return (
    <TooltipProvider>
      <SidebarProvider className="min-h-svh bg-sidebar">
        <Strip
          // The window's height, so the account sits at its foot as it does in the app.
          className="h-svh"
          footer={
            <AccountMenu>
              <DropdownMenuContent
                align="end"
                className={accountMenuClassName}
                side="right"
                sideOffset={8}
              >
                <AccountRow />
                <DropdownMenuSeparator />
                <OrganizationMenuItems
                  choices={
                    queryClient.getQueryData(
                      ownOrganizationsQueryOptions().queryKey,
                    ) as OwnOrganizations
                  }
                  invitationsWaiting={0}
                  itemClassName={accountMenuItemClassName}
                  onNew={() => {
                    chosen.__newOrganization = true;
                  }}
                  switching={{
                    pending: false,
                    run: (organizationId) => {
                      chosen.__switchedTo = organizationId;
                    },
                  }}
                />
                <DropdownMenuItem className={accountMenuItemClassName}>
                  <IconSettings />
                  Settings
                </DropdownMenuItem>
                <HelpMenu itemClassName={accountMenuItemClassName} />
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className={accountMenuItemClassName}
                  variant="destructive"
                >
                  <IconLogout />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </AccountMenu>
          }
        >
          {null}
        </Strip>
      </SidebarProvider>
    </TooltipProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: StripWithAccount }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
