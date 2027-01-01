import { isDeclaredTool } from "@openbot/shared/app-tool-aliases";
import { appKey } from "@openbot/shared/audit-filters";
import { RESEARCH_ROLES } from "@openbot/shared/research";
import { useQuery } from "@tanstack/react-query";
import { IconFile, IconFileText, IconTool } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { GithubMark, PluginLogo } from "@/components/plugins/plugin-logo";
import { toolTitle } from "@/components/skills/skill-tools";
import { Card, CardTitle } from "@/components/ui/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { appsQueryOptions } from "@/lib/apps/queries";
import { fileSize } from "@/lib/computers/sent-file";
import { toolName } from "@/lib/plugins/tool-words";
import { type Skill, skillFiles, skillOrigin } from "@/lib/skills/queries";

/**
 * The grey line under a skill's name: who made it, and the command that runs it. Only what the API
 * gives: a skill has an owner and a slug, and no date it was last changed.
 */
export function skillByline(
  skill: Pick<Skill, "ownerUserId" | "slug" | "importedFrom">,
  me: string | undefined,
  edition: "team" | "personal",
): string {
  // Said as the row's mark says it on the Skills page: Written, Uploaded or Imported.
  const made = {
    written: "Written",
    uploaded: "Uploaded",
    imported: "Imported",
  }[skillOrigin(skill)];
  const who =
    skill.ownerUserId === null
      ? edition === "personal"
        ? `${made} for every Bot`
        : `${made} by an admin for everyone`
      : skill.ownerUserId === me
        ? `${made} by you`
        : `${made} by someone in your organization`;
  return `${who} · /${skill.slug}`;
}

/**
 * The files an uploaded or imported skill came with, SKILL.md first, each with its size. Read-only
 * rows: the files are changed by uploading the skill again. Nothing for a skill written here.
 */
export function SkillFiles({ skill }: { skill: Skill }) {
  const files = skillFiles(skill);
  if (files.length === 0) return null;
  return (
    <PageSection
      description={`Bots that use this skill find these files on their computer in skills/${skill.slug}/.`}
      title="Files"
    >
      <PageRows>
        {files.map((file, index) => (
          <div key={file.path}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                {file.path === "SKILL.md" ? <IconFileText /> : <IconFile />}
              </ItemMedia>
              <ItemContent>
                <ItemTitle className="line-clamp-none break-all">
                  {file.path}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm tabular-nums">
                  {fileSize(file.bytes)}
                </span>
              </ItemActions>
            </Item>
          </div>
        ))}
      </PageRows>
    </PageSection>
  );
}

type ToolGroup = { title: string; tools: string[] };

/**
 * The tools a skill names, one entry per app, in the names the tool picker shows. A ref no app here
 * offers is named from the ref itself (`acme-wiki/search_pages` is Acme wiki, Search pages) and kept
 * apart: it does nothing until that app is connected.
 */
function toolGroups(
  refs: string[],
  apps: { title: string; tools: { ref: string; name: string }[] }[] | undefined,
): { connected: ToolGroup[]; missing: ToolGroup[] } {
  const connected = new Map<string, string[]>();
  const missing = new Map<string, string[]>();
  const add = (groups: Map<string, string[]>, title: string, tool: string) =>
    groups.set(title, [...(groups.get(title) ?? []), tool]);
  for (const ref of refs) {
    const research = RESEARCH_ROLES.find((role) => role.ref === ref);
    if (research) {
      add(connected, "Web research", research.label);
      continue;
    }
    // Under any connector's name, as the server loads it (`@openbot/shared/app-tool-aliases`).
    const app = apps?.find((each) =>
      each.tools.some((tool) => isDeclaredTool(ref, tool.ref)),
    );
    const tool = app?.tools.find((each) => isDeclaredTool(ref, each.ref));
    const split = ref.indexOf("/");
    const key = split === -1 ? ref : ref.slice(0, split);
    // In the words every list of an app's tools uses: "Send email", not "GMAIL SEND EMAIL".
    if (app && tool) {
      // Named by the tool it matched, which may be another connector's: its own server's words.
      const own = tool.ref.slice(0, Math.max(tool.ref.indexOf("/"), 0));
      add(connected, app.title, toolName(own || key, tool.name));
      continue;
    }
    add(
      missing,
      toolTitle(key),
      split === -1 ? "" : toolName(key, ref.slice(split + 1)),
    );
  }
  const list = (groups: Map<string, string[]>) =>
    [...groups].map(([title, tools]) => ({
      title,
      tools: [...new Set(tools.filter(Boolean))],
    }));
  return { connected: list(connected), missing: list(missing) };
}

function ToolGroups({ groups }: { groups: ToolGroup[] }) {
  return (
    <ul className="mt-2 flex flex-col gap-2 text-sm">
      {groups.map((group) => {
        const vendor = appKey(group.title);
        return (
          <li key={group.title}>
            <div className="flex items-center gap-2 font-medium">
              {/* The mark fits its 20px box: a loaded one was 24px and spilled past it. */}
              <span
                aria-hidden="true"
                className="flex size-5 shrink-0 items-center justify-center [&>img]:size-5"
              >
                <PluginLogo
                  appId={vendor}
                  logo={vendor === "github" ? GithubMark : undefined}
                  name={group.title}
                />
              </span>
              {vendor === "googledrive" ? "Google Drive" : group.title}
            </div>
            {group.tools.length > 0 && (
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {group.tools.map((tool) => (
                  <li key={tool} className="flex items-baseline gap-2">
                    <IconTool
                      aria-hidden="true"
                      className="size-3.5 shrink-0 self-start mt-1"
                    />
                    <span>{tool}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function SkillToolList({ refs }: { refs: string[] }) {
  const apps = useQuery({ ...appsQueryOptions(), enabled: refs.length > 0 });
  if (refs.length === 0) {
    return <p className="mt-2 text-muted-foreground text-sm">None</p>;
  }
  // Until the apps arrive, nothing: an app would flash as not connected and then move.
  if (apps.isPending) return null;
  const { connected, missing } = toolGroups(refs, apps.data);
  return (
    <>
      {connected.length > 0 ? <ToolGroups groups={connected} /> : null}
      {/* Last: the part that does nothing yet. */}
      {missing.length > 0 ? (
        <>
          <h3 className="mt-4 text-muted-foreground text-xs">
            Connectors unavailable
          </h3>
          <ToolGroups groups={missing} />
        </>
      ) : null}
    </>
  );
}

/**
 * A skill read, not edited: the tools it needs, then its instructions as text. The form is one click
 * away, behind the host's Edit button.
 *
 * The tools come first in the markup, so on a narrow window they sit right under the heading.
 * From `@2xl` they move into a small box beside the instructions, which keep most of the width.
 */
export function SkillOverview({ skill }: { skill: Skill }) {
  return (
    <div className="@container">
      <Card className="flex flex-col overflow-hidden @2xl:flex-row-reverse">
        <section className="min-w-0 border-b bg-muted p-4 @2xl:w-56 @2xl:shrink-0 @2xl:border-b-0 @2xl:border-l">
          <CardTitle>
            <h2>Tools it needs</h2>
          </CardTitle>
          <SkillToolList refs={skill.tools} />
        </section>
        <section className="min-w-0 flex-1 p-4">
          <CardTitle>
            <h2>Instructions</h2>
          </CardTitle>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">
            {skill.instructions}
          </p>
        </section>
      </Card>
    </div>
  );
}
