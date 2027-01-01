import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { MOST_USED } from "./apps";

const USED: readonly string[] = MOST_USED;

/** A task the first task step suggests. */
export type FirstTask = {
  text: string;
  /** It needs a Bot computer (to browse or run something), so it is left out where there are none. */
  needsComputer?: boolean;
  /** It needs an interactive answer drawn in the conversation, so it is left out where there are none. */
  interactive?: boolean;
};

/** One task for each app a person may have connected, by the app's squashed key (`MOST_USED`). */
export const TASK_FOR_APP: Record<string, FirstTask> = {
  gmail: { text: "Triage my inbox" },
  googlecalendar: { text: "Plan my week" },
  slack: { text: "Catch me up on Slack" },
  notion: { text: "Summarize my recent Notion pages" },
  googledrive: { text: "Summarize my latest documents in Google Drive" },
  outlook: { text: "Triage my Outlook inbox" },
  microsoftteams: { text: "Catch me up on Microsoft Teams" },
  linear: { text: "Show me what's on my plate in Linear" },
  github: { text: "Review my open pull requests" },
  hubspot: { text: "Summarize my open deals in HubSpot" },
};

/** What fills the list to three, in this order. */
export const GENERAL_TASKS: readonly FirstTask[] = [
  {
    text: "Research the latest news in my industry and summarize it",
    needsComputer: true,
  },
  { text: "Help me plan a project, step by step", interactive: true },
  { text: "Write an email introducing myself to a new client" },
  { text: "Make a checklist for my week" },
];

const MOST = 3;

/** An app's key with the directory's prefix taken off and squashed, as `MOST_USED` holds it. */
function appKey(serverId: string): string {
  return serverId
    .replace(/^(?:composio|arcade)-/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Up to three tasks: one for each connected app, in the most-used order, then general tasks. A task
 * this OpenBot can't run is left out: one that needs a Bot computer where there are none, one that
 * needs an interactive answer where there is none. `app` names the app a task is for.
 */
export function firstTaskSuggestions({
  connected,
  botComputers,
  generativeUi,
}: {
  connected: readonly string[];
  botComputers: boolean;
  generativeUi: boolean;
}): { text: string; app: string | null }[] {
  const runs = (task: FirstTask) =>
    (botComputers || !task.needsComputer) &&
    (generativeUi || !task.interactive);
  const apps = [...new Set(connected.map(appKey))]
    .filter((key) => TASK_FOR_APP[key] !== undefined)
    .sort((a, b) => USED.indexOf(a) - USED.indexOf(b));
  const forApps = apps
    .map((app) => ({ task: TASK_FOR_APP[app], app }))
    .filter(({ task }) => runs(task))
    .map(({ task, app }) => ({ text: task.text, app }));
  const general = GENERAL_TASKS.filter(runs).map((task) => ({
    text: task.text,
    app: null,
  }));
  return [...forApps, ...general].slice(0, MOST);
}

/** What the first task step hands home, in router state: never in the address. */
export type FirstTaskRun = {
  runId: string;
  onboardingAttemptId?: string;
  onboardingVersion: string;
};

export type FirstTaskState = {
  firstTask?: unknown;
  firstTaskRun?: FirstTaskRun;
  /** The id of the Bot the step showed for the picked task: the one it goes to. */
  firstTaskBot?: unknown;
};

/**
 * On home: the words the first task step handed over in router state, and the Bot it showed for them,
 * sent once with `start` when `ready`, and dropped from the state first, so a reload or Back sends
 * nothing. Read only from router state: a link can carry an address but not state, so no link can
 * start a task.
 *
 * FOUND ON STAGING (first run, 31 Dec 2026): only the words were handed over, and home sent them to
 * its own default, worked out again from a list read at another moment. In the new design that was
 * the Chief of Staff, a Bot the step never showed. The Bot is handed over with the words now; home
 * sends to it while it is one of the Bots home offers.
 */
export function useFirstTaskHandOff(
  start: (text: string, run?: FirstTaskRun, botId?: string) => void,
  ready: boolean,
): void {
  const handed = useRouterState({
    select: (state) => state.location.state as FirstTaskState,
  });
  const [task] = useState(() =>
    typeof handed.firstTask === "string" && handed.firstTask.trim() !== ""
      ? {
          text: handed.firstTask,
          run: handed.firstTaskRun,
          botId:
            typeof handed.firstTaskBot === "string"
              ? handed.firstTaskBot
              : undefined,
        }
      : null,
  );
  const navigate = useNavigate();
  const sent = useRef(false);
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => {
    if (task === null || !ready || sent.current) return;
    sent.current = true;
    void navigate({ to: "/", replace: true, state: {} as never }).then(() =>
      latest.current(task.text, task.run, task.botId),
    );
  }, [task, ready, navigate]);
}
