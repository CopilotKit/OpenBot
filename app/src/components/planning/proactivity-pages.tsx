import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { AddEventScreen } from "@/components/bot-proactivity/add-event-screen";
import { AddFocusScreen } from "@/components/bot-proactivity/add-focus-screen";
import {
  type ProactivityInPanel,
  ProactivityPanelProvider,
  type ProactivitySubpage,
} from "@/components/bot-proactivity/in-panel";
import { PROACTIVITY_PAGE_WORDS } from "@/components/bot-proactivity/page-words";
import { ReportsToScreen } from "@/components/bot-proactivity/reports-to-screen";
import { ScheduleScreen } from "@/components/bot-proactivity/schedule-screen";
import { WHOLE_ROWS } from "@/components/layout/page-parts";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { CheckInPage } from "@/components/suggestions/check-in-page";
import { useProactivityOff } from "@/components/suggestions/proactive-panel";
import { LearnedNote } from "@/components/suggestions/proactivity-page";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { loadFailure } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { cn } from "@/lib/utils";
import { usePlanPanel } from "./openers";

/*
 * THE PAGES A BOT'S PROACTIVITY OPENS, in the side panel: Reports to, Schedule, Add focus, Add event,
 * What it has learned, and a focus's own page. Each is the same screen today's page draws
 * (components/bot-proactivity), as a page of the panel with its Back, the way the design drills from
 * its Proactivity into a focus (`drill('focus', …)`): its own page, never a row that leads back to the
 * panel it is in. Each has an address (`panel=proactivity&panelView=<page>`, panel-addresses.tsx), and
 * today's addresses of these pages land on it.
 */

/** The screens in the panel open their pages here, and go back with the panel's Back. */
export function useProactivityInPanelValue(
  botId: string,
  chat: string | null,
): ProactivityInPanel {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  return useMemo(
    () => ({
      open: (page, arg) => plan.openProactivityPage(botId, page, { chat }, arg),
      back: () => panel.back(),
    }),
    [plan, panel, botId, chat],
  );
}

/** One page of a Bot's Proactivity in the panel: `arg` is the focus a focus's page shows. */
export function ProactivityPageView({
  botId,
  chat,
  page,
  arg,
}: {
  botId: string;
  chat: string | null;
  page: ProactivitySubpage;
  arg?: string;
}) {
  const bot = useQuery(agentQueryOptions(botId));
  const inPanel = useProactivityInPanelValue(botId, chat);
  if (bot.error)
    return (
      <p className="plan-empty" role="alert">
        {loadFailure(
          bot.error,
          "Couldn't load this Bot. Try again in a moment.",
        )}
      </p>
    );
  if (!bot.data) return null;
  const agent = bot.data;
  return (
    <ProactivityPanelProvider value={inPanel}>
      {page === "focus" ? (
        <FocusPage agent={agent} checkInId={arg ?? ""} />
      ) : (
        <div
          className={cn("plan-page", WHOLE_ROWS)}
          data-plan-view={`proactivity-${page}`}
        >
          <p className="plan-intro">
            {PROACTIVITY_PAGE_WORDS[page].description}
          </p>
          {page === "reportsTo" ? (
            <ReportsToScreen agent={agent} />
          ) : page === "schedule" ? (
            <ScheduleScreen agent={agent} />
          ) : page === "addFocus" ? (
            <AddFocusScreen agent={agent} />
          ) : page === "addEvent" ? (
            <AddEventScreen agent={agent} />
          ) : (
            <LearnedNote agentId={agent.id} titled={false} />
          )}
        </div>
      )}
    </ProactivityPanelProvider>
  );
}

/**
 * A focus's own page: the check-in page today's `/routines/check-ins/<id>` draws (on, Run now, How
 * often, Remove), headed as the design heads it. Read from the check-ins list, as today's page is.
 */
function FocusPage({
  agent,
  checkInId,
}: {
  agent: AgentProfile;
  checkInId: string;
}) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const off = useProactivityOff();
  const naming = useListedBot();
  if (settings.error)
    return (
      <p className="plan-empty" role="alert">
        {loadFailure(
          settings.error,
          "Couldn't load this check. Try again in a moment.",
        )}
      </p>
    );
  if (!settings.data) return null;
  const setting = settings.data.find((row) => row.id === checkInId);
  // Removed, here or elsewhere: said, as the design's focus page says it.
  if (!setting)
    return <p className="plan-empty">This proactive check was removed.</p>;
  return (
    <div className={cn("contents", WHOLE_ROWS)}>
      <CheckInPage
        back={{
          to: "/bots/$agentId/proactivity",
          params: { agentId: agent.id },
        }}
        botName={naming.from(agent.id, agent.name)}
        key={setting.id}
        off={off}
        ownAgent={Boolean(agent.endpoint)}
        setting={setting}
      />
    </div>
  );
}
