import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { IconExternalLink, IconHelpCircle, IconPlus } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useNamedBot } from "@/lib/chief-of-staff/coordinator";
import { failureSaid } from "@/lib/load-failure";
import { botTaskGroups } from "@/lib/planning/bot-tasks";
import { PLAN_TABS, type PlanTab, usePlanTab } from "@/lib/planning/plan-tab";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import type { PlanBot } from "./openers";
import { NewRoutineDialog } from "./routine-dialogs";
import { RowWords } from "./rows";
import { useGiveTask } from "./use-give-task";

/*
 * THE PLAN PANEL'S HEAD BUTTONS, beside Close: About (what the tab is for, with an example and the
 * passage in OpenBot's docs) on every tab, and Give a task on Tasks. They go in the side panel's
 * own head through its `actions` slot; the panel draws them, so they size and colour as its Close.
 */

/** The passage in OpenBot's docs that says how a Bot's tasks, routines and goals work. */
export const PLAN_DOCS =
  "https://github.com/CopilotKit/OpenBot/blob/main/docs/using-openbot.md#a-bots-tasks-routines-and-goals";

/** What each tab is for, and an example of what to write, by Bot. */
function aboutTab(
  tab: PlanTab,
  name: string,
): { says: string; example: string } {
  switch (tab) {
    case "tasks":
      return {
        says: `Give ${name} a job to follow it here. Open its conversation for the details, or answer a question right here.`,
        example: "Compare the last two campaigns and draft a follow-up.",
      };
    case "routines":
      return {
        says: "A routine repeats a job on a schedule. Each run has a record you can open to see what happened.",
        example:
          "Every Monday at 9 AM, check signups and flag a drop of more than 10%.",
      };
    case "goals":
      return {
        says: `A goal tracks an outcome over time. Choose what counts as success and when ${name} should check progress.`,
        example: "Reach 5,000 monthly signups. Check the total every Friday.",
      };
  }
}

/** One icon button in the panel's head, named for what it does, with its name as its tooltip. */
function HeadButton({
  label,
  onClick,
  icon,
}: {
  label: string;
  onClick: () => void;
  icon: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            onClick={onClick}
            size="icon"
            variant="ghost"
          >
            {icon}
          </Button>
        }
      />
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The head's buttons for a Bot's plan: About the tab that is open, and Give a task on Tasks while
 * the list has something in it (an empty list offers it as its own row, `GiveTaskRow`), as the
 * design does.
 */
export function PlanHeadActions({ bot: given }: { bot: PlanBot }) {
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const bot = useNamedBot(given);
  const { tab } = usePlanTab(bot.id);
  const giveTask = useGiveTask(bot.id);
  const list = useQuery(tasksListQueryOptions());
  const groups = botTaskGroups(list.data?.entries ?? [], bot.id);
  const holds =
    groups.review.length + groups.progress.length + groups.done.length > 0;
  const [about, setAbout] = useState(false);
  const [giving, setGiving] = useState(false);
  const [making, setMaking] = useState(false);
  const label = PLAN_TABS.find((one) => one.tab === tab)?.label ?? "";
  return (
    <span className="plan-head-actions">
      <HeadButton
        icon={<IconHelpCircle aria-hidden />}
        label={`About ${label.toLowerCase()}`}
        onClick={() => setAbout(true)}
      />
      {tab === "tasks" && holds ? (
        <HeadButton
          icon={<IconPlus aria-hidden />}
          label={`Give a task to ${bot.name}`}
          onClick={() => setGiving(true)}
        />
      ) : null}
      <AboutDialog
        bot={bot}
        onGive={() => {
          setAbout(false);
          setGiving(true);
        }}
        onNew={() => {
          setAbout(false);
          setMaking(true);
        }}
        onOpenChange={setAbout}
        open={about}
        tab={tab}
      />
      <GiveTaskDialog
        bot={bot}
        giveTask={giveTask}
        onOpenChange={setGiving}
        open={giving}
      />
      <NewRoutineDialog
        bot={bot}
        goal={tab === "goals"}
        onOpenChange={setMaking}
        open={making}
      />
    </span>
  );
}

/** Give a task as a row of an empty Tasks list, above Inbox, as the design draws it. */
export function GiveTaskRow({ bot }: { bot: PlanBot }) {
  const giveTask = useGiveTask(bot.id);
  const [giving, setGiving] = useState(false);
  return (
    <>
      <button
        className="plan-row"
        id={`${bot.id}-give-task`}
        onClick={() => setGiving(true)}
        type="button"
      >
        <IconPlus aria-hidden className="plan-row-icon" />
        <RowWords title="Give a task" />
      </button>
      <GiveTaskDialog
        bot={bot}
        giveTask={giveTask}
        onOpenChange={setGiving}
        open={giving}
      />
    </>
  );
}

/** About a tab: what it is for, an example, the way to start one, and the passage in the docs. */
export function AboutDialog({
  bot,
  tab,
  open,
  onOpenChange,
  onGive,
  onNew,
}: {
  bot: PlanBot;
  tab: PlanTab;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Give a task, from About tasks. */
  onGive: () => void;
  /** New routine or Set a goal, from About routines or goals. */
  onNew: () => void;
}) {
  const label = PLAN_TABS.find((one) => one.tab === tab)?.label ?? "";
  const { says, example } = aboutTab(tab, bot.name);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="plan-about">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{says}</DialogDescription>
        </DialogHeader>
        <blockquote>{example}</blockquote>
        <DialogFooter>
          <a
            className="plan-about-docs"
            href={PLAN_DOCS}
            rel="noreferrer"
            target="_blank"
          >
            How tasks, routines and goals work
            <IconExternalLink aria-hidden />
          </a>
          {tab === "tasks" ? (
            <Button className="plan-add" onClick={onGive} variant="ghost">
              <IconPlus aria-hidden />
              Give a task
            </Button>
          ) : (
            <Button className="plan-add" onClick={onNew} variant="ghost">
              <IconPlus aria-hidden />
              {tab === "goals" ? "Set a goal" : "New routine"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Give a task: what to ask the Bot, and Start task, which sends it to the Bot as the person's own
 * message, as the design's form does. A send that fails keeps the words here with why.
 */
export function GiveTaskDialog({
  bot,
  open,
  onOpenChange,
  giveTask,
}: {
  bot: PlanBot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  giveTask: (words: string) => Promise<void>;
}) {
  const fieldId = useId();
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<Error | null>(null);
  const ready = words.trim().length > 0 && !sending;
  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSending(true);
    setFailed(null);
    try {
      await giveTask(words.trim());
      setWords("");
      onOpenChange(false);
    } catch (error) {
      setFailed(
        error instanceof Error
          ? error
          : new Error("Couldn't give this task. Try again."),
      );
    } finally {
      setSending(false);
    }
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="plan-give">
        <form onSubmit={start}>
          <DialogHeader>
            <DialogTitle>Give a task</DialogTitle>
          </DialogHeader>
          <label className="plan-give-label" htmlFor={fieldId}>
            Ask {bot.name}
          </label>
          <textarea
            className="plan-give-field"
            id={fieldId}
            onChange={(event) => setWords(event.target.value)}
            rows={4}
            value={words}
          />
          {failed ? (
            <p className="plan-reason" role="alert">
              {failureSaid(failed)}
            </p>
          ) : null}
          <DialogFooter>
            <Button disabled={!ready} type="submit">
              {sending ? "Starting…" : "Start task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
