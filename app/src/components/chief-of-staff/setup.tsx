import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  PageEmpty,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { IconUsersGroup } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  type CoverageChange,
  setUpChiefOfStaffMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  chiefOfStaffCoverageQueryOptions,
  type CoveredBot,
} from "@/lib/chief-of-staff/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import {
  CoverageRows,
  NEW_BOTS_JOIN,
  type Route,
  routeOf,
} from "./coverage-rows";
import { ProactivityOffNotice } from "./off-notice";

/** What a Chief of Staff is, said once on the page before there is one and on its page after. */
export const WHAT_IT_IS =
  "One Bot that hears from all your Bots and brings you what needs you, each morning.";

export const WHAT_IT_DOES =
  "Each morning it asks the Bots it covers what they found, drops what doesn't need you, and raises the rest in one place. A Bot that reaches you directly still tells you itself. It never acts for you: anything it suggests asks you first.";

/**
 * Setting up the Chief of Staff: every Bot the person uses, each switched on and reporting to it, for
 * them to change before they press Set up.
 *
 * The changes stay on the screen until Set up, which sends only what differs from the default, so a
 * Bot the person never touched is covered as every new one is. On success it opens the Chief of
 * Staff's conversation, where its first look runs live, and the person watches it work.
 *
 * While Proactivity is off (`off`), it says who turned it off and nothing can be changed.
 */
export function ChiefOfStaffSetup({ off }: { off: string | null }) {
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const setUp = useMutation(setUpChiefOfStaffMutationOptions(queryClient));
  const navigate = useNavigate();
  const [changes, setChanges] = useState<ReadonlyMap<string, CoverageChange>>(
    new Map(),
  );
  const locked = off !== null || setUp.isPending;

  const pick = (bot: CoveredBot): { enabled: boolean; route: Route } => {
    const change = changes.get(bot.botId);
    return {
      enabled: change?.enabled ?? bot.enabled,
      route: routeOf(change?.route ?? bot.route),
    };
  };

  const change = (bot: CoveredBot, next: Partial<CoverageChange>) =>
    setChanges((current) => {
      const merged = { ...current.get(bot.botId), ...next, botId: bot.botId };
      // Back to how it was offered is no change at all.
      const same =
        (merged.enabled ?? bot.enabled) === bot.enabled &&
        routeOf(merged.route ?? bot.route) === routeOf(bot.route);
      const out = new Map(current);
      if (same) out.delete(bot.botId);
      else out.set(bot.botId, merged);
      return out;
    });

  const submit = () =>
    setUp.mutate([...changes.values()], {
      onSuccess: (state) => {
        const conversation = state.chiefOfStaff?.conversationId;
        if (conversation)
          void navigate({
            to: "/channel/$channelId",
            params: { channelId: conversation },
          });
      },
    });

  const bots = coverage.data ?? [];
  const on = bots.filter((bot) => pick(bot).enabled).length;

  return (
    <PageShell
      action={
        <Button
          disabled={locked || coverage.isPending || !!coverage.error}
          onClick={submit}
          size="lg"
        >
          {setUp.isPending ? "Setting up…" : "Set up"}
        </Button>
      }
      description={WHAT_IT_IS}
      learnMore={WHAT_IT_DOES}
      title="Chief of Staff"
    >
      <ProactivityOffNotice off={off} />
      {setUp.error ? (
        <p className="mt-8 text-destructive text-sm" role="alert">
          {failureSaid(setUp.error)}
        </p>
      ) : null}
      <PageSection
        count={coverage.data ? on : undefined}
        description={NEW_BOTS_JOIN}
        title="Bots it covers"
      >
        {coverage.isPending ? null : coverage.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              coverage.error,
              "Couldn't load the Bots you use. Try again in a moment.",
            )}
          </p>
        ) : bots.length === 0 ? (
          <PageEmpty icon={IconUsersGroup} title="No Bots yet">
            Bots you start using join here, switched on.
          </PageEmpty>
        ) : (
          <CoverageRows
            bots={bots}
            disabled={() => locked}
            off={off}
            onEnabled={(bot, enabled) => change(bot, { enabled })}
            onRoute={(bot, route) => change(bot, { route })}
            pick={pick}
          />
        )}
      </PageSection>
    </PageShell>
  );
}
