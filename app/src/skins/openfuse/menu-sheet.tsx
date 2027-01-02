import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useRef, useState } from "react";
import {
  isUnread,
  matchingChannels,
  pinnedFirst,
} from "@/components/app-sidebar/app-sidebar";
import { ChannelPagination } from "@/components/app-sidebar/channel-pagination";
import { ChannelAvatar } from "@/components/channels/avatar";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { MoveConversationDialog } from "@/components/channels/move-conversation-dialog";
import { BrandName } from "@/components/edition/brand-name";
import { navigationRender } from "@/components/edition/team-features-dialog";
import {
  IconArrowsExchange,
  IconHome,
  IconLogout,
  IconMessageCircle,
  IconPin,
  IconPinFilled,
  IconPinnedOff,
  IconPlus,
  IconSearch,
  IconTrash,
  IconUsersGroup,
} from "@/components/icons";
import {
  COMMAND_MENU_KEYS,
  openCommandMenu,
  useBeforeCommandNavigate,
} from "@/components/navigation/command-menu";
import { InputGroupAddon } from "@/components/ui/input-group";
import { Item, ItemContent, ItemTitle } from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  openSignedOutPage,
  signOutMutationOptions,
} from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { mayDeleteConversation } from "@/lib/channels/delete";
import { opensAsGroup } from "@/lib/channels/kind";
import { conversationTitle, untitledLine } from "@/lib/channels/label";
import { leadBotOf } from "@/lib/channels/lead";
import { mayMoveConversation } from "@/lib/channels/move";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { ownsConversation } from "@/lib/channels/owner";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { useChangesConversationBots } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { loadFailureText, unavailableSaid } from "@/lib/load-failure";
import { sidebarNavigation, useNavigationItems } from "@/lib/navigation";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { fuseSearchBox, fuseSearchIcon } from "./bots-sheet";
import { useFuse } from "./context";
import { MainChatLink, NewChatLink } from "./links";
import {
  Divider,
  ErrorNotice,
  FuseButton,
  FuseLinkButton,
  FuseSheet,
  fuseText,
  LinkRow,
} from "./ui";

/**
 * OpenFuse's menu: the main chat, a new chat, every conversation OpenBot keeps, and a way to every
 * other OpenBot surface. Nothing here is OpenFuse's own data; each row opens an OpenBot route.
 */
export function MenuSheet({ onClose }: { onClose: () => void }) {
  const { bot } = useFuse();
  const user = useQuery(currentUserQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const navigate = useNavigate();
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const signOutOffered = useSignOutOffered();
  const navigation = sidebarNavigation(useNavigationItems());
  // Opened over this sheet with Cmd/Ctrl+K, the menu closes it before it navigates.
  useBeforeCommandNavigate(onClose);
  const [search, setSearch] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const searching = search.trim().length > 0;
  const shown = pinnedFirst(matchingChannels(channels.data, search));
  const botName = bot?.name ?? "your Bot";

  return (
    <FuseSheet
      bodyRef={body}
      onClose={onClose}
      subtitle={user.data?.name || user.data?.email}
      title={appConfig.brand.productName}
    >
      <div className="flex flex-col gap-3.5">
        <LinkRow
          detail={`Your ongoing conversation with ${botName}`}
          icon={IconMessageCircle}
          render={<MainChatLink agentId={bot?.id} onClick={onClose} />}
          title="Main chat"
        />
        <FuseLinkButton
          icon={IconPlus}
          primary
          render={<NewChatLink agentId={bot?.id} onClick={onClose} />}
        >
          New chat
        </FuseLinkButton>
        <LinkRow
          detail="Open any page, Bot or conversation"
          icon={IconSearch}
          render={
            <button
              aria-keyshortcuts={COMMAND_MENU_KEYS}
              onClick={() => {
                onClose();
                openCommandMenu();
              }}
              type="button"
            />
          }
          title="Command palette"
        />
        <div className="mt-3 flex items-center justify-between">
          <h2 className={fuseText.heading}>Conversations</h2>
          <FuseLinkButton
            icon={IconUsersGroup}
            render={<Link onClick={onClose} to="/channel/new" />}
            small
          >
            New group
          </FuseLinkButton>
        </div>
        <SearchInput
          aria-label="Search conversations"
          className={fuseSearchBox}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search conversations"
          value={search}
        >
          <InputGroupAddon className={fuseSearchIcon}>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
        </SearchInput>
        {channels.isPending ? null : channels.error ? (
          <ErrorNotice
            error={loadFailureText(
              channels.error,
              "Couldn't load your conversations.",
            )}
            held={unavailableSaid(channels.error) !== undefined}
          />
        ) : shown.length === 0 ? (
          <p className={fuseText.muted}>
            {searching
              ? `No conversation has “${search.trim()}” in its name or latest message.`
              : `Start a conversation with ${botName} and it shows up here.`}
          </p>
        ) : (
          <div>
            {shown.map((channel) => (
              <ConversationRow
                channel={channel}
                key={channel.id}
                onOpen={onClose}
              />
            ))}
          </div>
        )}
        <ChannelPagination
          query={channels}
          scrollRoot={body}
          searching={searching}
        />
        <p className={fuseText.small}>
          A conversation stays with the Bots in it. Pin one to keep it at the
          top.
        </p>
        <Divider className="my-1.5" />
        <div>
          <LinkRow
            icon={IconHome}
            render={<Link onClick={onClose} to="/" />}
            title="Home"
          />
          {/* OpenBot's own destinations, from the one list its sidebar draws. */}
          {navigation.map((item) => (
            <LinkRow
              icon={item.icon}
              key={item.id}
              render={navigationRender(item, { onClick: onClose })}
              tint={item.section !== "primary" ? "plain" : "sky"}
              title={<BrandName>{item.label}</BrandName>}
            />
          ))}
        </div>
        {signOutOffered ? (
          <>
            <FuseButton
              className="self-start"
              danger
              disabled={signOut.isPending}
              icon={IconLogout}
              onClick={async () => {
                const { leaving } = await signOut.mutateAsync();
                if (!leaving) await openSignedOutPage(navigate);
              }}
              small
            >
              Sign out
            </FuseButton>
            <ErrorNotice failure={signOut.error} />
          </>
        ) : null}
      </div>
    </FuseSheet>
  );
}

/**
 * One conversation, laid out as this look lists a side chat: its Bots' faces and title, then its actions as pills.
 * Pin, Move to… and Delete are the same OpenBot offers on its sidebar row.
 */
function ConversationRow({
  channel,
  onOpen,
}: {
  channel: ChannelSummary;
  onOpen: () => void;
}) {
  const agents = useQuery(agentListQueryOptions());
  const navigate = useNavigate();
  const openId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId,
  });
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const [moving, setMoving] = useState(false);
  const movable = mayMoveConversation({
    offered: useChangesConversationBots(),
    botCount: channel.agentIds.length,
    startedByYou: ownsConversation(channel),
    task: channel.task,
    main: channel.main,
  });
  const botId = leadBotOf(channel.agentIds);
  const deletable = mayDeleteConversation(channel);
  const group = opensAsGroup(channel);
  const unread = isUnread(channel, openId);
  const busy = channel.busy || (channel.work?.length ?? 0) > 0;
  const title =
    channel.summary?.trim() || untitledLine(channel) || "New conversation";
  const who = group
    ? channel.agentIds
        .map((id) => agents.data?.find((agent) => agent.id === id)?.name)
        .filter(Boolean)
        .join(", ") || channel.name
    : channel.name;
  const when = channel.lastMessageAt ? relativeTime(channel.lastMessageAt) : "";

  return (
    <div className="flex flex-col gap-2.5 border-border border-b py-3">
      <Item
        className={cn(
          "flex-nowrap items-start gap-2.5 border-0 p-0 [a,button]:hover:bg-transparent",
          channel.id === openId && "[&_[data-slot=item-title]]:underline",
        )}
        render={
          <Link
            onClick={onOpen}
            params={{ channelId: channel.id }}
            to={group ? "/group/$channelId" : "/channel/$channelId"}
          />
        }
      >
        {/* The same faces OpenBot's own conversation list draws: the Bot, or the group's Bots. */}
        <span className="mt-0.5 shrink-0">
          <ChannelAvatar
            participantIds={channel.agentIds}
            size={24}
            typing={busy}
          />
        </span>
        <ItemContent className="min-w-0 gap-0.5">
          <ItemTitle
            className={cn(
              fuseText.body,
              "line-clamp-1 block",
              unread && "font-semibold",
            )}
          >
            {title}
          </ItemTitle>
          <span className={cn(fuseText.small, "flex items-center gap-1.5")}>
            <span className="truncate">
              {who}
              {when ? ` · ${when}` : ""}
            </span>
            {busy ? (
              <span className="shrink-0 text-[var(--openfuse-accent)]">
                · working
              </span>
            ) : null}
          </span>
        </ItemContent>
        {unread ? (
          <span
            className="mt-2 size-2 shrink-0 rounded-full bg-[var(--openfuse-accent)]"
            role="img"
            aria-label="Unread"
          />
        ) : null}
        {channel.pinned ? (
          <IconPinFilled
            aria-label="Pinned"
            className="mt-1 size-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
      </Item>
      <div className="flex gap-2">
        <FuseButton
          disabled={setPinned.isPending}
          icon={channel.pinned ? IconPinnedOff : IconPin}
          onClick={() =>
            setPinned.mutate({ channelId: channel.id, pinned: !channel.pinned })
          }
          small
        >
          {channel.pinned ? "Unpin" : "Pin"}
        </FuseButton>
        {movable && botId ? (
          <FuseButton
            icon={IconArrowsExchange}
            onClick={() => setMoving(true)}
            small
          >
            Move to…
          </FuseButton>
        ) : null}
        {deletable ? (
          <FuseButton
            icon={IconTrash}
            onClick={() => setConfirming(true)}
            small
          >
            Delete
          </FuseButton>
        ) : null}
      </div>
      <ErrorNotice failure={setPinned.error} />
      {movable && botId ? (
        <MoveConversationDialog
          botId={botId}
          busy={busy}
          channelId={channel.id}
          onOpenChange={setMoving}
          open={moving}
        />
      ) : null}
      {deletable ? (
        <DeleteConversationDialog
          channelId={channel.id}
          leave={
            channel.id === openId ? () => navigate({ to: "/" }) : undefined
          }
          onOpenChange={setConfirming}
          open={confirming}
          title={conversationTitle(channel)}
        />
      ) : null}
    </div>
  );
}
