import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import { IconChevronRight, IconFileText, IconPlus } from "@/components/icons";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { reachWords, useRosterGlance } from "@/components/manage/paged-bots";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { grantRoster } from "@/lib/agents/grant-roster";
import { useBotListScope } from "@/lib/agents/list-scope";
import { loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { skillListQueryOptions } from "@/lib/skills/queries";

/**
 * The deployment's skills: named instructions a person invokes with `/` and a Bot follows.
 *
 * Its own screen rather than a tab on Plugins, because a skill is not a connector. It adds no
 * capability at all: it can only ask a Bot to use tools that Bot was already granted, and every one
 * of those calls is still decided, policy-checked and audited. That is why anybody may write one for
 * themselves on their own Skills page, while adding an MCP server stays an administrator's decision.
 *
 * A list of rows that each open the skill's own page (`skill-page.tsx`), as Plugins does for its
 * tools. Each row used to carry a chip for every Bot and a Remove button, so at a few Bots the
 * skill's own name lost the fight for attention. Writing one is its own page too
 * (`new-skill-page.tsx`).
 */
export function SkillsPage() {
  const paths = useManagePaths();
  const skillList = useQuery(skillListQueryOptions());
  /*
   * Under Admin, every Bot in the organization (lib/agents/list-scope.tsx), which can be tens of
   * thousands: only the first page is read, which in most organizations holds them all.
   */
  const roster = useRosterGlance(useBotListScope());

  const skills = skillList.data ?? [];
  // The empty state's; the page's own is `PageAddButton`, so the page has one filled button.
  const newSkill = () => (
    <Button
      render={(props) => <Link {...props} {...paths.newSkill()} />}
      size="sm"
      variant="outline"
    >
      <IconPlus />
      New skill
    </Button>
  );

  return (
    <PageShell
      action={<PageAddButton link={paths.newSkill()}>New skill</PageAddButton>}
      description="Write instructions a Bot follows when someone picks a skill from the / menu. A skill only uses what a Bot can already do, and you choose which Bots offer it."
      title="Skills"
    >
      {/* One section, so no title: the page title already names it. */}
      <PageSection>
        {/* A read that failed says so; `isPending` goes false on it too, and it is not "none". */}
        {skillList.isPending ? null : !skillList.data ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              skillList.error,
              "Couldn't load skills. Try again in a moment.",
            )}
          </p>
        ) : skills.length === 0 ? (
          <PageEmpty
            action={newSkill()}
            icon={IconFileText}
            title="No skills yet"
          >
            Write one, then choose which Bots offer it.
          </PageEmpty>
        ) : (
          <PageRows>
            {skills.map((skill, index) => {
              /*
               * Counted over the same Bots the skill's page draws a switch for, so the number here
               * and the switches there always agree. See `grantRoster` for why hidden holders count.
               * Where there are more Bots than one page, the total isn't known without reading them
               * all, so it says how many offer it: "12 Bots".
               */
              const whole = roster.whole;
              const bots = whole
                ? grantRoster({
                    roster: whole.shown,
                    hidden: whole.hidden,
                    holders: skill.grantedTo,
                  })
                : null;
              const reach = roster.pending
                ? null
                : bots
                  ? reachWords(
                      bots.filter((bot) => skill.grantedTo.includes(bot.id))
                        .length,
                      bots.length,
                    )
                  : reachWords(skill.grantedTo.length, null);
              return (
                <React.Fragment key={skill.slug}>
                  {/* A real link with no children: children passed to `render` replace the row's own. */}
                  <Item
                    render={<Link {...paths.skill(skill.slug)} />}
                    size="sm"
                  >
                    <ItemContent>
                      <ItemTitle>{skill.title}</ItemTitle>
                      {/*
                       * The name and what it is for. Not the command: the `/` menu finds a skill by
                       * its name, so the command is the skill's key rather than something to read.
                       */}
                      {skill.summary ? (
                        <ItemDescription>{skill.summary}</ItemDescription>
                      ) : null}
                    </ItemContent>
                    <ItemActions>
                      {reach ? (
                        <span className="text-muted-foreground text-xs">
                          {reach}
                        </span>
                      ) : null}
                      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                  {index !== skills.length - 1 && <Separator />}
                </React.Fragment>
              );
            })}
          </PageRows>
        )}
      </PageSection>
    </PageShell>
  );
}
