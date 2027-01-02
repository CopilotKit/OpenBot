import { createTwoFilesPatch } from "diff";
import { DiffFrame } from "@/components/channels/diff-view";
import { Badge } from "@/components/gallery/frame";
import { IconArrowDown, IconBrain, IconFolder } from "@/components/icons";
import { MetaLine } from "@/components/meta-line";
import { Badge as UiBadge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import { CardRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { SettingsChangeCard } from "./settings-change-card";
import {
  CantUndo,
  counted,
  isObject,
  Labelled,
  Reach,
  screenLinkOf,
  text,
} from "./skills-card-parts";
import { botNamed } from "./update-bot-apps-card";

/**
 * `edit_learned_skill`, `forget_learned_skill` and `move_learned_skill`, drawn: a skill a Bot learned,
 * from Bot admin's learned/ folder, edited, forgotten or moved to determined/. The skill is shown as learned/ shows it (its name, its
 * one-liner, whose it is), an edit as a diff of each file it changes, and a forget as what the Bot
 * stops doing. The approval card shows the same before anything is saved.
 *
 * Read only from the call's arguments and the tool's structured output, so a card is the same live and
 * after a reload, and tolerantly: a field this app doesn't know is left out, never drawn as text.
 */

type Scope = "global" | "personal";

type LearnedFile = { path: string; text: string | null };

type LearnedShown = {
  name: string;
  description: string;
  scope: Scope | null;
  bot: string;
  files: LearnedFile[];
};

const scopeOf = (value: unknown): Scope | null =>
  value === "global" || value === "personal" ? value : null;

function filesOf(value: unknown): LearnedFile[] {
  return Array.isArray(value)
    ? value.flatMap((file): LearnedFile[] =>
        isObject(file) && text(file.path)
          ? [
              {
                path: text(file.path),
                text: typeof file.text === "string" ? file.text : null,
              },
            ]
          : [],
      )
    : [];
}

/** The learned skill a result or a preview names, or null when it names none. */
function learnedOf(value: unknown): LearnedShown | null {
  if (!isObject(value) || !text(value.name)) return null;
  return {
    name: text(value.name),
    description: text(value.description),
    scope: scopeOf(value.scope),
    bot: text(value.botName),
    files: filesOf(value.files),
  };
}

/** The learned skill a call asks about, before there is an answer. */
function askedLearned(args: Record<string, unknown>): LearnedShown | null {
  const name = text(args.skillName);
  if (!name) return null;
  return {
    name,
    description: "",
    scope: scopeOf(args.scope),
    bot: "",
    files: filesOf(args.files),
  };
}

/** The skill a preview names: in its `after`, or its `before` for a forget. */
function previewOf(change: unknown): {
  before: LearnedShown | null;
  after: LearnedShown | null;
} {
  const record = isObject(change) ? change : {};
  const skillIn = (side: unknown) =>
    isObject(side) ? learnedOf(side.skill) : null;
  return { before: skillIn(record.before), after: skillIn(record.after) };
}

/** Whose a learned skill is, in the words learned/ uses for its two folders. */
const WHOSE: Record<Scope, string> = {
  global: "Shared with everyone",
  personal: "Only for you",
};

/** Who an edit or a forget reaches, said on the card whatever the server's words. */
const REACHES: Record<Scope, string> = {
  global:
    "Everyone who uses this Bot and benefits from its learning, from their next conversation.",
  personal: "Only you, from your next conversation with this Bot.",
};

function useBotName(
  shown: LearnedShown | null,
  args: Record<string, unknown>,
): string | undefined {
  // Named by the one rule: never the coordinator's own name.
  const roster = useNamedBotList();
  const declared = useDeclaredBotId();
  return shown?.bot || botNamed(roster.data, args.botId, declared);
}

/** One learned skill, as learned/ heads its files: its name, its one-liner, then whose it is. */
function LearnedSkillLine({
  skill,
  bot,
  files,
}: {
  skill: LearnedShown;
  bot: string | undefined;
  files?: number;
}) {
  return (
    <CardRows>
      <Item data-learned-skill={skill.name} size="sm">
        <ItemMedia variant="icon">
          <IconBrain />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-auto">
            <span className="truncate">{skill.name}</span>
          </ItemTitle>
          {skill.description ? (
            <ItemDescription>{skill.description}</ItemDescription>
          ) : null}
          <MetaLine className="text-xs" data-learned-meta>
            <Badge tone="caution">Learned</Badge>
            {bot ? <span>by {bot}</span> : null}
            {skill.scope ? (
              <span data-scope={skill.scope}>{WHOSE[skill.scope]}</span>
            ) : null}
            {files ? <span>{counted(files, "file", "files")}</span> : null}
          </MetaLine>
        </ItemContent>
      </Item>
    </CardRows>
  );
}

/** Each file an edit changes, as a diff of its text before and after, in the code block's frame. */
function FileDiffs({
  before,
  after,
}: {
  before: readonly LearnedFile[];
  after: readonly LearnedFile[];
}) {
  const diffs = after.flatMap((file) => {
    if (file.text === null) return [];
    const was = before.find((old) => old.path === file.path)?.text ?? "";
    if (was === file.text) return [];
    const patch = createTwoFilesPatch(
      file.path,
      file.path,
      was,
      file.text,
      undefined,
      undefined,
      { context: 3 },
    );
    // jsdiff heads a patch with "Index:" and a rule, which the diff view would read as a second file.
    return [{ path: file.path, patch: patch.slice(patch.indexOf("--- ")) }];
  });
  if (diffs.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-learned-diffs={diffs.length}>
      {diffs.map((diff) => (
        <DiffFrame key={diff.path} limit={16} text={diff.patch} />
      ))}
    </div>
  );
}

/** The card's title, the same while it waits, once it ran and once it was refused. */
export function learnedSkillTitle(
  tool: "edit_learned_skill" | "forget_learned_skill" | "move_learned_skill",
  name: string | undefined,
): string {
  if (tool === "edit_learned_skill")
    return name ? `Edit the learned skill “${name}”` : "Edit a learned skill";
  if (tool === "move_learned_skill")
    return name
      ? `Move the learned skill “${name}” to determined/`
      : "Move a learned skill to determined/";
  return name ? `Forget the learned skill “${name}”` : "Forget a learned skill";
}

function EditBody({
  skill,
  bot,
  before,
  after,
  change,
  made,
}: {
  skill: LearnedShown;
  bot: string | undefined;
  before: readonly LearnedFile[];
  after: readonly LearnedFile[];
  change: unknown;
  made: boolean;
}) {
  const view = changeViewOf(change);
  return (
    <div className="flex flex-col gap-3" data-learned-card="edit">
      <LearnedSkillLine bot={bot} skill={skill} />
      {after.length > 0 ? (
        <Labelled label={made ? "What changed" : "What it would change"}>
          <FileDiffs after={after} before={before} />
        </Labelled>
      ) : null}
      <Reach
        affected={view?.affected.summary ? view.affected : null}
        made={made}
        {...(skill.scope ? { note: REACHES[skill.scope] } : {})}
      />
    </div>
  );
}

/** Only the files an edit names, as the answer has them: the skill's other files didn't change. */
function editedFiles(
  answered: LearnedShown | null,
  args: Record<string, unknown>,
): LearnedFile[] {
  const asked = filesOf(args.files);
  if (!answered) return asked;
  const paths = new Set(asked.map((file) => file.path));
  return paths.size
    ? answered.files.filter((file) => paths.has(file.path))
    : answered.files;
}

export function EditLearnedSkillCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const answered = learnedOf(output?.skill);
  const skill = answered ?? askedLearned(args);
  const named = useBotName(skill, args);
  const bot = text(output?.botName) || named;
  const made = state === "done" && answered !== null;
  // The server's change fields: `before` is `{ skill }` with only the edited files, as the preview's.
  const before = previewOf(output).before?.files ?? [];
  const link = state === "done" ? screenLinkOf(output?.screens) : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBrain}
      lead={
        skill && (made || state === "running") ? (
          made ? (
            <EditBody
              after={editedFiles(answered, args)}
              before={before}
              bot={bot}
              change={output}
              made
              skill={skill}
            />
          ) : (
            <LearnedSkillLine bot={bot} skill={skill} />
          )
        ) : undefined
      }
      state={state}
      stateLabels={{ running: "Saving", done: "Edited", refused: "Not saved" }}
      title={learnedSkillTitle("edit_learned_skill", skill?.name)}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

export const EditLearnedSkillApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const preview = previewOf(change);
  const skill = preview.after ?? preview.before ?? askedLearned(args);
  const bot = useBotName(skill, args);
  if (!skill) return null;
  const after = preview.after?.files.length
    ? preview.after.files
    : filesOf(args.files);
  return (
    <div className="flex flex-col gap-3" data-learned-approval="edit">
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      <EditBody
        after={after}
        before={preview.before?.files ?? []}
        bot={bot}
        change={change}
        made={false}
        skill={skill}
      />
    </div>
  );
};

/** What forgetting does, said first: the Bot stops using it, and learned/ no longer lists it. */
const FORGOTTEN =
  "The Bot stops using this skill from its next conversation, and it leaves learned/.";

function ForgetBody({
  skill,
  bot,
  change,
  made,
}: {
  skill: LearnedShown;
  bot: string | undefined;
  change: unknown;
  made: boolean;
}) {
  const view = changeViewOf(change);
  // The server says it can't be undone in its sentence on who it reaches (a global skill's); the card
  // says it only where the server does not, so it is said once either way.
  const saidByServer = /can't be undone/i.test(view?.affected.summary ?? "");
  return (
    <div className="flex flex-col gap-3" data-learned-card="forget">
      <CantUndo>
        {saidByServer ? FORGOTTEN : `${FORGOTTEN} It can't be undone.`}
      </CantUndo>
      <LearnedSkillLine bot={bot} files={skill.files.length} skill={skill} />
      <Reach
        affected={view?.affected.summary ? view.affected : null}
        made={made}
        {...(skill.scope ? { note: REACHES[skill.scope] } : {})}
      />
    </div>
  );
}

export function ForgetLearnedSkillCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  // `forgotten` names the skill; the change fields' `before` still has its one-liner and its files.
  const answered = learnedOf(output?.forgotten);
  const was = previewOf(output).before;
  const skill = answered
    ? {
        ...answered,
        description: answered.description || was?.description || "",
        files: answered.files.length ? answered.files : (was?.files ?? []),
      }
    : askedLearned(args);
  const bot = useBotName(skill, args);
  const link = state === "done" ? screenLinkOf(output?.screens) : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBrain}
      lead={
        skill && state !== "refused" && state !== "failed" ? (
          state === "done" ? (
            <ForgetBody bot={bot} change={output} made skill={skill} />
          ) : (
            <LearnedSkillLine bot={bot} skill={skill} />
          )
        ) : undefined
      }
      state={state}
      stateLabels={{
        running: "Forgetting",
        done: "Forgotten",
        refused: "Not forgotten",
      }}
      title={learnedSkillTitle("forget_learned_skill", skill?.name)}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/**
 * What moving does, said first: the skill becomes one people wrote, as it reaches the Bot now, and the
 * learned copy goes, so the Bot gets it once (moveBotLearnedSkill's own words).
 */
const MOVED =
  "It becomes a skill people wrote, in determined/, as it reaches the Bot now, and the learned copy is forgotten, so the Bot gets it once. Only this Bot has it.";

/** Who a moved skill reaches, where the server doesn't say: the same people, from determined/. */
const MOVE_REACHES =
  "Everyone who uses this Bot stops getting it as a learned skill and gets it from determined/ instead, from their next conversation.";

/**
 * Where a moved skill was and where it goes, as Instructions and skills names its two roots: the
 * learned/ chip and path above, an arrow, the determined/ chip and path below. Stacked, for the chat's
 * narrow column.
 */
function FolderMove({ name, made }: { name: string; made: boolean }) {
  const row = (
    scope: string,
    variant: "warning" | "in-progress",
    path: string,
    side: "from" | "to",
  ) => (
    <div className="flex min-w-0 flex-col gap-1" data-folder={side}>
      <span>
        <UiBadge variant={variant}>{scope}</UiBadge>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 font-mono text-muted-foreground text-xs">
        <IconFolder aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 break-all">{path}</span>
      </span>
    </div>
  );
  return (
    <CardRows>
      <div
        className="flex flex-col gap-2 p-3"
        data-learned-move={made ? "moved" : "would-move"}
      >
        {row(
          "Learned · shared with everyone",
          "warning",
          `learned/global/${name}/`,
          "from",
        )}
        <IconArrowDown
          aria-label={made ? "moved to" : "would move to"}
          className="size-4 text-muted-foreground"
          role="img"
        />
        {row("Determined", "in-progress", `determined/${name}/`, "to")}
      </div>
    </CardRows>
  );
}

function MoveBody({
  skill,
  bot,
  change,
  made,
}: {
  skill: LearnedShown;
  bot: string | undefined;
  change: unknown;
  made: boolean;
}) {
  const view = changeViewOf(change);
  return (
    <div className="flex flex-col gap-3" data-learned-card="move">
      <LearnedSkillLine
        bot={bot}
        skill={skill}
        {...(skill.files.length ? { files: skill.files.length } : {})}
      />
      <Labelled label={made ? "Where it went" : "Where it would go"}>
        <FolderMove made={made} name={skill.name} />
      </Labelled>
      <p className="text-muted-foreground text-sm">{MOVED}</p>
      {/* The server's sentence on who it reaches, or the card's own where it sends none. */}
      <Reach
        affected={view?.affected.summary ? view.affected : null}
        made={made}
        {...(view?.affected.summary ? {} : { note: MOVE_REACHES })}
      />
    </div>
  );
}

/** Only a Bot's own learned skill moves: one shown with no scope is the Bot's. */
const asGlobal = (skill: LearnedShown): LearnedShown => ({
  ...skill,
  scope: skill.scope ?? "global",
});

export function MoveLearnedSkillCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  // `moved` names the skill; the change fields' `before` has its one-liner and its files.
  const answered = learnedOf(output?.moved);
  const was = previewOf(output).before;
  const found = answered
    ? {
        ...answered,
        description: answered.description || was?.description || "",
        files: answered.files.length ? answered.files : (was?.files ?? []),
      }
    : (was ?? askedLearned(args));
  const skill = found ? asGlobal(found) : null;
  // `moved.botName`, read into the skill, names the Bot; else the roster does.
  const shownBot = useBotName(skill, args);
  const made = state === "done" && answered !== null;
  const link = state === "done" ? screenLinkOf(output?.screens) : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBrain}
      lead={
        skill && state !== "refused" && state !== "failed" ? (
          made ? (
            <MoveBody bot={shownBot} change={output} made skill={skill} />
          ) : (
            <LearnedSkillLine bot={shownBot} skill={skill} />
          )
        ) : undefined
      }
      state={state}
      stateLabels={{ running: "Moving", done: "Moved", refused: "Not moved" }}
      title={learnedSkillTitle("move_learned_skill", skill?.name)}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

export const MoveLearnedSkillApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const preview = previewOf(change);
  const found = preview.before ?? preview.after ?? askedLearned(args);
  const skill = found ? asGlobal(found) : null;
  const bot = useBotName(skill, args);
  if (!skill) return null;
  return (
    <div className="flex flex-col gap-3" data-learned-approval="move">
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      <MoveBody bot={bot} change={change} made={false} skill={skill} />
    </div>
  );
};

export const ForgetLearnedSkillApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const preview = previewOf(change);
  const skill = preview.before ?? askedLearned(args);
  const bot = useBotName(skill, args);
  if (!skill) return null;
  return (
    <div className="flex flex-col gap-3" data-learned-approval="forget">
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      <ForgetBody bot={bot} change={change} made={false} skill={skill} />
    </div>
  );
};
