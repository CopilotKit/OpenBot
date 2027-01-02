import { PEOPLE_IN_GROUP } from "@openbot/shared/people-actions";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ComponentProps, useEffect, useRef } from "react";
import { useArtifactsPanel } from "@/components/artifacts/panel/artifacts-panel";
import { isProactivitySubpage } from "@/components/bot-proactivity/in-panel";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { openExploreBots } from "@/components/bot-settings/open-bot-settings";
import { openCanvasPanel } from "@/components/channels/canvas-side-panel";
import {
  openFilePage,
  openFilesPanel,
} from "@/components/channels/files-side-panel";
import { useOpenComputerPanel } from "@/components/computer/redesign-computer";
import { openParticipantsPanel } from "@/components/main-chat/participants-panel";
import {
  openAdminItem,
  openAdminRoutines,
} from "@/components/plan-admin/admin-routines";
import { usePlanPanel } from "@/components/planning/openers";
import { PEOPLE_PANEL } from "@/components/shared-conversation/people-line-opener";
import { openWorkspace } from "@/components/workspace/workspace";
import {
  conversationFilesQueryOptions,
  viewedFileOf,
} from "@/lib/channels/conversation-files";
import { channelQueryOptions } from "@/lib/channels/queries";
import { useSharedConversationsStart } from "@/lib/deployment/queries";
import { PLAN_TABS, setPlanTab } from "@/lib/planning/plan-tab";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { openDotsComputer } from "@/skins/opendots/variant-computer";
import { useActiveSkin } from "@/skins/registry";
import { lazyPanelView } from "./lazy-view";
import { openPhoneListAsTab } from "./phone-list";
import {
  type PanelAddresses,
  type PanelRestorer,
  useSidePanel,
} from "./side-panel";

// Loaded when an address names them, or once the frame has drawn (lazy-view.ts): Bot settings'
// addresses reach every page of it, its run traces and their charts among them.
const BotSettingsFromAddress = lazyPanelView(
  () => import("@/components/bot-settings/from-address"),
  "BotSettingsFromAddress",
);
const SharedPeoplePanel = lazyPanelView(
  () => import("@/components/shared-conversation/people-panel"),
  "SharedPeoplePanel",
);

/*
 * HOW EACH PANEL OPENS FROM ITS ADDRESS (lib/sidebar-layout/panel-address.ts). One entry per panel the
 * frame opens, typed over every panel name, so a panel added without one fails to type-check. Each
 * opens the panel through the same opener a press uses, once what it needs is read (a Bot's name, a
 * conversation's thread), and lets the address go where it names nothing that can open.
 */

type Props = ComponentProps<PanelRestorer>;

/**
 * Open once `opens` is ready: null while what it needs is read, false where the address names nothing
 * that can open, else the opens to make. Once only.
 */
function useOpenWhen(
  { reopen, drop }: Props,
  opens: (() => void) | false | null,
) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || opens === null) return;
    done.current = true;
    if (opens === false) drop();
    else reopen(opens);
  });
}

/** The Bot's name, once read: null while it is read, false where it can't be. */
function useBotName(botId: string | null): string | false | null {
  const bot = useBot(botId ?? "");
  if (!botId) return false;
  if (bot.data) return bot.data.name;
  return bot.error ? false : null;
}

/** The conversation's thread, once read: null while it is read, false where it can't be. */
function useThreadOf(chat: string | null): string | false | null {
  const channel = useQuery({
    ...channelQueryOptions(chat ?? ""),
    enabled: chat !== null,
  });
  if (chat === null) return false;
  if (channel.data) return channel.data.threadId;
  return channel.error ? false : null;
}

/** A Bot's plan, on the tab its address names. */
const Plan: PanelRestorer = (props) => {
  const plan = usePlanPanel();
  const { bot, tab } = props.address;
  const name = useBotName(bot);
  const known = PLAN_TABS.find((one) => one.tab === tab)?.tab ?? "tasks";
  useOpenWhen(
    props,
    !bot || name === false
      ? false
      : name === null
        ? null
        : () => {
            setPlanTab(bot, known);
            plan.openTab({ id: bot, name }, known, { chat: props.chat });
          },
  );
  return null;
};

/**
 * A Bot's Proactivity, and the page of it its address names (Reports to, Schedule, Add focus, Add
 * event, What it has learned, a focus's page) over it, so Back goes to Proactivity.
 */
const Proactivity: PanelRestorer = (props) => {
  const plan = usePlanPanel();
  const { bot, view, item } = props.address;
  const name = useBotName(bot);
  const page = isProactivitySubpage(view) ? view : null;
  useOpenWhen(
    props,
    !bot || name === false
      ? false
      : name === null
        ? null
        : () => {
            const from = { chat: props.chat };
            plan.openProactivity({ id: bot, name }, from);
            // A focus's page names its focus; without one it opens Proactivity, which lists them.
            if (page && (page !== "focus" || item))
              plan.openProactivityPage(bot, page, from, item ?? undefined);
          },
  );
  return null;
};

/** Bot Admin's Routines & triggers, and one of its items under it. */
const AdminRoutines: PanelRestorer = (props) => {
  const panel = useSidePanel();
  const { bot, view, item, name: panelName } = props.address;
  const name = useBotName(bot);
  useOpenWhen(
    props,
    !bot || name === false
      ? false
      : name === null
        ? null
        : () => {
            openAdminRoutines(panel, { id: bot, name }, { chat: props.chat });
            if (panelName === "bot-admin-routine" && view && item)
              // Its name arrives with the item read, as the list opens it.
              openAdminItem(
                panel,
                bot,
                { kind: view, id: item, name: "Routine" },
                props.chat,
              );
          },
  );
  return null;
};

/**
 * One routine's or goal's own view; with the `edit` tab, the routine's Edit form over it. Its Bot is
 * named where it was opened from a Bot's plan; today's addresses of a routine's or goal's page
 * (bots-address.tsx) name only the routine or goal, and the view reads its Bot from it.
 */
const PlanRecord: PanelRestorer = (props) => {
  const plan = usePlanPanel();
  const { bot, view, item, tab } = props.address;
  useOpenWhen(
    props,
    !item || (view !== "routine" && view !== "goal")
      ? false
      : () =>
          plan.openRecord(
            {
              kind: view,
              id: item,
              botId: bot,
              ...(view === "routine" && tab === "edit" ? { edit: true } : {}),
            },
            { chat: props.chat },
          ),
  );
  return null;
};

/**
 * The Bot a proactive check belongs to, with its name: null while read, false where the check is no
 * longer there (or can't be read).
 */
function useCheckInBot(
  checkInId: string | null,
): { id: string; name: string } | false | null {
  const settings = useQuery({
    ...proactiveSettingsQueryOptions(),
    enabled: checkInId !== null,
  });
  const botId =
    settings.data?.find((setting) => setting.id === checkInId)?.botId ?? null;
  const name = useBotName(botId);
  if (checkInId === null || settings.error) return false;
  if (!settings.data) return null;
  if (!botId) return false;
  if (name === null) return null;
  return { id: botId, name: name === false ? "A Bot" : name };
}

/**
 * Routines for all Bots. Today's Routines addresses (bots-address.tsx) also open here: `new`, with
 * New routine over it for the Bot and conversation named; `check-in`, the check's own page over its
 * Bot's Proactivity, where a proactive check lives now (Routines for all Bots where the check is
 * gone).
 */
const AllRoutines: PanelRestorer = (props) => {
  const plan = usePlanPanel();
  const { view, bot, item } = props.address;
  const checkIn = useCheckInBot(view === "check-in" ? item : null);
  const from = { chat: props.chat };
  useOpenWhen(
    props,
    view === "check-in"
      ? checkIn === null
        ? null
        : checkIn && item
          ? () => {
              plan.openProactivity(checkIn, from);
              plan.openProactivityPage(checkIn.id, "focus", from, item);
            }
          : () => plan.openAllRoutines(from)
      : view === "new"
        ? () =>
            plan.openAllRoutines(from, {
              newRoutine: {
                ...(bot ? { agentId: bot } : {}),
                ...(item ? { channelId: item } : {}),
              },
            })
        : () => plan.openAllRoutines(from),
  );
  return null;
};

/** Every artifact, or one. */
const Artifacts: PanelRestorer = (props) => {
  const artifacts = useArtifactsPanel();
  const { name, item, bot } = props.address;
  const from = { chat: props.chat, bot };
  useOpenWhen(
    props,
    name === "artifacts"
      ? () => artifacts.openList(from)
      : item
        ? () => artifacts.openArtifact(item, from)
        : false,
  );
  return null;
};

/** A Bot's computer, or OpenDots' own. */
const Computer: PanelRestorer = (props) => {
  const panel = useSidePanel();
  const openComputer = useOpenComputerPanel();
  const dots = useActiveSkin().id === "opendots";
  const { bot } = props.address;
  useOpenWhen(
    props,
    dots
      ? () => openDotsComputer(panel, bot ?? undefined, props.chat)
      : bot
        ? () => openComputer({ botId: bot, chat: props.chat })
        : false,
  );
  return null;
};

/** The conversation's canvas, once its thread is read. */
const Canvas: PanelRestorer = (props) => {
  const panel = useSidePanel();
  const { chat } = props;
  const threadId = useThreadOf(chat);
  useOpenWhen(
    props,
    chat === null || threadId === false
      ? false
      : threadId === null
        ? null
        : () =>
            openCanvasPanel(panel, {
              threadId,
              chat,
              bot: props.address.bot,
            }),
  );
  return null;
};

/** The conversation's Files and links, and one file from it, once the list is read. */
const Files: PanelRestorer = (props) => {
  const panel = useSidePanel();
  const { chat } = props;
  const { name, item, bot } = props.address;
  const threadId = useThreadOf(chat);
  const files = useInfiniteQuery({
    ...conversationFilesQueryOptions(chat ?? ""),
    enabled: chat !== null && name === "file",
  });
  const listed =
    name === "file" && files.isPending && !files.error
      ? null
      : (files.data?.pages ?? []).flatMap((page) => page.items);
  const found =
    name === "file" && item
      ? listed?.find(
          (one) =>
            one.kind === "file" &&
            one.file &&
            viewedFileOf(one.file).url === item,
        )
      : undefined;
  useOpenWhen(
    props,
    chat === null
      ? false
      : threadId === null || listed === null
        ? null
        : () => {
            openFilesPanel(panel, {
              chat,
              bot,
              ...(threadId ? { threadId } : {}),
            });
            // A file no longer listed opens the list, where the rest are.
            if (found?.file)
              openFilePage(panel, {
                file: viewedFileOf(found.file),
                place: {
                  messageId: found.messageId,
                  attachmentId: found.file.attachmentId,
                },
                chat,
                bot,
              });
          },
  );
  return null;
};

/** People in a shared conversation or a group. */
const People: PanelRestorer = (props) => {
  const panel = useSidePanel();
  const { chat } = props;
  const offered = useSharedConversationsStart();
  const channel = useQuery({
    ...channelQueryOptions(chat ?? ""),
    enabled: chat !== null,
  });
  const data = channel.data;
  useOpenWhen(
    props,
    chat === null || channel.error
      ? false
      : !data
        ? null
        : () =>
            panel.open(
              { name: PEOPLE_PANEL, chat, bot: null },
              PEOPLE_IN_GROUP,
              <SharedPeoplePanel
                channelId={chat}
                onLeft={() => panel.close({ focus: false })}
                // As the group's page decides it (group/$channelId.tsx).
                shared={offered === true && data.shared === true}
              />,
            ),
  );
  return null;
};

/** A subthread's Participants, in the conversation the address is on. */
const Participants: PanelRestorer = (props) => {
  const panel = useSidePanel();
  const { chat } = props;
  useOpenWhen(
    props,
    chat === null ? false : () => openParticipantsPanel(panel, chat),
  );
  return null;
};

/** The phone's Subthreads and Bots lists, as their tabs open them; nothing on a wide window. */
const PhoneList: PanelRestorer = (props) => {
  const kind = props.address.name === "bots" ? "bots" : "chats";
  const done = useRef(false);
  const { reopen, drop } = props;
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    let opened = false;
    reopen(() => {
      opened = openPhoneListAsTab(kind);
    });
    if (!opened) drop();
  });
  return null;
};

const Workspace: PanelRestorer = (props) => {
  const panel = useSidePanel();
  useOpenWhen(props, () => openWorkspace(panel));
  return null;
};

const ExploreBots: PanelRestorer = (props) => {
  const panel = useSidePanel();
  useOpenWhen(props, () => openExploreBots(panel));
  return null;
};

export const PANEL_ADDRESSES: PanelAddresses = {
  "bot-settings": BotSettingsFromAddress,
  plan: Plan,
  "plan-record": PlanRecord,
  routines: AllRoutines,
  proactivity: Proactivity,
  "bot-admin-routines": AdminRoutines,
  "bot-admin-routine": AdminRoutines,
  workspace: Workspace,
  "explore-bots": ExploreBots,
  artifacts: Artifacts,
  artifact: Artifacts,
  "shared-people": People,
  participants: Participants,
  computer: Computer,
  canvas: Canvas,
  files: Files,
  file: Files,
  chats: PhoneList,
  bots: PhoneList,
};
