import { useQuery } from "@tanstack/react-query";
import type { LinkOptions } from "@tanstack/react-router";
import { Fragment } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  counted,
  SettingsLinkRow,
} from "@/components/settings/settings-link-row";
import { Separator } from "@/components/ui/separator";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";

/**
 * BY BOT, in the new design's Memory and Skills: every one of the person's Bots, with its orb, its
 * name and how many of its own it holds ("0 facts" too, as the design lists them), opening that Bot's
 * own page for them. A count still being read is left blank rather than drawn as none. With no Bots,
 * no section. Which Bots is the one rule every Bot list of the new design reads (`useListedBots`), so
 * the Chief of Staff, whose work is in the Inbox, isn't one of them.
 */
export function ByBotSection({
  count,
  link,
  noun,
}: {
  /** How many of its own the Bot holds; undefined while the read behind it is on its way. */
  count: (bot: AgentProfile) => number | undefined;
  link: (bot: AgentProfile) => LinkOptions;
  /** "fact": the rows say "3 facts". Without one, the bare count. */
  noun?: string;
}) {
  // The Bots every list of the new design shows: not the Chief of Staff, whose work is in the Inbox.
  const bots = useListedBots(useQuery(agentListQueryOptions()).data) ?? [];
  if (bots.length === 0) return null;
  return (
    <PageSection id="by-bot" title="By Bot">
      <PageRows>
        {bots.map((bot, index) => {
          const held = count(bot);
          return (
            <Fragment key={bot.id}>
              {index > 0 ? <Separator /> : null}
              <SettingsLinkRow
                link={link(bot)}
                media={
                  <BotOrb
                    finish={bot.finish}
                    name={bot.name}
                    seed={bot.avatarSeed}
                    size={22}
                  />
                }
                row={`by-bot-${bot.id}`}
                title={bot.name}
                value={
                  held === undefined
                    ? undefined
                    : noun
                      ? counted(held, noun)
                      : held
                }
              />
            </Fragment>
          );
        })}
      </PageRows>
    </PageSection>
  );
}
