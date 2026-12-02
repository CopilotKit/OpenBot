import { Fragment, type ReactNode } from "react";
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
import {
  type BotEntry,
  botEntries,
  botWithOwner,
  EVERYONE,
  onePerPerson,
  ownerLabel,
  ownerName,
  YOURS,
} from "@/lib/agents/owners";
import type { AgentProfile } from "@/lib/agents/queries";

/**
 * An address has no spaces to wrap at, so on a phone it ran off its row. It breaks anywhere instead,
 * and the line clamp ends it with an ellipsis.
 */
const ADDRESS = "wrap-anywhere";

/**
 * A switch per Bot, on Admin's screens that list every Bot in the organization, with each row saying
 * whose the Bot is.
 *
 * Every person has their own copy of the Bots OpenBot starts with, all under one name, so a plain
 * list of names drew "General Assistant" once per person and an admin couldn't tell whose they were
 * switching. Here a Bot of its own names its owner under its name, and the copies of one Bot are
 * gathered under a row that opens onto a switch per person (`botEntries`).
 */
export function BotSwitchRows({
  bots,
  isOn,
  onChange,
  busy,
  testId,
}: {
  bots: readonly AgentProfile[];
  isOn: (bot: AgentProfile) => boolean;
  onChange: (bot: AgentProfile, next: boolean) => void;
  /** Whether this Bot's own write is in flight, so switching one Bot doesn't freeze the rest. */
  busy?: (bot: AgentProfile) => boolean;
  /** The test id of a Bot's switch. */
  testId?: (bot: AgentProfile) => string;
}) {
  const entries = botEntries(bots);
  const toggle = (bot: AgentProfile) => (
    <Switch
      aria-label={botWithOwner(bot)}
      checked={isOn(bot)}
      data-testid={testId?.(bot)}
      disabled={busy?.(bot) ?? false}
      onCheckedChange={(next) => onChange(bot, next)}
    />
  );
  return (
    <PageRows>
      {entries.map((entry, index) => (
        <Fragment
          key={entry.kind === "bot" ? entry.bot.id : `copies:${entry.name}`}
        >
          {index === 0 ? null : <Separator />}
          {entry.kind === "bot" ? (
            <Item data-bot={entry.bot.id} size="sm">
              <OwnerMedia bot={entry.bot} />
              <ItemContent>
                <ItemTitle>{entry.bot.name}</ItemTitle>
                <ItemDescription className={ADDRESS}>
                  {ownerLabel(entry.bot)}
                </ItemDescription>
              </ItemContent>
              <ItemActions>{toggle(entry.bot)}</ItemActions>
            </Item>
          ) : (
            <Copies entry={entry} isOn={isOn} toggle={toggle} />
          )}
        </Fragment>
      ))}
    </PageRows>
  );
}

/**
 * People's Bots of one name, most often each person's own copy of a Bot OpenBot starts with: a row
 * saying how many there are and how many are on, which opens onto a row per person. No switch for
 * them all: each is its owner's, and an admin decides for them one at a time.
 */
function Copies({
  entry,
  isOn,
  toggle,
}: {
  entry: Extract<BotEntry, { kind: "copies" }>;
  isOn: (bot: AgentProfile) => boolean;
  toggle: (bot: AgentProfile) => ReactNode;
}) {
  const count = entry.bots.length;
  const on = entry.bots.filter(isOn).length;
  const state =
    on === count
      ? `On for all ${count}.`
      : on === 0
        ? `Off for all ${count}.`
        : `On for ${on} of ${count}.`;
  return (
    <Collapsible data-copies={entry.name}>
      <Item
        className="w-full text-left transition-colors hover:bg-muted/50"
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
            {onePerPerson(entry.bots)
              ? `${count} people each have one.`
              : `${count} Bots with this name.`}{" "}
            {state}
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
            return (
              <Fragment key={bot.id}>
                <Separator />
                <Item data-bot={bot.id} size="sm">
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
                  </ItemContent>
                  <ItemActions>{toggle(bot)}</ItemActions>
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
function OwnerMedia({ bot }: { bot: AgentProfile }) {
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
