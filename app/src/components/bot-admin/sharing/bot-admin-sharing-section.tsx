import { useQuery } from "@tanstack/react-query";
import { Fragment, useId } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { useTeamsNamed } from "@/components/teams/use-teams";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { memberRowWords } from "@/lib/bot-admin/viewer-words";
import {
  type BotSharingState,
  botSharingQueryOptions,
  conversationLevelFor,
  learningFor,
  type SharingAudienceMember,
} from "@/lib/bot-sharing/queries";
import { teamBotsQueryOptions } from "@/lib/team-bots";
import { BotSharedConversations } from "./bot-shared-conversations";
import { BotSharingCards } from "./bot-sharing-cards";
import { PrincipalAvatar } from "./parts";
import { PersonSharingSection } from "./person-sharing-section";
import { LEARNING_CHECKS, LEVELS } from "./words";

/**
 * Bot Admin's sharing, on a Bot's Sharing tab in Bot Admin and on the Bot's own page: the two
 * sharing cards and each person's and team's sharing, for someone who may manage the Bot,
 * and for anyone, the conversations it shares with them, to join. Nothing outside Bot Admin.
 */
export function BotAdminSharingSection({ agent }: { agent: AgentProfile }) {
  const botAdmin = useBotAdmin();
  if (!botAdmin) return null;
  return <SharingSection agent={agent} />;
}

function SharingSection({ agent }: { agent: AgentProfile }) {
  const sharing = useQuery(botSharingQueryOptions(agent.id));
  return (
    <>
      {sharing.data ? (
        <ManageSharing agent={agent} sharing={sharing.data} />
      ) : null}
      <PageSection
        description={`Conversations with ${agent.name} that are shared with you.`}
        id="shared-conversations"
        title="Shared conversations"
      >
        <BotSharedConversations botId={agent.id} botName={agent.name} />
      </PageSection>
    </>
  );
}

/**
 * Who the Bot is shared with, as far as this page can say: its owner, the teams it is published to,
 * and everyone with sharing of their own. Bot Admin's Access page lists its whole audience.
 */
export function useSharingAudience(
  agent: AgentProfile,
  sharing: BotSharingState,
): SharingAudienceMember[] {
  const published = useQuery(teamBotsQueryOptions()).data?.find(
    (bot) => bot.botId === agent.id,
  );
  const me = useQuery(currentUserQueryOptions()).data;
  const teamIds = published?.teams ?? [];
  const teams = useTeamsNamed(teamIds).byId;
  const members = new Map<string, SharingAudienceMember>();
  const put = (member: SharingAudienceMember) => {
    const key = `${member.principal.type}:${member.principal.id}`;
    if (!members.has(key)) members.set(key, member);
  };
  // The owner is an ordinary row, and may be set to No access like anyone.
  const owner = agent.owner ?? (agent.mine ? me : undefined);
  if (owner)
    put({
      principal: { type: "user", id: owner.id },
      name: owner.name || owner.email,
      detail: owner.email,
    });
  for (const id of teamIds) {
    const team = teams.get(id);
    if (team) put({ principal: { type: "team", id }, name: team.name });
  }
  for (const one of sharing.principals) {
    const type = one.principal.type === "team" ? "team" : "user";
    put({
      principal: { type, id: one.principal.id },
      name: one.name ?? (type === "team" ? "A team" : "Someone"),
    });
  }
  return [...members.values()];
}

function ManageSharing({
  agent,
  sharing,
}: {
  agent: AgentProfile;
  sharing: BotSharingState;
}) {
  const audience = useSharingAudience(agent, sharing);
  return (
    <>
      <PageSection
        description={`How ${agent.name}’s conversations and what it learns reach the people it’s shared with.`}
        id="sharing"
        title="Sharing"
      >
        <div className="mt-2">
          <BotSharingCards
            audience={audience}
            botId={agent.id}
            sharing={sharing}
          />
        </div>
      </PageSection>
      {audience.length > 0 ? (
        <PageSection title="People and teams">
          <PageRows>
            {audience.map((member, index) => (
              <Fragment key={`${member.principal.type}:${member.principal.id}`}>
                {index === 0 ? null : <Separator />}
                <MemberSharingRow
                  agent={agent}
                  member={member}
                  sharing={sharing}
                />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}

/** What a row says of someone's sharing: their level, and what they do for learning. */
function sharingLine(
  sharing: BotSharingState,
  member: SharingAudienceMember,
): string {
  const parts: string[] = [];
  if (sharing.shareConversations)
    parts.push(
      `Conversations: ${LEVELS[conversationLevelFor(sharing, member.principal)].label}`,
    );
  if (sharing.shareLearning) {
    const learning = learningFor(sharing, member.principal);
    const roles = [
      learning.teaches ? LEARNING_CHECKS.teaches.label : null,
      learning.benefits ? LEARNING_CHECKS.benefits.label : null,
    ].filter(Boolean);
    parts.push(`Learning: ${roles.length ? roles.join(" and ") : "Neither"}`);
  }
  return parts.length ? parts.join(" · ") : "Sharing is off for this Bot.";
}

function MemberSharingRow({
  agent,
  member,
  sharing,
}: {
  agent: AgentProfile;
  member: SharingAudienceMember;
  sharing: BotSharingState;
}) {
  const titleId = useId();
  const name = memberRowWords(member, useViewerId());
  return (
    <Item data-row="sharing-member" size="sm">
      <ItemMedia>
        <PrincipalAvatar className="size-8" member={member} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{sharingLine(sharing, member)}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Popover>
          <PopoverTrigger
            render={
              <Button
                aria-label={`Sharing for ${member.name}`}
                size="sm"
                variant="outline"
              />
            }
          >
            Edit
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-labelledby={titleId}
            className="w-80 gap-3 p-4"
          >
            <PopoverHeader>
              <span className="text-muted-foreground text-xs">
                {`Access to ${agent.name}`}
              </span>
              <PopoverTitle id={titleId}>{name}</PopoverTitle>
            </PopoverHeader>
            <PersonSharingSection
              botId={agent.id}
              member={member}
              sharing={sharing}
            />
          </PopoverContent>
        </Popover>
      </ItemActions>
    </Item>
  );
}
