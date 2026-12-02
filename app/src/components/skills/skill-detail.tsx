import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconPencil } from "@/components/icons";
import { SkillOverview, skillByline } from "@/components/skills/skill-overview";
import { Button } from "@/components/ui/button";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { skillListQueryOptions } from "@/lib/skills/queries";

/**
 * One skill, read first, in the panel beside the Skills list: its name, who wrote it, its one-liner,
 * the tools it needs and its instructions. Edit opens the form (`EditSkill`) for a skill that is
 * yours. A workspace skill is an admin's, so it has no Edit.
 */
export function SkillDetail({ slug }: { slug: string }) {
  const paths = useManagePaths();
  const { data, error, isPending } = useQuery(skillListQueryOptions());
  const me = useQuery(currentUserQueryOptions()).data;
  const skill = data?.find((candidate) => candidate.slug === slug);

  /* Nothing while it loads. "Missing" and "not yet arrived" must not read the same. */
  if (isPending) return null;

  if (!data) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            error,
            "Couldn't load this skill. Try again in a moment.",
          )}
        </p>
      </div>
    );
  }

  if (!skill) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        <p className="text-muted-foreground text-sm">
          This skill was deleted, or you can't see it.
        </p>
      </div>
    );
  }

  const yours = !!me && skill.ownerUserId === me.id;
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
      <header>
        <div className="flex items-start justify-between gap-4">
          <h1 className="min-w-0 break-words font-semibold text-2xl">
            {skill.title}
          </h1>
          {yours ? (
            <Button
              render={(props) => (
                <Link {...props} search={{ edit: skill.slug }} to="/skills" />
              )}
              size="sm"
              variant="outline"
            >
              <IconPencil />
              Edit
            </Button>
          ) : null}
        </div>
        <p className="mt-1 text-muted-foreground text-sm">
          {skillByline(skill, me?.id, paths.edition)}
        </p>
        {skill.summary ? <p className="mt-4 text-sm">{skill.summary}</p> : null}
      </header>
      <SkillOverview skill={skill} />
    </div>
  );
}
