import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  IconBolt,
  IconChevronRight,
  IconFileOff,
  IconPencil,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SkillAgents } from "@/components/skills/skill-agents";
import { SkillFields } from "@/components/skills/skill-fields";
import { SkillOverview, skillByline } from "@/components/skills/skill-overview";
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
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { grantRoster } from "@/lib/agents/grant-roster";
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import {
  removeSkillMutationOptions,
  saveSkillMutationOptions,
} from "@/lib/skills/mutations";
import { skillListQueryOptions } from "@/lib/skills/queries";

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
 * Editing saves the same way creating does: `replaceSkill` writes under the slug and leaves the
 * owner alone, so the command is fixed here (`slugLocked`).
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
  // Under Admin, every Bot in the organization (lib/agents/list-scope.tsx).
  const scope = useBotListScope();
  const roster = useQuery(agentListQueryOptions(false, scope));
  const agents = roster.data;
  /* The ones this person has hidden, so a grant one of them holds still has its switch here. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true, scope));
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const [removing, setRemoving] = useState(false);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown),
  });
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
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

  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: skill.grantedTo,
  });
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
        <SkillFields
          defaultValues={{
            slug: skill.slug,
            title: skill.title,
            summary: skill.summary ?? "",
            instructions: skill.instructions,
            // A skill written before this field existed opens with nothing ticked.
            tools: skill.tools ?? [],
          }}
          error={saveSkill.error}
          onSubmit={async (values) => {
            await saveSkill.mutateAsync({
              ...values,
              global: skill.ownerUserId === null,
            });
            toast.add({ title: "Skill saved", type: "success" });
            // Replaced, so Back from the overview doesn't open the form again.
            await navigate({ ...here, replace: true });
          }}
          sections={{
            cancel: (
              <Button
                render={(props) => <Link {...props} {...here} replace />}
                variant="outline"
              >
                Cancel
              </Button>
            ),
            flush: true,
          }}
          slugLocked
          submitLabel="Save changes"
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
      className="[&_[data-slot=page-section-title]]:text-lg [&_[data-slot=page-section-title]]:font-semibold"
      description={skillByline(skill, me?.id, paths.edition)}
      title={skill.title}
    >
      {/* The one-liner and the overview: two blocks of one group, 12px apart (the Rhythm table). */}
      <div className="flex flex-col gap-3">
        {skill.summary ? <p className="text-sm">{skill.summary}</p> : null}
        <SkillOverview skill={skill} />
      </div>

      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}

      {/* Their own skill on their own Bots: what a person may grant in the team edition. */}
      {!manages && yours ? (
        <PageSection className="border-t pt-4" title="Bots">
          <SkillAgents grantedTo={skill.grantedTo} slug={skill.slug} />
        </PageSection>
      ) : null}

      {manages ? (
        <>
          <PageSection
            className="border-t pt-4"
            description={
              <>
                Bots with their switch on offer {skill.title} when someone types{" "}
                <code>/</code>.
              </>
            }
            title="Bots"
          >
            {/* A roster that couldn't be read is not a roster of none. */}
            {agents === undefined && roster.error ? (
              <p className="mt-4 text-destructive text-sm" role="alert">
                {loadFailure(
                  roster.error,
                  "Couldn't load your Bots. Try again in a moment.",
                )}
              </p>
            ) : null}
            {bots.length === 0 ? (
              agents === undefined ? null : (
                <PageEmpty icon={IconBolt} title="No Bots yet">
                  Create a Bot to offer this skill.
                </PageEmpty>
              )
            ) : (
              <PageRows>
                {bots.map((bot, index) => {
                  const held = skill.grantedTo.includes(bot.id);
                  return (
                    <div key={bot.id}>
                      <Item size="sm">
                        <ItemContent>
                          <ItemTitle>{bot.name}</ItemTitle>
                          <ItemDescription>
                            {bot.hidden ? "Hidden from your roster. " : ""}
                            {held
                              ? "Offers this skill."
                              : "Doesn't offer this skill."}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          {/*
                           * Binary and immediate: it takes effect when switched and there is no save.
                           * Disabled only while its own write is in flight, so switching one Bot does
                           * not freeze the rest of the list.
                           */}
                          <Switch
                            aria-label={`${bot.name} offers ${skill.title}`}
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
                        </ItemActions>
                      </Item>
                      {index !== bots.length - 1 && <Separator />}
                    </div>
                  );
                })}
              </PageRows>
            )}
          </PageSection>

          {/* A row that opens the confirmation, as deleting a Bot is on its own page. */}
          <PageSection className="border-t pt-4" title="Manage">
            <PageRows>
              {/* Teams are the team edition's: with one person there is nobody to grant a skill to. */}
              {paths.edition === "team" ? (
                <SkillTeamGrantsRow
                  separator="after"
                  skillId={skill.slug}
                  title={skill.title}
                />
              ) : null}
              <Item
                render={
                  <button onClick={() => setRemoving(true)} type="button" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>Delete</ItemTitle>
                  <ItemDescription>
                    People can't run it any more, and no Bot offers it. You
                    can't undo this.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
          </PageSection>

          <Dialog onOpenChange={setRemoving} open={removing}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete {skill.title}?</DialogTitle>
                <DialogDescription>
                  People can't run it any more, and no Bot offers it. You can't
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
