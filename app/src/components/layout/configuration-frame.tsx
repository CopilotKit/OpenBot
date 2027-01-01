import type { ReactNode } from "react";
import { SidebarInset } from "@/components/ui/sidebar";
import { ConnectionBanner } from "./connection-banner";
import { PlanBanner } from "./plan-banner";
import { SidebarShell } from "./sidebar-shell";
import { SupportSessionBanner } from "./support-session-banner";
import { BillingBanner } from "@/components/licence/billing-bar";

export function ConfigurationFrame({
  sidebar,
  children,
}: {
  sidebar: ReactNode;
  children: ReactNode;
}) {
  return (
    <SidebarShell besideStrip className="app-frame h-svh overflow-hidden">
      {sidebar}
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <SupportSessionBanner />
        <BillingBanner />
        <ConnectionBanner />
        <PlanBanner />
        {children}
      </SidebarInset>
    </SidebarShell>
  );
}
