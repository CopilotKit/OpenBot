import type {
  LearningAutoAssignState,
  LearningTarget,
} from "@openbot/shared/learning";
import { formatDateTime } from "@openbot/shared/time-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  PeopleProposalsSection,
  SharingRequestsSection,
  WhoApprovesSection,
} from "@/components/admin/controls/people-learning";
import { SkillSharingSection } from "@/components/admin/controls/skill-sharing-section";
import { TeamPage, YourOwnLearning } from "@/components/edition/for-a-team";
import {
  IconChevronRight,
  IconHistory,
  IconSparkles,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { WorkButton } from "@/components/licence/work-button";
import { BotPicker } from "@/components/manage/bot-picker";
import { PagedBots } from "@/components/manage/paged-bots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { useBotListScope } from "@/lib/agents/list-scope";
import { botLabels, labelWithOwner } from "@/lib/agents/owners";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import {
  containerIdFor,
  containerName,
  containerNameLimit,
  containerTitle,
  skillTitle,
} from "@/lib/learning/display";
import {
  createLearningContainer,
  edited,
  type LearningParticipation,
  NO_EDITS,
  type ParticipationEdits,
  participationChange,
  reviewLearningProposalMutationOptions,
  saveLearningSettings,
  shownParticipation,
  startLearningRunMutationOptions,
} from "@/lib/learning/mutations";
import { NotReadYet } from "@/lib/value-unknown";

/** One answer on Participation, as `edited` takes it. */
type ParticipationAnswer = Parameters<typeof edited>[2];

import {
  type LearningRunSummary,
  learnedSkillsQueryOptions,
  learningAutomaticQueryOptions,
  learningDeliveryQueryOptions,
  learningKeys,
  learningOrganizationSpaceQueryOptions,
  learningOverviewQueryOptions,
  learningProposalQueryOptions,
  learningProposalsQueryOptions,
  learningRunsQueryOptions,
  learningSettingsQueryOptions,
  organizationOffersLearning,
} from "@/lib/learning/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationName } from "@/lib/organizations/queries";
import { queryClient as appQueryClient } from "@/query-client";

/**
 * Only where the organization has Learning (`learning` on the deployment); anywhere else Admin has no
 * such page, and its address goes to Admin's overview, as Usage's does.
 */
export const Route = createFileRoute("/_authed/admin/learning")({
  beforeLoad: async ({ context }) => {
    // A router built without the app's context, as some tests build, decides nothing here.
    if (!context.queryClient) return;
    if (!(await organizationOffersLearning(context.queryClient)))
      throw redirect({ to: "/admin" });
  },
  component: LearningPageInEveryEdition,
});
/**
 * The default container, as the page calls it. Where OpenBot keeps a container for the organization
 * alone (`own`), or where the person works in one of several organizations (`organization`), it is
 * the organization's: each organization learns in a backend project of its own, so its default is
 * its own even where the server names no container for it. Only an OpenBot that keeps one
 * organization and lists none calls it the deployment's.
 */
function defaultWords(own: string | null, organization: string | undefined) {
  return own === null && organization === undefined
    ? { use: "Use deployment default", shown: "Deployment default" }
    : {
        use: "Use this organization's default",
        shown: "This organization's default",
      };
}

/** How one Bot takes part in Learning: the default space, none, or a space of its own. */
function participation(own: string | null, organization: string | undefined) {
  return [
    { value: "inherit", label: defaultWords(own, organization).use },
    { value: "exclude", label: "Leave out of Learning" },
    { value: "container", label: "Use a specific container" },
  ];
}
/**
 * The picker's choice for the default container rather than a Bot. Not empty, which the picker
 * draws as nothing chosen, and never a Bot's id, which always has a character other than a space.
 */
const THE_DEFAULT = " ";

/**
 * What automatic assignment found, in words, or nothing when there is nothing to say. Inside an
 * organization with a container of its own (`own`), the container is named as the organization's
 * and never by its id.
 */
function automaticMessage(
  automatic: LearningAutoAssignState | null | undefined,
  settings: LearningParticipation,
  own: string | null,
  organization: string | undefined,
): string | undefined {
  if (!automatic) return undefined;
  if (
    automatic.state === "assigned" &&
    settings.defaultTarget?.containerId === automatic.containerId
  )
    return own === null
      ? organization
        ? `Bots in ${organization} learn into its "${automatic.containerId}" container, which OpenBot assigned automatically. You can change it here.`
        : `OpenBot assigned this project's "${automatic.containerId}" container automatically. You can change it here.`
      : `${organization ? `Bots in ${organization}` : "Bots"} learn into this organization's default container. You can change it here.`;
  if (automatic.state === "absent")
    return own === null
      ? organization
        ? `${organization} has no "${automatic.containerId}" Learning container yet. Nothing is collected.`
        : `This project has no "${automatic.containerId}" Learning container yet. Nothing is collected.`
      : "This organization's default container doesn't exist yet. Nothing is collected.";
  if (automatic.state === "not_entitled")
    return "This project's plan doesn't include Learning. No container was assigned.";
  if (automatic.state === "learning_off")
    return "Learning is switched off in the backend. Nothing is collected until it's turned on there.";
  if (automatic.state === "unavailable")
    return "Couldn't reach the backend to find this project's Learning container. OpenBot will try again.";
  return undefined;
}

/**
 * A container and the revision to hold it at. Inside an organization with a container of its own
 * (`own`), the field holds only the name the admin gave one, and an empty field is the
 * organization's default: lib/learning/display.ts turns a name into the id the server keeps.
 */
function TargetFields({
  target,
  onChange,
  label,
  own,
}: {
  target: LearningTarget | null;
  onChange: (target: LearningTarget | null) => void;
  label: string;
  own: string | null;
}) {
  const fieldId = useId();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-container`}>
        {label} container ID
        <Input
          id={`${fieldId}-container`}
          aria-label={`${label} container ID`}
          value={target ? containerName(own, target.containerId) : ""}
          maxLength={containerNameLimit(own)}
          placeholder={
            own === null ? "support-learning" : "This organization's default"
          }
          onChange={(event) =>
            onChange(
              event.target.value || own !== null
                ? {
                    ...target,
                    containerId: containerIdFor(own, event.target.value),
                  }
                : null,
            )
          }
        />
      </label>
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-revision`}>
        Exact revision (optional)
        <Input
          id={`${fieldId}-revision`}
          aria-label={`${label} revision`}
          value={target?.revision ?? ""}
          disabled={!target}
          placeholder="Latest published"
          maxLength={256}
          onChange={(event) => {
            if (target)
              onChange({
                containerId: target.containerId,
                ...(event.target.value ? { revision: event.target.value } : {}),
              });
          }}
        />
      </label>
    </div>
  );
}

/**
 * How one Bot takes part in Learning: the default container, none, or one of its own. A change goes
 * into the page's edits, and Save sends this Bot's answer only if the admin changed it.
 */
function BotParticipation({
  id,
  name,
  settings,
  change,
  formId,
  own,
  organization,
}: {
  id: string;
  /** What the Bot is called here, its id where it couldn't be read. */
  name: string;
  settings: LearningParticipation;
  change: (next: ParticipationAnswer) => void;
  formId: string;
  own: string | null;
  organization: string | undefined;
}) {
  const override = settings.bots[id];
  const mode = !Object.hasOwn(settings.bots, id)
    ? "inherit"
    : override === null
      ? "exclude"
      : "container";
  return (
    <div className="grid gap-3 rounded-lg border p-4">
      <label className="grid gap-2 text-sm" htmlFor={`${formId}-bot-${id}`}>
        <span className="font-medium">{name}</span>
        <Select
          items={participation(own, organization)}
          value={mode}
          onValueChange={(value) =>
            change({
              botId: id,
              to:
                value === "inherit"
                  ? "default"
                  : value === "exclude"
                    ? null
                    : {
                        containerId: settings.defaultTarget?.containerId ?? "",
                      },
            })
          }
        >
          <SelectTrigger
            aria-label={`${name} participation`}
            className="w-full"
            id={`${formId}-bot-${id}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {participation(own, organization).map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {mode === "container" && (
        <TargetFields
          label={name}
          own={own}
          target={override ?? null}
          onChange={(target) =>
            change({ botId: id, to: target ?? { containerId: "" } })
          }
        />
      )}
    </div>
  );
}

/**
 * The missing container, and how it gets made: a button when this deployment holds a credential that
 * can create it, and always the exact steps for an operator, since the runtime key cannot.
 */
function ContainerSetup({
  automatic,
  own,
}: {
  automatic: Extract<LearningAutoAssignState, { state: "absent" }>;
  own: string | null;
}) {
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: createLearningContainer,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.automatic, next);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      {automatic.canCreate && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending
              ? "Creating…"
              : own === null
                ? `Create the ${automatic.containerId} container`
                : "Create this organization's default container"}
          </Button>
          <span className="text-muted-foreground">
            Uses this deployment's backend credentials.
          </span>
        </div>
      )}
      {(create.error || automatic.createError) && (
        <p role="alert" className="text-destructive text-sm">
          {create.error ? failureSaid(create.error) : automatic.createError}
        </p>
      )}
      {automatic.instructions && (
        <p>
          <span className="font-medium">To create it: </span>
          {automatic.instructions}
        </p>
      )}
    </div>
  );
}

export function LearningPage() {
  const queryClient = useQueryClient();
  const formId = useId();
  const settingsQuery = useQuery(learningSettingsQueryOptions());
  const automatic = useQuery(learningAutomaticQueryOptions());
  const scope = useBotListScope();
  /*
   * Only the answers the admin changed, over what is saved. Everything else on the form follows the
   * saved settings, so another admin's change to another Bot, read while this page is open, shows
   * here and is never sent back over itself.
   */
  const [edits, setEdits] = useState<ParticipationEdits>(NO_EDITS);
  const editing = edits !== NO_EDITS;
  const [selected, setSelected] = useState("");
  const [saved, setSaved] = useState(false);
  const overview = useQuery(
    learningOverviewQueryOptions(selected || undefined),
  );
  const delivery = useQuery(learningDeliveryQueryOptions(selected));
  /*
   * The container OpenBot keeps for this organization alone, by the id the server gives it, or null
   * where it keeps none. Nothing that names a container is drawn until this has answered, so an id
   * that says nothing to a person is never on the page, even for a moment.
   */
  const organizationSpace = useQuery(learningOrganizationSpaceQueryOptions());
  const own = organizationSpace.data ?? null;
  const organization = useCurrentOrganizationName();
  const words = defaultWords(own, organization);
  const settings =
    organizationSpace.isSuccess && settingsQuery.data
      ? shownParticipation(settingsQuery.data, edits)
      : undefined;
  const settingsError = settingsQuery.error ?? organizationSpace.error;
  // About what is saved, so it steps aside while an edit is in progress.
  const automaticNote =
    settings && settingsQuery.data && !editing
      ? automaticMessage(automatic.data, settingsQuery.data, own, organization)
      : undefined;
  const save = useMutation({
    mutationFn: saveLearningSettings,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.settings, next);
      setEdits(NO_EDITS);
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  function change(next: ParticipationAnswer) {
    const saved = settingsQuery.data;
    if (!saved) return;
    setEdits((now) => edited(now, saved, next));
    setSaved(false);
    save.reset();
  }
  function submit() {
    const sent = participationChange(edits);
    // Nothing differs from what it was: there is nothing to save, and nothing to send.
    if (Object.keys(sent).length === 0) {
      setEdits(NO_EDITS);
      setSaved(true);
      return;
    }
    save.mutate(sent);
  }
  /*
   * The Bots with a setting of their own, as saved, come first, read by id: they are the ones an
   * admin comes back to change. Every other Bot follows a page at a time, by name, with a search
   * (`PagedBots`): under Admin that is every Bot in the organization, tens of thousands, and this
   * page read them all before it drew. Taken from what is saved, not the draft, so a Bot given a
   * setting here stays where it is until it is saved.
   */
  const savedIds = Object.keys(settingsQuery.data?.bots ?? {});
  const savedBots = useQuery({
    ...botsByIdQueryOptions(savedIds, scope),
    enabled: savedIds.length > 0,
  });
  const withSetting = new Set(savedIds);
  /*
   * What each Bot is called. Under Admin any person's copy of a Bot could be the one shown, so each
   * says whose it is (`labelWithOwner`); a person's own list says whose only where a name repeats.
   */
  const namesFor = (bots: readonly AgentProfile[]) => {
    const labels = botLabels([...(savedBots.data ?? []), ...bots]);
    return (id: string) => {
      const bot =
        bots.find((one) => one.id === id) ??
        savedBots.data?.find((one) => one.id === id);
      if (!bot) return id;
      return scope === "organization"
        ? labelWithOwner(bot)
        : (labels.get(id) ?? bot.name);
    };
  };
  const snapshot = overview.data;

  return (
    <PageShell
      title="Automatic learning"
      description="Learn from finished conversations, review the skills OpenBot proposes, and give published skills to Bots."
    >
      <PageSection
        title="Participation"
        description={
          own === null && organization === undefined
            ? "Container changes apply to new conversations. Existing ones keep their first container. Containers must already exist in the same project. Until you save here, OpenBot uses that project's openbot container."
            : own === null
              ? `Container changes apply to new conversations. Existing ones keep their first container. Containers must already exist in ${organization}'s project. Until you save here, Bots in ${organization} learn into its openbot container.`
              : "Container changes apply to new conversations. Existing ones keep their first container. Until you choose another, Bots learn into this organization's default container."
        }
      >
        {/* Never "Loading" while a read waits offline or is asked again: that says it couldn't. */}
        {settingsQuery.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading Learning settings"
            read={settingsQuery}
            rows={3}
            said="Couldn't load Learning settings. Try again in a moment."
          />
        ) : organizationSpace.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading Learning settings"
            read={organizationSpace}
            rows={3}
            said="Couldn't load Learning settings. Try again in a moment."
          />
        ) : null}
        {settingsError && (
          <p role="alert" className="mt-4 text-destructive text-sm">
            {failureSaid(settingsError)}
          </p>
        )}
        {settings && (
          <form
            className="mt-4 grid gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <label
              className="flex items-center gap-2 text-sm"
              htmlFor={`${formId}-enabled`}
            >
              <Checkbox
                id={`${formId}-enabled`}
                checked={settings.enabled}
                onCheckedChange={(checked) =>
                  change({ enabled: checked === true })
                }
              />
              Turn on automatic learning and skill delivery
            </label>
            <TargetFields
              label="Default"
              own={own}
              target={settings.defaultTarget}
              onChange={(defaultTarget) => change({ defaultTarget })}
            />
            {automaticNote && (
              <p role="status" className="text-sm">
                {automaticNote}
              </p>
            )}
            {!editing && automatic.data?.state === "absent" && (
              <ContainerSetup automatic={automatic.data} own={own} />
            )}
            <p className="text-muted-foreground text-sm">
              {own === null
                ? "With no default, Bots without their own container are left out. IDs are 1 to 64 lowercase letters, numbers and single hyphens."
                : `Leave the ID empty to use this organization's default. IDs are 1 to ${containerNameLimit(own)} lowercase letters, numbers and single hyphens.`}{" "}
              Leave revision empty to use the latest published skills.
            </p>
            <fieldset className="grid gap-4">
              <legend className="mb-3 font-medium">
                Per-Bot participation
              </legend>
              {savedBots.error && (
                <p role="alert" className="text-destructive text-sm">
                  {loadFailure(
                    savedBots.error,
                    "Couldn't load the Bot list. Saved settings for each Bot are below.",
                  )}
                </p>
              )}
              {/* The Bots with a setting of their own first, by the order they were saved in. */}
              {savedIds.map((id) => (
                <BotParticipation
                  change={change}
                  formId={formId}
                  id={id}
                  key={id}
                  name={namesFor([])(id)}
                  organization={organization}
                  own={own}
                  settings={settings}
                />
              ))}
              {/* Then every other Bot, hidden ones too, a page at a time. */}
              <div className="grid gap-4">
                <PagedBots
                  className="mt-0"
                  empty={null}
                  exclude={withSetting}
                  holders="every"
                  scope={scope}
                >
                  {({ bots }) => {
                    const nameFor = namesFor(bots);
                    return bots.map((bot) => (
                      <BotParticipation
                        change={change}
                        formId={formId}
                        id={bot.id}
                        key={bot.id}
                        name={nameFor(bot.id)}
                        organization={organization}
                        own={own}
                        settings={settings}
                      />
                    ));
                  }}
                </PagedBots>
              </div>
            </fieldset>
            <div className="flex items-center justify-end gap-3">
              {saved && (
                <p role="status" className="text-sm">
                  Settings saved.
                </p>
              )}
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving…" : "Save Learning settings"}
              </Button>
            </div>
            {save.error && (
              <p role="alert" className="text-destructive text-sm">
                {failureSaid(save.error)}
              </p>
            )}
          </form>
        )}
      </PageSection>
      <PageSection
        title="Review and publish"
        description="OpenBot studies finished conversations and proposes skills. Review and publish them below. Bots only use published skills."
      >
        <div className="mt-4 grid gap-4">
          <label className="grid gap-2 text-sm" htmlFor={`${formId}-shown`}>
            Show the container for
            {/*
             * The default, or any one Bot, found by typing its name: the server searches, and the
             * list opens on the first page (`BotPicker`). It was every Bot in the organization.
             */}
            <BotPicker
              extras={[{ value: THE_DEFAULT, label: words.shown }]}
              id={`${formId}-shown`}
              label="Show the container for"
              onChange={(value) =>
                setSelected(value === THE_DEFAULT ? "" : value)
              }
              scope={scope}
              value={selected || THE_DEFAULT}
            />
          </label>
          {overview.isPending && <p role="status">Checking the backend…</p>}
          {overview.error && (
            <p role="alert" className="text-destructive text-sm">
              {failureSaid(overview.error)}
            </p>
          )}
          {snapshot && organizationSpace.isSuccess && (
            <>
              <p className="text-sm">
                {snapshot.configuration === "configured"
                  ? snapshot.container
                    ? containerTitle(snapshot.container, own, organization)
                    : "A Learning container is assigned."
                  : snapshot.configuration === "invalid"
                    ? "The selected container or its instrumentation isn't available."
                    : snapshot.configuration === "selection_required"
                      ? "Choose a Bot, or set a default container."
                      : "No Learning container is assigned."}
              </p>
              {snapshot.modelProblem && (
                <p role="alert" className="text-destructive text-sm">
                  {snapshot.modelProblem}
                </p>
              )}
              <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
                {(
                  [
                    ["Threads ready", snapshot.pendingThreadCount],
                    ["Candidates to review", snapshot.pendingCandidateCount],
                    ["Published skills", snapshot.publishedSkillCount],
                    ["Insights", snapshot.insightCount],
                  ] as const
                ).map(([label, count]) =>
                  // An older Intelligence with no dashboard does not count these for a project key.
                  count === null ? null : (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-semibold text-xl tabular-nums">
                        {count}
                      </dd>
                    </div>
                  ),
                )}
              </dl>
              <p className="text-sm">
                {snapshot.hasActiveRun
                  ? "An analysis is running."
                  : snapshot.latestRunStatus
                    ? `Latest analysis: ${snapshot.latestRunStatus}.`
                    : "No analysis has run yet."}
              </p>
              {/* Links into Intelligence's dashboard, where there is one to link to. */}
              {(snapshot.links.learning || snapshot.links.candidates) && (
                <div className="flex flex-wrap gap-4 text-sm underline">
                  {snapshot.links.learning && (
                    <a
                      href={snapshot.links.learning}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Manage Learning in the backend dashboard
                    </a>
                  )}
                  {snapshot.links.candidates && (
                    <a
                      href={snapshot.links.candidates}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Review skill candidates
                    </a>
                  )}
                </div>
              )}
            </>
          )}
          {selected && (
            <div className="grid gap-2 rounded-lg border p-4 text-sm">
              <h3 className="font-medium">Skill delivery</h3>
              {delivery.isPending ? (
                <p>Checking delivery…</p>
              ) : delivery.error ? (
                <p role="alert">{failureSaid(delivery.error)}</p>
              ) : (
                delivery.data && (
                  <>
                    <p>
                      {!delivery.data.configured
                        ? "Delivery is off for this Bot."
                        : !delivery.data.initialized
                          ? "Waiting for the first verified skill snapshot."
                          : delivery.data.stale
                            ? "Using the last verified snapshot. A refresh is pending."
                            : "A verified snapshot is available."}
                    </p>
                    {delivery.data.revision && (
                      <p>Loaded revision: {delivery.data.revision}</p>
                    )}
                    {delivery.data.lastCheckedAt && (
                      <p>
                        Last checked:{" "}
                        {formatDateTime(delivery.data.lastCheckedAt)}
                      </p>
                    )}
                    {delivery.data.error && (
                      <p role="alert">{failureSaid(delivery.data.error)}</p>
                    )}
                  </>
                )
              )}
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={overview.isFetching || delivery.isFetching}
            onClick={() => {
              void overview.refetch();
              if (selected) void delivery.refetch();
              // The sections below read the same container, and a run only moves on when read again.
              for (const key of [
                learningKeys.proposals(selected || undefined),
                learningKeys.runs(selected || undefined),
                learningKeys.skills(selected || undefined),
              ])
                void queryClient.invalidateQueries({ queryKey: key });
            }}
          >
            Refresh status
          </Button>
          <p className="text-muted-foreground text-sm">
            OpenBot keeps project credentials on the server. Turning Learning
            off here keeps settings and conversation assignments. Schedules stay
            in the backend.
          </p>
        </div>
      </PageSection>
      <ProposedSkills agentId={selected || undefined} />
      <AnalysisRuns agentId={selected || undefined} />
      <PublishedSkills agentId={selected || undefined} />
      <WhoApprovesSection />
      <PeopleProposalsSection />
      <SharingRequestsSection />
      <SkillSharingSection />
    </PageShell>
  );
}

const STATUS: Partial<Record<string, string>> = {
  pending_review: "To review",
  approved: "Published",
  rejected: "Rejected",
};

/** A proposal's status in a word. Nothing for one a newer server sends that this app doesn't know. */
export function proposalStatusWord(status: string): string | null {
  return STATUS[status] ?? null;
}

/**
 * The skills Intelligence proposed for the container shown above, to approve (which publishes it to
 * that container's Bots) or reject, and Learn now. Here because a bundled Intelligence has no
 * dashboard of its own to do it in.
 */
function ProposedSkills({ agentId }: { agentId?: string }) {
  const proposals = useQuery(learningProposalsQueryOptions(agentId));
  const learnNow = useMutation(startLearningRunMutationOptions(appQueryClient));
  const review = useMutation(
    reviewLearningProposalMutationOptions(appQueryClient),
  );
  const [open, setOpen] = useState<string | null>(null);
  const containerId = proposals.data?.containerId ?? null;
  return (
    <PageSection
      title="Proposed skills"
      description="Approve a skill to publish it to the Bots that use this container. Each decision is recorded in the audit log."
      action={
        <WorkButton
          type="button"
          size="sm"
          variant="outline"
          disabled={!containerId || learnNow.isPending}
          onClick={() => learnNow.mutate(agentId)}
        >
          {learnNow.isPending ? "Starting…" : "Learn now"}
        </WorkButton>
      }
    >
      {learnNow.isSuccess && (
        <p role="status" className="mt-4 text-sm">
          Learning started. New skills appear here when it finishes.
        </p>
      )}
      {learnNow.error && (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(learnNow.error)}
        </p>
      )}
      {proposals.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading proposed skills"
          read={proposals}
          rows={2}
          said="Couldn't load proposed skills. Try again in a moment."
        />
      ) : proposals.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(proposals.error)}
        </p>
      ) : !containerId ? (
        <PageEmpty icon={IconSparkles} title="No container">
          Choose a container under Participation to see the skills OpenBot
          proposes for it.
        </PageEmpty>
      ) : proposals.data.proposals.length === 0 ? (
        <PageEmpty icon={IconSparkles} title="No proposed skills yet">
          OpenBot proposes skills once it has learned from finished
          conversations. Learn now starts it.
        </PageEmpty>
      ) : (
        <PageRows>
          {proposals.data.proposals.map((proposal, index) => (
            <Fragment key={proposal.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button onClick={() => setOpen(proposal.id)} type="button" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(proposal.title, proposal.description)}
                  </ItemTitle>
                  <ItemDescription>{proposal.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm">
                    {proposalStatusWord(proposal.status)}
                  </span>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {open && (
        <ProposalDialog
          decided={review.data?.status}
          deciding={review.isPending}
          error={review.error}
          load={learningProposalQueryOptions(open, agentId)}
          onClose={() => {
            setOpen(null);
            review.reset();
          }}
          onDecide={(decision) =>
            review.mutate({
              proposalId: open,
              decision,
              ...(agentId ? { agentId } : {}),
            })
          }
        />
      )}
    </PageSection>
  );
}

const RUN_STATUS: Partial<Record<string, string>> = {
  queued: "Queued",
  freezing: "Starting",
  batching: "Analyzing",
  reducing: "Analyzing",
  finalizing: "Finishing",
  succeeded: "Finished",
  failed: "Failed",
};

const FAILURES: Record<string, string> = {
  LEARNING_MODEL_NOT_CONFIGURED:
    "The backend has no model set up for Learning yet.",
  LEARNING_NOT_ENABLED: "Learning isn't turned on in the backend.",
  LEARNING_CONTAINER_NOT_FOUND: "The backend no longer has this container.",
};

/** What an admin reads for a failed run. The code itself stays in the row's title. */
function failureSentence(code: string | null): string {
  return (code && FAILURES[code]) || "The run failed.";
}

/**
 * How often the runs are read while one is going. A run takes minutes, and every read goes through the organization's
 * one project key, which the backend limits, so this is unhurried.
 */
const RUN_POLL_MS = 30_000;

/** Re-read the runs every so often while one is still going, so Queued does not outlive the run. */
export function runPollInterval(
  runs: Pick<LearningRunSummary, "status">[] | undefined,
): number | false {
  return runs?.some(
    (run) => run.status !== "succeeded" && run.status !== "failed",
  )
    ? RUN_POLL_MS
    : false;
}

/**
 * A run's title: where it stands, and whether somebody started it. A status a newer server sends that
 * this app doesn't know is left out.
 */
export function runTitle(
  run: Pick<LearningRunSummary, "status" | "triggerSource">,
): string {
  return [
    RUN_STATUS[run.status],
    run.triggerSource === "manual" ? "Manual" : "Automatic",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One line saying how many skills and insights a run produced, for the counts it has. */
function runCounts(run: LearningRunSummary): string | null {
  const counts = [
    run.proposalCount !== null ? `${run.proposalCount} proposed` : null,
    run.insightCount !== null
      ? `${run.insightCount} ${run.insightCount === 1 ? "insight" : "insights"}`
      : null,
  ].filter((count) => count !== null);
  return counts.length > 0 ? counts.join(", ") : null;
}

/** The times a run started and finished, as the reader's local time. */
function runTimes(run: LearningRunSummary): string | null {
  const times = [
    run.startedAt ? `Started ${formatDateTime(run.startedAt)}` : null,
    run.completedAt ? `Finished ${formatDateTime(run.completedAt)}` : null,
  ].filter((time) => time !== null);
  return times.length > 0 ? times.join(". ") : null;
}

/** The analysis runs of the container shown above, newest first, so no dashboard is needed to see one fail. */
function AnalysisRuns({ agentId }: { agentId?: string }) {
  const runs = useQuery({
    ...learningRunsQueryOptions(agentId),
    refetchInterval: (query) => runPollInterval(query.state.data?.runs),
  });
  return (
    <PageSection
      title="Analysis runs"
      description="Each run looks at finished conversations and proposes skills."
    >
      {runs.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading analysis runs"
          read={runs}
          rows={2}
          said="Couldn't load analysis runs. Try again in a moment."
        />
      ) : runs.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(runs.error)}
        </p>
      ) : !runs.data.containerId ? (
        <PageEmpty icon={IconHistory} title="No container">
          Choose a container under Participation to see its analysis runs.
        </PageEmpty>
      ) : runs.data.runs.length === 0 ? (
        <PageEmpty icon={IconHistory} title="No analysis runs yet">
          A run appears here once Learning has analyzed conversations.
        </PageEmpty>
      ) : (
        <PageRows>
          {runs.data.runs.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{runTitle(run)}</ItemTitle>
                  {[runTimes(run), runCounts(run)]
                    .filter((line) => line !== null)
                    .map((line) => (
                      <ItemDescription key={line}>{line}</ItemDescription>
                    ))}
                  {run.status === "failed" ? (
                    <ItemDescription title={run.failureCode ?? undefined}>
                      {failureSentence(run.failureCode)}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** The skills published in the container shown above, each opening to its files. */
function PublishedSkills({ agentId }: { agentId?: string }) {
  const skills = useQuery(learnedSkillsQueryOptions(agentId));
  const [open, setOpen] = useState<string | null>(null);
  return (
    <PageSection
      title="Published skills"
      description="Bots on this container use these skills. Open one to read it."
    >
      {skills.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading published skills"
          read={skills}
          rows={2}
          said="Couldn't load published skills. Try again in a moment."
        />
      ) : skills.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(skills.error)}
        </p>
      ) : !skills.data.containerId ? (
        <PageEmpty icon={IconSparkles} title="No container">
          Choose a container under Participation to see its published skills.
        </PageEmpty>
      ) : skills.data.skills.length === 0 ? (
        <PageEmpty icon={IconSparkles} title="No published skills yet">
          Skills you approve above appear here.
        </PageEmpty>
      ) : (
        <PageRows>
          {skills.data.skills.map((skill, index) => (
            <Fragment key={skill.name}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button onClick={() => setOpen(skill.name)} type="button" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(skill.name, skill.description)}
                  </ItemTitle>
                  <ItemDescription>{skill.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      <LearnedSkillDialog
        name={open}
        title={(() => {
          // The title its row showed.
          const shown = skills.data?.skills.find(
            (skill) => skill.name === open,
          );
          return shown ? skillTitle(shown.name, shown.description) : undefined;
        })()}
        onClose={() => setOpen(null)}
        source={{ kind: "admin", agentId }}
      />
    </PageSection>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function LearningPageInEveryEdition() {
  return (
    <TeamPage
      description="Learn from finished conversations, review the skills OpenBot proposes, and give published skills to Bots."
      more={<YourOwnLearning />}
      title="Automatic learning"
    >
      <LearningPage />
    </TeamPage>
  );
}
