import {
  IconBook,
  IconChalkboardTeacher,
  IconChevronRight,
  IconDots,
  IconPlus,
} from "@/components/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { TEACH_A_BOT } from "@/components/browser/browser-nav-item";
import { DetailPanel } from "@/components/layout/detail-panel";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { LearningReview } from "@/components/settings/learning-review";
import {
  LearningSharing,
  SkillMark,
} from "@/components/settings/learning-sharing";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { grantRoster } from "@/lib/agents/grant-roster";
import { grantSummary } from "@/lib/agents/grant-summary";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { browserStateQueryOptions } from "@/lib/browser/queries";
import {
  type Failure,
  failureSaid,
  isHeld,
  loadFailure,
} from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { removeSkillMutationOptions } from "@/lib/skills/mutations";
import { type Skill, skillListQueryOptions } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { EditSkill } from "./edit-skill";
import { NewSkill } from "./new-skill";
import { SkillDetail } from "./skill-detail";

/**
 * Skills: the one page, for every Bot, that answers "what does it know how to do?", in the main
 * menu. It was Capabilities → Skills, Settings → Skills, and Settings → Learning.
 *
 * 1. Your skills: one list of the skills that are yours, each marked with how it was made. Skills
 *    you wrote open the side panel, read first, with Edit for the form; in the personal edition the
 *    skills written for every Bot open their own page with a switch per Bot (`/skills/$slug`);
 *    learned ones open their dialog and keep the team edition's sharing switches
 *    (`LearningSharing`).
 * 2. Workspace skills, team edition only: the admin's, read-only. Each opens the same panel, with
 *    no Edit.
 * 3. Who else's Bots use your skills, team edition only: after the lists, so both are read first.
 * 4. Waiting for your review: what OpenBot proposes, with Learn now and automatic approval.
 * 5. Teach a Bot: one row to the recording page, where OpenBot can run a browser for you.
 *
 * Reading, writing and editing a skill is a search parameter, as it was on Capabilities, so the list
 * stays behind the panel and the panel is linkable and closed by Back.
 */
/**
 * Wider than the panel's 400px when a skill is read or edited, so its instructions have room beside
 * the tools box (`SkillOverview`). Writing a new one keeps the default.
 */
const SKILL_PANEL_WIDTH = 600;

export function SkillsSettingsPage({
  creating,
  editing,
  viewing,
}: {
  creating: boolean;
  /** The slug being edited, or undefined. */
  editing?: string;
  /** The slug being read, or undefined. */
  viewing?: string;
}) {
  const navigate = useNavigate();
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  const skillList = useQuery(skillListQueryOptions());
  const me = useQuery(currentUserQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  const browser = useQuery(browserStateQueryOptions());
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const removeSkill = useMutation({
    ...removeSkillMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown),
    onSuccess: () => setError(null),
  });

  // Creating wins if both are somehow set: it is the more recent intent.
  const showCreate = creating;
  const showEdit = !showCreate && editing !== undefined;
  const showView = !showCreate && !showEdit && viewing !== undefined;
  const loaded = !skillList.isPending && !me.isPending;
  /** Both reads answered, so `written` is the whole truth and an empty list means none. */
  const writtenKnown = skillList.data !== undefined && me.data !== undefined;
  /*
   * OpenBot holding off (a move, or the database out of reach) is said once, here, for the page:
   * the sections below read from the same organization, and said it two more times.
   */
  const heldAbove =
    loaded && !writtenKnown && isHeld([skillList.error, me.error]);
  const skills = skillList.data ?? [];
  /*
   * The server has already left out skills this person may not see. Theirs are the ones they own;
   * the ownerless ones are written for every Bot: the admin's in the team edition, and in the
   * personal edition the one person's too.
   */
  const mine = skills.filter((skill) => skill.ownerUserId === me.data?.id);
  const everyBot = skills.filter((skill) => skill.ownerUserId === null);

  const writtenRow = (skill: Skill) => (
    <Item size="sm">
      {/* The row opens the skill to read; the menu sits beside that link, not inside it. */}
      <Link
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        search={{ skill: skill.slug }}
        to="/skills"
      >
        <ItemMedia variant="icon">
          <IconBook />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            {skill.title}
            <SkillMark>Written</SkillMark>
          </ItemTitle>
          {/* What it is for, not its command: the `/` menu finds a skill by its name. */}
          {skill.summary ? (
            <ItemDescription>{skill.summary}</ItemDescription>
          ) : null}
        </ItemContent>
      </Link>
      <ItemActions>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More for ${skill.title}`}
                size="icon-sm"
                variant="ghost"
              >
                <IconDots />
              </Button>
            }
          />
          <DropdownMenuContent>
            <DropdownMenuGroup>
              <DropdownMenuItem
                onClick={() =>
                  navigate({
                    to: "/skills",
                    search: { edit: skill.slug },
                  })
                }
              >
                Edit
              </DropdownMenuItem>
              {/* Immediate, with no undo, so it names the skill it deletes. */}
              <DropdownMenuItem
                onClick={() => {
                  setError(null);
                  removeSkill.mutate(skill.slug);
                }}
                variant="destructive"
              >
                Delete {skill.title}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );

  /** A personal-edition skill written for every Bot: it opens its own page, with a switch per Bot. */
  const everyBotRow = (skill: Skill) => {
    const bots = grantRoster({
      roster: agents ?? [],
      hidden: hiddenAgents ?? [],
      holders: skill.grantedTo,
    });
    const held = bots.filter((bot) => skill.grantedTo.includes(bot.id)).length;
    return (
      // A real link with no children: children passed to `render` replace the row's own.
      <Item render={<Link {...paths.skill(skill.slug)} />} size="sm">
        <ItemMedia variant="icon">
          <IconBook />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            {skill.title}
            <SkillMark>Written</SkillMark>
          </ItemTitle>
          {skill.summary ? (
            <ItemDescription>{skill.summary}</ItemDescription>
          ) : null}
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-xs">
            {grantSummary(held, bots.length)}
          </span>
          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </ItemActions>
      </Item>
    );
  };

  const written = writtenKnown
    ? [...mine.map(writtenRow), ...(personal ? everyBot.map(everyBotRow) : [])]
    : [];

  /*
   * No menu on these rows: a workspace skill is the admin's, and the person reading this can't
   * edit it, delete it or choose which Bots carry it. Each opens to be read. Hidden when there are
   * none.
   */
  const workspace =
    !personal && everyBot.length > 0 ? (
      <PageSection
        description="An admin writes these for everyone and picks which Bots use them."
        title="Workspace skills"
      >
        <PageRows>
          {everyBot.map((skill, index) => (
            <StaggerItem index={index} key={skill.id}>
              <Item
                render={<Link search={{ skill: skill.slug }} to="/skills" />}
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconBook />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{skill.title}</ItemTitle>
                  {skill.summary ? (
                    <ItemDescription>{skill.summary}</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              {index !== everyBot.length - 1 && <Separator />}
            </StaggerItem>
          ))}
        </PageRows>
      </PageSection>
    ) : null;

  return (
    <DetailPanel
      detail={
        showCreate ? (
          <NewSkill />
        ) : editing ? (
          <EditSkill slug={editing} />
        ) : viewing ? (
          <SkillDetail slug={viewing} />
        ) : null
      }
      {...(showEdit || showView ? { detailWidth: SKILL_PANEL_WIDTH } : {})}
      onClose={() => navigate({ to: "/skills", search: {} })}
      open={showCreate || showEdit || showView}
    >
      <PageShell
        className="@container"
        description="Skills are how your Bots do a task your way. Write one, teach a Bot by showing it, or review what OpenBot proposes."
        title="Skills"
      >
        {error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(error)}
          </p>
        ) : null}
        {loaded && !writtenKnown ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              [skillList.error, me.error],
              "Couldn't load the skills you wrote. Try again in a moment.",
            )}
          </p>
        ) : null}

        <LearningSharing
          action={
            <Button
              render={(props) =>
                // The personal edition's skills each have a switch per Bot, so a new one is written
                // on the page that leads to those switches. Elsewhere a person's own skill is
                // written in the panel beside the list.
                personal ? (
                  <Link {...props} {...paths.newSkill()} />
                ) : (
                  <Link {...props} search={{ new: true }} to="/skills" />
                )
              }
              size="sm"
              variant="ghost"
            >
              <IconPlus />
              New skill
            </Button>
          }
          afterSkills={workspace}
          heldAbove={heldAbove}
          written={written}
          writtenKnown={writtenKnown}
        />

        <LearningReview heldAbove={heldAbove} />

        {/* Only where OpenBot can run a browser for this person. */}
        {browser.data?.available ? (
          <PageSection title={TEACH_A_BOT}>
            <PageRows>
              <Item render={<Link to="/browser" />} size="sm">
                <ItemMedia variant="icon">
                  <IconChalkboardTeacher />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Record a task</ItemTitle>
                  <ItemDescription>
                    Show a Bot a task once in your browser, and OpenBot turns
                    the steps into a skill.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
          </PageSection>
        ) : null}
      </PageShell>
    </DetailPanel>
  );
}
