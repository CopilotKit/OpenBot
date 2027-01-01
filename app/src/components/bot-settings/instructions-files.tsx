import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  editedLine,
  ImageBody,
  isMarkdown,
  shapeOf,
  sharedSkill,
  skillMeta,
  TextBody,
  TextEditor,
} from "@/components/bot-admin/instructions-skills/determined-files";
import { newSkillInput } from "@/components/bot-admin/instructions-skills/new-skill";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { PdfPages } from "@/components/channels/pdf-pages";
import {
  IconDownload,
  IconFile,
  IconFileText,
  IconFileTypePdf,
  IconFolder,
  IconPencil,
  IconPhoto,
  IconPlus,
  IconTrash,
} from "@/components/icons";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AgentProfile } from "@/lib/agents/queries";
import { administers } from "@/lib/bot-admin/access";
import { canEditBot } from "@/lib/bot-admin/can-edit";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { takeCarriedBotFile } from "@/lib/bot-determined/carried-file";
import {
  createBotSkillMutationOptions,
  deleteBotSkillFileMutationOptions,
  replaceBotInstructionsMutationOptions,
  replaceBotSkillFileMutationOptions,
} from "@/lib/bot-determined/mutations";
import {
  type BotDeterminedFolder,
  type BotSkillFile,
  botDeterminedQueryOptions,
  botSkillFileQueryOptions,
} from "@/lib/bot-determined/queries";
import { saveFile } from "@/lib/downloads";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import {
  BOT_SETTINGS_PANEL,
  type BotAt,
  openBotPage,
} from "./bot-settings-panel";
import { ButtonRow, LinkRow, useFollow } from "./rows";

/*
 * A BOT'S FILES IN BOT SETTINGS: its INSTRUCTIONS.md and the skills its Bot admins wrote for it
 * (Bot Admin's determined/ folder), as a group under Setup's Instructions. Each opens as a page of the
 * panel, in the design's patterns: a skill as a page listing its files, a file as a page that reads it
 * and, for whoever may change it, edits it in place; New skill as the design's form.
 *
 * The leaders keep an assistant's own instructions and the files it works from together, in the
 * assistant's own settings: a GPT's Configure has Instructions, then Knowledge (help.openai.com
 * 8554397), a Gem's editor Instructions, then Knowledge (support.google.com/gemini 15146780), a Claude
 * project its instructions beside its knowledge (support.claude.com 9519177), and Claude Code keeps
 * CLAUDE.md beside each skill's folder, SKILL.md and its reference files (code.claude.com/docs/en/
 * skills). Read 31 Dec 2026.
 *
 * WHO SEES IT is Bot Admin's rule, as today's Instructions & skills tab has it: only where Bot Admin
 * is offered (never in the personal edition, bot-admin/gate.ts on the server), and only for whoever
 * sets the Bot up (`administers`: its owner, its Bot admins, the organization's admins), the people
 * the server lets read the folder. Every read and write is the tab's own (lib/bot-determined).
 */

/** Whether Bot settings shows this person the Bot's files. */
export function useSeesBotFiles(bot: AgentProfile): boolean {
  return useBotAdmin() && administers(bot);
}

/**
 * A skill saved here that other Bots shared came back as this Bot's own copy, under a slug of its
 * own. Pages opened on the old slug follow it here, so Back lands on the copy.
 */
const movedSkills = new Map<string, string>();

function noteMoved(botId: string, was: string, now: string) {
  if (was !== now) movedSkills.set(`${botId}/${was}`, now);
}

/** The skill a page opened on `slug` shows: the Bot's own by that slug, else where it moved to. */
function skillAt(folder: BotDeterminedFolder, slug: string) {
  let at = slug;
  for (let step = 0; step < 16; step++) {
    const found = folder.skills.find((one) => one.slug === at);
    if (found) return found;
    const next = movedSkills.get(`${folder.botId}/${at}`);
    if (!next) return undefined;
    at = next;
  }
  return undefined;
}

/** A skill's files in the order the tab lists them: SKILL.md first. */
function skillFiles(files: readonly BotSkillFile[]): BotSkillFile[] {
  return [...files].sort((a, b) =>
    a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : 0,
  );
}

function fileCount(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

function fileGlyph(file: BotSkillFile) {
  const shape = shapeOf(file);
  if (shape === "text") return IconFileText;
  if (shape === "pdf") return IconFileTypePdf;
  if (shape === "image") return IconPhoto;
  return IconFile;
}

function nameOf(path: string): string {
  return path.split("/").pop() ?? path;
}

/** The line under INSTRUCTIONS.md: what it does, and who edited it last. */
function useInstructionsMeta(folder: BotDeterminedFolder | undefined): string {
  const viewerId = useViewerId();
  const instructions = folder?.instructions;
  const edited = instructions?.edited
    ? editedLine(
        "edited",
        instructions.editedBy,
        instructions.editedAt,
        viewerId,
      )
    : null;
  return ["Applies to every conversation", edited].filter(Boolean).join(" · ");
}

function panelPlace(at: BotAt, screen: string, arg?: string) {
  return {
    name: BOT_SETTINGS_PANEL,
    view: { screen, arg: arg ?? null },
    chat: at.chatId,
    bot: at.botId,
  };
}

function openSkill(panel: SidePanel, at: BotAt, slug: string, title: string) {
  panel.open(
    panelPlace(at, "botSkill", slug),
    title,
    <SkillPage at={at} slug={slug} />,
  );
}

function openSkillFile(
  panel: SidePanel,
  at: BotAt,
  slug: string,
  path: string,
) {
  panel.open(
    panelPlace(at, "botSkillFile", `${slug}/${path}`),
    nameOf(path),
    <SkillFilePage at={at} path={path} slug={slug} />,
  );
}

function openNewSkill(panel: SidePanel, at: BotAt) {
  panel.open(
    panelPlace(at, "botNewSkill"),
    "New skill",
    <NewSkillPage at={at} />,
  );
}

/**
 * Setup's files: INSTRUCTIONS.md, each skill its Bot admins wrote, and New skill for whoever may
 * change the Bot. Nothing for anybody else, nor where Bot Admin isn't offered.
 */
export function InstructionsFiles({
  bot,
  at,
}: {
  bot: AgentProfile;
  at: BotAt;
}) {
  return useSeesBotFiles(bot) ? <FilesGroup at={at} bot={bot} /> : null;
}

function FilesGroup({ bot, at }: { bot: AgentProfile; at: BotAt }) {
  const panel = useSidePanel();
  const folder = useQuery(botDeterminedQueryOptions(bot.id));
  const meta = useInstructionsMeta(folder.data);
  const editable = canEditBot(bot);
  return (
    <div className="bot-settings-group" data-bot-files="">
      <h3 className="bot-settings-subhead">Files</h3>
      {folder.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(folder.error)}
        </p>
      ) : null}
      {folder.data ? (
        <>
          <ButtonRow
            icon={IconFileText}
            onClick={() => openBotPage(panel, at, "instructionsFile")}
            sub={meta}
            title="INSTRUCTIONS.md"
          />
          {folder.data.skills.map((skill) => (
            <ButtonRow
              icon={IconFolder}
              key={skill.slug}
              onClick={() => openSkill(panel, at, skill.slug, skill.title)}
              sub={fileCount(skill.files.length)}
              title={skill.title}
            />
          ))}
          {editable ? (
            <ButtonRow
              icon={IconPlus}
              onClick={() => openNewSkill(panel, at)}
              title="New skill"
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** A page of the Bot's files: its Bot read, and the page drawn for it. */
function FilesPage({
  botId,
  page,
  children,
}: {
  botId: string;
  page: string;
  children: (bot: AgentProfile) => ReactNode;
}) {
  const read = useBot(botId);
  return (
    <div className="bot-settings" data-page={page}>
      {read.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(read.error)}
        </p>
      ) : read.data ? (
        children(read.data)
      ) : null}
    </div>
  );
}

/** What a file says, in the page's width: rendered markdown, code, a PDF's pages or a picture. */
function FileBody({ children }: { children: ReactNode }) {
  return (
    <div className="mx-[10px] mb-3 min-w-0" data-file-body="">
      {children}
    </div>
  );
}

/** Where the tab's tree puts a skill's files (Bot Admin's `?file=`). */
const SKILLS_IN_TREE = "determined/skills/";

/**
 * A link to one of the Bot's files (today's `?file=`, carried by the tab's redirect): once the
 * folder is read, that file's skill and then the file open on top of INSTRUCTIONS.md, so Back walks
 * up as if the person had pressed their way there. A file the Bot no longer has leaves INSTRUCTIONS.md
 * open. Taken once.
 */
function useCarriedFile(
  botId: string,
  folder: BotDeterminedFolder | undefined,
) {
  const panel = useSidePanel();
  const chatId = panel.current?.chat ?? null;
  useEffect(() => {
    if (!folder) return;
    const file = takeCarriedBotFile(botId);
    if (!file?.startsWith(SKILLS_IN_TREE)) return;
    const rest = file.slice(SKILLS_IN_TREE.length);
    const skill = folder.skills.find((one) => rest.startsWith(`${one.slug}/`));
    const path = skill ? rest.slice(skill.slug.length + 1) : "";
    if (!skill || !skill.files.some((one) => one.path === path)) return;
    const at = { botId, chatId };
    openSkill(panel, at, skill.slug, skill.title);
    openSkillFile(panel, at, skill.slug, path);
  }, [botId, folder, panel, chatId]);
}

/**
 * A text file that isn't markdown (a CSV, a script, a template), as the design shows a file's text
 * (`.sampleFile`): monospaced 13px on 1.6, wrapped, padded 14px on the inset fill with the design's
 * corner, scrolling within 60% of the screen's height.
 */
function FileText({ text }: { text: string }) {
  if (text.trim() === "")
    return <p className="text-muted-foreground text-sm">This file is empty.</p>;
  return (
    <pre
      className="m-0 max-h-[60dvh] overflow-auto whitespace-pre-wrap break-words rounded-[3px] bg-[color-mix(in_srgb,var(--foreground)_3.2%,var(--background))] p-[14px] font-mono text-[13px] text-foreground leading-[1.6] dark:bg-[color-mix(in_srgb,black_25%,var(--background))]"
      data-file-text=""
    >
      {text}
    </pre>
  );
}

/** Said to somebody who opened a page of the Bot's files and may not see them. */
function NotYours() {
  return (
    <p className="bot-settings-copy">
      Only the Bot's owner, its Bot admins and your organization's admins can
      see its files.
    </p>
  );
}

/**
 * INSTRUCTIONS.md, as a page of Bot settings (`instructionsFile`, which has an address): what the Bot
 * follows in every conversation, read rendered. Edit opens the text in place, with how much of the
 * limit it takes; Save sends it whole. A Bot that keeps its instructions on its own screen (the Chief
 * of Staff) says so and links there.
 */
export function InstructionsFilePage({ bot }: { bot: AgentProfile }) {
  const sees = useSeesBotFiles(bot);
  return sees ? <InstructionsFile bot={bot} /> : <NotYours />;
}

function InstructionsFile({ bot }: { bot: AgentProfile }) {
  const folder = useQuery(botDeterminedQueryOptions(bot.id));
  const save = useMutation(replaceBotInstructionsMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const meta = useInstructionsMeta(folder.data);
  useCarriedFile(bot.id, folder.data);
  const follow = useFollow();
  const editable = canEditBot(bot);
  if (folder.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(folder.error)}
      </p>
    );
  if (!folder.data) return null;
  const instructions = folder.data.instructions;
  const changed = draft !== null && draft !== instructions.text;

  if (draft !== null)
    return (
      <form
        className="bot-settings-form"
        data-determined-file="instructions"
        onSubmit={(event) => {
          event.preventDefault();
          if (!changed || draft.trim() === "") return;
          save.mutate(
            { botId: bot.id, text: draft },
            { onSuccess: () => setDraft(null) },
          );
        }}
      >
        <TextEditor
          disabled={save.isPending}
          label="Text of INSTRUCTIONS.md"
          maxLength={instructions.maxLength}
          monospace={false}
          onChange={setDraft}
          value={draft}
        />
        <p className="bot-settings-copy">
          The Bot follows saved instructions from its next conversation.
        </p>
        {save.error ? <p role="alert">{failureSaid(save.error)}</p> : null}
        <div className="bot-settings-actions">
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
            size="sm"
            type="submit"
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    );

  return (
    <div data-determined-file="instructions">
      <p className="bot-settings-copy">{meta}</p>
      {!instructions.supported ? (
        <>
          <p className="bot-settings-copy">
            This Bot keeps its instructions on its own screen, so they can't be
            edited here.
          </p>
          <LinkRow
            icon={IconFileText}
            link={{ to: "/chief-of-staff/settings/instructions" }}
            onFollow={follow}
            title="Open its instructions"
          />
        </>
      ) : null}
      <FileBody>
        <TextBody path="INSTRUCTIONS.md" text={instructions.text} />
      </FileBody>
      {instructions.supported && editable ? (
        <div className="bot-settings-group">
          <ButtonRow
            icon={IconPencil}
            onClick={() => {
              save.reset();
              setDraft(instructions.text);
            }}
            title="Edit"
          />
        </div>
      ) : null}
    </div>
  );
}

/** A skill of the Bot: what it is for, then each of its files, SKILL.md first. */
function SkillPage({ at, slug }: { at: BotAt; slug: string }) {
  return (
    <FilesPage botId={at.botId} page="botSkill">
      {(bot) => <SkillFiles at={at} bot={bot} slug={slug} />}
    </FilesPage>
  );
}

function SkillFiles({
  at,
  bot,
  slug,
}: {
  at: BotAt;
  bot: AgentProfile;
  slug: string;
}) {
  const panel = useSidePanel();
  const sees = useSeesBotFiles(bot);
  const folder = useQuery({
    ...botDeterminedQueryOptions(bot.id),
    enabled: sees,
  });
  const viewerId = useViewerId();
  if (!sees) return <NotYours />;
  if (folder.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(folder.error)}
      </p>
    );
  if (!folder.data) return null;
  const skill = skillAt(folder.data, slug);
  if (!skill)
    return (
      <p className="bot-settings-copy" data-empty="">
        This skill isn't on this Bot any more.
      </p>
    );
  return (
    <>
      {skill.summary ? (
        <p className="bot-settings-copy">{skill.summary}</p>
      ) : null}
      <h3 className="bot-settings-subhead">skills/{skill.slug}</h3>
      {skillFiles(skill.files).map((file) => (
        <ButtonRow
          icon={fileGlyph(file)}
          key={file.path}
          onClick={() => openSkillFile(panel, at, skill.slug, file.path)}
          sub={skillMeta(skill, file, null, viewerId)}
          title={file.path}
        />
      ))}
    </>
  );
}

/**
 * One file of a skill. SKILL.md and other text files read rendered and edit in place; a PDF shows its
 * pages, a picture shows, anything else downloads. A reference file can be deleted after a question;
 * SKILL.md can't. Saving a skill other Bots also have says first that this Bot gets its own copy.
 */
function SkillFilePage({
  at,
  slug,
  path,
}: {
  at: BotAt;
  slug: string;
  path: string;
}) {
  return (
    <FilesPage botId={at.botId} page="botSkillFile">
      {(bot) => <SkillFile bot={bot} path={path} slug={slug} />}
    </FilesPage>
  );
}

function SkillFile({
  bot,
  slug,
  path,
}: {
  bot: AgentProfile;
  slug: string;
  path: string;
}) {
  const panel = useSidePanel();
  const sees = useSeesBotFiles(bot);
  const folder = useQuery({
    ...botDeterminedQueryOptions(bot.id),
    enabled: sees,
  });
  if (!sees) return <NotYours />;
  if (folder.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(folder.error)}
      </p>
    );
  if (!folder.data) return null;
  const skill = skillAt(folder.data, slug);
  const file = skill?.files.find((one) => one.path === path);
  if (!skill || !file)
    return (
      <p className="bot-settings-copy" data-empty="">
        This file isn't in the skill any more.
      </p>
    );
  return (
    <SkillFileView
      back={panel.back}
      bot={bot}
      file={file}
      key={`${skill.slug}/${file.path}`}
      skill={skill}
    />
  );
}

function SkillFileView({
  bot,
  skill,
  file,
  back,
}: {
  bot: AgentProfile;
  skill: BotDeterminedFolder["skills"][number];
  file: BotSkillFile;
  back: () => void;
}) {
  const shape = shapeOf(file);
  const content = useQuery(botSkillFileQueryOptions(bot.id, skill.slug, file));
  const write = useMutation(replaceBotSkillFileMutationOptions(queryClient));
  const remove = useMutation(deleteBotSkillFileMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [pages, setPages] = useState<number | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const viewerId = useViewerId();
  const editable = canEditBot(bot);
  const isSkill = file.path === "SKILL.md";
  const text = content.data?.kind === "text" ? content.data.text : null;
  const bytes = content.data?.kind === "bytes" ? content.data.bytes : null;
  const busy = write.isPending || remove.isPending;
  const name = nameOf(file.path);
  const copies = sharedSkill(skill);
  const copyNotice = copies ? (
    <p className="bot-settings-copy" data-copy-notice="">
      {skill.otherBots > 0
        ? `${skill.otherBots === 1 ? "Another Bot also has" : `${skill.otherBots} other Bots also have`} this skill.`
        : "This skill isn't this Bot's alone."}{" "}
      Saving gives this Bot its own copy, and other Bots keep theirs.
    </p>
  ) : null;

  if (draft !== null)
    return (
      <form
        className="bot-settings-form"
        data-determined-file={shape}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || draft === text || (isSkill && draft.trim() === ""))
            return;
          write.mutate(
            { botId: bot.id, slug: skill.slug, path: file.path, text: draft },
            {
              onSuccess: (saved) => {
                noteMoved(bot.id, skill.slug, saved.slug);
                setDraft(null);
              },
            },
          );
        }}
      >
        {copyNotice}
        <TextEditor
          disabled={busy}
          label={`Text of ${file.path}`}
          monospace={!isMarkdown(file.path)}
          onChange={setDraft}
          value={draft}
        />
        {write.error ? <p role="alert">{failureSaid(write.error)}</p> : null}
        <div className="bot-settings-actions">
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
            disabled={
              busy || draft === text || (isSkill && draft.trim() === "")
            }
            size="sm"
            type="submit"
          >
            {write.isPending ? "Saving…" : copies ? "Save a copy" : "Save"}
          </Button>
        </div>
      </form>
    );

  if (asking)
    return (
      <DeleteQuestion
        copyNotice={copyNotice}
        error={remove.error}
        name={name}
        onCancel={() => {
          setAsking(false);
          remove.reset();
        }}
        onConfirm={() =>
          remove.mutate(
            { botId: bot.id, slug: skill.slug, path: file.path },
            {
              onSuccess: (saved) => {
                noteMoved(bot.id, skill.slug, saved.slug);
                back();
              },
            },
          )
        }
        pending={remove.isPending}
      />
    );

  return (
    <div data-determined-file={shape}>
      <p className="bot-settings-copy">
        {skillMeta(skill, file, shape === "pdf" ? pages : null, viewerId)}
      </p>
      <FileBody>
        {content.isPending ? null : content.error ? (
          <p className="bot-settings-refused" role="alert">
            {failureSaid(content.error)}
          </p>
        ) : text !== null ? (
          isMarkdown(file.path) ? (
            <TextBody path={file.path} text={text} />
          ) : (
            <FileText text={text} />
          )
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
      </FileBody>
      {(editable && text !== null) ||
      (shape !== "text" && bytes) ||
      (editable && !isSkill) ? (
        <div className="bot-settings-group">
          {editable && shape === "text" && text !== null ? (
            <ButtonRow
              disabled={busy}
              icon={IconPencil}
              onClick={() => {
                write.reset();
                setDraft(text);
              }}
              title="Edit"
            />
          ) : null}
          {shape !== "text" && bytes ? (
            <ButtonRow
              chevron={false}
              icon={IconDownload}
              onClick={() =>
                saveFile({
                  name,
                  blob: new Blob([bytes], { type: file.mediaType }),
                })
              }
              title="Download"
            />
          ) : null}
          {editable && !isSkill ? (
            <ButtonRow
              chevron={false}
              disabled={busy}
              icon={IconTrash}
              onClick={() => setAsking(true)}
              title="Delete file"
              tone="danger"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The design's question page for deleting a reference file: what it does, the copy a shared skill
 * gets, why the server refused, then Cancel and Delete file in red. It takes focus as it opens.
 */
function DeleteQuestion({
  name,
  copyNotice,
  error,
  pending,
  onCancel,
  onConfirm,
}: {
  name: string;
  copyNotice: ReactNode;
  error: Error | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const box = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, []);
  return (
    <fieldset
      aria-label={`Delete ${name}`}
      className="bot-settings-confirm m-0 min-w-0 border-0 p-0"
      ref={box}
      tabIndex={-1}
    >
      <p className="bot-settings-copy">
        Delete {name} from this skill? The Bot stops using it from its next
        conversation.
      </p>
      {copyNotice}
      {error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      <div className="bot-settings-actions">
        <Button
          className="bot-settings-act"
          disabled={pending}
          onClick={onCancel}
          size="sm"
          variant="outline"
        >
          Cancel
        </Button>
        <Button
          className="bot-settings-act"
          data-danger=""
          disabled={pending}
          onClick={onConfirm}
          size="sm"
        >
          {pending ? "Deleting…" : "Delete file"}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * New skill, as the design's form: a name, when the Bot should use it, its instructions, and any
 * reference files beside them. Only this Bot gets it. Added, the page goes back to Setup, which lists
 * it.
 */
function NewSkillPage({ at }: { at: BotAt }) {
  const panel = useSidePanel();
  return (
    <FilesPage botId={at.botId} page="botNewSkill">
      {(bot) => <NewSkillFor back={panel.back} bot={bot} />}
    </FilesPage>
  );
}

/** New skill for whoever sees the Bot's files and may change them. */
function NewSkillFor({ bot, back }: { bot: AgentProfile; back: () => void }) {
  const sees = useSeesBotFiles(bot);
  return sees && canEditBot(bot) ? (
    <NewSkillForm back={back} botId={bot.id} />
  ) : (
    <NotYours />
  );
}

function NewSkillForm({ botId, back }: { botId: string; back: () => void }) {
  const id = useId();
  const create = useMutation(createBotSkillMutationOptions(queryClient));
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [readFailure, setReadFailure] = useState<Failure>();
  const ready = name.trim() !== "" && instructions.trim() !== "";
  const failure = create.error ?? readFailure;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || create.isPending) return;
    setReadFailure(undefined);
    let input: Awaited<ReturnType<typeof newSkillInput>>;
    try {
      input = await newSkillInput(name, description, instructions, files);
    } catch (problem) {
      setReadFailure(failureOf(problem, "Couldn't read one of the files."));
      return;
    }
    create.mutate({ botId, input }, { onSuccess: back });
  };

  return (
    <form
      aria-label="New skill"
      className="bot-settings-form"
      onSubmit={(event) => void submit(event)}
    >
      <p className="bot-settings-copy">
        Only this Bot gets it. It reaches the Bot's next conversation.
      </p>
      <label className="bot-settings-label" htmlFor={`${id}-name`}>
        Name
      </label>
      <Input
        id={`${id}-name`}
        maxLength={64}
        onChange={(event) => setName(event.target.value)}
        placeholder="Pipeline review"
        required
        value={name}
      />
      <label className="bot-settings-label" htmlFor={`${id}-when`}>
        When to use it
      </label>
      <Input
        aria-describedby={`${id}-when-said`}
        id={`${id}-when`}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="When someone asks for the weekly pipeline review"
        value={description}
      />
      <p className="bot-settings-copy" id={`${id}-when-said`}>
        One line the Bot reads to decide when this skill applies.
      </p>
      <label className="bot-settings-label" htmlFor={`${id}-text`}>
        Instructions
      </label>
      <Textarea
        id={`${id}-text`}
        onChange={(event) => setInstructions(event.target.value)}
        required
        rows={6}
        value={instructions}
      />
      <label className="bot-settings-label" htmlFor={`${id}-files`}>
        Reference files
      </label>
      <Input
        aria-describedby={`${id}-files-said`}
        id={`${id}-files`}
        multiple
        onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
        type="file"
      />
      <p className="bot-settings-copy" id={`${id}-files-said`}>
        Optional. Files the skill works from, such as a PDF or a template.
      </p>
      {failure ? <p role="alert">{failureSaid(failure)}</p> : null}
      <div className="bot-settings-actions">
        <Button
          disabled={create.isPending}
          onClick={back}
          size="sm"
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button disabled={!ready || create.isPending} size="sm" type="submit">
          {create.isPending ? "Adding…" : "Add skill"}
        </Button>
      </div>
    </form>
  );
}
