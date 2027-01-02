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
import { LeaveConversationDialog } from "@/components/shared-conversation/leave-conversation";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { conversationEndingsOf } from "@/lib/channels/delete";
import { botItSitsUnder } from "@/lib/channels/kind";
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
import { failureToastType, failureWords } from "@/lib/load-failure";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { readSettled } from "@/lib/settled-read";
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
 *
 * EVERY CONVERSATION OPENED HERE HAS IT (`optionsPlaceOf`), not only a main chat and a subthread
 * started from one: an older conversation and one imported from ChatGPT, Claude or Grok are listed
 * with the subthreads, and their own screen offers the same Subthread options (Pin, Rename, Move to…,
 * Archive, Delete…). Before, those screens had no options at all, and the list's "All subthread
 * options" opened nothing for them. A conversation whose Bot is no longer in the person's list keeps
 * every option that is about the conversation; the ones that open the Bot are left out
 * (`OptionsBot.unlisted`), since there is no Bot of theirs to open.
 */

/**
 * Where a conversation's options place it: a Bot's main chat, or any other conversation with a Bot,
 * which the list of subthreads lists as one (a subthread, a Bot's handed-out work, an older or an
 * imported conversation). `origin`: the main chat it came from, where it came from one, where its
 * Back to {Bot} goes. Null only for a conversation with no Bot, which opens as a group on its own
 * screen with its own menu.
 */
export type OptionsPlace = {
  kind: "main" | "subthread";
  lead: string;
  origin: string | null;
};

export function optionsPlaceOf(channel: AgentChannel): OptionsPlace | null {
  const lead = botItSitsUnder(channel);
  if (lead === undefined) return null;
  return {
    kind: channel.main === true ? "main" : "subthread",
    lead,
    origin:
      channel.main === true ? null : (channel.originConversationId ?? null),
  };
}

/**
 * The Bot a conversation's options speak for, as `Listed.shown` names it. `checks`: the coordinator's
 * Bot in the new design, whose settings are Checks across Bots and whose subthreads go back to the
 * Inbox. `unlisted`: a Bot no longer in the person's list (deleted, or no longer shared with them),
 * named as the conversation names it.
 */
export type OptionsBot = {
  id: string;
  name: string;
  checks?: boolean;
  unlisted?: boolean;
};

/**
 * Whom the open conversation's options speak for, or undefined while that isn't known or where the
 * conversation has none (`optionsPlaceOf`). The Bot from the person's list where it is there; once
 * the list is read and it isn't, the conversation's own Bot, `unlisted`. The conversation's screen
 * draws the options wherever this gives a Bot, so every kind of conversation has them.
 */
export function optionsBotOf(
  channel: AgentChannel,
  listed: OptionsBot | undefined,
  botsKnown: boolean,
): OptionsBot | undefined {
  const place = optionsPlaceOf(channel);
  if (!place) return undefined;
  if (listed) return listed;
  if (!botsKnown) return undefined;
  return { id: place.lead, name: channel.name, unlisted: true };
}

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
    description: failureWords(error),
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
  /** The Bot the conversation sits under (`optionsBotOf`). */
  bot: OptionsBot;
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
  const place = optionsPlaceOf(channel);
  // Participants brings Bots into a subthread of a main chat, where the box takes their mentions.
  const inMainChats = chatPlaceOf(channel)?.kind === "subthread";
  // Main chats and conversations from no main chat are on the roster; a subthread of one is not.
  const onRoster = place !== null && place.origin === null;
  // What opens the Bot (its settings, its work, a new subthread, a routine, a group with it).
  const botOpens = bot.unlisted !== true;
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
  const [open, setOpen] = useState(false);
  /*
   * Whether this subthread is a routine's, for the menu's Edit routine or Schedule a routine: read
   * once the menu opens, as the roster below is, never while the chat loads. SEEN IN THE COLD-LOAD
   * COUNT: every subthread opened cold read the person's whole list of routines for a menu nobody had
   * opened. The row waits for the answer, so it never says Schedule and then Edit.
   */
  const routineRead = useQuery({
    ...routinesQueryOptions(),
    select: (data) =>
      data.routines.find((one) => one.conversation.id === channel.id),
    enabled: open && place?.kind === "subthread" && botOpens,
  });
  const routine = routineRead.data;
  // Known once answered, or failed: a failed read offers Schedule a routine, as before.
  const routineKnown = readSettled(routineRead);
  // The sidebar omits main chats, and a conversation opened from a link may be in no list read yet.
  // As in ConversationActions, the first roster page holds every pin. Only ask for it when opening
  // the menu of a conversation the roster lists without a known row.
  const roster = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: open && onRoster && !summary,
  });
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState(false);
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
  // Delete and Leave by the one rule every menu asks: never on a main chat; Delete for its owner,
  // Leave for anybody else in it.
  const ends = conversationEndingsOf({
    main: channel.main,
    shared: group,
    owner: summary?.owner,
    canRename: summary?.canRename,
  });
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
    (sharedOffered || folded.has("people")) && !group && botOpens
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
  const work: Row[] = !botOpens
    ? []
    : [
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
    ...(botOpens
      ? [
          {
            key: "bot-settings",
            label: "Bot settings",
            icon: <ChatIcon.botSettings />,
            run: () =>
              bot.checks
                ? void navigate({ to: COORDINATOR_WORDS.openPath })
                : openBotSettings(panel, { botId: bot.id, chatId: channel.id }),
          },
        ]
      : []),
    {
      key: "settings",
      label: "Global settings",
      icon: <ChatIcon.globalSettings />,
      run: () => void navigate({ to: "/settings" }),
    },
  ];
  // Out of a conversation that is going: back to the main chat it came from, else Home, as the
  // panel beside an open conversation left it (ConversationActions' `leave`).
  const leave = () =>
    place.origin
      ? navigate({
          to: "/channel/$channelId",
          params: { channelId: place.origin },
        })
      : navigate({ to: "/" });

  const pinLabel = pinned ? "Unpin" : "Pin";
  const pin: Row = {
    key: "pin",
    label: main ? `${pinLabel} conversation` : pinLabel,
    icon: <ChatIcon.pin />,
    disabled:
      setPinned.isPending || (onRoster && !summary && !roster.isSuccess),
    run: () =>
      setPinned.mutate(
        { channelId: channel.id, pinned: !pinned },
        { onError: said },
      ),
  };
  // The settings, a rule before the first of them.
  const settingsRows: Row[] = more.map((row, index) =>
    index === 0 ? { ...row, ruleBefore: true } : row,
  );
  const origin = place.origin;
  const rows: Row[] = main
    ? [
        ...(botOpens
          ? [
              {
                key: "new",
                label: "New Subthread",
                icon: <ChatIcon.newSubthread />,
                run: () => void newSubthread.start(bot.id),
              },
            ]
          : []),
        ...people,
        ...toolRows,
        pin,
        ...work,
        ...settingsRows,
        {
          key: "home",
          label: "OpenBot home",
          icon: <ChatIcon.home />,
          run: () => void navigate({ to: "/" }),
        },
      ]
    : [
        // Back to the main chat it came from, as its heading's Back goes; none without one.
        ...(bot.checks || origin
          ? [
              {
                key: "back",
                label: bot.checks ? CHECKS_SAID.back : `Back to ${bot.name}`,
                icon: <ChatIcon.back />,
                run: () =>
                  void (bot.checks || !origin
                    ? navigate({ to: CHECKS_SAID.backPath })
                    : navigate({
                        to: "/channel/$channelId",
                        params: { channelId: origin },
                      })),
              },
            ]
          : []),
        // Who is in it, and Mention a Bot (the design's `team` row, left out of a group).
        ...(group || !inMainChats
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
        ...(!botOpens || !routineKnown
          ? []
          : routine
            ? [
                {
                  key: "routine",
                  label: "Edit routine",
                  icon: <ChatIcon.routines />,
                  run: () =>
                    void navigate({
                      to: "/routines/schedules/$routineId/edit",
                      params: { routineId: routine.id },
                    }),
                },
              ]
            : [
                {
                  key: "routine",
                  label: "Schedule a routine",
                  icon: <ChatIcon.routines />,
                  run: () =>
                    void navigate({
                      to: "/routines/new",
                      search: { agentId: bot.id, channelId: channel.id },
                    }),
                },
              ]),
        // The Bot's work, where the head folded its Work into this menu.
        ...(folded.has("work") ? [...work, ...settingsRows] : more),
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
        ...(ends.leave
          ? [
              {
                key: "leave",
                label: "Leave conversation",
                icon: <ChatIcon.leave />,
                run: () => setLeaving(true),
                danger: true,
              },
            ]
          : []),
        ...(ends.delete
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
        // Out of the conversation before it goes (`leave`).
        leave={leave}
        onOpenChange={setDeleting}
        // A group opens on its own screen with its own menu, so what this deletes is a subthread, as
        // the list names every row it lists beside the main chats.
        kind="subthread"
        open={deleting}
        title={title}
      />
      {leaving ? (
        <LeaveConversationDialog
          channelId={channel.id}
          leave={leave}
          onLeft={() =>
            shell.announce(`You left ${title || "the conversation"}.`)
          }
          onOpenChange={setLeaving}
          open
          shared={group}
          title={title}
        />
      ) : null}
    </>
  );
}
