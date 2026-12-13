import { IconBook } from "@/components/icons";
import { skillTitle } from "@/lib/learning/display";
import { cn } from "@/lib/utils";
import { ChangeRows } from "./admin-card-parts";
import { changeLinesOf } from "./bot-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsChangeCard } from "./settings-change-card";
import { Labelled, SkillLine, type SkillShown } from "./skills-card-parts";

/**
 * `write_skill`, drawn: the Skills page's New skill, and a change to one of the person's own skills,
 * done by asking any Bot. The skill is drawn as Skills lists it (its title, its one-liner, who wrote
 * it and its `/` command). A new skill shows its instructions; a change shows only what changed, row
 * by row, before over after. Live and after a reload, from the call's arguments and its answer alone.
 */

type Action = "create" | "edit";

/** A skill as the tool carries it: the command, the title, the one-liner and the instructions. */
type Skill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function skillOf(value: unknown): Skill | null {
  if (!isRecord(value)) return null;
  const slug = text(value.slug).replace(/^\//, "");
  if (!slug) return null;
  return {
    slug,
    title: text(value.title) || skillTitle(slug),
    summary: text(value.summary),
    instructions: text(value.instructions),
  };
}

/** The skill a call writes, from its arguments, before there is an answer. */
const askedSkill = (args: Record<string, unknown>): Skill | null =>
  skillOf({ ...args, slug: text(args.slug).toLowerCase() });

/** As the Skills list draws it: this person's own, by its command. */
const shown = (skill: Skill): SkillShown => ({
  slug: skill.slug,
  title: skill.title,
  summary: skill.summary,
  whose: "yours",
  owner: null,
});

/** A new skill or a change to one, by what the answer or the preview says it was before. */
function actionOf(value: unknown, before: unknown): Action | null {
  if (value === "create" || value === "edit") return value;
  if (!isRecord(before) || !("skill" in before)) return null;
  return before.skill ? "edit" : "create";
}

/** The card's title, the same while it runs, once it ran, and once it was refused. */
export function writeSkillTitle(action: Action | null, slug: string): string {
  const command = slug ? `/${slug}` : "a skill";
  return action === "edit" ? `Change ${command}` : `Write ${command}`;
}

/** The skill's instructions: clamped on the card, scrolled whole while the person is asked. */
function Instructions({
  instructions,
  whole,
}: {
  instructions: string;
  whole: boolean;
}) {
  if (!instructions) return null;
  return (
    <Labelled label="Instructions">
      {/* The clamp is on the words, inside the box's padding, so no cut line shows under it. */}
      <div
        className={cn(
          "rounded-lg border border-border bg-muted px-3 py-2.5 text-sm",
          whole && "max-h-56 overflow-y-auto",
        )}
      >
        <p
          className={cn(
            "whitespace-pre-line break-words",
            !whole && "line-clamp-6",
          )}
          data-instructions
        >
          {instructions}
        </p>
      </div>
    </Labelled>
  );
}

/**
 * The body both cards draw: the skill, then for a new one its instructions, and for a change the rows
 * that changed. A change to a skill's instructions is in its rows already, shortened by the server.
 */
function WriteSkillBody({
  action,
  skill,
  changes,
  made,
}: {
  action: Action | null;
  skill: Skill;
  changes: unknown;
  made: boolean;
}) {
  const rows = action === "edit" ? changeLinesOf(changes) : [];
  return (
    <div className="flex flex-col gap-3" data-write-skill={action ?? "write"}>
      <SkillLine skill={shown(skill)} />
      {action === "edit" ? (
        rows.length > 0 ? (
          <Labelled label={made ? "What changed" : "What it would change"}>
            <ChangeRows changes={rows} icon={IconBook} />
          </Labelled>
        ) : null
      ) : (
        <Instructions instructions={skill.instructions} whole={!made} />
      )}
    </div>
  );
}

export function WriteSkillCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const answered = skillOf(output?.skill);
  const skill = answered ?? askedSkill(args);
  const action = actionOf(output?.action, output?.before);
  const made = state === "done" ? answered : null;
  const screen = isRecord(output?.screen) ? output.screen : {};
  const path = text(screen.path);
  const link =
    made && path.startsWith("/")
      ? { to: path, label: openScreen(text(screen.label) || made.title) }
      : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBook}
      lead={
        made ? (
          <WriteSkillBody
            action={action}
            changes={output?.changes}
            made
            skill={made}
          />
        ) : state === "running" && skill ? (
          <SkillLine skill={shown(skill)} />
        ) : undefined
      }
      state={state}
      stateLabels={{
        running: "Saving",
        done: action === "edit" ? "Changed" : "Saved",
        refused: "Not saved",
      }}
      title={writeSkillTitle(action, skill?.slug ?? "")}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/**
 * The approval card's body while `write_skill` waits: for a new skill the server's sentence (whose
 * second half says where the skill can be used), the skill as Skills would list it, and for a new
 * skill the whole of its instructions, for a change what it changes.
 */
export const WriteSkillApproval: SettingsApprovalBody = ({ args, change }) => {
  const after = isRecord(change.after) ? change.after.skill : undefined;
  const skill = skillOf(after) ?? askedSkill(args);
  const action = actionOf(undefined, change.before) ?? "create";
  // A change's sentence is the card's title again ("Change your skill /standup."): said once.
  const said = action === "create" ? change.summary : "";
  return (
    <div className="flex flex-col gap-3" data-write-skill="approval">
      {said ? <p className="text-sm">{said}</p> : null}
      {skill ? (
        <WriteSkillBody
          action={action}
          changes={change.changes}
          made={false}
          skill={skill}
        />
      ) : null}
    </div>
  );
};
