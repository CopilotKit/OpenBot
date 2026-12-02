import { RESEARCH_ROLES } from "@openbot/shared/research";
import { useQuery } from "@tanstack/react-query";
import { PageCard } from "@/components/layout/page-shell";
import { toolTitle } from "@/components/skills/skill-tools";
import { appsQueryOptions } from "@/lib/apps/queries";
import type { Skill } from "@/lib/skills/queries";

/**
 * The grey line under a skill's name: who made it, and the command that runs it. Only what the API
 * gives: a skill has an owner and a slug, and no date it was last changed.
 */
export function skillByline(
  skill: Pick<Skill, "ownerUserId" | "slug">,
  me: string | undefined,
  edition: "team" | "personal",
): string {
  const who =
    skill.ownerUserId === null
      ? edition === "personal"
        ? "Written for every Bot"
        : "Written by an admin for everyone"
      : skill.ownerUserId === me
        ? "Written by you"
        : "Written by someone in your organization";
  return `${who} · /${skill.slug}`;
}

const NOT_HERE = "Not available here";

/** The tools a skill names, one entry per app, in the names the tool picker shows. */
function toolGroups(
  refs: string[],
  apps: { title: string; tools: { ref: string; name: string }[] }[] | undefined,
): { title: string; tools: string[] }[] {
  const groups = new Map<string, string[]>();
  const add = (title: string, tool: string) =>
    groups.set(title, [...(groups.get(title) ?? []), tool]);
  for (const ref of refs) {
    const research = RESEARCH_ROLES.find((role) => role.ref === ref);
    if (research) {
      add("Web research", research.label);
      continue;
    }
    const app = apps?.find((each) =>
      each.tools.some((tool) => tool.ref === ref),
    );
    const tool = app?.tools.find((each) => each.ref === ref);
    // A ref no app here offers keeps its raw name, as the tool picker shows it.
    if (app && tool) add(app.title, toolTitle(tool.name));
    else add(NOT_HERE, ref);
  }
  // What no app offers goes last: it is the part that does nothing yet.
  return [...groups]
    .map(([title, tools]) => ({ title, tools }))
    .sort(
      (a, b) => Number(a.title === NOT_HERE) - Number(b.title === NOT_HERE),
    );
}

function SkillToolList({ refs }: { refs: string[] }) {
  const apps = useQuery({ ...appsQueryOptions(), enabled: refs.length > 0 });
  if (refs.length === 0) {
    return <p className="mt-2 text-muted-foreground text-sm">None</p>;
  }
  // Until the apps arrive, nothing: a raw ref would flash and then turn into its name.
  if (apps.isPending) return null;
  return (
    <ul className="mt-2 flex flex-col gap-2 text-sm">
      {toolGroups(refs, apps.data).map((group) => (
        <li key={group.title}>
          <div className="font-medium">{group.title}</div>
          <div className="text-muted-foreground">{group.tools.join(", ")}</div>
        </li>
      ))}
    </ul>
  );
}

/**
 * A skill read, not edited: the tools it needs, then its instructions as text. The form is one click
 * away, behind the host's Edit button.
 *
 * The tools come first in the markup, so in a narrow host (the side panel) they sit right under the
 * heading. Where there is room they move into a small box beside the instructions. The width that
 * decides it is the host's, not the window's: the same skill is drawn in a 400px panel and on a
 * page.
 */
export function SkillOverview({ skill }: { skill: Skill }) {
  return (
    <div className="@container">
      <div className="flex flex-col gap-6 @lg:flex-row-reverse @lg:items-start">
        <PageCard className="@lg:w-48 @lg:shrink-0">
          <h2 className="font-medium text-sm">Tools it needs</h2>
          <SkillToolList refs={skill.tools} />
        </PageCard>
        <section className="min-w-0 flex-1">
          <h2 className="font-medium text-sm">Instructions</h2>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">
            {skill.instructions}
          </p>
        </section>
      </div>
    </div>
  );
}
