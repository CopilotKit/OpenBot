import { useQuery } from "@tanstack/react-query";
import { IconBook } from "@/components/icons";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import { ChangeRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import {
  askedSkill,
  BotRows,
  type BotShown,
  botsOf,
  CantUndo,
  isObject,
  Labelled,
  Reach,
  SkillLine,
  type SkillShown,
  screenLinkOf,
  skillOf,
  TeamRows,
  type TeamShown,
  teamsOf,
  text,
} from "./skills-card-parts";
import { botNamed } from "./update-bot-apps-card";

/**
 * `manage_skills`, drawn: a skill given to a Bot or taken from one, the Bots that offer it or the
 * teams that may use it chosen, a skill deleted, or one written for everyone. The skill is shown as
 * Skills shows one, then each Bot or team it reaches with what happens to it, then who it reaches.
 *
 * What reaches further than the person's own Bots says so first and plainly: a skill written for
 * everyone reaches every Bot an admin gives it to, and a skill deleted can't be brought back, so
 * the card names every Bot that loses it.
 */

type Action =
  | "give_to_bot"
  | "take_from_bot"
  | "set_bots"
  | "set_teams"
  | "delete"
  | "save_for_everyone";

const ACTIONS = new Set<string>([
  "give_to_bot",
  "take_from_bot",
  "set_bots",
  "set_teams",
  "delete",
  "save_for_everyone",
]);

const actionOf = (value: unknown): Action | null =>
  typeof value === "string" && ACTIONS.has(value) ? (value as Action) : null;

/** The skill as a command in a title: "/weekly-report", or "a skill" before one is named. */
const command = (skill: SkillShown | null) =>
  skill?.slug ? `/${skill.slug}` : "a skill";

/** The card's title, the same while it waits, once it ran, and once it was refused. */
export function manageSkillsTitle(
  action: Action | null,
  skill: SkillShown | null,
  bot: string | undefined,
): string {
  switch (action) {
    case "give_to_bot":
      return `Give ${bot ?? "a Bot"} a skill`;
    case "take_from_bot":
      return `Take a skill from ${bot ?? "a Bot"}`;
    case "set_bots":
      return `Choose which Bots offer ${command(skill)}`;
    case "set_teams":
      return `Choose which teams can use ${command(skill)}`;
    case "delete":
      return `Delete ${command(skill)}`;
    case "save_for_everyone":
      return "Write a skill for everyone";
    default:
      return "Change a skill";
  }
}

/** The badge, in the words for what was done where "Changed" isn't one. */
const LABELS: Partial<
  Record<Action, Partial<Record<SettingsChangeState, string>>>
> = {
  delete: { running: "Deleting", done: "Deleted", refused: "Not deleted" },
  save_for_everyone: { running: "Saving", done: "Saved", refused: "Not saved" },
};

/** What a skill written for everyone means, said on the card whatever the server's words. */
const FOR_EVERYONE =
  "Everyone in your organization can run it on every Bot an admin gives it to.";

/** What a deleted skill means for the Bots that offered it. */
const DELETED = "People can't run it anymore, and no Bot offers it.";

/** The skill, the Bots and the teams a result or a preview names. */
type Shown = {
  skill: SkillShown | null;
  bots: BotShown[];
  teams: TeamShown[];
};

function shownOf(value: unknown): Shown {
  if (!isObject(value)) return { skill: null, bots: [], teams: [] };
  return {
    skill: skillOf(value.skill),
    bots: botsOf(value.bots),
    teams: teamsOf(value.teams),
  };
}

/**
 * What a preview names. The approval card is handed the change alone, so the skill, its Bots and
 * its teams are read from the preview's `after` (or `before`, for a delete), wherever the server put
 * them.
 */
function previewOf(change: unknown): Shown {
  const own = shownOf(change);
  if (own.skill || own.bots.length || own.teams.length) return own;
  const record = isObject(change) ? change : {};
  const after = shownOf(record.after);
  const before = shownOf(record.before);
  return {
    skill: after.skill ?? before.skill,
    bots: after.bots.length ? after.bots : before.bots,
    teams: after.teams.length ? after.teams : before.teams,
  };
}

/** The Bot a give or a take is about: the one the result says gains or loses it, or the one asked. */
function botOf(
  action: Action | null,
  bots: readonly BotShown[],
  args: Record<string, unknown>,
  roster: readonly { id: string; name: string }[] | undefined,
  declared: string | undefined,
): string | undefined {
  const asked = text(args.botId);
  const named =
    bots.find((bot) => bot.id === asked || bot.name === asked) ??
    bots.find((bot) =>
      action === "take_from_bot"
        ? bot.change === "loses"
        : bot.change === "gains",
    );
  return named?.name ?? botNamed(roster, args.botId, declared);
}

/** The body both cards draw: the skill, what can't be undone, the Bots and teams, who it reaches. */
function ManageSkillsBody({
  action,
  shown,
  change,
  made,
}: {
  action: Action | null;
  shown: Shown;
  change: unknown;
  made: boolean;
}) {
  const view = changeViewOf(change);
  const forEveryone = action === "save_for_everyone";
  // A Bot that only keeps the skill is said only where the change is about which Bots offer it.
  const bots =
    action === "set_bots" || action === "delete"
      ? shown.bots
      : shown.bots.filter((bot) => bot.change !== "keeps");
  // With no skill, Bots or teams to draw, the server's own rows say what changes.
  const rows =
    !shown.skill && bots.length === 0 && shown.teams.length === 0
      ? (view?.changes ?? [])
      : [];
  return (
    <div className="flex flex-col gap-3" data-skills-card="manage_skills">
      {action === "delete" ? (
        <CantUndo>
          {made ? DELETED : `${DELETED} This can't be undone.`}
        </CantUndo>
      ) : null}
      {shown.skill ? <SkillLine skill={shown.skill} /> : null}
      {bots.length > 0 ? (
        <Labelled
          label={
            action === "delete"
              ? made
                ? "Bots that lost it"
                : "Bots that lose it"
              : "Bots"
          }
        >
          <BotRows bots={bots} made={made} />
        </Labelled>
      ) : null}
      {shown.teams.length > 0 ? (
        <Labelled label="Teams">
          <TeamRows made={made} teams={shown.teams} />
        </Labelled>
      ) : null}
      {rows.length > 0 ? (
        <Labelled label={made ? "What changes" : "What it would change"}>
          <ChangeRows changes={rows} icon={IconBook} />
        </Labelled>
      ) : null}
      <Reach
        affected={view?.affected.summary ? view.affected : null}
        made={made}
        wide={forEveryone}
        {...(forEveryone ? { note: FOR_EVERYONE } : {})}
      />
    </div>
  );
}

export function ManageSkillsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const roster = useQuery(agentListQueryOptions());
  const declared = useDeclaredBotId();
  const action = actionOf(output?.action) ?? actionOf(args.action);
  const answered = shownOf(output);
  const shown: Shown = {
    ...answered,
    skill: answered.skill ?? askedSkill(args),
  };
  const bot = botOf(action, shown.bots, args, roster.data, declared);
  const link = state === "done" ? screenLinkOf(output?.screens) : undefined;
  const labels = action ? LABELS[action] : undefined;
  const view = changeViewOf(output);
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBook}
      lead={
        state === "running" && !shown.skill ? undefined : (
          <div className="flex flex-col gap-3">
            {view?.summary && state === "done" ? (
              <p className="text-sm">{view.summary}</p>
            ) : null}
            <ManageSkillsBody
              action={action}
              change={output}
              made={state === "done"}
              shown={shown}
            />
          </div>
        )
      }
      state={state}
      title={manageSkillsTitle(action, shown.skill, bot)}
      {...(labels ? { stateLabels: labels } : {})}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/** What the approval card shows while it waits: the change in a sentence, then the body. */
export const ManageSkillsApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const action = actionOf(args.action);
  const preview = previewOf(change);
  const shown: Shown = {
    ...preview,
    skill: preview.skill ?? askedSkill(args),
  };
  const bot = botOf(action, shown.bots, args, undefined, undefined);
  return (
    <div className="flex flex-col gap-3" data-skills-approval="manage_skills">
      <div className="flex flex-col gap-0.5">
        <p className="font-medium text-sm">
          {manageSkillsTitle(action, shown.skill, bot)}
        </p>
        {change.summary ? (
          <p className="text-muted-foreground text-sm">{change.summary}</p>
        ) : null}
      </div>
      <ManageSkillsBody
        action={action}
        change={change}
        made={false}
        shown={shown}
      />
    </div>
  );
};
