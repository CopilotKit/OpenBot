import { Outlet } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ImportReminderBanner } from "@/components/imports/import-reminder";
import { ItemDialog } from "@/components/items/item-page";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { PageArrival } from "@/components/layout/page-arrival";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { UpdateBanner } from "@/components/layout/update-banner";
import { BillingBanner } from "@/components/licence/billing-bar";
import { MovedAppsBanner } from "@/components/moves/moved-apps-notice";
import { MovedBotKeysBanner } from "@/components/moves/moved-bot-keys-notice";
import { MovedElsewhereBanner } from "@/components/moves/moved-elsewhere-banner";
import { LeftOrganizationBanner } from "@/components/organizations/left-organization-banner";
import { KeptStateProvider } from "@/lib/kept-state";
import { BotRail } from "./bot-rail/bot-rail";
import { RailsToggle, useShellHotkeys } from "./rails-toggle";
import { ShellProvider, useShell } from "./shell-state";
import { SidePanelHost, SidePanelProvider } from "./side-panel/side-panel";
import { SubthreadList } from "./subthread-list/subthread-list";

/**
 * THE NEW DESIGN'S FRAME, drawn only where the server offers the new design (`useRedesign`): the Bot
 * rail, the list of the chosen Bot's subthreads, the page, and the side panel. Everywhere else the
 * app keeps today's frame, untouched.
 */
export function RedesignFrame({
  foot,
  list,
}: {
  /** Under the page, at the foot of the screen: the phone's tab bar in Settings. */
  foot?: ReactNode;
  /** What sits beside the Bot rail in place of the subthreads: Settings' own navigation. */
  list?: ReactNode;
} = {}) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.redesign = "";
    return () => {
      delete root.dataset.redesign;
    };
  }, []);
  return (
    <KeptStateProvider>
      <ShellProvider>
        <SidePanelProvider>
          <Shell foot={foot} list={list} />
        </SidePanelProvider>
      </ShellProvider>
    </KeptStateProvider>
  );
}

function Shell({ foot, list }: { foot?: ReactNode; list?: ReactNode }) {
  const shell = useShell();
  useShellHotkeys();
  const overlay = shell.small && shell.railsOpen;
  return (
    <div
      className="redesign-shell"
      data-names-open={shell.namesOpen ? "" : undefined}
      data-rails={shell.railsOpen && !shell.focusMode ? "open" : "closed"}
      data-focus-mode={shell.focusMode ? "" : undefined}
      data-small={shell.small ? "" : undefined}
    >
      <div className="shell-rails" data-overlay={overlay ? "" : undefined}>
        <BotRail />
        {list ?? <SubthreadList />}
      </div>
      {overlay ? (
        <button
          aria-label="Close navigation"
          className="fixed inset-0 z-39 bg-black/10 supports-backdrop-filter:backdrop-blur-xs"
          onClick={() => shell.setRailsOpen(false)}
          tabIndex={-1}
          type="button"
        />
      ) : null}
      <div className="shell-main" inert={overlay}>
        <RailsToggle />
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
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PageArrival>
              <Outlet />
            </PageArrival>
          </div>
          <NeedsYouPanel />
          <ItemDialog />
        </div>
        {foot}
      </div>
      <SidePanelHost />
    </div>
  );
}
