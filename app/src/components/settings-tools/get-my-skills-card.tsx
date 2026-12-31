import { Link } from "@tanstack/react-router";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconBook } from "@/components/icons";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { CardRows } from "./admin-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";
import {
  type BotShown,
  botsOf,
  Command,
  counted,
  isObject,
  type SkillShown,
  screenLinkOf,
  screensOf,
  skillOf,
} from "./skills-card-parts";

/**
 * `get_my_skills`: the skills the person can use, as Skills lists them. Each row is the skill's
 * name and one-liner, then its command and the Bots that offer it by their avatars, and opens the
 * skill's own page. An admin also sees the teams each one is given to.
 */

type Listed = SkillShown & {
  bots: BotShown[];
  botCount: number;
  teams: string[] | null;
};

/** Rows drawn in the card; the rest are counted, and the Skills page has them all. */
const SHOWN = 8;

function listedOf(value: unknown): Listed | null {
  const skill = skillOf(value);
  if (!skill || !isObject(value)) return null;
  const bots = botsOf(value.bots);
  return {
    ...skill,
    bots,
    botCount: typeof value.botCount === "number" ? value.botCount : bots.length,
    teams: Array.isArray(value.teams)
      ? value.teams.filter(
          (team): team is string => typeof team === "string" && !!team,
        )
      : null,
  };
}

/** Whose a skill is, beside its name as the Skills page marks how one was made. */
function mark(skill: Listed): string | null {
  if (skill.whose === "yours") return "Yours";
  if (skill.whose === "everyone") return "For everyone";
  if (skill.whose === "someone_else") return skill.owner ?? "Someone else's";
  return null;
}

/** Who offers it, in words: "Offered by Scout and 2 more", "No Bot offers it yet". */
function offeredBy(skill: Listed): string {
  const [first, second] = skill.bots;
  if (skill.botCount === 0 || !first) return "No Bot offers it yet";
  if (skill.botCount === 1) return `Offered by ${first.name}`;
  if (skill.botCount === 2 && second)
    return `Offered by ${first.name} and ${second.name}`;
  return `Offered by ${first.name} and ${skill.botCount - 1} more`;
}

/** The Bots that offer it, as a short stack of avatars. */
function Avatars({ bots }: { bots: readonly BotShown[] }) {
  if (bots.length === 0) return null;
  return (
    <span aria-hidden className="flex -space-x-1.5">
      {bots.slice(0, 4).map((bot) => (
        <span className="rounded-full ring-2 ring-muted" key={bot.id}>
          <AbstractAvatar
            finish={bot.finish}
            name={bot.name}
            seed={bot.avatarSeed}
            size={18}
          />
        </span>
      ))}
    </span>
  );
}

function SkillRow({ skill, admin }: { skill: Listed; admin: boolean }) {
  const whose = mark(skill);
  const to = admin ? "/admin/skills/$slug" : "/skills/$slug";
  return (
    <Item
      className="rounded-none hover:bg-foreground/5"
      data-skill={skill.slug}
      render={<Link params={{ slug: skill.slug }} to={to} />}
      size="sm"
    >
      <ItemContent className="min-w-0 gap-1">
        {/* Inline, so the mark follows the name as the Skills page marks one, and wraps with it. */}
        <ItemTitle className="line-clamp-none block w-auto min-w-0 break-words">
          {skill.title}
          {whose ? (
            <span className="ml-2 font-normal text-muted-foreground text-xs">
              {whose}
            </span>
          ) : null}
        </ItemTitle>
        {skill.summary ? (
          <ItemDescription>{skill.summary}</ItemDescription>
        ) : null}
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <Command slug={skill.slug} />
          <span className="flex min-w-0 items-center gap-1.5">
            <Avatars bots={skill.bots} />
            <span>{offeredBy(skill)}</span>
          </span>
        </span>
        {skill.teams && skill.teams.length > 0 ? (
          <span className="text-muted-foreground text-xs" data-teams>
            Teams: {skill.teams.join(", ")}
          </span>
        ) : null}
      </ItemContent>
    </Item>
  );
}

export function GetMySkillsCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const skills = (Array.isArray(output?.skills) ? output.skills : [])
    .map(listedOf)
    .filter((skill): skill is Listed => !!skill && !!skill.slug);
  const total =
    typeof output?.total === "number" ? output.total : skills.length;
  const yours = skills.filter((skill) => skill.whose === "yours").length;
  const admin = screensOf(output?.screens)[0]?.path.startsWith("/admin");
  const shown = skills.slice(0, SHOWN);
  const link = screenLinkOf(output?.screens) ?? {
    to: "/skills",
    label: "Open Skills",
  };
  return (
    <SettingsReadCard
      caption={
        total === 0
          ? "No skills yet."
          : yours > 0
            ? `${counted(total, "skill", "skills")}, ${yours} of them yours.`
            : `${counted(total, "skill", "skills")}.`
      }
      icon={IconBook}
      link={link}
      state={state}
      title="Your skills"
      {...(reason ? { reason } : {})}
    >
      {shown.length > 0 ? (
        <CardRows>
          {shown.map((skill, index) => (
            <div key={skill.slug}>
              {index > 0 ? <Separator /> : null}
              <SkillRow admin={Boolean(admin)} skill={skill} />
            </div>
          ))}
        </CardRows>
      ) : state === "done" ? (
        <p className="text-muted-foreground text-sm">
          No skills yet. Write one with New skill on the Skills page.
        </p>
      ) : null}
      {total > shown.length ? (
        <p className="text-muted-foreground text-xs">
          And {total - shown.length} more on the Skills page.
        </p>
      ) : null}
    </SettingsReadCard>
  );
}
