import {
  botFilePath,
  INSTRUCTIONS_FILE,
} from "@openbot/shared/bot-settings-addresses";
import { IconFileText, IconTrash } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { useRedesign } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";
import { cardBotOf } from "./card-bot";
import { InstructionsDiff } from "./manage-chief-of-staff-card";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { openScreen, ScreenLink } from "./screen-link";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `edit_bot_determined_file`: a Bot's INSTRUCTIONS.md or one file of a skill in its determined/
 * folder, read, written or deleted (Bot Admin). Drawn as the Instructions & skills tab draws a file:
 * the Determined chip and the file's path, then its lines, or what changes in them.
 */
type FileOutput = {
  action?: "read" | "write" | "delete";
  /** The Bot, with its seed and saved finish (null: none chosen) where the server sends them. */
  bot?: {
    id?: string;
    name?: string;
    avatarSeed?: string;
    finish?: string | null;
  };
  path?: string;
  text?: string | null;
  copied?: boolean;
  created?: boolean;
  screen?: { label?: string; path?: string };
  before?: { path?: string; text?: string | null; present?: boolean };
  after?: { path?: string; text?: string | null; present?: boolean };
};

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The file's name in its own words: "INSTRUCTIONS.md", "SKILL.md of pipeline-review". */
function fileName(path: string): string {
  const skill = /^skills\/([^/]+)\/(.+)$/.exec(path);
  return skill ? `${skill[2]} of ${skill[1]}` : path;
}

/** The chip and path a determined/ file is drawn under, as the tab's file header draws them. */
function FilePath({ path, gone = false }: { path: string; gone?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-file-path={path}>
      <Badge variant="in-progress">Determined</Badge>
      <code
        className={cn(
          "min-w-0 font-mono text-muted-foreground text-xs [overflow-wrap:anywhere]",
          gone && "line-through decoration-1",
        )}
      >
        /determined/{path}
      </code>
    </div>
  );
}

/** Said once, where an edit gave this Bot its own copy of a skill other Bots share. */
function CopiedNote({ made }: { made: boolean }) {
  return (
    <p className="text-muted-foreground text-xs" data-copied="">
      {made
        ? "Other Bots had this skill, so this Bot now has its own copy. The other Bots keep theirs."
        : "Other Bots have this skill, so this Bot gets its own copy. The other Bots keep theirs."}
    </p>
  );
}

/** A file's lines, as text, in a box that scrolls past a screenful. */
function FileText({ text }: { text: string }) {
  return (
    <pre
      className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs"
      data-slot="file-text"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region is focusable.
      tabIndex={0}
    >
      {text}
    </pre>
  );
}

/** What a write or a delete does to the file: its lines' change, or the file struck through. */
function FileChange({
  action,
  path,
  before,
  after,
  copied,
  made,
  kept = false,
}: {
  action: "write" | "delete";
  path: string;
  before: string | null;
  after: string | null;
  copied: boolean;
  made: boolean;
  /** Not changed after all: refused, failed or stopped. */
  kept?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2" data-slot="determined-file-change">
      {/* Struck through only where it goes: a delete refused or failed leaves the file as it was. */}
      <FilePath gone={action === "delete" && !kept} path={path} />
      {copied ? <CopiedNote made={made} /> : null}
      {action === "write" && after !== null ? (
        before === null ? (
          <FileText text={after} />
        ) : (
          <InstructionsDiff after={after} before={before} />
        )
      ) : null}
    </div>
  );
}

const DONE: Record<string, string> = {
  write: "Saved",
  created: "Added",
  delete: "Deleted",
};

export function EditBotDeterminedFileCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = (output ?? {}) as FileOutput;
  const action =
    read.action ??
    (args.action === "read" || args.action === "delete"
      ? args.action
      : "write");
  const path = str(read.path) ?? str(args.path) ?? "INSTRUCTIONS.md";
  const bot = str(read.bot?.name);
  // The Bot the file is in, drawn as its orb in the card's header.
  const shown = cardBotOf(read.bot) ?? null;
  // In the new design the Bot's files are in Bot settings, under Setup: the link opens this file
  // there (a deleted one, INSTRUCTIONS.md's page, beside the rest).
  const redesign = useRedesign();
  const botId = str(read.bot?.id);
  const screen =
    str(read.screen?.path) && state === "done"
      ? redesign && botId
        ? {
            to: botFilePath(
              botId,
              action === "delete" || path === "INSTRUCTIONS.md"
                ? INSTRUCTIONS_FILE
                : `determined/${path}`,
            ),
            label: openScreen("Bot settings"),
          }
        : {
            to: read.screen?.path as string,
            label: openScreen(read.screen?.label ?? "Instructions & skills"),
          }
      : undefined;

  if (action === "read")
    return (
      <SettingsReadCard
        bot={shown}
        caption={bot ? `${bot}'s determined/ folder` : undefined}
        icon={IconFileText}
        state={state}
        title={fileName(path)}
        wrapTitle
        {...(reason ? { reason } : {})}
        {...(screen ? { link: screen } : {})}
      >
        <div className="flex flex-col gap-2">
          <FilePath path={path} />
          {typeof read.text === "string" ? (
            <FileText text={read.text} />
          ) : (
            <p className="text-muted-foreground text-sm">
              This file isn't text, so it opens on the screen.
            </p>
          )}
        </div>
      </SettingsReadCard>
    );

  const change = settingsChangeOf(output);
  const created = read.created === true;
  const whose = bot ? `${bot}'s` : "the Bot's";
  const title =
    action === "delete"
      ? `Delete ${fileName(path)}`
      : created
        ? `Add a skill to ${bot ?? "the Bot"}`
        : path === "INSTRUCTIONS.md"
          ? `Edit ${whose} instructions`
          : `Edit ${fileName(path)}`;
  const proposed = str(args.text) ?? null;
  return (
    <SettingsChangeCard
      bot={shown}
      // Its summary only: the file's lines are drawn above, never as a row of raw text.
      change={change ? { summary: change.summary } : null}
      icon={action === "delete" ? IconTrash : IconFileText}
      lead={
        state === "running" ? undefined : (
          <FileChange
            action={action}
            after={read.after?.text ?? (state === "done" ? null : proposed)}
            before={read.before?.text ?? null}
            copied={read.copied === true}
            kept={
              state === "unchanged" ||
              state === "refused" ||
              state === "failed" ||
              state === "stopped"
            }
            made={state === "done"}
            path={path}
          />
        )
      }
      state={state}
      stateLabels={{ done: DONE[created ? "created" : action] ?? "Saved" }}
      title={title}
      {...(reason ? { reason } : {})}
    >
      {screen ? <ScreenLink {...screen} /> : null}
    </SettingsChangeCard>
  );
}

/**
 * The approval card's body: the summary, the file, and its lines' change (a new file whole); a
 * delete names the file struck through. A shared skill says this Bot gets its own copy.
 */
export const EditBotDeterminedFileApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const before = (change.before ?? {}) as FileOutput["before"] & object;
  const after = (change.after ?? {}) as FileOutput["after"] & object;
  const action =
    args.action === "delete" || after.present === false ? "delete" : "write";
  const path =
    str(after.path) ?? str(before.path) ?? str(args.path) ?? "INSTRUCTIONS.md";
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{change.summary}</p>
      <FileChange
        action={action}
        after={after.text ?? str(args.text) ?? null}
        before={before.text ?? null}
        copied={str(before.path) !== undefined && before.path !== after.path}
        made={false}
        path={path}
      />
    </div>
  );
};
