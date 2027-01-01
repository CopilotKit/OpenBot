import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { IconCreditCard, IconSettings } from "@/components/icons";
import { routeExists } from "@/components/layout/redesign-page";
import {
  SETTINGS_SECTIONS,
  sectionAddress,
} from "@/components/settings-frame/places";
import { buttonVariants } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useShell } from "./shell-state";

/**
 * THE WAYS INTO SETTINGS from outside it, as the design draws them: the gear opens Settings at
 * General, and the plan entry opens it at Billing (prototype `data-do="settings"` and
 * `data-do="billing"`, both `account.open(...)`). The rail carries both at its foot; when the rail
 * is hidden (focus mode on a desktop, and Home on a phone), the page's head carries them instead,
 * so Settings is never out of reach. Each is a link, so Back from Settings returns to the page it
 * was opened from (the history trail in `redesign-page`).
 */

/** Today's page for the plan and its invoices, until Billing has a page of its own. */
const PLAN_PAGE = "/settings/organization";

const BILLING = SETTINGS_SECTIONS.find((section) => section.id === "billing");

/** Where Billing opens: its own page where this app has one, else the page the plan is on today. */
export function useBillingAddress(): string {
  const router = useRouter();
  return (
    (BILLING &&
      sectionAddress(BILLING, (path) => routeExists(router, path))) ??
    PLAN_PAGE
  );
}

/** The plan entry: Settings, at Billing. */
export function BillingEntry({
  className,
  labelClassName,
}: {
  className?: string;
  labelClassName?: string;
}) {
  const to = useBillingAddress();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return (
    <Link
      aria-current={pathname === to ? "page" : undefined}
      aria-label="Billing"
      className={className}
      data-settings-opener="billing"
      to={to}
    >
      <IconCreditCard aria-hidden="true" />
      <span className={labelClassName}>Billing</span>
    </Link>
  );
}

/**
 * The head's openers while the rail is hidden: the gear beside the rails toggle in focus mode, away
 * from Home (prototype #collapsedGear); the plan entry at Home in focus mode and on a phone
 * (prototype #homeUsage).
 */
export function HiddenRailOpeners() {
  const shell = useShell();
  const atHome = useRouterState({
    select: (state) => state.location.pathname === "/",
  });
  if (shell.focusMode && !atHome)
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              aria-keyshortcuts="Meta+, Control+,"
              aria-label="Global settings"
              className={cn(
                buttonVariants({ size: "icon", variant: "ghost" }),
                "shell-collapsed-gear",
              )}
              data-settings-opener="settings"
              to="/settings"
            >
              <IconSettings aria-hidden="true" />
            </Link>
          }
        />
        <TooltipContent side="bottom">Global settings</TooltipContent>
      </Tooltip>
    );
  if (atHome && (shell.focusMode || shell.small))
    return (
      <BillingEntry
        className={cn(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "shell-home-billing",
        )}
      />
    );
  return null;
}
