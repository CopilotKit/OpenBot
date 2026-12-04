import { IconHelpCircle } from "@/components/icons";
import { accountSubmenuClassName } from "@/components/organizations/organization-menu";
import {
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { OpenBotVersion, useShownVersion } from "../layout/openbot-version";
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

/**
 * The version this window shows, at Help's foot, named for what it is: the release the server runs
 * in a browser, and OpenBot Desktop's own inside the app (`useShownVersion`). Nothing where there is
 * none, as in development.
 */
function HelpVersion() {
  const { version, name } = useShownVersion();
  if (!version) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <div
        className="flex items-baseline gap-1 px-2 py-1.5 text-muted-foreground text-xs"
        data-slot="help-version"
      >
        {name}
        <OpenBotVersion />
      </div>
    </>
  );
}
