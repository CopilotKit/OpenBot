import { IconHelpCircle } from "@/components/icons";
import { useQuery } from "@tanstack/react-query";
import { accountSubmenuClassName } from "@/components/organizations/organization-menu";
import {
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { OpenBotVersion } from "../layout/openbot-version";
import { DesktopAppMenuItem } from "./desktop-app-item";
import { ReportBugMenuItem } from "./report-bug-item";
import { TroubleshootingLogsMenuItem } from "./troubleshooting-logs-item";

/**
 * Help, in the account menu: what a person needs now and then, out of the menu's main list. Report a
 * bug, Get the desktop app (on OpenBot Cloud in a browser), Get troubleshooting logs, and the release
 * the server runs.
 */
export function HelpMenu({ itemClassName }: { itemClassName: string }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={itemClassName}>
        <IconHelpCircle />
        <span className="flex-1">Help</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={accountSubmenuClassName}>
        <ReportBugMenuItem className={itemClassName} />
        <DesktopAppMenuItem className={itemClassName} />
        <TroubleshootingLogsMenuItem className={itemClassName} />
        <HelpVersion />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The release the server runs, at Help's foot. Nothing where the server gives none, as in development. */
function HelpVersion() {
  const { data: user } = useQuery(currentUserQueryOptions());
  if (!user?.openbotVersion) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <div
        className="flex items-baseline gap-1 px-2 py-1.5 text-muted-foreground text-xs"
        data-slot="help-version"
      >
        OpenBot
        <OpenBotVersion />
      </div>
    </>
  );
}
