import type { LearningSharingMode } from "@openbot/shared/learning";
import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import React from "react";
import {
  IconCheck,
  IconChevronRight,
  IconListCheck,
  IconLock,
  IconSearch,
  IconUsersGroup,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { skillTitle } from "@/lib/learning/display";
import {
  requestSkillSharingMutationOptions,
  setLearnedSkillOpenMutationOptions,
  setLearningSharingModeMutationOptions,
  skillSharingWriteKey,
} from "@/lib/learning/mutations";
import {
  type PersonalLearningSharing,
  personalLearningQueryOptions,
  useLearningOffered,
} from "@/lib/learning/queries";
import { failureSaid, isHeld } from "@/lib/load-failure";
import { ValueUnknownLine } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/** The three choices, each with the one plain line that says who sees what. */
export const SHARING_CHOICES: {
  mode: LearningSharingMode;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}[] = [
  {
    mode: "closed",
    icon: IconLock,
    title: "Only my Bots",
    description: "Only the Bots you use draw on your skills.",
  },
  {
    mode: "open",
    icon: IconUsersGroup,
    title: "Everyone's Bots",
    description: "Every Bot in your organization draws on all of your skills.",
  },
  {
    mode: "choose",
    icon: IconListCheck,
    title: "The skills I choose",
    description:
      "Every Bot in your organization draws on the skills you open below. Your own Bots use all of them.",
  },
];

/**
 * What the choice says above its rows. While an administrator has not turned on Skill sharing, plainly that, and, when
 * the person chose to share before it was turned off, that their choice is kept for when it is on again.
 */
function choiceSentence(data: PersonalLearningSharing): string {
  if (data.sharingAllowed)
    return "Your own Bots always use every skill learned from your recordings.";
  const off =
    "An admin hasn't turned on sharing skills with every Bot, so only the Bots you use draw on yours.";
  return data.mode === "closed"
    ? off
    : `${off} Your choice below applies again if an admin turns it on.`;
}

/**
 * What Your skills says when it has none to show: the app's empty state, as every other list says
 * it. Learned skills Intelligence didn't hand over (`skills: null`) are none to show, not a failure
 * to report: with a written skill in the list the page says nothing about them either, and on a new
 * account there are none to read. A read of this page that fails is said in red above (`failureSaid`).
 * Only an admin turning automatic learning off is said, since that is why none will come.
 */
function emptySentence(data: PersonalLearningSharing): string {
  return data.unavailable === "off"
    ? "An admin has turned off automatic learning, so no skills are learned from your recordings."
    : "No skills yet. Write one with New skill, or teach a Bot a task.";
}

/*
 * Over skills the person wrote, Your skills says one opens to choose which Bots use it; a learned
 * skill opens its dialog, with no such switch. FOUND IN DOGFOODING (19 Dec 2026, OB-DESIGN-6):
 * nothing on Skills said so, and Mark went looking for a way to keep one skill on one Bot. Here and
 * not under the page's heading, so Plugins' toolbar sits at one height on both tabs.
 */

/** What Your skills says over the skills a person wrote alone, in the team edition: only they see them. */
const WRITTEN_DESCRIPTION =
  "Type / and a skill's name to give a Bot that instruction. Only you see yours. Open one to choose which Bots use it.";

/** What Your skills says over its skills in the personal edition, where each opens to be read or changed. */
const PERSONAL_DESCRIPTION =
  "Type / and a skill's name to give a Bot that instruction. Open one to read or change it.";

/** The personal edition's, over skills the person wrote and nothing learned. */
const PERSONAL_WRITTEN_DESCRIPTION =
  "Type / and a skill's name to give a Bot that instruction. Open one to read it, change it or choose which Bots use it.";

/** The personal edition's, over skills learned and skills the person wrote. */
const PERSONAL_MIXED_DESCRIPTION =
  "Type / and a skill's name to give a Bot that instruction. Open one to read or change it, or one you wrote to choose which Bots use it.";

/** Said after who draws on them, over a list that holds learned skills and skills the person wrote. */
const CHOOSE_BOTS = "Open one you wrote to choose which Bots use it.";

/** The personal edition's line over Your skills, by what the list holds. */
function personalDescription(written: number, learned: number): string {
  if (written === 0) return PERSONAL_DESCRIPTION;
  return learned === 0
    ? PERSONAL_WRITTEN_DESCRIPTION
    : PERSONAL_MIXED_DESCRIPTION;
}

/** What the Your Skills section says about who draws on them, in the mode chosen. */
const SKILLS_DESCRIPTION: Record<LearningSharingMode, string> = {
  closed: "Only the Bots you use draw on these skills.",
  open: "Every Bot in your organization draws on these skills.",
  choose: "Open a skill to let every Bot in your organization use it.",
};

/** How a skill was made, beside its title on the Skills page's one list. */
export function SkillMark({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-normal text-muted-foreground text-xs">
      {children}
    </span>
  );
}

/**
 * Settings -> Skills, Your skills: the skills that are the person's, in one list. The page hands in
 * the rows for the skills they wrote (`written`, each marked Written); this draws them first, then
 * the Skills learned from their recordings and conversations, each marked Learned.
 *
 * Every recording a person makes goes into their own Learning space, and the Skills learned there
 * reach every Bot they use. In the team edition they also choose, below the lists, who else's Bots may
 * draw on them: none (the default), all, or the Skills they open one by one. Each change takes effect
 * when it is made; there is no save. Sharing waits for an administrator (Admin, Automatic learning,
 * Skill sharing): until then nothing can be opened, and what was opened can still be closed.
 */
export function LearningSharing({
  written = [],
  writtenKnown = true,
  heldAbove = false,
  action,
  afterSkills = null,
  commands = null,
  search = "",
  title = "Your skills",
}: {
  /**
   * Rows under the skills that add to them (the new design's New skill and Upload skill), read as
   * the same list, there whether or not there are skills.
   */
  commands?: React.ReactNode;
  /** The section's title: "Your skills", or the new design's "Every Bot". */
  title?: string;
  /**
   * The page above has already said OpenBot is holding off (a move, or the database out of reach):
   * a hold here too is not said a second time.
   */
  heldAbove?: boolean;
  /** Rows for the skills the person wrote, drawn above the learned ones in the same list. */
  written?: React.ReactNode[];
  /** False while the page is still reading the written skills, or failed to: an empty `written` then means "not known", not "none". */
  writtenKnown?: boolean;
  /** The section's one verb: New skill. */
  action?: React.ReactNode;
  /**
   * The page's other lists of skills (Organization skills), drawn right after Your skills and before
   * the sharing choice, so every list is read before the setting about them.
   */
  afterSkills?: React.ReactNode;
  /** The normalized Plugins search. */
  search?: string;
} = {}) {
  // Where the organization has no Learning, nothing of it is asked for or drawn: no learned skills, no sharing.
  const learning = useLearningOffered();
  const sharing = useQuery({
    ...personalLearningQueryOptions(),
    enabled: learning,
  });
  const setMode = useMutation(
    setLearningSharingModeMutationOptions(queryClient),
  );
  const setOpen = useMutation(setLearnedSkillOpenMutationOptions(queryClient));
  const requestShare = useMutation(
    requestSkillSharingMutationOptions(queryClient),
  );
  // The skills with a write out (their switch, or a request to share), by name.
  const skillsWriting = useMutationState({
    filters: { mutationKey: skillSharingWriteKey, status: "pending" },
    select: (write) => {
      const variables = write.state.variables as
        | string
        | { name: string }
        | undefined;
      return typeof variables === "string" ? variables : variables?.name;
    },
  });
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const [reading, setReading] = React.useState<string | null>(null);
  const writtenRows = written.map((row, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the page builds these rows in a fixed order.
    <React.Fragment key={index}>
      {index > 0 ? <Separator /> : null}
      {row}
    </React.Fragment>
  ));
  // Which edition decides the layout, so nothing draws until it is known. A failed read counts as the team edition.
  if (capabilities.isPending) return afterSkills;
  /*
   * The skills aren't known (still reading, or the read failed), but adding one still works, as the
   * toolbar's Add skill always has: the commands are drawn on their own.
   */
  const unknown = commands ? (
    <>
      <PageSection title={title}>{commands}</PageSection>
      {afterSkills}
    </>
  ) : (
    afterSkills
  );
  const personal = capabilities.data?.edition === "personal";
  const noMatches = search ? (
    <PageEmpty icon={IconSearch} title="No matches">
      Try another search to find your skills.
    </PageEmpty>
  ) : null;
  /*
   * No Learning in this organization: Your skills is the skills the person wrote, as if Learning had
   * never been, and nothing follows about who else's Bots use them.
   */
  if (!learning) {
    if (!writtenKnown) return unknown;
    return (
      <>
        <PageSection
          action={action}
          title={title}
          description={
            written.length === 0
              ? undefined
              : personal
                ? personalDescription(written.length, 0)
                : WRITTEN_DESCRIPTION
          }
        >
          {written.length === 0 ? (
            (noMatches ?? <PageEmpty>No skills yet.</PageEmpty>)
          ) : (
            <PageRows>{writtenRows}</PageRows>
          )}
          {commands}
        </PageSection>
        {afterSkills}
      </>
    );
  }
  // Nothing to list yet from either read.
  if (sharing.isPending && !writtenKnown) return unknown;
  /*
   * The skills a person wrote don't come from Learning, so they and New skill are drawn whether or
   * not it answered. Its failure is said inside the section, above what is still known.
   */
  if (sharing.isPending || sharing.error) {
    return (
      <>
        <PageSection action={action} title={title}>
          {sharing.error ? (
            heldAbove && isHeld(sharing.error) ? null : (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(sharing.error)}
              </p>
            )
          ) : (
            // Waiting offline, or asked again after a failure: said, as a failure is.
            <ValueUnknownLine
              read={sharing}
              said="Couldn't load your learned skills. Try again in a moment."
            />
          )}
          {written.length > 0 ? <PageRows>{writtenRows}</PageRows> : null}
          {commands}
        </PageSection>
        {afterSkills}
      </>
    );
  }
  const data = sharing.data;
  // Drawn from the read, which holds the pressed choice from the frame it is pressed in.
  const mode = data.mode;
  const failure = setMode.error ?? setOpen.error ?? requestShare.error;
  // The dialog shows the title its row did.
  const readingSkill = data.skills?.find((skill) => skill.name === reading);
  const readingTitle = readingSkill
    ? skillTitle(readingSkill.name, readingSkill.description)
    : undefined;
  const learned = (data.skills ?? []).filter((skill) =>
    `${skillTitle(skill.name, skill.description)} ${skill.name} ${skill.description ?? ""}`
      .toLocaleLowerCase()
      .includes(search),
  );

  if (personal) {
    // One person, one computer: nobody to share with, so every row simply opens its Skill.
    const none = learned.length === 0 && written.length === 0;
    return (
      <>
        <PageSection
          action={action}
          title={title}
          // Said only over skills to open: above the empty state it would point at nothing.
          description={
            none
              ? undefined
              : personalDescription(written.length, learned.length)
          }
        >
          {none ? (
            writtenKnown ? (
              (noMatches ?? <PageEmpty>{emptySentence(data)}</PageEmpty>)
            ) : null
          ) : (
            <PageRows>
              {writtenRows}
              {learned.map((skill, index) => (
                <React.Fragment key={skill.name}>
                  {index > 0 || written.length > 0 ? <Separator /> : null}
                  <Item
                    size="sm"
                    render={
                      <button
                        onClick={() => setReading(skill.name)}
                        type="button"
                      />
                    }
                  >
                    <ItemContent>
                      <ItemTitle>
                        {skillTitle(skill.name, skill.description)}
                        <SkillMark>Learned</SkillMark>
                      </ItemTitle>
                      <ItemDescription>{skill.description}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight className="size-4 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                </React.Fragment>
              ))}
            </PageRows>
          )}
          {commands}
          <LearnedSkillDialog
            name={reading}
            title={readingTitle}
            onClose={() => setReading(null)}
            source={{ kind: "personal" }}
          />
        </PageSection>
        {afterSkills}
      </>
    );
  }

  // Below the lists: it is a choice about the learned skills in them.
  const choiceSection = (
    <PageSection
      title="Who else's Bots use your skills"
      description={choiceSentence(data)}
    >
      <PageRows>
        {/* One pressed button of three, as Admin, Boundaries draws its enforcement choice. */}
        {SHARING_CHOICES.map((choice, index) => (
          <React.Fragment key={choice.mode}>
            {index > 0 ? <Separator /> : null}
            <Item
              size="sm"
              render={
                <button
                  aria-pressed={mode === choice.mode}
                  disabled={
                    setMode.isPending ||
                    (!data.sharingAllowed && choice.mode !== "closed")
                  }
                  onClick={() => {
                    if (mode !== choice.mode) setMode.mutate(choice.mode);
                  }}
                  type="button"
                />
              }
            >
              <ItemContent>
                <ItemTitle>{choice.title}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {choice.description}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {mode === choice.mode ? (
                  <IconCheck
                    aria-hidden="true"
                    className="size-4 text-foreground"
                  />
                ) : null}
              </ItemActions>
            </Item>
          </React.Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
  return (
    <>
      <PageSection
        action={action}
        title={title}
        description={
          learned.length > 0
            ? written.length > 0
              ? `${SKILLS_DESCRIPTION[data.sharingAllowed ? mode : "closed"]} ${CHOOSE_BOTS}`
              : SKILLS_DESCRIPTION[data.sharingAllowed ? mode : "closed"]
            : written.length > 0
              ? WRITTEN_DESCRIPTION
              : undefined
        }
      >
        {learned.length === 0 && written.length === 0 ? (
          writtenKnown ? (
            (noMatches ?? <PageEmpty>{emptySentence(data)}</PageEmpty>)
          ) : null
        ) : (
          <PageRows>
            {writtenRows}
            {learned.map((skill, index) => {
              const open = skill.open;
              // Only this skill's row waits on its own write.
              const writing = skillsWriting.includes(skill.name);
              // A skill the person approved reaches other Bots only once an admin approves sharing it.
              const needsAdmin =
                mode !== "closed" &&
                skill.approvedBy === "person" &&
                skill.sharing !== "approved";
              return (
                <React.Fragment key={skill.name}>
                  {index > 0 || written.length > 0 ? <Separator /> : null}
                  {mode === "choose" || needsAdmin ? (
                    // The row opens the Skill; the Switch sits beside that button, not inside it.
                    <Item size="sm">
                      <button
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        onClick={() => setReading(skill.name)}
                        type="button"
                      >
                        <ItemContent>
                          <ItemTitle>
                            {skillTitle(skill.name, skill.description)}
                            <SkillMark>Learned</SkillMark>
                          </ItemTitle>
                          <ItemDescription>
                            {[
                              needsAdmin ||
                              (mode === "choose" &&
                                !(open && data.sharingAllowed))
                                ? "Only your Bots use it."
                                : mode === "choose"
                                  ? "Every Bot may use it."
                                  : null,
                              skill.description,
                            ]
                              .filter(Boolean)
                              .join(" ")}
                          </ItemDescription>
                        </ItemContent>
                      </button>
                      <ItemActions>
                        {mode === "choose" ? (
                          <>
                            {needsAdmin && skill.sharing === "requested" ? (
                              <span className="text-muted-foreground text-sm">
                                Asked to share
                              </span>
                            ) : null}
                            <Switch
                              aria-label={`Open ${skillTitle(skill.name, skill.description)} to everyone`}
                              checked={open}
                              // An open Skill can always be closed; opening one waits for an admin.
                              disabled={
                                writing || (!data.sharingAllowed && !open)
                              }
                              onCheckedChange={(checked) => {
                                if (
                                  checked &&
                                  needsAdmin &&
                                  skill.sharing !== "requested"
                                ) {
                                  // Switching on a skill an admin has yet to approve also asks for that approval.
                                  setOpen
                                    .mutateAsync({
                                      name: skill.name,
                                      open: true,
                                    })
                                    .then(() => requestShare.mutate(skill.name))
                                    .catch(() => {});
                                  return;
                                }
                                setOpen.mutate({
                                  name: skill.name,
                                  open: checked,
                                });
                              }}
                            />
                          </>
                        ) : skill.sharing === "requested" ? (
                          <span className="text-muted-foreground text-sm">
                            Asked to share
                          </span>
                        ) : (
                          <Button
                            disabled={writing}
                            onClick={() => requestShare.mutate(skill.name)}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            Ask to share
                          </Button>
                        )}
                      </ItemActions>
                    </Item>
                  ) : (
                    // No switch here, so the whole row opens the Skill.
                    <Item
                      size="sm"
                      render={
                        <button
                          onClick={() => setReading(skill.name)}
                          type="button"
                        />
                      }
                    >
                      <ItemContent>
                        <ItemTitle>
                          {skillTitle(skill.name, skill.description)}
                          <SkillMark>Learned</SkillMark>
                        </ItemTitle>
                        <ItemDescription>{skill.description}</ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <IconChevronRight className="size-4 text-muted-foreground" />
                      </ItemActions>
                    </Item>
                  )}
                </React.Fragment>
              );
            })}
          </PageRows>
        )}
        {commands}
        <LearnedSkillDialog
          name={reading}
          title={readingTitle}
          onClose={() => setReading(null)}
          source={{ kind: "personal" }}
        />
      </PageSection>
      {afterSkills}
      {!search && choiceSection}
      {failure ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
    </>
  );
}
