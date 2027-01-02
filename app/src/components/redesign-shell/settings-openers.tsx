import { useQuery } from "@tanstack/react-query";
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
import { type PlanStatus, planQueryOptions } from "@/lib/plan/queries";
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

/** Billing's own page: the plan, its runs, the card and the invoices. */
const BILLING_PAGE = "/settings/billing";

const BILLING = SETTINGS_SECTIONS.find((section) => section.id === "billing");

/** Where Billing opens: Settings' Billing section, whose first page is Billing's own. */
export function useBillingAddress(): string {
  const router = useRouter();
  return (
    (BILLING && sectionAddress(BILLING, (path) => routeExists(router, path))) ??
    BILLING_PAGE
  );
}

/** How close to the limit the meter turns to the alert colour, as the design's "Trial ending". */
const RUNS_LOW = 50;

export type RunsMeter = { used: number; limit: number };

/**
 * The person's free runs, for the plan entry's ring: billing's own count and allowance (the plan
 * read, the count the server holds runs back by, the same the heads-up and the Plan row read), used
 * up included. Null where no plan is needed (self-hosted, the personal edition, OpenBot Desktop's
 * own), once the organization is on the plan, and on a server that sends no count: there the entry
 * keeps today's card.
 */
export function runsMeter(plan: PlanStatus | undefined): RunsMeter | null {
  if (
    plan?.required !== true ||
    plan.status !== "free" ||
    typeof plan.freeRunsUsed !== "number" ||
    typeof plan.freeRunsLimit !== "number" ||
    plan.freeRunsLimit < 1
  )
    return null;
  return {
    used: Math.min(plan.freeRunsUsed, plan.freeRunsLimit),
    limit: plan.freeRunsLimit,
  };
}

/** "212 / 500 runs", as the design's hover card says it. */
export function runsWords({ used, limit }: RunsMeter): string {
  return `${used} / ${limit} runs`;
}

/**
 * The ring: the share of the free runs used, drawn from the top, clockwise. In the rail it also
 * says how many are used, in its middle (prototype 16731); the count is the plan's own, so where
 * the server sends none there is no ring at all (`runsMeter`), never a made-up 0.
 */
function RunsRing({
  used,
  limit,
  count = false,
}: RunsMeter & { count?: boolean }) {
  const share = Math.min(100, (used * 100) / limit);
  return (
    <svg aria-hidden="true" className="runs-ring" viewBox="0 0 20 20">
      <circle cx="10" cy="10" r="7.6" />
      <circle
        cx="10"
        cy="10"
        pathLength="100"
        r="7.6"
        strokeDasharray={`${share} 100`}
        transform="rotate(-90 10 10)"
      />
      {count ? (
        <text textAnchor="middle" x="10" y="12.2">
          {used}
        </text>
      ) : null}
    </svg>
  );
}

/** The plan entry's meter, or null where it keeps today's card (`runsMeter`). */
export function useRunsMeter(): RunsMeter | null {
  return runsMeter(useQuery(planQueryOptions()).data);
}

/**
 * What the plan entry's hover card says: "Free runs" and how many of them are used, or "Billing"
 * where there is no meter.
 */
export function BillingHint() {
  const meter = useRunsMeter();
  if (!meter) return "Billing";
  return (
    <span className="runs-hint">
      <strong>Free runs</strong>
      <span>{runsWords(meter)}</span>
    </span>
  );
}

/**
 * The plan entry: Settings, at Billing. On the free runs it draws the design's ring, how much of
 * them is used, in the alert colour once 50 or fewer are left; anywhere else today's card. Where
 * the server sends no count, that card too: no ring and no number.
 */
export function BillingEntry({
  className,
  count = false,
  labelClassName,
}: {
  className?: string;
  /** Say the used count inside the ring, as the rail's entry does (prototype 16731). */
  count?: boolean;
  labelClassName?: string;
}) {
  const to = useBillingAddress();
  const meter = useRunsMeter();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return (
    <Link
      aria-current={pathname === to ? "page" : undefined}
      aria-description={
        meter ? `${meter.used} of ${meter.limit} free runs used` : undefined
      }
      aria-label="Billing"
      className={className}
      data-attention={
        meter && meter.limit - meter.used <= RUNS_LOW ? "" : undefined
      }
      data-settings-opener="billing"
      to={to}
    >
      {meter ? (
        <RunsRing count={count} limit={meter.limit} used={meter.used} />
      ) : (
        <IconCreditCard aria-hidden="true" />
      )}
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
      <nav aria-label="Account">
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
      </nav>
    );
  if (atHome && (shell.focusMode || shell.small))
    return (
      <nav aria-label="Account">
        <BillingEntry
          className={cn(
            buttonVariants({ size: "sm", variant: "ghost" }),
            "shell-home-billing",
          )}
        />
      </nav>
    );
  return null;
}
