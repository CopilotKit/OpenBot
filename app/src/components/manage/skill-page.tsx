import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { IconBolt, IconFileOff, IconPencil } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  BotRows,
  switchedOn,
  useBotCalled,
} from "@/components/manage/bot-switch-rows";
import { PagedBots } from "@/components/manage/paged-bots";
import { DeleteRow } from "@/components/routines/delete-row";
import { SkillAgents } from "@/components/skills/skill-agents";
import { SkillFields } from "@/components/skills/skill-fields";
import {
  SkillFiles,
  SkillOverview,
  skillByline,
} from "@/components/skills/skill-overview";
import { SkillTeamGrantsRow } from "@/components/team-grants/team-grants-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useBotListScope } from "@/lib/agents/list-scope";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import type { SkillChange } from "@/lib/api/generated/model";
import { type SkillFormValues, skillChange } from "@/lib/skills/form";
import {
  changeSkillMutationOptions,
  removeSkillMutationOptions,
} from "@/lib/skills/mutations";
import { type Skill, skillListQueryOptions } from "@/lib/skills/queries";

/**
 * One skill, on a screen of its own: the one way to open a skill someone wrote. Skills in the main
 * menu opens it at `/skills/$slug` (`place="you"`), and Admin at `/admin/skills/$slug`.
 *
 * Read first, as a person reads a skill more often than they change it: who wrote it, its
 * one-liner, the tools it needs and its instructions (`SkillOverview`). Edit opens the form on the
 * same address (`?edit=true`); Cancel and Save come back to the overview, replacing the form in the
 * history so Back doesn't reopen it.
 *
 * Under the overview, which Bots offer it. Where the person manages every Bot's skills (Admin, and
 * the personal edition, where there is one person), each Bot is one row with one switch, as on a
 * tool's page (`plugin-tool-page.tsx`), then Delete. In the team edition's Skills a person puts
 * their own skill on their own Bots only (`SkillAgents`), and a workspace skill is read-only.
 *
 * Editing sends only what the person changed since the form opened (`EditSkillForm`), and leaves the
 * owner alone. The slug is the skill's address, so the command is fixed here (`slugLocked`).
 */
export function SkillPage({
  slug,
  place,
  editing = false,
}: {
  slug: string;
  /** Admin's page, or the main menu's Skills. */
  place: "admin" | "you";
  /** The form, rather than the overview. */
  editing?: boolean;
}) {
  const paths = useManagePaths();
  const me = useQuery(currentUserQueryOptions()).data;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const skillList = useQuery(skillListQueryOptions());
  // Under Admin, every Bot in the organization (lib/agents/list-scope.tsx), a page at a time.
  const scope = useBotListScope();
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const [removing, setRemoving] = useState(false);
  const called = useBotCalled();

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown),
  });
  const changeSkill = useMutation(changeSkillMutationOptions(queryClient));
  const removeSkill = useMutation(removeSkillMutationOptions(queryClient));

  const here =
    place === "admin"
      ? linkOptions({ to: "/admin/skills/$slug", params: { slug } })
      : linkOptions({ to: "/skills/$slug", params: { slug } });
  const back = {
    label: "Skills",
    linkProps:
      place === "admin"
        ? linkOptions({ to: "/admin/skills" })
        : linkOptions({ to: "/skills" }),
  };
  const skill = skillList.data?.find((candidate) => candidate.slug === slug);

  /* Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open. */
  if (skillList.isPending) {
    return (
      <PageShell backButton={back} title="Skill">
        {null}
      </PageShell>
    );
  }

  /* A list that could not be read is not a missing skill: `isPending` goes false on a failure too. */
  if (!skillList.data) {
    return (
      <PageShell backButton={back} title="Skill">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            skillList.error,
            "Couldn't load this skill. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  }

  if (!skill) {
    return (
      <PageShell backButton={back} title="Skill">
        <PageEmpty icon={IconFileOff} title="Skill not found">
          It may have been deleted. Go back to Skills to see the ones there are.
        </PageEmpty>
      </PageShell>
    );
  }

  /* Every Bot's switch and Delete: Admin, or the personal edition's one person. */
  const manages = place === "admin" || paths.edition === "personal";
  const yours = !!me && skill.ownerUserId === me.id;
  const canEdit = manages || yours;

  if (editing && canEdit) {
    return (
      <PageShell
        backButton={{ label: skill.title, linkProps: here }}
        description={`Changes apply the next time someone uses ${skill.title}. Bots that have it keep it.`}
        title="Edit skill"
      >
        <EditSkillForm
          error={changeSkill.error}
          skill={skill}
          onSave={async (change, whole) => {
            // Nothing changed is not a save: back to the overview, as Cancel goes.
            if (Object.keys(change).length > 0) {
              await changeSkill.mutateAsync({
                change,
                whole: { ...whole, global: skill.ownerUserId === null },
              });
              toast.add({ title: "Skill saved", type: "success" });
            }
            // Replaced, so Back from the overview doesn't open the form again.
            await navigate({ ...here, replace: true });
          }}
          cancel={
            <Button
              render={(props) => <Link {...props} {...here} replace />}
              variant="outline"
            >
              Cancel
            </Button>
          }
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      action={
        canEdit ? (
          <Button
            render={(props) => (
              <Link {...props} {...here} search={{ edit: true }} />
            )}
            size="sm"
            variant="outline"
          >
            <IconPencil />
            Edit
          </Button>
        ) : undefined
      }
      backButton={back}
      description={
        <>
          {skill.summary && (
            <span className="block text-foreground">{skill.summary}</span>
          )}
          <span className="block">
            {skillByline(skill, me?.id, paths.edition)}
          </span>
        </>
      }
      title={skill.title}
    >
      <SkillOverview skill={skill} />
      <SkillFiles skill={skill} />

      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}

      {/* Their own skill on their own Bots: what a person may grant in the team edition. */}
      {!manages && yours ? (
        <PageSection title="Bots">
          <SkillAgents grantedTo={skill.grantedTo} slug={skill.slug} />
        </PageSection>
      ) : null}

      {manages ? (
        <>
          <PageSection
            description={
              <>
                Bots with their switch on offer {skill.title} when someone types{" "}
                <code>/</code>.
              </>
            }
            title="Bots"
          >
            {/*
             * A page at a time, by name, with a search that asks the server, and anybody hidden
             * from this person's list who offers it first (`PagedBots`, `grantRoster`). A list that
             * couldn't be read says so; it is not a list of none.
             */}
            <PagedBots
              empty={
                <PageEmpty icon={IconBolt} title="No Bots yet">
                  Create a Bot to offer this skill.
                </PageEmpty>
              }
              holders={skill.grantedTo}
              scope={scope}
            >
              {({ bots, more }) => (
                /*
                 * A row per Bot saying whose it is, each person's copy of one Bot gathered under one
                 * row (`BotRows`): under Admin this is every Bot in the organization, and a list of
                 * names alone drew "General Assistant" once per person.
                 */
                <BotRows
                  bots={bots}
                  copies={(group, partial) =>
                    switchedOn(
                      group,
                      (bot) => skill.grantedTo.includes(bot.id),
                      partial,
                    )
                  }
                  more={more}
                  row={(bot) => {
                    const held = skill.grantedTo.includes(bot.id);
                    return {
                      note: `${bot.hidden ? "Hidden from your roster. " : ""}${
                        held
                          ? "Offers this skill."
                          : "Doesn't offer this skill."
                      }`,
                      /*
                       * Binary and immediate: it takes effect when switched and there is no save.
                       * Disabled only while its own write is in flight, so switching one Bot does not
                       * freeze the rest of the list.
                       */
                      action: (
                        <Switch
                          aria-label={`${called(bot)} offers ${skill.title}`}
                          checked={held}
                          disabled={
                            setGrant.isPending &&
                            setGrant.variables?.agentId === bot.id
                          }
                          onCheckedChange={(next) => {
                            setError(null);
                            setGrant.mutate({
                              agentId: bot.id,
                              granted: next,
                              kind: "skill",
                              ref: skill.slug,
                            });
                          }}
                        />
                      ),
                    };
                  }}
                />
              )}
            </PagedBots>
          </PageSection>

          <PageSection title="Manage">
            <PageRows>
              {paths.edition === "team" && (
                <SkillTeamGrantsRow
                  separator="after"
                  skillId={skill.slug}
                  title={skill.title}
                />
              )}
              <DeleteRow
                title="Delete skill"
                label="Delete skill"
                description="People can’t run this skill anymore, and no Bot offers it."
                onClick={() => setRemoving(true)}
              />
            </PageRows>
          </PageSection>

          <Dialog onOpenChange={setRemoving} open={removing}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete {skill.title}?</DialogTitle>
                <DialogDescription>
                  People can't run it anymore, and no Bot offers it. You can't
                  undo this.
                </DialogDescription>
              </DialogHeader>
              {removeSkill.error ? (
                <p className="text-destructive text-sm" role="alert">
                  {failureSaid(removeSkill.error)}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  onClick={() => setRemoving(false)}
                  size="sm"
                  variant="ghost"
                >
                  Cancel
                </Button>
                <Button
                  disabled={removeSkill.isPending}
                  onClick={() =>
                    removeSkill.mutate(skill.slug, {
                      onSuccess: () => navigate(back.linkProps),
                    })
                  }
                  size="sm"
                  variant="destructive"
                >
                  {removeSkill.isPending ? "Deleting…" : "Delete"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </PageShell>
  );
}

/**
 * Edit skill's form, over the skill as it was when the form opened.
 *
 * Taken once, when the form opened: a refetch landing while it is open neither resets what the person
 * typed nor becomes what a save is compared with. Another tab, a teammate or a Bot may change the
 * skill meanwhile; a save here sends only what the person changed since it opened (`skillChange`), so
 * a new title here never writes this form's old instructions or tools back over theirs.
 */
function EditSkillForm({
  skill,
  error,
  onSave,
  cancel,
}: {
  skill: Skill;
  error: Error | null;
  /** `change` is what the person changed; `whole` is the form, for a server without `updateSkill`. */
  onSave: (change: SkillChange, whole: SkillFormValues) => Promise<void>;
  cancel: React.ReactNode;
}) {
  const [opened] = useState<SkillFormValues>(() => ({
    slug: skill.slug,
    title: skill.title,
    summary: skill.summary ?? "",
    instructions: skill.instructions,
    // A skill written before this field existed opens with nothing ticked.
    tools: skill.tools ?? [],
  }));
  return (
    <SkillFields
      defaultValues={opened}
      error={error}
      onSubmit={(values) => onSave(skillChange(opened, values), values)}
      sections={{ cancel, flush: true }}
      slugLocked
      submitLabel="Save changes"
    />
  );
}
