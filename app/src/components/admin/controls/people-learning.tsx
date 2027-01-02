import type { LearningPersonalReview } from "@openbot/shared/learning";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import {
  IconCheck,
  IconChevronRight,
  IconShare,
  IconSparkles,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { skillTitle } from "@/lib/learning/display";
import {
  decideSharingMutationOptions,
  reviewPersonProposalMutationOptions,
  savePersonalReviewMutationOptions,
} from "@/lib/learning/mutations";
import {
  learnedSkillQueryOptions,
  learningSettingsQueryOptions,
  peopleProposalsQueryOptions,
  personProposalQueryOptions,
  sharingRequestsQueryOptions,
} from "@/lib/learning/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  NotReadYet,
  type SettingRead,
  valueUnknown,
} from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

const CHOICES: {
  value: LearningPersonalReview;
  title: string;
  description: string;
}[] = [
  {
    value: "admins",
    title: "Admins",
    description:
      "A skill learned from a person's recordings waits for an admin.",
  },
  {
    value: "people",
    title: "Each person, for their own Bots",
    description:
      "Each person approves the skills learned from their own recordings. Those skills reach only that person's Bots until an admin shares them.",
  },
];

const SETTINGS_UNREAD =
  "Couldn't load Learning settings. Try again in a moment.";

/** What a section says when the settings it depends on did not load. */
function SettingsError({ message }: { message?: ReactNode }) {
  return (
    <p className="mt-4 text-destructive text-sm" role="alert">
      {message ?? SETTINGS_UNREAD}
    </p>
  );
}

/**
 * A section shown only for some settings, while they aren't read: nothing while the first read is on
 * its way (the section may not be shown at all), and the settings' own line when they can't be read.
 */
function SettingsUnread({
  settings,
  title,
}: {
  settings: SettingRead;
  title: string;
}) {
  if (!valueUnknown(settings)) return null;
  return (
    <PageSection title={title}>
      <NotReadYet
        className="mt-4"
        loading="Loading Learning settings"
        read={settings}
        said={SETTINGS_UNREAD}
      />
    </PageSection>
  );
}

const LABEL = "Who approves skills learned from people's recordings";

/** Admin, Automatic learning: who approves the skills learned from a person's own recordings. */
export function WhoApprovesSection() {
  const [open, setOpen] = useState(false);
  const settings = useQuery(learningSettingsQueryOptions());
  if (settings.isPending)
    return (
      <PageSection title="Approval">
        <NotReadYet
          className="mt-4"
          loading="Loading Learning settings"
          read={settings}
          said={SETTINGS_UNREAD}
        />
      </PageSection>
    );
  if (settings.error || !settings.data)
    return (
      <PageSection title="Approval">
        <SettingsError message={failureSaid(settings.error)} />
      </PageSection>
    );
  const current = settings.data.personalReview ?? "admins";
  return (
    <PageSection title="Approval">
      <PageRows>
        <Item
          render={<button onClick={() => setOpen(true)} type="button" />}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>{LABEL}</ItemTitle>
            <ItemDescription>
              {CHOICES.find((choice) => choice.value === current)?.title}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
      {open ? (
        <WhoApprovesDialog current={current} onClose={() => setOpen(false)} />
      ) : null}
    </PageSection>
  );
}

function WhoApprovesDialog({
  current,
  onClose,
}: {
  current: LearningPersonalReview;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(current);
  const save = useMutation(savePersonalReviewMutationOptions(queryClient));
  return (
    <Dialog
      // Closing mid-save would unmount the dialog and lose whether it worked.
      onOpenChange={(open) => !open && !save.isPending && onClose()}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{LABEL}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <PageRows>
            {CHOICES.map((choice, index) => (
              <Fragment key={choice.value}>
                {index > 0 ? <Separator /> : null}
                <Item
                  render={
                    <button
                      aria-pressed={draft === choice.value}
                      onClick={() => setDraft(choice.value)}
                      type="button"
                    />
                  }
                  size="sm"
                  variant="muted"
                >
                  <ItemContent>
                    <ItemTitle>{choice.title}</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {choice.description}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {draft === choice.value ? (
                      <IconCheck
                        aria-hidden="true"
                        className="size-4 text-foreground"
                      />
                    ) : null}
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
          {save.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(save.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={save.isPending}
            onClick={onClose}
            size="sm"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(draft, { onSuccess: onClose })}
            size="sm"
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Admin, Automatic learning: the skills proposed from each person's own recordings, while admins
 * are the ones who approve them. Hidden once each person approves their own.
 */
export function PeopleProposalsSection() {
  const settings = useQuery(learningSettingsQueryOptions());
  const admins = (settings.data?.personalReview ?? "admins") === "admins";
  const people = useQuery({
    ...peopleProposalsQueryOptions(),
    enabled: admins && !settings.isPending && !settings.error,
  });
  const review = useMutation(reviewPersonProposalMutationOptions(queryClient));
  const [open, setOpen] = useState<{
    userId: string;
    containerId: string;
    proposalId: string;
  } | null>(null);
  if (settings.isPending)
    return (
      <SettingsUnread settings={settings} title="From people's recordings" />
    );
  if (settings.error)
    return (
      <PageSection title="From people's recordings">
        <SettingsError message={failureSaid(settings.error)} />
      </PageSection>
    );
  if (!admins) return null;
  const rows = (people.data?.people ?? []).flatMap((person) =>
    (person.proposals ?? [])
      .filter((proposal) => proposal.status === "pending_review")
      .map((proposal) => ({ person, proposal })),
  );
  const unreadable = (people.data?.people ?? []).filter(
    (person) => person.proposals === null,
  );
  return (
    <PageSection
      title="From people's recordings"
      description="Approve a skill to publish it to the Bots of the person who taught it."
    >
      {people.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading the skills from people's recordings"
          read={people}
          rows={2}
          said="Couldn't load the skills from people's recordings. Try again in a moment."
        />
      ) : people.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(people.error)}
        </p>
      ) : (
        <>
          {unreadable.map((person) => (
            <p
              className="mt-4 text-destructive text-sm"
              key={person.personId}
              role="alert"
            >
              {`Couldn't read ${person.name}'s skills. Try again in a moment.`}
            </p>
          ))}
          {rows.length === 0 ? (
            unreadable.length > 0 ? null : (
              <PageEmpty icon={IconSparkles} title="Nothing to review">
                Skills learned from people's recordings appear here when they
                are ready.
              </PageEmpty>
            )
          ) : (
            <PageRows>
              {rows.map(({ person, proposal }, index) => (
                <Fragment key={`${person.personId}:${proposal.id}`}>
                  {index > 0 ? <Separator /> : null}
                  <Item
                    render={
                      <button
                        onClick={() =>
                          setOpen({
                            userId: person.personId,
                            containerId: person.containerId,
                            proposalId: proposal.id,
                          })
                        }
                        type="button"
                      />
                    }
                    size="sm"
                  >
                    <ItemContent>
                      <ItemTitle>
                        {skillTitle(proposal.title, proposal.description)}
                      </ItemTitle>
                      <ItemDescription>{person.name}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight className="size-4 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                </Fragment>
              ))}
            </PageRows>
          )}
        </>
      )}
      {open ? (
        <ProposalDialog
          decided={review.data?.status}
          deciding={review.isPending}
          error={review.error}
          load={personProposalQueryOptions(
            open.userId,
            open.containerId,
            open.proposalId,
          )}
          onClose={() => {
            setOpen(null);
            review.reset();
          }}
          onDecide={(decision) => review.mutate({ ...open, decision })}
          publishedNote="Published. Their Bots use it from their next conversation."
        />
      ) : null}
    </PageSection>
  );
}

/**
 * Admin, Automatic learning: people's requests to open a skill they learned to every Bot. Shown
 * while each person approves their own skills, and whenever a request is waiting.
 */
export function SharingRequestsSection() {
  const settings = useQuery(learningSettingsQueryOptions());
  const requests = useQuery(sharingRequestsQueryOptions());
  const decide = useMutation(decideSharingMutationOptions(queryClient));
  const [open, setOpen] = useState<{
    requestId: string;
    userId: string;
    skillName: string;
    requestedAt: string;
  } | null>(null);
  const skill = useQuery({
    ...learnedSkillQueryOptions(
      { kind: "person", userId: open?.userId ?? "" },
      open?.skillName ?? "",
    ),
    enabled: open !== null,
  });
  const rows = requests.data ?? [];
  const people = settings.data?.personalReview === "people";
  if (settings.isPending)
    return <SettingsUnread settings={settings} title="Sharing requests" />;
  if (!people && rows.length === 0 && !requests.error && !settings.error)
    return null;
  // After a refused decision the list is read again; its request and stamp, not the ones from opening, are current.
  const current = rows.find(
    (request) =>
      request.personId === open?.userId &&
      request.skillName === open?.skillName,
  );
  const requestedAt = current?.requestedAt ?? open?.requestedAt;
  const requestId = current?.id ?? open?.requestId;
  // Deciding means having seen the skill, and on the version the request is about.
  const cannotDecide =
    decide.isPending || !skill.data || requests.isFetching || !requestedAt;
  const close = () => {
    setOpen(null);
    decide.reset();
  };
  return (
    <PageSection
      title="Sharing requests"
      description="Approve a request to open a skill to every Bot."
    >
      {settings.error ? (
        <SettingsError message={failureSaid(settings.error)} />
      ) : null}
      {requests.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading sharing requests"
          read={requests}
          rows={2}
          said="Couldn't load sharing requests. Try again in a moment."
        />
      ) : requests.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(requests.error)}
        </p>
      ) : rows.length === 0 ? (
        <PageEmpty icon={IconShare} title="No requests to share">
          Requests to share a skill appear here when people send them.
        </PageEmpty>
      ) : (
        <PageRows>
          {rows.map((request, index) => (
            <Fragment key={request.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button
                    onClick={() =>
                      setOpen({
                        requestId: request.id,
                        userId: request.personId,
                        skillName: request.skillName,
                        requestedAt: request.requestedAt,
                      })
                    }
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{skillTitle(request.skillName)}</ItemTitle>
                  <ItemDescription>{request.name}</ItemDescription>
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
        footer={
          open ? (
            <>
              {decide.error ? (
                <p className="mr-auto text-destructive text-sm" role="alert">
                  {failureSaid(decide.error)}
                </p>
              ) : null}
              <Button
                disabled={cannotDecide}
                onClick={() =>
                  decide.mutate(
                    {
                      requestId: requestId ?? open.requestId,
                      requestedAt: requestedAt ?? open.requestedAt,
                      decision: "decline",
                    },
                    { onSuccess: close },
                  )
                }
                size="sm"
                variant="outline"
              >
                Decline
              </Button>
              <Button
                disabled={cannotDecide}
                onClick={() =>
                  decide.mutate(
                    {
                      requestId: requestId ?? open.requestId,
                      requestedAt: requestedAt ?? open.requestedAt,
                      decision: "approve",
                    },
                    { onSuccess: close },
                  )
                }
                size="sm"
              >
                {decide.isPending ? "Saving…" : "Approve sharing"}
              </Button>
            </>
          ) : undefined
        }
        name={open?.skillName ?? null}
        title={open ? skillTitle(open.skillName) : undefined}
        onClose={close}
        source={{ kind: "person", userId: open?.userId ?? "" }}
      />
    </PageSection>
  );
}
