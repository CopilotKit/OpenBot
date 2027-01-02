import { CHECKS_SAID } from "@openbot/shared/coordinator";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { openBotSettings } from "@/components/bot-settings/open-bot-settings";
import { useHasCanvas } from "@/components/channels/canvas";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { MoveConversationDialog } from "@/components/channels/move-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import {
  type CallSlot,
  useCallSlot,
} from "@/components/channels/voice-call-slot";
import { ChatIcon } from "@/components/icons";
import { usePlanPanel } from "@/components/planning/openers";
import { useMedia, useShell } from "@/components/redesign-shell/shell-state";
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
import { toast } from "@/components/ui/toast";
import { mayDeleteConversation } from "@/lib/channels/delete";
import { conversationTitle } from "@/lib/channels/label";
import { maySubthreadMove } from "@/lib/channels/move";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { ownsConversation } from "@/lib/channels/owner";
import type { AgentChannel, ChannelSummary } from "@/lib/channels/queries";
import { channelKeys, channelListQueryOptions } from "@/lib/channels/queries";
import {
  useChangesConversationBots,
  useOffersConversationFiles,
  useSharedConversations,
} from "@/lib/deployment/queries";
import { COORDINATOR_WORDS } from "@/lib/inbox/design-words";
import { failureToastType, loadFailureText } from "@/lib/load-failure";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { takeOptionsAsk } from "./conversation-options-request";
import type { HeadFoldKey } from "./head-fold";
import {
  openParticipantsPanel,
  PARTICIPANTS_WORDS,
} from "./participants-panel";
import { chatPlaceOf } from "./use-main-chat-view";
import { useStartSubthread } from "./use-start-subthread";

/**
 * A CONVERSATION'S OPTIONS, at the end of its head in the new design: **Chat options** on a Bot's
 * main chat and **Subthread options** on a subthread (prototype `conversationMenu`, its `#chatMore`).
 * Each row opens what 1.5 already has for it; nothing here is a second way of doing a thing.
 *
 * - Pin conversation lives here now that the gear opens Bot settings. Main chats never offer
 *   Delete or Move to….
 * - A subthread's Participants opens its Bots in the side panel, each to mention there, with Mention
 *   a Bot to bring in another (participants-panel.tsx).
 * - A subthread's Move to… is offered only where the design offers it (`maySubthreadMove`): one the
 *   person drives, alone with its Bot, idle, with no call on.
 * - Archive offers Undo through the frame's one Undo, the list's own (`useSharedUndo`). Pin has none,
 *   as in the design.
 * - On a phone the head's Files, Canvas and Computer give way to
 *   rows here (`tools`), its Add people to Start a group, and on the narrowest phones Call does too.
 * - Wherever the head is too narrow for what it carries, what it folds (`folded`, head-fold.tsx) is a
 *   row here: the same rows, and the Chief of Staff's own (`foldedRows`) first.
 */

/** What the head hands over on a phone, where its own buttons for them are hidden. */
export type HeadTools = {
  files?: () => void;
  canvas?: () => void;
  computer?: () => void;
};

type Row = {
  key: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** A rule before it. */
  ruleBefore?: boolean;
};

/**
 * The open conversation as the lists carry it: its pin, archive, name and who started it, which its
 * own read does not. Read from whichever list has it (the roster, a Bot's list, its subthreads), so
 * it is current wherever the person came from.
 */
export function useListedSummary(
  channelId: string,
): ChannelSummary | undefined {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  return useSyncExternalStore(
    cache.subscribe,
    () => findListed(queryClient, channelId),
    () => undefined,
  );
}

type ListCache = { pages?: { channels?: ChannelSummary[] }[] };

function findListed(
  queryClient: ReturnType<typeof useQueryClient>,
  channelId: string,
): ChannelSummary | undefined {
  for (const [key, data] of queryClient.getQueriesData<ListCache>({
    queryKey: channelKeys.all,
  })) {
    // A search's pages are its own answer, and a read by id is not a list.
    if (key[1] === "search" || key[1] === "detail") continue;
    for (const page of data?.pages ?? [])
      for (const one of page.channels ?? [])
        if (one.id === channelId) return one;
  }
  return undefined;
}

/** A refusal, said where every refusal is. */
export function said(error: Error) {
  toast.add({
    type: failureToastType(error),
    description: loadFailureText(error, error.message),
  });
}

const NOTHING_FOLDED: ReadonlySet<HeadFoldKey> = new Set();
const NO_SESSION = () => () => {};
const IDLE = () => "idle" as const;

/** What the head's call is doing: no call is "idle". */
function useCallPhase(slot: CallSlot | null) {
  const { call } = useCallSlot(slot);
  const session = call?.session;
  return useSyncExternalStore(
    session?.subscribe ?? NO_SESSION,
    session ? () => session.getSnapshot().phase : IDLE,
    IDLE,
  );
}

export function ConversationOptions({
  channel,
  bot,
  tools = {},
  callSlot = null,
  folded = NOTHING_FOLDED,
  foldedRows = null,
  taskDetails,
}: {
  channel: AgentChannel;
  /**
   * The Bot the conversation is headed by, the main chat's own, as `Listed.shown` names it. `checks`:
   * the coordinator's Bot in the new design, whose settings are Checks across Bots and whose subthreads
   * go back to the Inbox.
   */
  bot: { id: string; name: string; checks?: boolean };
  tools?: HeadTools;
  /** The head's call: no Move to… while one is on; Call here where the head has no room for it. */
  callSlot?: CallSlot | null;
  /** What the head folded into this menu where it is narrow (head-fold.tsx): each has its row here. */
  folded?: ReadonlySet<HeadFoldKey>;
  /** Rows for what the head folded that only its page knows (the Chief of Staff's), first. */
  foldedRows?: ReactNode;
  /** Task details, where the head folded its button. */
  taskDetails?: () => void;
}) {
  const place = chatPlaceOf(channel);
  const slotted = useCallSlot(callSlot);
  const phase = useCallPhase(callSlot);
  const inCall = phase !== "idle";
  // The narrowest phones have no room for Call in the head (the design's 380px), nor a narrow head.
  const narrow = useMedia("(max-width: 379px)");
  const callFolded = folded.has("call");
  const startCall =
    (narrow || callFolded) && slotted.call && phase === "idle"
      ? {
          run: slotted.call.open,
          // Folded from the head, it says it can't start, as the head's Call did.
          able: slotted.call.supported && !slotted.dictating,
        }
      : undefined;
  const navigate = useNavigate();
  const panel = useSidePanel();
  const plan = usePlanPanel();
  const shell = useShell();
  const undo = useSharedUndo();
  const summary = useListedSummary(channel.id);
  const sharedOffered = useSharedConversations();
  const movesBots = useChangesConversationBots();
  const hasCanvas = useHasCanvas(channel.threadId);
  const offersFiles = useOffersConversationFiles();
  const { data: routine } = useQuery({
    ...routinesQueryOptions(),
    select: (data) =>
      data.routines.find((one) => one.conversation.id === channel.id),
    enabled: place?.kind === "subthread",
  });
  const [open, setOpen] = useState(false);
  // The sidebar omits main chats. As in ConversationActions, the first roster page holds every
  // pin. Only ask for it when opening a main chat's menu without a known row.
  const roster = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: open && place?.kind === "main" && !summary,
  });
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // "All subthread options" in the list opens the subthread with this open.
  useEffect(() => {
    if (takeOptionsAsk(channel.id)) setOpen(true);
  }, [channel.id]);
  // A draft, made on its first send (`useStartSubthread`).
  const newSubthread = useStartSubthread();
  const setPinned = useMutation(
    setChannelPinnedMutationOptions(appQueryClient),
  );
  const archive = useArchive({
    offer: undo ?? ((text) => shell.announce(text)),
    announce: shell.announce,
    failed: said,
  });
  if (!place) return null;

  const main = place.kind === "main";
  const chat = { chat: channel.id };
  const title = summary ? conversationTitle(summary) : "";
  const pinned = summary?.pinned === true;
  const archived = Boolean(summary?.archivedAt);
  // A shared conversation opens on its own screen, with its people: here it is never one.
  const group = channel.shared === true || summary?.shared === true;
  const movable = maySubthreadMove({
    offered: movesBots,
    botCount: channel.agentIds.length,
    startedByYou: ownsConversation(summary),
    task: summary?.task,
    main: channel.main,
    shared: group,
    driver: summary?.driver ?? channel.driver,
    busy: summary?.busy,
    inCall,
  });

  const people: Row[] =
    (sharedOffered || folded.has("people")) && !group
      ? [
          {
            key: "group",
            label: "Start a group",
            icon: <ChatIcon.people />,
            // Start a group's own dialog (start-group-dialog.tsx), opened over this chat by its
            // address, as Add people opens it.
            run: () =>
              void navigate({
                // From this chat, so what its address keeps is read as the chat's own search.
                from: "/channel/$channelId",
                to: "/channel/$channelId",
                params: { channelId: channel.id },
                search: (prev) => ({ ...prev, startGroup: true }),
              }),
          },
        ]
      : [];
  const maybeTools: (Row | false | undefined | null)[] = [
    startCall &&
      (startCall.able || callFolded) && {
        key: "call",
        label: "Start voice call",
        icon: <ChatIcon.call />,
        run: startCall.run,
        disabled: !startCall.able,
      },
    taskDetails &&
      folded.has("task") && {
        key: "task-details",
        label: "Task details",
        icon: <ChatIcon.botSettings />,
        run: taskDetails,
      },
    tools.computer && {
      key: "computer",
      label: "Computer",
      icon: <ChatIcon.computer />,
      run: tools.computer,
    },
    tools.canvas &&
      hasCanvas && {
        key: "canvas",
        label: "Open canvas",
        icon: <ChatIcon.canvas />,
        run: tools.canvas,
      },
    tools.files &&
      offersFiles && {
        key: "files",
        label: "Files and links",
        icon: <ChatIcon.files />,
        run: tools.files,
      },
  ];
  const toolRows = maybeTools.filter((row): row is Row => Boolean(row));
  const work: Row[] = [
    {
      key: "tasks",
      label: "Tasks",
      icon: <ChatIcon.tasks />,
      run: () => plan.openTasks(bot, chat),
      ruleBefore: true,
    },
    {
      key: "routines",
      label: "Routines",
      icon: <ChatIcon.routines />,
      run: () => plan.openRoutines(bot, chat),
    },
    {
      key: "goals",
      label: "Goals",
      icon: <ChatIcon.goals />,
      run: () => plan.openGoals(bot, chat),
    },
  ];
  const more: Row[] = [
    {
      key: "bot-settings",
      label: "Bot settings",
      icon: <ChatIcon.botSettings />,
      run: () =>
        bot.checks
          ? void navigate({ to: COORDINATOR_WORDS.openPath })
          : openBotSettings(panel, { botId: bot.id, chatId: channel.id }),
    },
    {
      key: "settings",
      label: "Global settings",
      icon: <ChatIcon.globalSettings />,
      run: () => void navigate({ to: "/settings" }),
    },
  ];

  const pinLabel = pinned ? "Unpin" : "Pin";
  const pin: Row = {
    key: "pin",
    label: main ? `${pinLabel} conversation` : pinLabel,
    icon: <ChatIcon.pin />,
    disabled: setPinned.isPending || (main && !summary && !roster.isSuccess),
    run: () =>
      setPinned.mutate(
        { channelId: channel.id, pinned: !pinned },
        { onError: said },
      ),
  };
  const rows: Row[] = main
    ? [
        {
          key: "new",
          label: "New Subthread",
          icon: <ChatIcon.newSubthread />,
          run: () => void newSubthread.start(bot.id),
        },
        ...people,
        ...toolRows,
        pin,
        ...work,
        { ...(more[0] as Row), ruleBefore: true },
        ...more.slice(1),
        {
          key: "home",
          label: "OpenBot home",
          icon: <ChatIcon.home />,
          run: () => void navigate({ to: "/" }),
        },
      ]
    : [
        {
          key: "back",
          label: bot.checks ? CHECKS_SAID.back : `Back to ${bot.name}`,
          icon: <ChatIcon.back />,
          run: () =>
            void (bot.checks
              ? navigate({ to: CHECKS_SAID.backPath })
              : navigate({
                  to: "/channel/$channelId",
                  params: { channelId: place.lead },
                })),
        },
        // Who is in it, and Mention a Bot (the design's `team` row, left out of a group).
        ...(group
          ? []
          : [
              {
                key: "participants",
                label: PARTICIPANTS_WORDS.title,
                icon: <ChatIcon.people />,
                run: () => openParticipantsPanel(panel, channel.id),
              },
            ]),
        ...people,
        ...toolRows,
        ...(ownsConversation(summary) === true
          ? [
              {
                key: "rename",
                label: "Rename",
                icon: <ChatIcon.rename />,
                run: () => setRenaming(true),
              },
            ]
          : []),
        pin,
        ...(movable
          ? [
              {
                key: "move",
                label: "Move to…",
                icon: <ChatIcon.move />,
                run: () => setMoving(true),
              },
            ]
          : []),
        routine
          ? {
              key: "routine",
              label: "Edit routine",
              icon: <ChatIcon.routines />,
              run: () =>
                void navigate({
                  to: "/routines/schedules/$routineId/edit",
                  params: { routineId: routine.id },
                }),
            }
          : {
              key: "routine",
              label: "Schedule a routine",
              icon: <ChatIcon.routines />,
              run: () =>
                void navigate({
                  to: "/routines/new",
                  search: { agentId: bot.id, channelId: channel.id },
                }),
            },
        // The Bot's work, where the head folded its Work into this menu.
        ...(folded.has("work")
          ? [
              ...work,
              { ...(more[0] as Row), ruleBefore: true },
              ...more.slice(1),
            ]
          : more),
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
        ...(mayDeleteConversation(channel)
          ? [
              {
                key: "delete",
                label: "Delete subthread",
                icon: <ChatIcon.remove />,
                run: () => setDeleting(true),
                danger: true,
              },
            ]
          : []),
      ];

  const name = main ? "Chat options" : "Subthread options";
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
          aria-label={name}
          align="end"
          className="conversation-options"
          data-place={place.kind}
          sideOffset={5}
        >
          {foldedRows ? (
            <>
              {foldedRows}
              <DropdownMenuSeparator />
            </>
          ) : null}
          {rows.map((row, index) => [
            row.ruleBefore && index > 0 ? (
              <DropdownMenuSeparator key={`${row.key}:rule`} />
            ) : null,
            <DropdownMenuItem
              data-action={row.key}
              disabled={row.disabled}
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
          title={summary?.summary ?? ""}
        />
      ) : null}
      {moving ? (
        <MoveConversationDialog
          botId={bot.id}
          busy={summary?.busy === true}
          channelId={channel.id}
          onOpenChange={setMoving}
          open
        />
      ) : null}
      <DeleteConversationDialog
        channelId={channel.id}
        // Out of the subthread before it goes: back to the Bot's main chat.
        leave={() =>
          navigate({
            to: "/channel/$channelId",
            params: { channelId: place.lead },
          })
        }
        onOpenChange={setDeleting}
        // A group never has this menu (chatPlaceOf leaves it out), so what it deletes is a subthread.
        kind="subthread"
        open={deleting}
        title={title}
      />
    </>
  );
}
