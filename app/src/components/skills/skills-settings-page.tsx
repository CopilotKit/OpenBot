import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { TEACH_A_BOT } from "@/components/browser/browser-nav-item";
import {
  IconAiMagic,
  IconChalkboardTeacher,
  IconChevronRight,
  IconCloudUpload,
  IconDots,
  IconPlayerRecord,
  IconPlus,
} from "@/components/icons";
import { DetailPanel } from "@/components/layout/detail-panel";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { PluginsPage } from "@/components/plugins/plugins-page";
import { ByBotSection } from "@/components/settings/by-bot-section";
import { CommandRow } from "@/components/settings/command-row";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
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
import { useLearningOffered } from "@/lib/learning/queries";
import {
  type Failure,
  failureSaid,
  isHeld,
  loadFailure,
} from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { removeSkillMutationOptions } from "@/lib/skills/mutations";
import {
  type Skill,
  type SkillOrigin,
  skillListQueryOptions,
  skillOrigin,
} from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { NewSkill } from "./new-skill";
import { useSkillUpload } from "./skill-upload";

/** The mark beside a skill's title on the list: how it was made. */
const ORIGIN_MARK: Record<SkillOrigin, string> = {
  written: "Written",
  uploaded: "Uploaded",
  imported: "Imported",
};

/**
 * Skills: the one page, for every Bot, that answers "what does it know how to do?", in the main
 * menu. It was Capabilities → Skills, Settings → Skills, and Settings → Learning.
 *
 * 1. Your skills: one list of the skills that are yours, each marked with how it was made. Every
 *    skill someone wrote opens its own screen, read first, with Edit for the form
 *    (`/skills/$slug`); learned ones open their dialog and keep the team edition's sharing switches
 *    (`LearningSharing`).
 * 2. Teach a Bot: record a task.
 * 3. Proposed skills: review what OpenBot suggests.
 * 4. Organization skills, team edition only: the admin's. Each opens the same screen, with no Edit.
 * 5. Who else's Bots use your skills, team edition only: after the lists, so both are read first.
 *
 * Where the organization has no Learning (`learning` on the deployment), 2, 3, 5 and the learned
 * skills in 1 aren't there at all: Your skills lists what the person wrote.
 *
 * Writing a new skill in the team edition is a search parameter, as it was on Capabilities, so the
 * list stays behind the panel and the panel is linkable and closed by Back.
 */
export function SkillsSettingsPage({ creating }: { creating: boolean }) {
  const navigate = useNavigate();
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  const skillList = useQuery(skillListQueryOptions());
  const me = useQuery(currentUserQueryOptions());
  const drawn = useRedesignDrawn();
  const browser = useQuery(browserStateQueryOptions());
  // Where the organization has no Learning: no Learning section, no learned skills, no teaching.
  const learning = useLearningOffered();
  const { data: agents } = useQuery(agentListQueryOptions());
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const removeSkill = useMutation({
    ...removeSkillMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown),
    onSuccess: () => setError(null),
  });

  const upload = useSkillUpload();
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();

  // not a gate: the page draws its failure from `.error`, which is cleared while a read is asked again.
  const loaded = !skillList.isPending && !me.isPending;
  /** Both reads answered, so `written` is the whole truth and an empty list means none. */
  const writtenKnown = skillList.data !== undefined && me.data !== undefined;
  /*
   * OpenBot holding off (a move, or the database out of reach) is said once, here, for the page:
   * the sections below read from the same organization, and said it two more times.
   */
  const heldAbove =
    loaded && !writtenKnown && isHeld([skillList.error, me.error]);
  const skills = (skillList.data ?? []).filter((skill) =>
    `${skill.title} ${skill.slug} ${skill.summary ?? ""}`
      .toLocaleLowerCase()
      .includes(query),
  );
  /*
   * The server has already left out skills this person may not see. Theirs are the ones they own;
   * the ownerless ones are written for every Bot: the admin's in the team edition, and in the
   * personal edition the one person's too.
   */
  const mine = skills.filter((skill) => skill.ownerUserId === me.data?.id);
  const everyBot = skills.filter((skill) => skill.ownerUserId === null);

  // The new design marks each skill with its glyph.
  const glyph = drawn ? (
    <ItemMedia variant="icon">
      <IconAiMagic />
    </ItemMedia>
  ) : null;

  const writtenRow = (skill: Skill) => (
    <Item data-row="skill" size="sm">
      {glyph}
      {/*
       * The name and summary open the skill's screen. The menu sits beside that link, not inside
       * it, so the row can't be one link through `render`, and has no chevron: a chevron outside
       * the link would open nothing.
       */}
      <Link
        className="min-w-0 flex-1"
        params={{ slug: skill.slug }}
        to="/skills/$slug"
      >
        <ItemContent>
          <ItemTitle>
            {skill.title}
            <SkillMark>{ORIGIN_MARK[skillOrigin(skill)]}</SkillMark>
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
                    to: "/skills/$slug",
                    params: { slug: skill.slug },
                    search: { edit: true },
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
      <Item
        data-row="skill"
        render={<Link {...paths.skill(skill.slug)} />}
        size="sm"
      >
        {glyph}
        <ItemContent>
          <ItemTitle>
            {skill.title}
            <SkillMark>{ORIGIN_MARK[skillOrigin(skill)]}</SkillMark>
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
   * edit it, delete it or choose which Bots carry it. Each opens its screen to be read. Hidden
   * when there are none.
   */
  const workspace =
    !personal && everyBot.length > 0 ? (
      <PageSection
        description="An admin writes these for everyone and picks which Bots use them."
        title="Organization skills"
      >
        <PageRows>
          {everyBot.map((skill, index) => (
            <StaggerItem index={index} key={skill.id}>
              <Item
                data-row="skill"
                render={
                  <Link params={{ slug: skill.slug }} to="/skills/$slug" />
                }
                size="sm"
              >
                {glyph}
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

  /*
   * Teach a Bot, today's flow (`/browser`): there only where it is today, where the organization has
   * Learning and OpenBot can run a browser for the person. Nothing new is offered here.
   */
  const teachable = learning && browser.data?.available === true;
  const teach =
    drawn && teachable && !query ? (
      <PageSection>
        <PageRows>
          <SettingsLinkRow
            description="Show a Bot a task once in your browser."
            icon={IconPlayerRecord}
            link={{ to: "/browser" }}
            row="teach"
            title={TEACH_A_BOT}
          />
        </PageRows>
      </PageSection>
    ) : null;

  /*
   * The new design's adding, as rows under the skills rather than the toolbar's Add skill menu: the
   * same two choices, New skill (today's form) and Upload skill (today's file picker).
   */
  const commands = drawn ? (
    <PageRows>
      <CommandRow
        icon={IconPlus}
        link={
          personal ? paths.newSkill() : { to: "/skills", search: { new: true } }
        }
        row="new-skill"
      >
        New skill
      </CommandRow>
      <Separator />
      <CommandRow
        disabled={upload.pending}
        icon={IconCloudUpload}
        onClick={upload.pick}
        row="upload-skill"
      >
        {upload.pending ? "Uploading…" : "Upload skill"}
      </CommandRow>
    </PageRows>
  ) : null;

  return (
    <DetailPanel
      detail={creating ? <NewSkill /> : null}
      onClose={() => navigate({ to: "/skills", search: {} })}
      open={creating}
    >
      <PluginsPage
        active="skills"
        add={
          <>
            <DropdownMenuItem
              render={
                personal ? (
                  <Link {...paths.newSkill()} />
                ) : (
                  <Link search={{ new: true }} to="/skills" />
                )
              }
            >
              New skill
            </DropdownMenuItem>
            <DropdownMenuItem disabled={upload.pending} onClick={upload.pick}>
              {upload.pending ? "Uploading…" : "Upload skill"}
            </DropdownMenuItem>
          </>
        }
        onSearch={setSearch}
        search={search}
      >
        {upload.input}
        {upload.notice}
        {teach}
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
          afterSkills={
            <>
              {learning && !query ? (
                <PageSection title="Learning">
                  {/* The new design draws it as Teach a Bot, at the top (`teach`). */}
                  {!drawn && teachable && (
                    <PageRows>
                      <Item render={<Link to="/browser" />} size="sm">
                        <ItemMedia variant="icon">
                          <IconChalkboardTeacher />
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle>Record a task</ItemTitle>
                          <ItemDescription>
                            Show a Bot a task once in your browser. When
                            Learning is on, OpenBot automatically checks your
                            recording for skills.
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <IconChevronRight className="size-4 text-muted-foreground" />
                        </ItemActions>
                      </Item>
                    </PageRows>
                  )}
                  <LearningReview heldAbove={heldAbove} />
                </PageSection>
              ) : null}
              {workspace}
              {/* The new design: each Bot with skills of its own, opening its Skills page. */}
              {/*
               * The new design: every Bot with the skills it has, its own and the organization's
               * (the design counts both), as its Skills page's "Skills it has" lists them: from the
               * one skill list, never a read per Bot (a Bot's grants are large).
               */}
              {drawn && !query ? (
                <ByBotSection
                  count={(bot) =>
                    skillList.data?.filter((skill) =>
                      skill.grantedTo.includes(bot.id),
                    ).length
                  }
                  link={(bot) => ({
                    to: "/bots/$agentId/skills",
                    params: { agentId: bot.id },
                  })}
                />
              ) : null}
            </>
          }
          // The new design's "Every Bot": the skills the person's Bots can use, then adding one.
          commands={commands}
          heldAbove={heldAbove}
          search={query}
          title={drawn ? "Every Bot" : "Your skills"}
          written={written}
          writtenKnown={writtenKnown}
        />
      </PluginsPage>
    </DetailPanel>
  );
}
