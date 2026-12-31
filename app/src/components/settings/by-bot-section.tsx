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

/**
 * BY BOT, in the new design's Memory and Skills: each of the person's Bots that holds some of its
 * own, with its orb, its name and how many, opening that Bot's own page for them. A Bot with none
 * is left out; with no Bot holding any, so is the section.
 */
export function ByBotSection({
  count,
  link,
  noun,
}: {
  /** How many of its own the Bot holds. */
  count: (bot: AgentProfile) => number;
  link: (bot: AgentProfile) => LinkOptions;
  /** "fact": the rows say "3 facts". Without one, the bare count. */
  noun?: string;
}) {
  const bots = useQuery(agentListQueryOptions()).data ?? [];
  const holding = bots
    .map((bot) => ({ bot, held: count(bot) }))
    .filter(({ held }) => held > 0);
  if (holding.length === 0) return null;
  return (
    <PageSection title="By Bot">
      <PageRows>
        {holding.map(({ bot, held }, index) => (
          <Fragment key={bot.id}>
            {index > 0 ? <Separator /> : null}
            <SettingsLinkRow
              link={link(bot)}
              media={
                <BotOrb
                  finish={bot.finish}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={24}
                />
              }
              title={bot.name}
              value={noun ? counted(held, noun) : held}
            />
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}
