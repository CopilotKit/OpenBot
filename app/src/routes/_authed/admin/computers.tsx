import { createFileRoute } from "@tanstack/react-router";
import {
  InactiveComputersSection,
  LeftBehindWindowsVmsSection,
  NetworkSection,
  WindowsAllowlistSection,
  WindowsComputersSection,
} from "@/components/admin/controls/computer-sections";
import { ComputersPage } from "@/components/manage/computers-page";
import { useNoBotComputers } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/admin/computers")({
  component: AdminComputersPage,
});

/**
 * The computers, then when idle ones stop, where they may connect, the programs Bots may use on
 * Windows computers, the Windows computers themselves, and the VMs OpenBot couldn't delete. Those
 * last three are each drawn only in the team edition, each by its own gate: see each section.
 *
 * An OpenBot with no computers for Bots has none to stop, so the idle computers' controls are not
 * drawn there. Where a Bot's computer may connect is still an admin's to decide ahead of having one.
 */
function AdminComputersPage() {
  const noComputers = useNoBotComputers();
  return (
    <ComputersPage>
      {noComputers ? null : <InactiveComputersSection />}
      <NetworkSection />
      <WindowsAllowlistSection />
      <WindowsComputersSection />
      <LeftBehindWindowsVmsSection />
    </ComputersPage>
  );
}
