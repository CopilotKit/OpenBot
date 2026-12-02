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
import { cn } from "@/lib/utils";
import { OpenBotVersion } from "../layout/openbot-version";
import { DesktopAppMenuItem } from "./desktop-app-item";
import { TroubleshootingLogsMenuItem } from "./troubleshooting-logs-item";

/**
 * Help, in the account menu: what a person needs now and then, out of the menu's main list. Get the
 * desktop app (on OpenBot Cloud in a browser), Get troubleshooting logs, and the release the server
 * runs, so a bug report can say which one it was.
 */
export function HelpMenu({ itemClassName }: { itemClassName: string }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={itemClassName}>
        <IconHelpCircle />
        <span className="flex-1">Help</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className={cn(
          accountSubmenuClassName,
          /*
           * Both rows above the version can be absent: in the phone app on an OpenBot a company runs
           * itself there is no desktop app to get and no download to take. The version's divider
           * then has nothing to divide, so it is not drawn when it comes first.
           */
          "[&>[data-slot=dropdown-menu-separator]:first-child]:hidden",
        )}
      >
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
