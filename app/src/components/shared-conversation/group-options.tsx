import { DELETE_BY_KIND } from "@openbot/shared/conversation-actions";
import { PEOPLE_IN_GROUP } from "@openbot/shared/people-actions";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { privacyChangeSaid } from "@/components/bot-admin/sharing/conversation-privacy";
import { openBotSettings } from "@/components/bot-settings/open-bot-settings";
import { FILES_AND_LINKS } from "@/components/channels/conversation-files";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import { ChatIcon, IconLock, IconUsers } from "@/components/icons";
import {
  said,
  useListedSummary,
} from "@/components/main-chat/conversation-options";
import { takeOptionsAsk } from "@/components/main-chat/conversation-options-request";
import type { HeadFoldKey } from "@/components/main-chat/head-fold";
import {
  openParticipantsPanel,
  PARTICIPANTS_WORDS,
} from "@/components/main-chat/participants-panel";
import { useShell } from "@/components/redesign-shell/shell-state";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import {
  useArchive,
  useSharedUndo,
} from "@/components/redesign-shell/subthread-list/undo-toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { setConversationAudienceMutationOptions } from "@/lib/bot-sharing/mutations";
import { conversationEndingsOf } from "@/lib/channels/delete";
import { subthreadTitle } from "@/lib/channels/label";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import type { AgentChannel } from "@/lib/channels/queries";
import { BACK_HOME, useWayBack } from "@/lib/channels/way-back";
import { groupQueryOptions } from "@/lib/groups";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { queryClient } from "@/query-client";
import { LeaveConversationDialog } from "./leave-conversation";
import { openPeoplePanel } from "./people-line-opener";

const NOTHING_FOLDED: ReadonlySet<HeadFoldKey> = new Set();

type Row = {
  key: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
  /** A rule before it. */
  ruleBefore?: boolean;
};

/**
 * A GROUP'S OPTIONS, at the end of its head in the new design: the design's **Subthread options** on
 * a group subthread (prototype `conversationMenu` with `c.group`, P:9559-9565), for a shared
 * conversation and a plain group with several Bots alike. Each row opens what 1.5 already has for it,
 * the same as the subthread list's row menu: nothing here is a second way of doing a thing.
 *
 * - Whoever owns it (`creator` on its people: who started it, until somebody else is made its owner)
 *   has Rename and **Delete subthread**, which takes only them out while others are in it
 *   (deleteConversation). Anybody else has **Leave group** and no Rename or Delete, as the design
 *   gives a member (P:9565, H:12875). The owner of a shared conversation has Leave beside Delete, as
 *   its row in the list does. Delete and Leave ask the one rule every menu asks
 *   (`conversationEndingsOf`).
 * - Leave and Delete go through the one Leave dialog and the one Delete dialog, which end what the
 *   conversation was waiting on the person for on the server, as leaving from the People panel does.
 * - Back, by the one rule (`useWayBack`, shared/way-back.ts): to the Bot it was started with for whoever
 *   started it, else the first of its Bots the person can use, never one they can't; with none of its
 *   Bots theirs, Back to Home, where its list is. Bot settings only for a Bot of theirs.
 * - A subthread a Bot was added to (a plain group with an origin) has Participants, as any subthread
 *   does: its Bots, each to mention there, and Mention a Bot. A shared conversation has People in
 *   this group instead.
 * - Left out, as 1.5 has no way to do them in a group yet: Move to… (never in a group, P:9558) and
 *   Schedule a routine (a routine runs into a conversation with one Bot).
 * - What the head folded for want of room (head-fold.tsx) is a row here, as in Chat options.
 */
export function GroupOptions({
  channel,
  shared,
  folded = NOTHING_FOLDED,
  openFiles,
  privacyChange,
}: {
  channel: AgentChannel;
  /** A shared conversation; false for a plain group. */
  shared: boolean;
  /** What the head folded into here for want of room; each is a row. */
  folded?: ReadonlySet<HeadFoldKey>;
  /** Opens Files and links beside it, for the row that stands for the head's button once folded. */
  openFiles?: () => void;
  /** Bot Admin: Keep private or Share again is the reader's to make, with whether it is private now. */
  privacyChange?: { private: boolean };
}) {
  const navigate = useNavigate();
  const panel = useSidePanel();
  const shell = useShell();
  const undo = useSharedUndo();
  const summary = useListedSummary(channel.id);
  // Where its Back goes for this reader (`useWayBack`, the one rule the head reads too).
  const back = useWayBack(channel.agentIds);
  const lead = back?.kind === "bot" ? back.bot : undefined;
  const openMainChat = useOpenMainChat();
  const people = useQuery({
    ...groupQueryOptions(channel.id, { shared }),
    refetchInterval: false,
  }).data?.people;
  const me = useQuery(currentUserQueryOptions()).data;
  // Unknown until its people are read: neither Leave nor Delete is offered on a guess.
  const self = people?.find((person) => person.userId === me?.id);
  const owner = self === undefined ? undefined : self.creator === true;
  // Delete and Leave by the one rule every menu asks; none while who owns it is still unknown.
  const ends =
    owner === undefined
      ? { delete: false, leave: false }
      : conversationEndingsOf({ main: channel.main, shared, owner });
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // "All subthread options" in the list opens the group with this open.
  useEffect(() => {
    if (takeOptionsAsk(channel.id)) setOpen(true);
  }, [channel.id]);
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const setAudience = useMutation(
    setConversationAudienceMutationOptions(queryClient),
  );
  const archive = useArchive({
    offer: undo ?? ((text) => shell.announce(text)),
    announce: shell.announce,
    failed: said,
  });

  const title = subthreadTitle(summary ?? channel);
  const pinned = summary?.pinned === true;
  const archived = Boolean(summary?.archivedAt);
  // Off the conversation before it goes: to its lead Bot's chat, else home.
  const goAway = () =>
    lead ? openMainChat.open(lead.id) : navigate({ to: "/" });

  const rows: (Row | false)[] = [
    lead !== undefined && {
      key: "back",
      label: `Back to ${lead.name}`,
      icon: <ChatIcon.back />,
      run: () => void openMainChat.open(lead.id),
    },
    // None of its Bots is theirs: back where its list is, never a Bot they can't open.
    back?.kind === "came-from" && {
      key: "back",
      label: BACK_HOME.label,
      icon: <ChatIcon.back />,
      run: () => void navigate({ to: BACK_HOME.to }),
    },
    // A subthread that grew a Bot: who is in it, and Mention a Bot. Never in a shared one (P:9560).
    !shared &&
      Boolean(channel.originConversationId) && {
        key: "participants",
        label: PARTICIPANTS_WORDS.title,
        icon: <ChatIcon.people />,
        run: () => openParticipantsPanel(panel, channel.id),
      },
    {
      key: "people",
      // The panel it opens has the same title (openPeoplePanel): one wording.
      label: PEOPLE_IN_GROUP,
      icon: <ChatIcon.people />,
      run: () => openPeoplePanel(panel, channel.id, shared),
    },
    folded.has("privacy") &&
      privacyChange !== undefined && {
        key: "privacy",
        label: privacyChangeSaid(privacyChange.private),
        icon: privacyChange.private ? <IconUsers /> : <IconLock />,
        run: () =>
          setAudience.mutate(
            { conversationId: channel.id, private: !privacyChange.private },
            { onError: said },
          ),
      },
    folded.has("files") &&
      openFiles !== undefined && {
        key: "files",
        label: FILES_AND_LINKS,
        icon: <ChatIcon.files />,
        run: openFiles,
      },
    owner === true && {
      key: "rename",
      label: "Rename",
      icon: <ChatIcon.rename />,
      run: () => setRenaming(true),
      ruleBefore: true,
    },
    {
      key: "pin",
      label: pinned ? "Unpin" : "Pin",
      icon: <ChatIcon.pin />,
      run: () =>
        setPinned.mutate(
          { channelId: channel.id, pinned: !pinned },
          { onError: said },
        ),
      ruleBefore: owner !== true,
    },
    lead !== undefined && {
      key: "bot-settings",
      label: "Bot settings",
      icon: <ChatIcon.botSettings />,
      run: () => openBotSettings(panel, { botId: lead.id, chatId: channel.id }),
    },
    {
      key: "settings",
      label: "Global settings",
      icon: <ChatIcon.globalSettings />,
      run: () => void navigate({ to: "/settings" }),
    },
    {
      key: "archive",
      label: archived ? "Unarchive" : "Archive",
      icon: archived ? <ChatIcon.unarchive /> : <ChatIcon.archive />,
      run: () =>
        archive(
          { id: channel.id, title: title || "Subthread" },
          !archived,
          true,
        ),
      ruleBefore: true,
    },
    ends.leave && {
      key: "leave",
      label: "Leave group",
      icon: <ChatIcon.leave />,
      run: () => setLeaving(true),
      danger: true,
    },
    ends.delete && {
      key: "delete",
      // Named as the question it opens names it ("Delete group?"), from the one wording both apps read.
      label: DELETE_BY_KIND.group.menu,
      icon: <ChatIcon.remove />,
      run: () => setDeleting(true),
      danger: true,
    },
  ];
  const shown = rows.filter((row): row is Row => row !== false);

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          aria-label="Conversation options"
          render={<Button size="icon" variant="ghost" />}
          title="Conversation options"
        >
          <ChatIcon.more className="size-5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label="Subthread options"
          align="end"
          className="conversation-options"
          data-place="group"
          sideOffset={5}
        >
          {shown.map((row, index) => [
            row.ruleBefore && index > 0 ? (
              <DropdownMenuSeparator key={`${row.key}:rule`} />
            ) : null,
            <DropdownMenuItem
              data-action={row.key}
              key={row.key}
              onClick={row.run}
              variant={row.danger ? "destructive" : "default"}
            >
              {row.icon}
              <span>{row.label}</span>
            </DropdownMenuItem>,
          ])}
        </DropdownMenuContent>
      </DropdownMenu>
      {renaming ? (
        <RenameConversationDialog
          channelId={channel.id}
          onOpenChange={setRenaming}
          open
          subthread
          title={summary?.summary ?? ""}
        />
      ) : null}
      <LeaveConversationDialog
        channelId={channel.id}
        leave={goAway}
        onLeft={() => shell.announce(`You left ${title}.`)}
        onOpenChange={setLeaving}
        open={leaving}
        shared={shared}
        title={title}
      />
      <DeleteConversationDialog
        channelId={channel.id}
        leave={goAway}
        onOpenChange={setDeleting}
        kind="group"
        open={deleting}
        title={title}
      />
    </>
  );
}
