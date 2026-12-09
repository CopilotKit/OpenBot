import { Fragment, type ReactElement, type ReactNode } from "react";
import { IconChevronDown, IconUser, IconUsers } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useBotListScope } from "@/lib/agents/list-scope";
import {
  type BotEntry,
  botEntries,
  botWithOwner,
  EVERYONE,
  type OwnedBot,
  onePerPerson,
  ownerLabel,
  ownerName,
  pagedBotEntries,
  YOURS,
} from "@/lib/agents/owners";
import type { AgentProfile } from "@/lib/agents/queries";

/**
 * An address has no spaces to wrap at, so on a phone it ran off its row. It breaks anywhere instead,
 * and the line clamp ends it with an ellipsis.
 */
const ADDRESS = "wrap-anywhere";

/** What one Bot's row holds besides whose the Bot is. */
export type BotRowParts = {
  /** The control or the value at the row's end: a switch, a count and a chevron. */
  action: ReactNode;
  /** A line under whose it is, for what this screen says of this one Bot. */
  note?: ReactNode;
  /**
   * A childless element the whole row renders as, for a row that opens a screen of its own
   * (`<Link {...} />`). Children on it would replace the row's own.
   */
  render?: ReactElement;
};

/**
 * One row per Bot, on Admin's screens that list every Bot in the organization, with each row saying
 * whose the Bot is.
 *
 * Every person has their own copy of the Bots OpenBot starts with, all under one name, so a plain
 * list of names drew "General Assistant" once per person and an admin couldn't tell whose they were
 * looking at. Here a Bot of its own names its owner under its name, and the copies of one Bot are
 * gathered under a row that opens onto a row per person (`botEntries`). What each row does is the
 * screen's: a switch (`BotSwitchRows`), or a link to the Bot's own screen.
 */
export function BotRows<T extends OwnedBot>({
  bots,
  row,
  copies,
  more,
}: {
  bots: readonly T[];
  row: (bot: T) => BotRowParts;
  /**
   * What the gathered row says after how many there are: "On for 3 of 5." `partial` when more of
   * the copies may be on a page not read yet (`more`), so the row counts only the ones here.
   */
  copies?: (bots: readonly T[], partial: boolean) => string | null;
  /**
   * For a list read a page at a time in name order (`PagedBots`): whether more Bots follow these.
   * The rows then keep the order the pages came in, and the copies of the last name here may go on
   * past this page, so their row says how many so far rather than a count it doesn't know.
   */
  more?: boolean;
}) {
  /*
   * Only a list of every Bot in the organization (Admin's) holds other people's Bots. A person's own
   * list holds theirs and the ones made for everyone, so it stays a row per Bot by name alone, as it
   * always was: "Yours" under every row of it would say nothing.
   */
  const everyBot = useBotListScope() === "organization";
  if (!everyBot)
    return (
      <PageRows>
        {bots.map((bot, index) => {
          const parts = row(bot);
          return (
            <Fragment key={bot.id}>
              {index === 0 ? null : <Separator />}
              <Item
                className={parts.render ? PRESSABLE : undefined}
                data-bot={bot.id}
                render={parts.render}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{bot.name}</ItemTitle>
                  {parts.note ? (
                    <ItemDescription>{parts.note}</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>{parts.action}</ItemActions>
              </Item>
            </Fragment>
          );
        })}
      </PageRows>
    );
  const paged = more !== undefined;
  const entries = paged ? pagedBotEntries(bots) : botEntries(bots);
  // The server orders by the name lowercased, so a name's copies run on across that, case and all.
  const lastName = more ? bots.at(-1)?.name.toLowerCase() : undefined;
  return (
    <PageRows>
      {entries.map((entry, index) => (
        <Fragment
          key={entry.kind === "bot" ? entry.bot.id : `copies:${entry.name}`}
        >
          {index === 0 ? null : <Separator />}
          {entry.kind === "bot" ? (
            <OneBot bot={entry.bot} parts={row(entry.bot)} />
          ) : (
            <Copies
              copies={copies}
              entry={entry}
              partial={entry.name.toLowerCase() === lastName}
              row={row}
            />
          )}
        </Fragment>
      ))}
    </PageRows>
  );
}

/** A clickable row's look: the gathering row and a row that opens a screen. */
const PRESSABLE = "w-full text-left transition-colors hover:bg-muted/50";

/** A Bot of its own: its name, whose it is under it, and the screen's note under that. */
function OneBot({ bot, parts }: { bot: OwnedBot; parts: BotRowParts }) {
  return (
    <Item
      className={parts.render ? PRESSABLE : undefined}
      data-bot={bot.id}
      render={parts.render}
      size="sm"
    >
      <OwnerMedia bot={bot} />
      <ItemContent>
        <ItemTitle>{bot.name}</ItemTitle>
        <ItemDescription className={ADDRESS}>{ownerLabel(bot)}</ItemDescription>
        {parts.note ? <ItemDescription>{parts.note}</ItemDescription> : null}
      </ItemContent>
      <ItemActions>{parts.action}</ItemActions>
    </Item>
  );
}

/**
 * People's Bots of one name, most often each person's own copy of a Bot OpenBot starts with: a row
 * saying how many there are, which opens onto a row per person. Nothing for them all at once: each
 * is its owner's, and an admin decides for them one at a time.
 */
function Copies<T extends OwnedBot>({
  entry,
  row,
  copies,
  partial = false,
}: {
  entry: Extract<BotEntry<T>, { kind: "copies" }>;
  row: (bot: T) => BotRowParts;
  copies?: (bots: readonly T[], partial: boolean) => string | null;
  /** More of these copies may be on a page not read yet: say how many so far, never a total. */
  partial?: boolean;
}) {
  const count = entry.bots.length;
  const state = copies?.(entry.bots, partial);
  const howMany = partial
    ? onePerPerson(entry.bots)
      ? `${count} people so far.`
      : `${count} Bots with this name so far.`
    : onePerPerson(entry.bots)
      ? `${count} people each have one.`
      : `${count} Bots with this name.`;
  return (
    <Collapsible data-copies={entry.name}>
      <Item
        className={PRESSABLE}
        /* No children on the render element: they would replace the row's own. */
        render={<CollapsibleTrigger />}
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconUsers />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{entry.name}</ItemTitle>
          <ItemDescription>
            {howMany}
            {state ? ` ${state}` : null}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronDown className="size-4 text-muted-foreground transition-transform in-data-[panel-open]:rotate-180" />
        </ItemActions>
      </Item>
      <CollapsibleContent>
        {/* Indented to the gathering row's title, so each person's row reads as one of its copies. */}
        <div className="pl-11">
          {entry.bots.map((bot) => {
            const name = ownerName(bot);
            const parts = row(bot);
            return (
              <Fragment key={bot.id}>
                <Separator />
                <Item
                  className={parts.render ? PRESSABLE : undefined}
                  data-bot={bot.id}
                  render={parts.render}
                  size="sm"
                >
                  <OwnerMedia bot={bot} />
                  <ItemContent>
                    <ItemTitle className={ADDRESS}>
                      {name ?? ownerLabel(bot)}
                    </ItemTitle>
                    {/* Yours says so; anybody else's says the address that tells two Sams apart. */}
                    {bot.mine && name ? (
                      <ItemDescription>{YOURS}</ItemDescription>
                    ) : !bot.mine && bot.owner?.name?.trim() ? (
                      <ItemDescription className={ADDRESS}>
                        {bot.owner.email}
                      </ItemDescription>
                    ) : null}
                    {parts.note ? (
                      <ItemDescription>{parts.note}</ItemDescription>
                    ) : null}
                  </ItemContent>
                  <ItemActions>{parts.action}</ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The owner's picture or initials; a mark for everyone's Bot, or for one whose owner wasn't said. */
function OwnerMedia({ bot }: { bot: OwnedBot }) {
  if (bot.owner)
    return (
      <ItemMedia>
        <PersonAvatar person={bot.owner} />
      </ItemMedia>
    );
  const everyone = ownerLabel(bot) === EVERYONE;
  return (
    <ItemMedia variant="icon">
      {everyone ? <IconUsers /> : <IconUser />}
    </ItemMedia>
  );
}

/**
 * What a control for one Bot is called to somebody who can't see its row: on a list of every Bot in
 * the organization its name and whose it is (`botWithOwner`), and on a person's own list its name.
 */
export function useBotCalled(): (bot: OwnedBot) => string {
  const everyBot = useBotListScope() === "organization";
  return everyBot ? botWithOwner : (bot) => bot.name;
}

/**
 * "On for all 6.", "Off for all 6." or "On for 4 of 6.": how many of the copies are switched on.
 * Of copies that may go on past what is read (`partial`), only of these: "On for 4 of these."
 */
export function switchedOn<T>(
  bots: readonly T[],
  isOn: (bot: T) => boolean,
  partial = false,
): string {
  const count = bots.length;
  const on = bots.filter(isOn).length;
  if (partial)
    return on === count
      ? "On for all of these."
      : on === 0
        ? "Off for all of these."
        : `On for ${on} of these.`;
  return on === count
    ? `On for all ${count}.`
    : on === 0
      ? `Off for all ${count}.`
      : `On for ${on} of ${count}.`;
}

/**
 * A switch per Bot, each row saying whose the Bot is (`BotRows`). The gathered row says how many of
 * the copies are on, and each switch is called by the Bot's name and whose it is.
 */
export function BotSwitchRows({
  bots,
  isOn,
  onChange,
  busy,
  testId,
  more,
}: {
  /** Whether more Bots follow these, for a list read a page at a time (`BotRows`). */
  more?: boolean;
  bots: readonly AgentProfile[];
  isOn: (bot: AgentProfile) => boolean;
  onChange: (bot: AgentProfile, next: boolean) => void;
  /** Whether this Bot's own write is in flight, so switching one Bot doesn't freeze the rest. */
  busy?: (bot: AgentProfile) => boolean;
  /** The test id of a Bot's switch. */
  testId?: (bot: AgentProfile) => string;
}) {
  return (
    <BotRows
      bots={bots}
      copies={(group, partial) => switchedOn(group, isOn, partial)}
      more={more}
      row={(bot) => ({
        action: (
          <Switch
            aria-label={botWithOwner(bot)}
            checked={isOn(bot)}
            data-testid={testId?.(bot)}
            disabled={busy?.(bot) ?? false}
            onCheckedChange={(next) => onChange(bot, next)}
          />
        ),
      })}
    />
  );
}
