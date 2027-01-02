import { formatDate } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useState } from "react";
import { PdfPages } from "@/components/channels/pdf-pages";
import { IconDownload, IconInfoCircle } from "@/components/icons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { byLine } from "@/lib/bot-admin/viewer-words";
import {
  deleteBotSkillFileMutationOptions,
  replaceBotInstructionsMutationOptions,
  replaceBotSkillFileMutationOptions,
} from "@/lib/bot-determined/mutations";
import {
  type BotDeterminedSkillFolder,
  type BotInstructions,
  type BotSkillFile,
  botSkillFileQueryOptions,
} from "@/lib/bot-determined/queries";
import { codeLanguageOf, fencedCode } from "@/lib/channels/file-preview";
import { saveFile } from "@/lib/downloads";
import { readableSkillBody } from "@/lib/learning/display";
import { failureSaid } from "@/lib/load-failure";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import { queryClient } from "@/query-client";
import { FileHeader } from "./file-viewer";

/** The chip every file of determined/ carries. */
export const DETERMINED_SCOPE = "Determined · applies to everyone";

/** "Dec 7", never broken inside, or nothing for a time that isn't one. */
function day(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return formatDate(iso, { month: "short", day: "numeric" }) || null;
}

/** "edited by Maya Chen Dec 7", or "edited by you Dec 7" to Maya, from what the server knows. */
export function editedLine(
  word: string,
  by: { id: string; name: string | null } | null,
  at: string | null,
  viewerId: string | undefined,
): string | null {
  return byLine(word, by, day(at), viewerId);
}

export function isMarkdown(path: string) {
  return /\.(md|markdown|mdx|txt)$/i.test(path);
}

/** Text drawn as the file is: markdown rendered, anything else as code. */
export function TextBody({ path, text }: { path: string; text: string }) {
  if (text.trim() === "")
    return <p className="text-muted-foreground text-sm">This file is empty.</p>;
  return isMarkdown(path) ? (
    <BotMarkdown
      className="min-w-0 text-sm [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
      components={markdownComponents}
      mode="static"
    >
      {path.endsWith("SKILL.md") ? readableSkillBody(text) : text}
    </BotMarkdown>
  ) : (
    <div className="min-w-0 [&_[data-streamdown=code-block-header]]:hidden [&_div:has(>[data-streamdown=code-block-actions])]:hidden">
      <BotMarkdown components={markdownComponents} mode="static">
        {fencedCode(text, codeLanguageOf(path))}
      </BotMarkdown>
    </div>
  );
}

/** The editor both kinds of text file use: the text, how much of the limit it takes, and a note. */
export function TextEditor({
  label,
  value,
  onChange,
  maxLength,
  monospace,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  maxLength?: number;
  monospace: boolean;
  disabled: boolean;
}) {
  const counter = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        aria-describedby={maxLength ? counter : undefined}
        aria-label={label}
        className={monospace ? "min-h-72 font-mono text-xs" : "min-h-72"}
        disabled={disabled}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      {maxLength ? (
        <p
          className="self-end text-muted-foreground text-xs tabular-nums"
          id={counter}
        >
          {value.length.toLocaleString()} of {maxLength.toLocaleString()}{" "}
          characters
        </p>
      ) : null}
    </div>
  );
}

/**
 * INSTRUCTIONS.md: what the Bot follows in every conversation. Read rendered; Edit opens the text, and
 * Save sends it whole. A Bot that keeps its instructions elsewhere (the Chief of Staff) shows them
 * read-only, with where they are changed.
 */
export function InstructionsFileView({
  botId,
  instructions,
  path,
  editable,
}: {
  botId: string;
  instructions: BotInstructions;
  path: string;
  /** Whether this person may change it (`canEditBot`): without, it only reads. */
  editable: boolean;
}) {
  const save = useMutation(replaceBotInstructionsMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const viewerId = useViewerId();
  const edited = instructions.edited
    ? editedLine(
        "edited",
        instructions.editedBy,
        instructions.editedAt,
        viewerId,
      )
    : null;
  const meta = [
    "The Bot's system prompt. Applies to every conversation",
    edited,
  ]
    .filter(Boolean)
    .join(" · ");
  const changed = draft !== null && draft !== instructions.text;
  const actions =
    !instructions.supported || !editable ? null : draft !== null ? (
      <>
        <Button
          disabled={save.isPending}
          onClick={() => {
            setDraft(null);
            save.reset();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button
          disabled={save.isPending || !changed || draft.trim() === ""}
          onClick={() =>
            save.mutate(
              { botId, text: draft },
              { onSuccess: () => setDraft(null) },
            )
          }
          size="sm"
          type="button"
        >
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </>
    ) : (
      <Button
        onClick={() => setDraft(instructions.text)}
        size="sm"
        type="button"
        variant="outline"
      >
        Edit
      </Button>
    );

  return (
    <article
      className="flex flex-col gap-3"
      data-determined-file="instructions"
    >
      <FileHeader
        actions={actions}
        meta={meta}
        path={`/${path}`}
        scope={DETERMINED_SCOPE}
        title="Instructions"
        tone="determined"
      />
      {!instructions.supported ? (
        <Alert>
          <IconInfoCircle aria-hidden />
          <AlertDescription>
            This Bot keeps its instructions on its own screen, so they can't be
            edited here.{" "}
            <Link
              className="font-medium text-foreground underline underline-offset-4"
              to="/chief-of-staff/settings/instructions"
            >
              Open its instructions
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
      {save.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
      <div className="border-t pt-3">
        {draft !== null ? (
          <div className="flex flex-col gap-2">
            <TextEditor
              disabled={save.isPending}
              label="Text of INSTRUCTIONS.md"
              maxLength={instructions.maxLength}
              monospace={false}
              onChange={setDraft}
              value={draft}
            />
            <p className="text-muted-foreground text-sm">
              The Bot follows saved instructions from its next conversation.
            </p>
          </div>
        ) : (
          <TextBody path="INSTRUCTIONS.md" text={instructions.text} />
        )}
      </div>
    </article>
  );
}

/** What kind of file it is, as the viewer draws it. */
export function shapeOf(
  file: BotSkillFile,
): "text" | "pdf" | "image" | "other" {
  if (file.text) return "text";
  if (file.mediaType === "application/pdf") return "pdf";
  if (file.mediaType.startsWith("image/")) return "image";
  return "other";
}

/** Whether saving makes this Bot its own copy first: the skill isn't this Bot's alone. */
export function sharedSkill(skill: BotDeterminedSkillFolder) {
  return !skill.ownBot || skill.otherBots > 0;
}

/** The line under a file's title: who changed the skill last, and who else has it. */
export function skillMeta(
  skill: BotDeterminedSkillFolder,
  file: BotSkillFile,
  pages: number | null,
  viewerId: string | undefined,
): string {
  if (file.path !== "SKILL.md")
    return pages !== null
      ? `Reference file · ${pages} ${pages === 1 ? "page" : "pages"}`
      : "Reference file";
  const parts = [
    editedLine("Edited", skill.editedBy, skill.editedAt, viewerId),
    skill.otherBots > 0
      ? `also on ${skill.otherBots} other ${skill.otherBots === 1 ? "Bot" : "Bots"}`
      : !skill.ownBot
        ? "shared skill"
        : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : skill.summary || "Skill";
}

/**
 * One file of a skill in determined/. SKILL.md and other text files read rendered and edit as text; a
 * PDF shows its pages, a picture shows, anything else downloads. A reference file can be deleted;
 * SKILL.md can't. Saving a skill other Bots also have says first that this Bot gets its own copy,
 * and the folder may come back under a new slug: `onMoved` opens the file at its new path.
 */
export function SkillFileView({
  botId,
  skill,
  file,
  path,
  onMoved,
  editable,
}: {
  botId: string;
  skill: BotDeterminedSkillFolder;
  file: BotSkillFile;
  path: string;
  onMoved: (slug: string, file: string | null) => void;
  /** Whether this person may change it (`canEditBot`): without, it reads and downloads only. */
  editable: boolean;
}) {
  const shape = shapeOf(file);
  const content = useQuery(botSkillFileQueryOptions(botId, skill.slug, file));
  const write = useMutation(replaceBotSkillFileMutationOptions(queryClient));
  const remove = useMutation(deleteBotSkillFileMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pages, setPages] = useState<number | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const viewerId = useViewerId();
  const isSkill = file.path === "SKILL.md";
  const text = content.data?.kind === "text" ? content.data.text : null;
  const bytes = content.data?.kind === "bytes" ? content.data.bytes : null;
  const busy = write.isPending || remove.isPending;
  const failure = write.error ?? remove.error;
  const name = file.path.split("/").pop() ?? file.path;
  const copies = sharedSkill(skill);

  const download = () => {
    if (!bytes) return;
    saveFile({ name, blob: new Blob([bytes], { type: file.mediaType }) });
  };

  const actions =
    draft !== null ? (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            setDraft(null);
            write.reset();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button
          disabled={busy || draft === text || (isSkill && draft.trim() === "")}
          onClick={() =>
            write.mutate(
              { botId, slug: skill.slug, path: file.path, text: draft },
              {
                onSuccess: (saved) => {
                  setDraft(null);
                  if (saved.slug !== skill.slug) onMoved(saved.slug, file.path);
                },
              },
            )
          }
          size="sm"
          type="button"
        >
          {write.isPending ? "Saving…" : copies ? "Save a copy" : "Save"}
        </Button>
      </>
    ) : confirmDelete ? null : (
      <>
        {editable && shape === "text" && text !== null ? (
          <Button
            disabled={busy}
            onClick={() => setDraft(text)}
            size="sm"
            type="button"
            variant="outline"
          >
            Edit
          </Button>
        ) : null}
        {shape !== "text" && bytes ? (
          <Button onClick={download} size="sm" type="button" variant="outline">
            <IconDownload aria-hidden data-icon="inline-start" />
            Download
          </Button>
        ) : null}
        {editable && !isSkill ? (
          <Button
            className="text-destructive"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            Delete
          </Button>
        ) : null}
      </>
    );

  return (
    <article className="flex flex-col gap-3" data-determined-file={shape}>
      <FileHeader
        actions={actions}
        meta={skillMeta(skill, file, shape === "pdf" ? pages : null, viewerId)}
        path={`/${path}`}
        scope={DETERMINED_SCOPE}
        title={isSkill ? skill.title : name}
        tone="determined"
      />
      {copies && (draft !== null || confirmDelete) ? (
        <Alert data-copy-notice="">
          <IconInfoCircle aria-hidden />
          <AlertDescription>
            {skill.otherBots > 0
              ? `${skill.otherBots === 1 ? "Another Bot also has" : `${skill.otherBots} other Bots also have`} this skill.`
              : "This skill isn't this Bot's alone."}{" "}
            Saving gives this Bot its own copy, and other Bots keep theirs.
          </AlertDescription>
        </Alert>
      ) : null}
      {confirmDelete ? (
        <fieldset
          aria-label={`Delete ${name}`}
          className="flex flex-wrap items-center gap-3 rounded-lg border p-3"
        >
          <p className="min-w-0 flex-1 basis-64 text-sm">
            Delete {name} from this skill? The Bot stops using it from its next
            conversation.
          </p>
          <div className="flex gap-1.5">
            <Button
              disabled={remove.isPending}
              onClick={() => {
                setConfirmDelete(false);
                remove.reset();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(
                  { botId, slug: skill.slug, path: file.path },
                  {
                    onSuccess: (saved) => {
                      setConfirmDelete(false);
                      onMoved(saved.slug, null);
                    },
                  },
                )
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : "Delete file"}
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
        {content.isPending ? null : content.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(content.error)}
          </p>
        ) : draft !== null ? (
          <TextEditor
            disabled={busy}
            label={`Text of ${file.path}`}
            monospace={!isMarkdown(file.path)}
            onChange={setDraft}
            value={draft}
          />
        ) : text !== null ? (
          <TextBody path={file.path} text={text} />
        ) : bytes && shape === "pdf" && !unreadable ? (
          <PdfPages
            bytes={bytes}
            name={name}
            onFailed={() => setUnreadable(true)}
            onPages={setPages}
          />
        ) : bytes && shape === "image" ? (
          <ImageBody bytes={bytes} mediaType={file.mediaType} name={name} />
        ) : (
          <p className="text-muted-foreground text-sm">
            This file can't be shown here. Download it to open it.
          </p>
        )}
      </div>
    </article>
  );
}

/** A picture, from its bytes. */
export function ImageBody({
  bytes,
  mediaType,
  name,
}: {
  bytes: ArrayBuffer;
  mediaType: string;
  name: string;
}) {
  const url = useMemo(
    () => URL.createObjectURL(new Blob([bytes], { type: mediaType })),
    [bytes, mediaType],
  );
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <img
      alt={name}
      className="max-h-128 max-w-full rounded-md border object-contain"
      src={url}
    />
  );
}
