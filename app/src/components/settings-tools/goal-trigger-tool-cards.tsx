import { formatDate } from "@openbot/shared/time-text";
import { Link } from "@tanstack/react-router";
import {
  IconBrandGithub,
  IconChevronRight,
  IconTarget,
  IconWebhook,
} from "@/components/icons";
import { KIND_ICON, KIND_LABEL } from "@/components/responsibilities/triggers";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  SettingsChangeRows,
  settingsChangeOf,
} from "./settings-change-card";
import {
  SettingsReadCard,
  SettingsRow,
  SettingsSection,
} from "./settings-read-card";

/**
 * The cards the Routines app's tools draw for what starts a person's goals: `update_trigger` (a
 * trigger under Triggers on a goal's page), `run_trigger_sample` (Run sample in a trigger's options),
 * and `list_github_event_sources` and
 * `disconnect_github_events` (Repositories on GitHub's page in Apps). Each reads as that screen, in
 * its words and with its marks (a trigger's kind, GitHub's mark), and opens it.
 *
 * Drawn from the tool's JSON as the server writes it, live and after a reload, and from the
 * arguments alone while it runs or when it was refused.
 */

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const list = (value: unknown): Record<string, unknown>[] =>
  (Array.isArray(value) ? value : [])
    .map(object)
    .filter((item): item is Record<string, unknown> => item !== null);

/* ------------------------------------------------------------------------------------------------
 * update_trigger
 * ---------------------------------------------------------------------------------------------- */

/** A trigger's kind as the goal's Triggers section names it, with its mark. */
function kindOf(kind: string | null) {
  const label = kind
    ? (KIND_LABEL as Record<string, string | undefined>)[kind]
    : undefined;
  const Icon =
    (kind
      ? (KIND_ICON as Record<string, typeof IconWebhook | undefined>)[kind]
      : undefined) ?? IconWebhook;
  return { label: `${label ?? "Event"} trigger`, Icon };
}

/**
 * Which trigger, by the row the Triggers section draws, over the before and after. The goal is the
 * approval's title already.
 */
function TriggerLead({ kind }: { kind: string }) {
  const { label, Icon } = kindOf(kind);
  return (
    <p className="flex items-center gap-2 text-sm" data-trigger-lead={kind}>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 break-words font-medium">{label}</span>
    </p>
  );
}

export function UpdateTriggerCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const trigger = object(output?.trigger);
  const goal = object(trigger?.goal);
  const goalId = text(goal?.id) ?? text(args.goalId);
  const kind = text(trigger?.kind);
  const change = settingsChangeOf(output);
  return (
    <SettingsChangeCard
      change={change}
      icon={kindOf(kind).Icon}
      state={state}
      title={kind ? kindOf(kind).label : "A goal's trigger"}
      {...(reason ? { reason } : {})}
      {...(goalId && state === "done"
        ? { link: { to: `/routines/goals/${goalId}`, label: "Open goal" } }
        : {})}
    />
  );
}

/** The ask before a trigger changes: which trigger, then what it listens for before and after. */
export const UpdateTriggerApproval: SettingsApprovalBody = ({ change }) => {
  const kind = text(object(change.before)?.kind);
  return (
    <div className="flex flex-col gap-3" data-update-trigger-approval>
      <p className="text-sm">{change.summary}</p>
      {kind ? <TriggerLead kind={kind} /> : null}
      <SettingsChangeRows change={change} state="waiting" />
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------
 * run_trigger_sample
 * ---------------------------------------------------------------------------------------------- */

/**
 * A trigger's sample, as Run sample in its options starts it: which trigger, the event it was
 * started with, and where the goal's reply appears.
 */
export function RunTriggerSampleCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const trigger = object(output?.trigger);
  const goal = object(trigger?.goal);
  const goalId = text(goal?.id) ?? text(args.goalId);
  const kind = text(trigger?.kind);
  const event = text(output?.event);
  return (
    <SettingsChangeCard
      change={
        typeof output?.summary === "string" ? { summary: output.summary } : null
      }
      icon={kindOf(kind).Icon}
      state={state}
      stateLabels={{
        running: "Starting",
        done: "Started",
        refused: "Not started",
      }}
      title={text(goal?.title) ?? (kind ? kindOf(kind).label : "A trigger")}
      {...(reason ? { reason } : {})}
      {...(goalId && state === "done"
        ? { link: { to: `/routines/goals/${goalId}`, label: "Open goal" } }
        : {})}
    >
      {kind && state === "done" ? (
        <SettingsSection title="Sample">
          <SettingsRow label="Trigger">{kindOf(kind).label}</SettingsRow>
          {event ? <SettingsRow label="Event">{event}</SettingsRow> : null}
        </SettingsSection>
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The ask before a sample runs: that it is real work, the event it starts with and what the goal
 * does. Nothing about the trigger changes, so these are what happens, not a before and after.
 */
export const RunTriggerSampleApproval: SettingsApprovalBody = ({ change }) => {
  const rows = (change.changes ?? []).filter(
    (row): row is typeof row & { after: string } => Boolean(row.after?.trim()),
  );
  return (
    <div className="flex flex-col gap-3" data-run-trigger-sample-approval>
      <p className="text-sm">{change.summary}</p>
      {rows.length > 0 ? (
        <SettingsSection title="Sample">
          {rows.map((row) => (
            <SettingsRow key={row.label} label={row.label} stacked>
              {row.after}
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------
 * GitHub repositories
 * ---------------------------------------------------------------------------------------------- */

type RepositoryShown = { id: string; repository: string; addedAt: string };

function repositoryOf(value: unknown): RepositoryShown | null {
  const source = object(value);
  const id = text(source?.id);
  const repository = text(source?.repository);
  if (!id || !repository) return null;
  return { id, repository, addedAt: text(source?.addedAt) ?? "" };
}

/** When a repository was added, as a date: "Dec 4, 2026". */
function addedOn(addedAt: string): string | null {
  return (
    formatDate(addedAt, { month: "short", day: "numeric", year: "numeric" }) ||
    null
  );
}

/** The goals a repository's events reach: those that listen for GitHub events, each opening its page. */
function GoalsHearing({
  goals,
  title,
}: {
  goals: { id: string; title: string }[];
  title: string;
}) {
  if (goals.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5" data-section={title}>
      <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
      <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
        {goals.map((goal) => (
          <li data-goal={goal.id} key={goal.id}>
            <Link
              className="flex items-center gap-3 px-3 py-2.5 text-sm transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
              params={{ goalId: goal.id }}
              to="/routines/goals/$goalId"
            >
              <IconTarget
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 break-words">{goal.title}</span>
              <IconChevronRight
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function goalsOf(value: unknown): { id: string; title: string }[] {
  return list(value).flatMap((goal) => {
    const id = text(goal.id);
    return id ? [{ id, title: text(goal.title) ?? "A goal" }] : [];
  });
}

const GITHUB_PAGE = { to: "/connections/github", label: "Open GitHub" };

export function ListGithubEventSourcesCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const repositories = list(output?.repositories)
    .map(repositoryOf)
    .filter((one): one is RepositoryShown => one !== null);
  return (
    <SettingsReadCard
      caption={
        repositories.length === 0
          ? "No repository sends events to your goals yet."
          : `${repositories.length} ${repositories.length === 1 ? "repository sends" : "repositories send"} events to your goals.`
      }
      icon={IconBrandGithub}
      link={GITHUB_PAGE}
      state={state}
      title="Your GitHub repositories"
      {...(reason ? { reason } : {})}
    >
      {repositories.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
          {repositories.map((one) => {
            const added = addedOn(one.addedAt);
            return (
              <li
                className="flex items-center gap-3 px-3 py-2.5"
                data-repository={one.repository}
                key={one.id}
              >
                <IconBrandGithub
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 break-words font-medium text-sm">
                  {one.repository}
                </span>
                {added ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    Added {added}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {state === "done" ? (
        <GoalsHearing
          goals={goalsOf(output?.goals)}
          title="Goals that hear GitHub events"
        />
      ) : null}
    </SettingsReadCard>
  );
}

/** A repository as its row under Repositories shows it. */
function RepositoryRows({ repository }: { repository: RepositoryShown }) {
  const added = addedOn(repository.addedAt);
  return (
    <SettingsSection title="Repository">
      <SettingsRow label="Name">{repository.repository}</SettingsRow>
      {added ? <SettingsRow label="Added">{added}</SettingsRow> : null}
    </SettingsSection>
  );
}

export function DisconnectGithubEventsCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const repository = repositoryOf(output?.disconnected);
  return (
    <SettingsChangeCard
      change={
        repository && typeof output?.summary === "string"
          ? { summary: output.summary }
          : null
      }
      icon={IconBrandGithub}
      link={GITHUB_PAGE}
      state={state}
      stateLabels={{
        running: "Disconnecting",
        done: "Disconnected",
        refused: "Not disconnected",
      }}
      title={repository?.repository ?? "Disconnect a repository"}
      {...(reason ? { reason } : {})}
    >
      {repository && state === "done" ? (
        <>
          <RepositoryRows repository={repository} />
          <GoalsHearing
            goals={goalsOf(output?.goals)}
            title="No longer hearing from it"
          />
        </>
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The ask before a repository is disconnected: which one, and the goals that stop hearing from it.
 * That it can't be undone is the card's caption, the reason the server gives for asking every time.
 */
export const DisconnectGithubEventsApproval: SettingsApprovalBody = ({
  change,
}) => {
  const before = object(change.before);
  const repository = repositoryOf(before?.repository);
  return (
    <div className="flex flex-col gap-3" data-disconnect-github-approval>
      <p className="text-sm">{change.summary}</p>
      {repository ? <RepositoryRows repository={repository} /> : null}
      <GoalsHearing
        goals={goalsOf(before?.goals)}
        title="Stop hearing from it"
      />
    </div>
  );
};
