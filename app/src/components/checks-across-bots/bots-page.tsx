import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  routeOf,
  useBotFinishes,
  useBotSeeds,
} from "@/components/chief-of-staff/coverage-rows";
import { IconInbox } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  type CoverageChange,
  updateChiefOfStaffCoverageMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  type CoveredBot,
  chiefOfStaffCoverageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { useCoordinator } from "./coordinator";
import { BACK_TO_CHECKS, Hint } from "./parts";

const COVERAGE_UNREAD =
  "Couldn't load the Bots you use. Try again in a moment.";

/**
 * What a Bot's row says under its name, from the value its switch shows: left out; paused (after 14
 * days unanswered); its own checks off; reaching the person directly; or on this schedule, or its own
 * while the checks across Bots don't run.
 */
export function inclusionLine(
  bot: Pick<CoveredBot, "proactive" | "paused">,
  included: boolean,
  route: "reports" | "direct",
  running: boolean,
): string {
  if (!included) return "Excluded";
  if (bot.paused) return "Bot paused";
  if (!bot.proactive) return "Own checks off";
  if (route === "direct") return "Reaches you directly";
  return running ? "Uses this schedule" : "Using its own schedule";
}

/**
 * BOTS TO INCLUDE, opened from Checks across Bots → Bots: every Bot the person uses, with a switch for
 * whether its updates are part of these checks, saved as it changes. Turning one off leaves its own
 * proactive checks in place. Its name opens its own Proactivity tab, where Reports to is chosen.
 *
 * The list makes nothing on the server, so it is read whether or not checks are set up.
 */
export function BotsToIncludePage() {
  const { coordinator, off } = useCoordinator();
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const update = useMutation(
    updateChiefOfStaffCoverageMutationOptions(queryClient),
  );
  const seeds = useBotSeeds();
  const finishes = useBotFinishes();
  const pending: CoverageChange | undefined = update.isPending
    ? update.variables
    : undefined;
  const running = coordinator !== null && !coordinator.paused && off === null;
  const bots = coverage.data ?? [];
  return (
    <PageShell
      backButton={BACK_TO_CHECKS}
      className={WHOLE_ROWS}
      description="Include a Bot’s updates in these checks. Turning this off leaves its own proactive checks in place."
      title="Bots to include"
    >
      <PageSection>
        {coverage.isPending ? (
          <NotReadYet
            loading="Loading the Bots you use"
            read={coverage}
            rows={3}
            said={COVERAGE_UNREAD}
          />
        ) : coverage.error ? (
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(coverage.error, COVERAGE_UNREAD)}
          </p>
        ) : bots.length === 0 ? (
          <PageEmpty icon={IconInbox} title="No Bots yet">
            Bots you start using join here, switched on.
          </PageEmpty>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const change = pending?.botId === bot.botId ? pending : undefined;
              const included = change?.enabled ?? bot.enabled;
              const route = routeOf(change?.route ?? bot.route);
              return (
                <Fragment key={bot.botId}>
                  {index > 0 ? <Separator /> : null}
                  <Item
                    data-bot-id={bot.botId}
                    data-included={included}
                    data-row="coverage-row"
                    size="sm"
                  >
                    <Link
                      aria-label={`${bot.name} proactivity`}
                      className="flex min-w-42 flex-1 items-center gap-3 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      params={{ agentId: bot.botId }}
                      to="/bots/$agentId/proactivity"
                    >
                      <ItemMedia>
                        <AbstractAvatar
                          finish={finishes?.get(bot.botId)}
                          name={bot.name}
                          seed={seeds?.get(bot.botId) || bot.botId}
                          size={24}
                        />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>
                          <span className="truncate">{bot.name}</span>
                        </ItemTitle>
                        <ItemDescription>
                          {inclusionLine(bot, included, route, running)}
                        </ItemDescription>
                      </ItemContent>
                    </Link>
                    <ItemActions>
                      <Switch
                        aria-label={`Include ${bot.name}`}
                        checked={included}
                        data-proactivity-setting="chief-of-staff-coverage"
                        disabled={off === "admin" || update.isPending}
                        onCheckedChange={(next) =>
                          update.mutate({ botId: bot.botId, enabled: next })
                        }
                      />
                    </ItemActions>
                  </Item>
                </Fragment>
              );
            })}
          </PageRows>
        )}
        {update.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(update.error)}
          </p>
        ) : null}
      </PageSection>
      <Hint>Choose where each Bot reports in its Proactivity settings.</Hint>
    </PageShell>
  );
}
