import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ImportReminderBanner } from "@/components/imports/import-reminder";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { NativeShellFrame } from "@/components/layout/native-shell-frame";
import { PageArrival } from "@/components/layout/page-arrival";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { INSET_BESIDE_PANEL } from "@/components/layout/section-panel";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { UpdateBanner } from "@/components/layout/update-banner";
import { MovedAppsBanner } from "@/components/moves/moved-apps-notice";
import { MovedBotKeysBanner } from "@/components/moves/moved-bot-keys-notice";
import { MovedElsewhereBanner } from "@/components/moves/moved-elsewhere-banner";
import { UnlessOnboarding } from "@/components/onboarding/connected-tab";
import { FirstTaskArrival } from "@/components/onboarding/first-task-arrival";
import { LeftOrganizationBanner } from "@/components/organizations/left-organization-banner";
import { SidebarInset } from "@/components/ui/sidebar";
import {
  CONVERSATIONS,
  SectionProvider,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { nativeShell } from "@/lib/native-shell/shell";
import { cn } from "@/lib/utils";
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

  /*
   * Inside the phone app's native shell, which draws the navigation itself: the page alone. Before
   * the skin's frame, since the shell is this device's, the skin the account's.
   */
  if (nativeShell()) {
    return (
      <NativeShellFrame>
        <PageArrival>
          <Outlet />
        </PageArrival>
      </NativeShellFrame>
    );
  }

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
      <AppFrame />
    </SectionProvider>
  );
}

/**
 * The default frame: the strip and its panel beside the page. A section with no panel folds the
 * panel away; asking for it there opens Conversations, the section that has one.
 */
function AppFrame() {
  const { section, show } = useOpenSection();
  return (
    /*
     * The content sits in a panel inset from the window, on the sidebar's tint, so the sidebar and
     * the window's edge read as one frame and the page as the thing inside it. Before, the sidebar,
     * the page and the cards on it were three near-identical whites told apart only by hairlines.
     *
     * One viewport, never scrolls: panes scroll inside the panel, which is also what keeps its
     * rounded corners on screen. A growable shell lets the transcript's scroller size against the
     * page, grow it, and grow again. Admin and settings use the same panel.
     */
    <SidebarShell
      className="h-svh overflow-hidden"
      panel={{
        available: sectionHasPanel(section),
        reveal: () => show(CONVERSATIONS),
      }}
    >
      <AppSidebar />
      <SidebarInset
        className={cn("min-h-0 overflow-hidden", INSET_BESIDE_PANEL)}
      >
        <SupportSessionBanner />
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
        </div>
      </SidebarInset>
    </SidebarShell>
  );
}
