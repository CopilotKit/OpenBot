import {
  IconBolt,
  IconCheck,
  IconPlus,
  IconUserCircle,
} from "@/components/icons";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  attentionSummary,
  useStoppedTasks,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { Item, ItemContent, ItemTitle } from "@/components/ui/item";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { appConfig } from "@/lib/generated/application-config";
import { loadFailureText, unavailableSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { chooseBot } from "./chosen-bot";
import { useFuse } from "./context";
import { mainChannel, tabFor } from "./model";
import { Divider, ErrorNotice, FuseSheet, fuseText, LinkRow } from "./ui";

/**
 * Who sits at the centre of the frame. This look has one agent; OpenBot has a roster, so this is the
 * one place the difference shows, and it stays a sheet behind the name rather than a fixture.
 */
export function BotsSheet({ onClose }: { onClose: () => void }) {
  const { bot: centre, userId } = useFuse();
  const agents = useQuery(agentListQueryOptions());
  const attention = useQuery(botAttentionQueryOptions());
  const stopped = useStoppedTasks();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const navigate = useNavigate();

  const choose = (agentId: string) => {
    if (userId) chooseBot(userId, agentId);
    onClose();
    // On Chat, choosing a Bot means talking to it; elsewhere the tab stays and follows the Bot.
    if (tabFor(pathname) !== "chat") return;
    const main = mainChannel(agentId, channels.data);
    void (main
      ? navigate({ to: "/channel/$channelId", params: { channelId: main.id } })
      : navigate({ to: "/channel/new", search: { agent: agentId } }));
  };

  return (
    <FuseSheet
      onClose={onClose}
      subtitle={`Choose who is at the centre of ${appConfig.brand.productName}.`}
      title="Your Bots"
    >
      <div className="flex flex-col gap-3.5">
        {agents.isPending ? null : agents.error ? (
          <ErrorNotice
            error={loadFailureText(
              agents.error,
              "Couldn't load your Bots. Try again in a moment.",
            )}
            held={unavailableSaid(agents.error) !== undefined}
          />
        ) : agents.data.length === 0 ? (
          <p className={fuseText.muted}>You don't have a Bot yet.</p>
        ) : (
          <div className="flex flex-col">
            {agents.data.map((agent) => {
              const waiting = attention.data?.find(
                (entry) => entry.botId === agent.id,
              );
              const asks = waiting ? waitingOnYou(waiting) : 0;
              const summary = waiting
                ? attentionSummary(waiting, stopped(agent.id))
                : "";
              const selected = agent.id === centre?.id;
              return (
                <Item
                  aria-pressed={selected}
                  className={cn(
                    "flex-nowrap gap-3.5 rounded-[18px] border-0 px-2 py-2 text-left [a,button]:hover:bg-[var(--openfuse-hover)]",
                    selected &&
                      "bg-[var(--openfuse-selected)] [a,button]:hover:bg-[var(--openfuse-selected)]",
                  )}
                  key={agent.id}
                  render={
                    <button onClick={() => choose(agent.id)} type="button" />
                  }
                >
                  <AbstractAvatar
                    name={agent.name}
                    seed={agent.avatarSeed}
                    size={44}
                  />
                  <ItemContent className="min-w-0 gap-0.5">
                    <ItemTitle className={cn(fuseText.body, "font-medium")}>
                      {agent.name}
                    </ItemTitle>
                    <span className={cn(fuseText.small, "line-clamp-1")}>
                      {asks
                        ? `Needs you · ${summary}`
                        : summary ||
                          (agent.title && shownSubtitle(agent.title)) ||
                          agent.roleDescription}
                    </span>
                  </ItemContent>
                  {selected ? (
                    <IconCheck
                      aria-hidden="true"
                      className="size-[18px] shrink-0 text-[var(--openfuse-accent)]"
                    />
                  ) : summary ? (
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full bg-[var(--openfuse-accent)]"
                    />
                  ) : null}
                </Item>
              );
            })}
          </div>
        )}
        <Divider className="my-1" />
        <div>
          {centre ? (
            <LinkRow
              detail="Setup, access, sharing and activity"
              icon={IconUserCircle}
              render={
                <Link
                  onClick={onClose}
                  params={{ agentId: centre.id }}
                  to="/bots/$agentId"
                />
              }
              title={`${centre.name}'s page`}
            />
          ) : null}
          <LinkRow
            detail="Yours, shared with you, and your organization's"
            icon={IconBolt}
            render={<Link onClick={onClose} to="/bots" />}
            tint="plain"
            title="All Bots"
          />
          <LinkRow
            detail="Describe what it should do"
            icon={IconPlus}
            render={
              <Link onClick={onClose} search={{ new: true }} to="/bots" />
            }
            tint="plain"
            title="New Bot"
          />
        </div>
      </div>
    </FuseSheet>
  );
}
