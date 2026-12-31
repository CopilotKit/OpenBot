import { formatDate } from "@openbot/shared/time-text";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Badge, type Tone } from "@/components/gallery/frame";
import { MetaLine } from "@/components/meta-line";
import {
  IconAlertTriangle,
  IconBook,
  IconUsers,
  IconUsersGroup,
  IconWorld,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { statusInk } from "@/components/ui/status-tint";
import { Switch } from "@/components/ui/switch";
import { skillTitle } from "@/lib/learning/display";
import { cn } from "@/lib/utils";
import { AffectedRows, CardLabel, CardRows } from "./admin-card-parts";
import type { Affected } from "./admin-tool-results";
import { openScreen, type SettingsScreenLink } from "./screen-link";

/**
 * The pieces the skills, learning and memory cards are drawn from, so a change a Bot made reads as
 * the screen it came from: a skill as Skills shows one (its name, its one-liner, who wrote it and
 * its `/` command), a Bot by its avatar, a switch as the screens draw it, and who a change reaches.
 *
 * Every card reads only the tool's structured output and the call's arguments, so it is drawn the
 * same live and from history after a reload. Read tolerantly: a field this app doesn't know is left
 * out, never drawn as text.
 */

export const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

export const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A screen the change shows on, as the server names it. */
export type Screen = { label: string; path: string };

/** The screens a result names, in order. The first is the card's link. */
export function screensOf(value: unknown): Screen[] {
  return Array.isArray(value)
    ? value.flatMap((screen): Screen[] =>
        isObject(screen) && text(screen.label) && text(screen.path)
          ? [{ label: text(screen.label), path: text(screen.path) }]
          : [],
      )
    : [];
}

/** The link at the foot of a card: "Open Skills ›", to the first screen the result names. */
export function screenLinkOf(value: unknown): SettingsScreenLink | undefined {
  const [first] = screensOf(value);
  return first ? { to: first.path, label: openScreen(first.label) } : undefined;
}

export type Whose = "yours" | "everyone" | "someone_else";

/** A skill as the Skills screens show one. */
export type SkillShown = {
  slug: string;
  title: string;
  summary: string;
  whose: Whose | null;
  owner: string | null;
};

const WHOSE = new Set(["yours", "everyone", "someone_else"]);

/** The skill a result or a preview names, or null when it names none. */
export function skillOf(value: unknown): SkillShown | null {
  if (!isObject(value)) return null;
  const slug = text(value.slug).replace(/^\//, "");
  if (!slug && !text(value.title)) return null;
  return {
    slug,
    title: text(value.title) || slug,
    summary: text(value.summary),
    whose: WHOSE.has(String(value.whose)) ? (value.whose as Whose) : null,
    owner: text(value.owner) || null,
  };
}

/** The skill a call asks about, before there is an answer: its command, and a title if one was given. */
export function askedSkill(args: Record<string, unknown>): SkillShown | null {
  const slug = text(args.skill).replace(/^\//, "");
  if (!slug && !text(args.title)) return null;
  return {
    slug,
    // A command read as words, until the answer names the skill: "refund-triage" is "Refund triage".
    title: text(args.title) || skillTitle(slug),
    summary: text(args.summary),
    whose: null,
    owner: null,
  };
}

/** Who wrote a skill, as a skill's own page says it under its name. */
export function whoWrote(skill: Pick<SkillShown, "whose" | "owner">): string {
  if (skill.whose === "yours") return "Written by you";
  if (skill.whose === "everyone") return "Written for everyone";
  if (skill.whose === "someone_else")
    return skill.owner
      ? `Written by ${skill.owner}`
      : "Written by someone in your organization";
  return "";
}

/** A skill's command, in the type a person types it in. */
export function Command({ slug }: { slug: string }) {
  return (
    <span className="font-mono text-muted-foreground text-xs" data-command>
      /{slug}
    </span>
  );
}

/**
 * One skill, as Skills lists it and its page heads it: the name, the one-liner, then who wrote it and
 * the command that runs it.
 */
export function SkillLine({ skill }: { skill: SkillShown }) {
  const who = whoWrote(skill);
  return (
    <CardRows>
      <Item data-skill={skill.slug || skill.title} size="sm">
        <ItemMedia variant="icon">
          <IconBook />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-auto">
            <span className="truncate">{skill.title}</span>
          </ItemTitle>
          {skill.summary ? (
            <ItemDescription>{skill.summary}</ItemDescription>
          ) : null}
          <MetaLine className="text-xs">
            {who ? <span>{who}</span> : null}
            {skill.slug ? <Command slug={skill.slug} /> : null}
          </MetaLine>
        </ItemContent>
      </Item>
    </CardRows>
  );
}

export type Change = "gains" | "loses" | "keeps";

/** What happens to a Bot or team, while the change waits and once it was made. */
const CHANGE: Record<Change, { label: string; made: string; tone: Tone }> = {
  gains: { label: "Gains it", made: "Gained it", tone: "positive" },
  loses: { label: "Loses it", made: "Lost it", tone: "negative" },
  keeps: { label: "Keeps it", made: "Kept it", tone: "neutral" },
};

function ChangeBadge({ change, made }: { change: Change; made: boolean }) {
  return (
    <Badge tone={CHANGE[change].tone}>
      {made ? CHANGE[change].made : CHANGE[change].label}
    </Badge>
  );
}

const changeOf = (value: unknown): Change | undefined =>
  value === "gains" || value === "loses" || value === "keeps"
    ? value
    : undefined;

/** A Bot, as the Bots page draws it: its avatar and its name. */
export type BotShown = {
  id: string;
  name: string;
  avatarSeed: string;
  /** The finish somebody chose for the Bot, where the answer names one; else null. */
  finish: string | null;
  change?: Change;
};

/** The Bots a result names, with what happens to each. */
export function botsOf(value: unknown): BotShown[] {
  return Array.isArray(value)
    ? value.flatMap((bot): BotShown[] => {
        if (!isObject(bot) || !text(bot.name)) return [];
        const change = changeOf(bot.change);
        return [
          {
            id: text(bot.id) || text(bot.name),
            name: text(bot.name),
            avatarSeed: text(bot.avatarSeed) || text(bot.id) || text(bot.name),
            finish: text(bot.finish) || null,
            ...(change ? { change } : {}),
          },
        ];
      })
    : [];
}

/** A team, and what happens to it. */
export type TeamShown = { name: string; change?: Change };

export function teamsOf(value: unknown): TeamShown[] {
  return Array.isArray(value)
    ? value.flatMap((team): TeamShown[] => {
        if (typeof team === "string" && team.trim())
          return [{ name: team.trim() }];
        if (!isObject(team) || !text(team.name)) return [];
        const change = changeOf(team.change);
        return [{ name: text(team.name), ...(change ? { change } : {}) }];
      })
    : [];
}

/** What changes first: a Bot or team that gains or loses it before one that keeps it. */
const ORDER: Record<Change, number> = { gains: 0, loses: 0, keeps: 1 };
const byChange = <T extends { change?: Change }>(list: readonly T[]) =>
  [...list].sort(
    (a, b) =>
      (a.change ? ORDER[a.change] : 2) - (b.change ? ORDER[b.change] : 2),
  );

/** Rows shown by name; the rest are counted in a last line. */
const SHOWN = 6;

function More({ count, noun }: { count: number; noun: [string, string] }) {
  if (count <= 0) return null;
  return (
    <>
      <Separator />
      <p className="px-3 py-2.5 text-muted-foreground text-xs">
        And {count} more {count === 1 ? noun[0] : noun[1]}.
      </p>
    </>
  );
}

/** Each Bot as a row: its avatar, its name, and whether it gains, loses or keeps the skill. */
export function BotRows({
  bots,
  total,
  made = false,
}: {
  bots: readonly BotShown[];
  /** How many there are in all, when the result names only some of them. */
  total?: number;
  /** The change was made: each badge says what happened. */
  made?: boolean;
}) {
  const shown = byChange(bots).slice(0, SHOWN);
  return (
    <CardRows>
      {shown.map((bot, index) => (
        <div data-bot={bot.name} key={bot.id}>
          {index > 0 ? <Separator /> : null}
          <Item size="sm">
            <ItemMedia>
              <AbstractAvatar
                finish={bot.finish}
                name={bot.name}
                seed={bot.avatarSeed}
                size={32}
              />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-auto min-w-0">
                <span className="truncate">{bot.name}</span>
              </ItemTitle>
            </ItemContent>
            {bot.change ? (
              <ItemActions>
                <ChangeBadge change={bot.change} made={made} />
              </ItemActions>
            ) : null}
          </Item>
        </div>
      ))}
      <More
        count={Math.max(0, (total ?? bots.length) - shown.length)}
        noun={["Bot", "Bots"]}
      />
    </CardRows>
  );
}

/** Each team as a row, as Teams names it, and whether its people gain, lose or keep the skill. */
export function TeamRows({
  teams,
  made = false,
}: {
  teams: readonly TeamShown[];
  made?: boolean;
}) {
  const shown = byChange(teams).slice(0, SHOWN);
  return (
    <CardRows>
      {shown.map((team, index) => (
        <div data-team={team.name} key={team.name}>
          {index > 0 ? <Separator /> : null}
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconUsersGroup />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-auto min-w-0">
                <span className="truncate">{team.name}</span>
              </ItemTitle>
            </ItemContent>
            {team.change ? (
              <ItemActions>
                <ChangeBadge change={team.change} made={made} />
              </ItemActions>
            ) : null}
          </Item>
        </div>
      ))}
      <More count={teams.length - shown.length} noun={["team", "teams"]} />
    </CardRows>
  );
}

/** A group of rows under its small label, as a card's sections are drawn. */
export function Labelled({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div data-section={label}>
      <CardLabel>{label}</CardLabel>
      {children}
    </div>
  );
}

/**
 * Who a change reaches. A change that reaches every Bot in the organization (a skill written for
 * everyone, a learned skill published or shared with every Bot) is marked in `warning`, the colour
 * for what may not go as the person expects, with a world in place of people, so it is never read
 * past.
 */
export function Reach({
  affected,
  wide = false,
  note,
  made = true,
}: {
  affected: Affected | null;
  /** Reaches every Bot in the organization. */
  wide?: boolean;
  /** A sentence of the card's own under who it reaches: what that means. */
  note?: string;
  /** False for a change that wasn't made: the label says who it would reach. */
  made?: boolean;
}) {
  const summary = affected?.summary ?? "";
  if (!summary && !note) return null;
  const label = made ? "Who it reaches" : "Who it would reach";
  if (affected && affected.people.length > 0 && !wide)
    return (
      <Labelled label={label}>
        <AffectedRows affected={affected} />
      </Labelled>
    );
  return (
    <Labelled label={label}>
      <CardRows>
        <Item data-reach={wide ? "everyone" : "some"} size="sm">
          <ItemMedia
            className={cn(wide && [statusInk.warning, "ring-warning/30"])}
            variant="icon"
          >
            {wide ? <IconWorld /> : <IconUsers />}
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-none w-auto text-pretty">
              {summary || note}
            </ItemTitle>
            {summary && note ? (
              <ItemDescription className="line-clamp-none">
                {note}
              </ItemDescription>
            ) : null}
          </ItemContent>
        </Item>
      </CardRows>
    </Labelled>
  );
}

/** What can't be taken back, said before anything else in the body. */
export function CantUndo({ children }: { children: ReactNode }) {
  return (
    <p
      className="flex items-start gap-1.5 font-medium text-destructive text-sm"
      data-cant-undo
    >
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** A switch as the screens draw it, set as it is and never pressable: the card only shows it. */
export function SwitchLook({ on }: { on: boolean }) {
  return (
    <Switch
      aria-hidden
      checked={on}
      className="pointer-events-none"
      data-switch-look={on ? "on" : "off"}
      readOnly
      tabIndex={-1}
    />
  );
}

/** A count in words: "1 skill", "3 skills". */
export function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The day something happened, in the person's locale: "Nov 13", with the year when it isn't this one. */
export function dayOf(iso: string, now: Date = new Date()): string | null {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  return formatDate(when, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
