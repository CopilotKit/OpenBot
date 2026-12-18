import { formatDate } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type {
  FileTreeNode,
  FileTreeRoot,
} from "@/components/bot-admin/instructions-skills/file-tree";
import { FileHeader } from "@/components/bot-admin/instructions-skills/file-viewer";
import { Button } from "@/components/ui/button";
import { MetaLine } from "@/components/meta-line";
import { Textarea } from "@/components/ui/textarea";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  editBotLearnedSkillMutationOptions,
  forgetBotLearnedSkillMutationOptions,
  moveBotLearnedSkillMutationOptions,
} from "@/lib/bot-admin/learned/mutations";
import {
  botLearnedQueryOptions,
  botLearnedSkillQueryOptions,
  type LearnedScope,
  type LearnedSkillSummary,
  type LearnedSource,
} from "@/lib/bot-admin/learned/queries";
import { codeLanguageOf, fencedCode } from "@/lib/channels/file-preview";
import { readableSkillBody } from "@/lib/learning/display";
import { failureSaid } from "@/lib/load-failure";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import { queryClient } from "@/query-client";

/** Where a file of learned/ lives: which skill, in which part, and its path inside the skill. */
type LearnedEntry = {
  scope: LearnedScope;
  skillName: string;
  file: string;
  binary: boolean;
};

const ROOT = "learned";
const GLOBAL = `${ROOT}/global`;
const PER_USER = `${ROOT}/per-user`;

/**
 * The folder a person's own learned skills sit in under per-user/: theirs, by name, as the prototype
 * names one ("per-user/maya-chen"). It is only ever the caller's own; nobody sees anyone else's.
 */
export function personalFolderName(
  person: { name?: string | null; email: string } | null | undefined,
): string {
  const named = (person?.name ?? "").trim() || person?.email.split("@")[0];
  const slug = (named ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "you";
}

/**
 * The rows of learned/ and what each file is, from what the server listed. Skill names are kept as
 * Learning published them, so a name with spaces is its own folder and maps back to the skill exactly.
 * A file inside a folder of its skill ("refs/msa.pdf") gets a row for each folder on its way.
 */
export function learnedTree(
  learned: { global: LearnedSkillSummary[]; personal: LearnedSkillSummary[] },
  personalFolder: string,
): { nodes: FileTreeNode[]; entries: Map<string, LearnedEntry> } {
  const nodes: FileTreeNode[] = [];
  const entries = new Map<string, LearnedEntry>();
  const folders = new Set<string>();
  const folder = (path: string) => {
    if (folders.has(path)) return;
    folders.add(path);
    nodes.push({ path, kind: "folder" });
  };
  const add = (
    base: string,
    scope: LearnedScope,
    skills: LearnedSkillSummary[],
  ) => {
    if (skills.length === 0) return;
    const parts = base.split("/");
    for (let i = 2; i <= parts.length; i++) folder(parts.slice(0, i).join("/"));
    for (const skill of skills) {
      const skillPath = `${base}/${skill.name}`;
      folder(skillPath);
      for (const file of skill.files) {
        const steps = file.path.split("/");
        for (let i = 1; i < steps.length; i++)
          folder(`${skillPath}/${steps.slice(0, i).join("/")}`);
        const path = `${skillPath}/${file.path}`;
        nodes.push({ path, kind: "file" });
        entries.set(path, {
          scope,
          skillName: skill.name,
          file: file.path,
          binary: file.binary,
        });
      }
    }
  };
  add(GLOBAL, "global", learned.global);
  add(`${PER_USER}/${personalFolder}`, "personal", learned.personal);
  return { nodes, entries };
}

/**
 * learned/ as a root of a Bot's Instructions and skills (slice 5's tab): global/ with the Bot's own
 * learned skills, for whoever may change the Bot, and per-user/ with the caller's own. Undefined
 * outside Bot admin, and until the server has answered.
 */
export function useLearnedRoot(botId: string): FileTreeRoot | undefined {
  const botAdmin = useBotAdmin();
  const me = useQuery(currentUserQueryOptions());
  const learned = useQuery({
    ...botLearnedQueryOptions(botId),
    enabled: botAdmin,
  });
  if (!botAdmin || !learned.data) return undefined;
  const { nodes, entries } = learnedTree(
    {
      global: learned.data.globalReadable ? learned.data.global : [],
      personal: learned.data.personal,
    },
    personalFolderName(me.data),
  );
  return {
    id: "learned",
    name: ROOT,
    count: entries.size,
    nodes,
    renderFile: (path) => {
      const entry = entries.get(path);
      return entry ? (
        <LearnedFile botId={botId} entry={entry} key={path} path={path} />
      ) : null;
    },
  };
}

/** "Dec 7", never broken inside, or nothing for a time that isn't one. */
function day(iso: string | null): string | null {
  if (!iso) return null;
  return formatDate(iso, { month: "short", day: "numeric" }) || null;
}

/**
 * Where a learned skill came from, as far as OpenBot knows: the revision Learning published, who
 * approved it and when, who last edited it here and when, and for a person's own, that it is used
 * only with them.
 */
export function learnedSourceLine(
  source: LearnedSource,
  scope: LearnedScope,
): string[] {
  const parts = ["Learned"];
  if (source.revision) parts.push(`revision ${source.revision}`);
  const approved = day(source.approvedAt);
  if (source.approvedBy || approved)
    parts.push(
      [
        "approved",
        source.approvedBy && `by ${source.approvedBy.name}`,
        approved,
      ]
        .filter(Boolean)
        .join(" "),
    );
  const edited = day(source.editedAt);
  if (source.editedBy || edited)
    parts.push(
      ["edited", source.editedBy && `by ${source.editedBy.name}`, edited]
        .filter(Boolean)
        .join(" "),
    );
  if (scope === "personal") parts.push("only used with you");
  return parts;
}

const SCOPE_CHIP: Record<LearnedScope, string> = {
  global: "Learned · shared with everyone",
  personal: "Learned · only for this person",
};

function isMarkdown(file: string): boolean {
  return /\.(md|markdown|mdx|txt)$/i.test(file);
}

/** One file of learned/: where it came from, its text, and Edit, Forget and Move to determined/. */
function LearnedFile({
  botId,
  entry,
  path,
}: {
  botId: string;
  entry: LearnedEntry;
  path: string;
}) {
  const skill = useQuery(
    botLearnedSkillQueryOptions(botId, entry.scope, entry.skillName),
  );
  const edit = useMutation(editBotLearnedSkillMutationOptions(queryClient));
  const forget = useMutation(forgetBotLearnedSkillMutationOptions(queryClient));
  const move = useMutation(moveBotLearnedSkillMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const ref = { botId, scope: entry.scope, skillName: entry.skillName };
  const text =
    skill.data?.files.find((file) => file.path === entry.file)?.text ?? null;
  const isSkillFile = entry.file === "SKILL.md";
  const title = isSkillFile
    ? entry.skillName
    : (entry.file.split("/").pop() ?? entry.file);
  const editable = !entry.binary && text !== null;
  const busy = edit.isPending || forget.isPending || move.isPending;
  const failure = edit.error ?? forget.error ?? move.error;

  const actions =
    draft !== null ? (
      <>
        <Button
          onClick={() => {
            setDraft(null);
            edit.reset();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button
          disabled={busy || (isSkillFile && draft.trim() === "")}
          onClick={() =>
            edit.mutate(
              { ...ref, files: [{ path: entry.file, text: draft }] },
              { onSuccess: () => setDraft(null) },
            )
          }
          size="sm"
          type="button"
        >
          {edit.isPending ? "Saving…" : "Save"}
        </Button>
      </>
    ) : confirmForget ? null : (
      <>
        {entry.scope === "global" ? (
          <Button
            disabled={busy}
            onClick={() => move.mutate({ ...ref, scope: "global" })}
            size="sm"
            type="button"
            variant="outline"
          >
            {move.isPending ? "Moving…" : "Move to determined/"}
          </Button>
        ) : null}
        {editable ? (
          <Button
            disabled={busy}
            onClick={() => setDraft(text ?? "")}
            size="sm"
            type="button"
            variant="outline"
          >
            Edit
          </Button>
        ) : null}
        <Button
          className="text-destructive"
          disabled={busy}
          onClick={() => setConfirmForget(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          Forget
        </Button>
      </>
    );

  return (
    <article className="flex flex-col gap-3" data-learned-file={entry.scope}>
      <FileHeader
        actions={actions}
        meta={
          skill.data ? (
            <MetaLine data-learned-source>
              {learnedSourceLine(skill.data.source, entry.scope).map((part) => (
                <span key={part}>{part}</span>
              ))}
            </MetaLine>
          ) : null
        }
        path={`/${path}`}
        scope={SCOPE_CHIP[entry.scope]}
        title={title}
        tone="learned"
      />
      {confirmForget ? (
        <fieldset
          aria-label={`Forget ${entry.skillName}`}
          className="m-0 flex min-w-0 flex-wrap items-center gap-3 rounded-lg border p-3"
        >
          <p className="min-w-0 flex-1 basis-64 text-sm">
            Forget the whole skill “{entry.skillName}”? The Bot stops using it
            from its next conversation, and it leaves learned/.
          </p>
          <div className="flex gap-1.5">
            <Button
              disabled={forget.isPending}
              onClick={() => {
                setConfirmForget(false);
                forget.reset();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={forget.isPending}
              onClick={() => forget.mutate(ref)}
              size="sm"
              type="button"
              variant="destructive"
            >
              {forget.isPending ? "Forgetting…" : "Forget skill"}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
      <div className="border-t pt-3">
        {skill.isPending ? null : skill.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(skill.error)}
          </p>
        ) : draft !== null ? (
          <Textarea
            aria-label={`Text of ${entry.file}`}
            className={
              isMarkdown(entry.file) ? "min-h-64" : "min-h-64 font-mono text-xs"
            }
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={isMarkdown(entry.file)}
            value={draft}
            // Code keeps its lines, as an editor does; prose wraps.
            wrap={isMarkdown(entry.file) ? "soft" : "off"}
          />
        ) : text === null ? (
          <p className="text-muted-foreground text-sm">
            This file has no text to show.
          </p>
        ) : isMarkdown(entry.file) ? (
          <BotMarkdown
            className="min-w-0 text-sm [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
            components={markdownComponents}
            mode="static"
          >
            {isSkillFile ? readableSkillBody(text) : text}
          </BotMarkdown>
        ) : (
          <div className="[&_[data-streamdown=code-block-header]]:hidden [&_div:has(>[data-streamdown=code-block-actions])]:hidden">
            <BotMarkdown components={markdownComponents} mode="static">
              {fencedCode(text, codeLanguageOf(entry.file))}
            </BotMarkdown>
          </div>
        )}
      </div>
    </article>
  );
}
