import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { IconPlus } from "@/components/icons";
import { Card } from "@/components/ui/card";
import { agentQueryOptions } from "@/lib/agents/queries";
import { canEditBot } from "@/lib/bot-admin/can-edit";
import {
  type BotDeterminedFolder,
  botDeterminedQueryOptions,
} from "@/lib/bot-determined/queries";
import { loadFailure } from "@/lib/load-failure";
import { InstructionsFileView, SkillFileView } from "./determined-files";
import type { FileTreeNode, FileTreeRoot } from "./file-tree";
import { FileTree } from "./file-tree";
import { NewSkillForm } from "./new-skill";

const DETERMINED = "determined";
/** INSTRUCTIONS.md's place in the tree, which a link opens with `?file=`. */
export const INSTRUCTIONS = `${DETERMINED}/INSTRUCTIONS.md`;
const SKILLS = `${DETERMINED}/skills`;

/** Where a skill's file sits in the tree. */
export function skillFilePath(slug: string, file: string) {
  return `${SKILLS}/${slug}/${file}`;
}

/**
 * The rows of determined/: INSTRUCTIONS.md first, then skills/ with one folder per skill, SKILL.md
 * first and its other files after it, with a folder for each folder inside the skill.
 */
export function determinedNodes(folder: BotDeterminedFolder): FileTreeNode[] {
  const nodes: FileTreeNode[] = [{ path: INSTRUCTIONS, kind: "file" }];
  if (folder.skills.length === 0) return nodes;
  nodes.push({ path: SKILLS, kind: "folder" });
  for (const skill of folder.skills) {
    const base = `${SKILLS}/${skill.slug}`;
    const folders = new Set<string>();
    nodes.push({ path: base, kind: "folder" });
    const files = [...skill.files].sort((a, b) =>
      a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : 0,
    );
    for (const file of files) {
      const steps = file.path.split("/");
      for (let at = 1; at < steps.length; at++) {
        const inner = `${base}/${steps.slice(0, at).join("/")}`;
        if (!folders.has(inner)) {
          folders.add(inner);
          nodes.push({ path: inner, kind: "folder" });
        }
      }
      nodes.push({ path: `${base}/${file.path}`, kind: "file" });
    }
  }
  return nodes;
}

/** The skill and file a path of determined/skills/ names, or null. */
function skillFileAt(folder: BotDeterminedFolder, path: string) {
  if (!path.startsWith(`${SKILLS}/`)) return null;
  for (const skill of folder.skills) {
    const base = `${SKILLS}/${skill.slug}/`;
    if (!path.startsWith(base)) continue;
    const file = skill.files.find(
      (one) => one.path === path.slice(base.length),
    );
    if (file) return { skill, file };
  }
  return null;
}

/** The file a tree opens with: the first file of the first root that has one. */
function firstFile(roots: readonly FileTreeRoot[]): string | undefined {
  for (const root of roots)
    for (const node of root.nodes) if (node.kind === "file") return node.path;
  return undefined;
}

/**
 * A Bot's Instructions & skills (Bot Admin), as the prototype lays it out: a tree on the left with
 * determined/ (INSTRUCTIONS.md and the skills Bot admins wrote) and any `extraRoots` after it
 * (learned/, from slice 9), and the open file on the right.
 *
 * The open file is in the address (`?file=`), so it can be linked to and survives a reload. A file
 * that isn't there any more (a skill copied under a new slug by its first edit) opens the first file.
 */
export function InstructionsSkillsTab({
  botId,
  extraRoots = [],
}: {
  botId: string;
  extraRoots?: FileTreeRoot[];
}) {
  const determined = useQuery(botDeterminedQueryOptions(botId));
  // Who may change the files is the server's verdict on the Bot (slice 0's viewerAccess): a User
  // reads them, with no Edit, Delete or New skill.
  const editable = canEditBot(useQuery(agentQueryOptions(botId)).data);
  const search = useSearch({ strict: false }) as { file?: string };
  const navigate = useNavigate();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const select = (path: string) => {
    setCreating(false);
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        file: path,
      }),
      replace: true,
    });
  };
  const toggle = (path: string) =>
    setClosed((was) => {
      const next = new Set(was);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  if (determined.isPending) return null;
  if (determined.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          determined.error,
          "Couldn't load this Bot's instructions and skills. Try again in a moment.",
        )}
      </p>
    );

  const folder = determined.data;
  const determinedRoot: FileTreeRoot = {
    id: DETERMINED,
    name: DETERMINED,
    count:
      1 + folder.skills.reduce((all, skill) => all + skill.files.length, 0),
    nodes: determinedNodes(folder),
    renderFile: (path) => {
      if (path === INSTRUCTIONS)
        return (
          <InstructionsFileView
            botId={botId}
            editable={editable}
            instructions={folder.instructions}
            key={path}
            path={path}
          />
        );
      const found = skillFileAt(folder, path);
      return found ? (
        <SkillFileView
          botId={botId}
          editable={editable}
          file={found.file}
          key={path}
          onMoved={(slug, file) =>
            select(skillFilePath(slug, file ?? "SKILL.md"))
          }
          path={path}
          skill={found.skill}
        />
      ) : null;
    },
  };
  const roots = [determinedRoot, ...extraRoots];
  const owner = (path: string | undefined) =>
    path === undefined
      ? undefined
      : roots.find((root) =>
          root.nodes.some((node) => node.kind === "file" && node.path === path),
        );
  const asked = search.file;
  const open = owner(asked) ? asked : firstFile(roots);
  const openRoot = owner(open);

  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-prose text-muted-foreground text-sm">
        Written by Bot admins and used for everyone who talks to this Bot. Each
        skill folder holds the instructions for one job, plus any files it
        needs.
      </p>
      <Card className="flex min-h-128 flex-wrap overflow-hidden">
        <FileTree
          closed={closed}
          footer={
            !editable ? null : (
              <button
                className="mt-2 flex min-h-9 items-center gap-1.5 rounded-md border-border border-t px-2 text-left font-medium text-primary text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
                onClick={() => setCreating(true)}
                type="button"
              >
                <IconPlus aria-hidden className="size-3.5" />
                New skill in determined/
              </button>
            )
          }
          label="Instructions and skills"
          onSelect={select}
          onToggle={toggle}
          roots={roots}
          selected={creating ? undefined : open}
        />
        <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-3 p-5">
          {creating && editable ? (
            <NewSkillForm
              botId={botId}
              onCancel={() => setCreating(false)}
              onCreated={(slug) => select(skillFilePath(slug, "SKILL.md"))}
            />
          ) : open && openRoot ? (
            openRoot.renderFile(open)
          ) : null}
        </div>
      </Card>
    </div>
  );
}
