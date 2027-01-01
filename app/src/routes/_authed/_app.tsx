import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ImportReminderBanner } from "@/components/imports/import-reminder";
import { ItemDialog } from "@/components/items/item-page";
import { AppFrameSkeleton } from "@/components/layout/app-frame-skeleton";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { PageArrival } from "@/components/layout/page-arrival";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { UpdateBanner } from "@/components/layout/update-banner";
import { BillingBanner } from "@/components/licence/billing-bar";
import { MovedAppsBanner } from "@/components/moves/moved-apps-notice";
import { MovedBotKeysBanner } from "@/components/moves/moved-bot-keys-notice";
import { MovedElsewhereBanner } from "@/components/moves/moved-elsewhere-banner";
import { UnlessOnboarding } from "@/components/onboarding/connected-tab";
import { FirstTaskArrival } from "@/components/onboarding/first-task-arrival";
import { LeftOrganizationBanner } from "@/components/organizations/left-organization-banner";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { inSettings } from "@/components/settings-frame/places";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { SidebarInset } from "@/components/ui/sidebar";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useFrameDesign } from "@/lib/deployment/queries";
import {
  CONVERSATIONS,
  isBotAdminPath,
  SectionProvider,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { useActiveSkin } from "@/skins/registry";

export const Route = createFileRoute("/_authed/_app")({
  /*
   * While onboarding is open the gate lets one page of the app through, the tab an app's sign-in
   * came back to, and it is drawn without the frame (`UnlessOnboarding`).
   */
  component: () => (
    <UnlessOnboarding>
      <RouteComponent />
      {/* Onboarding's first task just sent: the app fades in through its placeholder. */}
      <FirstTaskArrival />
    </UnlessOnboarding>
  ),
});

function RouteComponent() {
  const { Frame } = useActiveSkin();
  const botAdmin = useRouterState({
    select: (state) => isBotAdminPath(state.location.pathname),
  });
  const settingsPage = useRouterState({
    select: (state) => inSettings(state.location.pathname),
  });
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const answer = useFrameDesign();
  const redesign = answer === true;
  /*
   * Neither design until the server has said which (`useFrameDesign`): a page drawn in today's
   * frame and then the new one is built twice, and loses what the person typed in it. The signed-in
   * gate waits for the answer, so this holds only while another organization's is asked. A read
   * that failed, with no answer kept, is the route's error page saying OpenBot isn't answering.
   */
  if (answer === undefined) return <AppFrameSkeleton />;
  /*
   * Bot admin draws its own frame: Admin's settings frame for an organization admin, and in the new
   * design its folder tree in the second column for anyone else (bot-admin/layout.tsx).
   */
  if (botAdmin && (isOrganizationAdmin(role) || redesign)) return <Outlet />;

  /*
   * The new design, only where the server offers it; today's frame everywhere else. The connector
   * pages are Settings' Connectors section there, drawn in Settings' frame (`inSettings`).
   */
  if (redesign) return settingsPage ? <SettingsFrame /> : <RedesignFrame />;

  if (Frame) {
    return (
      <Frame>
        <PageArrival>
          <Outlet />
        </PageArrival>
      </Frame>
    );
  }

  return (
    <SectionProvider>
      <AppFrame botAdmin={botAdmin} />
    </SectionProvider>
  );
}

/**
 * The default frame: the strip and its panel beside the page. A section with no panel folds the
 * panel away; asking for it there opens Conversations, the section that has one.
 */
function AppFrame({ botAdmin }: { botAdmin: boolean }) {
  const { section, show } = useOpenSection();
  return (
    <SidebarShell
      className="app-frame h-svh overflow-hidden"
      panel={{
        available:
          sectionHasPanel(section) && (!botAdmin || section !== "bots"),
        reveal: () => show(CONVERSATIONS),
      }}
    >
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <SupportSessionBanner />
        <BillingBanner />
        <ConnectionBanner />
        <LeftOrganizationBanner />
        <PlanBanner />
        <MovedElsewhereBanner />
        <MovedAppsBanner />
        <MovedBotKeysBanner />
        <ImportReminderBanner />
        <LicenceBanner />
        <UpdateBanner />
        <SelfHostBanner />
        {/*
         * The page, and the Needs you sheet (`NeedsYouPanel`), mounted here so every page has it. It
         * floats over the page in a portal, so it takes no room here.
         */}
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PageArrival>
              <Outlet />
            </PageArrival>
          </div>
          <NeedsYouPanel />
          {/* Something a Bot found, opened from wherever it is listed (`openItemDialog`). */}
          <ItemDialog />
        </div>
      </SidebarInset>
    </SidebarShell>
  );
}
