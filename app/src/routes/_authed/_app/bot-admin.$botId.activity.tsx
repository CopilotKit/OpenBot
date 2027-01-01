import { createFileRoute, redirect } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminActivityTab } from "@/components/bot-admin/tabs";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { seesActivity } from "@/lib/bot-admin/access";
import { type UsageDays, usageDaysOf } from "@/lib/bot-usage/queries";
import { searchTextEntry } from "@/lib/search-text";
import { botAdminTabToBotSettings } from "./-bot-settings-address";

type ActivitySearch = { days?: UsageDays; trace?: string };

/**
 * A Bot's Activity tab in Bot Admin: how it was used (the period in `?days=`), its audit log for the
 * organization's admins, a run's trace in place (`?trace=`), then what it is doing, has lined up
 * and has finished. Only for the Bot's owner, its Bot admins and the organization's admins
 * (`seesActivity`); anybody else opens its Overview. Where the new design is offered, the Bot's
 * Activity page in Bot settings instead.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/activity")(
  {
    beforeLoad: async ({ context, params, search }) => {
      /*
       * In the new design the tab lives on the Bot's Activity page in Bot settings: its audit log is
       * Activity's Changes, and its numbers the Usage page. An address that names a run's trace (a
       * link to one run) opens that run's Agent trace; one that names a period (the
       * `get_bot_usage` card's) opens Usage; any other, Activity. That page draws only what the
       * person may see, as this tab does.
       */
      await botAdminTabToBotSettings(
        context.queryClient,
        params.botId,
        search.trace !== undefined
          ? "trace"
          : search.days === undefined
            ? "activity"
            : "usage",
        search.trace,
      );
      let agent: AgentProfile;
      try {
        agent = await context.queryClient.ensureQueryData(
          agentQueryOptions(params.botId),
        );
      } catch {
        return;
      }
      if (!seesActivity(agent))
        throw redirect({
          to: "/bot-admin/$botId",
          params: { botId: params.botId },
          replace: true,
        });
    },
    component: ActivityTab,
    validateSearch: (search: Record<string, unknown>): ActivitySearch => ({
      ...(search.days === undefined ? {} : { days: usageDaysOf(search.days) }),
      ...searchTextEntry("trace", search.trace),
    }),
  },
);

function ActivityTab() {
  const { botId } = Route.useParams();
  const { days, trace } = Route.useSearch();
  const navigate = Route.useNavigate();
  const change = (next: ActivitySearch) =>
    void navigate({
      search: (previous) => ({ ...previous, ...next }),
      replace: true,
    });
  return (
    <BotAdminBotPage botId={botId} tab="activity">
      {(agent) => (
        <BotAdminActivityTab
          agent={agent}
          days={days}
          onDaysChange={(next) => change({ days: next })}
          onTraceChange={(next) => change({ trace: next ?? undefined })}
          trace={trace ?? null}
        />
      )}
    </BotAdminBotPage>
  );
}
