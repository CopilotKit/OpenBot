import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconAt, WorkIcon } from "@/components/icons";
import { AfterList } from "@/components/planning/rows";
import type { SidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import {
  ROW,
  ROW_LABEL,
  ROW_NOTE,
  ROW_TEXT,
} from "@/components/shared-conversation/people-look";
import { toast } from "@/components/ui/toast";
import type { AgentProfile } from "@/lib/agents/queries";
import { mentionLabel } from "@/lib/channels/message-box-words";
import { channelQueryOptions } from "@/lib/channels/queries";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import {
  mentionInMessageBox,
  useMessageBoxTakesMentions,
  writeInMessageBox,
} from "@/lib/hotkeys/type-to-focus";
import { failureToastType, loadFailureText } from "@/lib/load-failure";
import { driverOf } from "@/lib/main-chat/driver";
import { useOpenMainChat, useTakeOver } from "@/lib/main-chat/mutations";

/** The panel's name in the address (lib/sidebar-layout/panel-address.ts). */
export const PARTICIPANTS_PANEL = "participants";

/**
 * The design's words for a subthread's Participants (prototype `teamContent`, P:10000-10008): its
 * title, what each Bot's row does, and the rows after the list.
 */
export const PARTICIPANTS_WORDS = {
  title: "Participants",
  /** A Bot in it, in a subthread the person drives: its row puts it in the message box. */
  mention: "Mention in this subthread",
  /** After the list: the box's @, to bring in another of the person's Bots. */
  bringIn: mentionLabel("other"),
  bringInNote: "Only this subthread is shared.",
  /** In a subthread its Bot drives, the Bot leading it, and any other Bot in it. */
  leading: "Leading this subthread",
  lead: "Lead Bot",
  openChat: "Open chat",
  /** After the list, where its Bot drives. */
  takeOver: "Take over",
  takeOverNote: "Keep all messages, files and Bots.",
} as const;

/**
 * Opens a subthread's Participants in the side panel: the one way in, from its Subthread options
 * (Participants), and again from its address on a reload. Its own panel, which never goes with the
 * person to another conversation.
 */
export function openParticipantsPanel(panel: SidePanel, channelId: string) {
  panel.open(
    { name: PARTICIPANTS_PANEL, chat: channelId, bot: null },
    PARTICIPANTS_WORDS.title,
    <ParticipantsPanel
      channelId={channelId}
      close={() => panel.close({ focus: false })}
    />,
  );
}

/** A refusal, said where every refusal is. */
function said(error: Error) {
  toast.add({
    type: failureToastType(error),
    description: loadFailureText(error, error.message),
  });
}

/**
 * WHO IS IN A SUBTHREAD, AND HOW TO BRING ANOTHER BOT IN (the design's `teamContent`, its Participants
 * work panel): one row per Bot in it, then a row after the list.
 *
 * - In a subthread the person drives (its message box takes words, the design's `canCompose`), each
 *   Bot's row says **Mention in this subthread** and puts that Bot in the box, where the person writes
 *   on; after the list, **Mention a Bot** opens the box's own @ list, to bring in another of their Bots,
 *   with the design's line that only this subthread is shared with it. Send then adds it there and
 *   nowhere else (the send's "add", use-main-chat-send.ts): the Bot's own main chat is never touched.
 * - In a subthread its Bot drives, the rows name who leads it and open each Bot's chat, and after the
 *   list is **Take over**, which keeps every message, file and Bot, as the driver bar's does.
 * - A Bot in it that the person can't use (no longer shared with them, or deleted) is never offered:
 *   the server would refuse a message to it, and its chat can't be opened.
 *
 * Each row closes the panel and does its work, as the design's does (`putDraft`, `inviteHere`:
 * `shut(false)`), so the caret is in the box with the words to go on with.
 */
function ParticipantsPanel({
  channelId,
  close,
}: {
  channelId: string;
  /** Closes the panel, leaving focus for the box. */
  close: () => void;
}) {
  const channel = useQuery(channelQueryOptions(channelId)).data;
  // Each Bot named by the one rule: the coordinator's is the checks across Bots, never "Chief of Staff".
  const mine = useNamedBotList().data;
  const composes = useMessageBoxTakesMentions();
  const takeOver = useTakeOver(channelId);
  const openMainChat = useOpenMainChat();
  if (!channel || !mine) return null;
  const lead = channel.agentIds[0];
  const botDrives = driverOf(channel.driver) === "bot";
  // The Bots in it that the person can use, in its order, its lead first.
  const members = [...new Set(channel.agentIds)].flatMap((id) => {
    const bot = mine.find((one) => one.id === id);
    return bot ? [bot] : [];
  });
  // The panel goes first, then the box takes the caret: a panel over the page keeps the page inert.
  const thenInBox = (act: () => void) => {
    close();
    requestAnimationFrame(act);
  };
  const note = (bot: AgentProfile) =>
    composes
      ? PARTICIPANTS_WORDS.mention
      : bot.id === lead
        ? botDrives
          ? PARTICIPANTS_WORDS.leading
          : PARTICIPANTS_WORDS.lead
        : PARTICIPANTS_WORDS.openChat;
  return (
    <div data-conversation={channelId} data-slot="participants">
      {members.map((bot) => (
        <button
          className={ROW}
          data-bot-id={bot.id}
          disabled={!composes && openMainChat.pending}
          key={bot.id}
          onClick={() =>
            composes
              ? thenInBox(() =>
                  mentionInMessageBox({ id: bot.id, name: bot.name }),
                )
              : void openMainChat.open(bot.id)
          }
          type="button"
        >
          {/* The name beside it says who it is: the orb is a picture only (the design's `botMark`). */}
          <span aria-hidden className="contents">
            <BotOrb
              finish={bot.finish ?? null}
              name={bot.name}
              seed={bot.avatarSeed}
              size={20}
            />
          </span>
          <span className={ROW_TEXT}>
            <b className={ROW_LABEL}>{bot.name}</b>
            <em className={ROW_NOTE}>{note(bot)}</em>
          </span>
        </button>
      ))}
      {composes ? (
        <AfterList>
          <button
            className={ROW}
            data-action="mention"
            onClick={() => thenInBox(() => writeInMessageBox("@"))}
            type="button"
          >
            <IconAt aria-hidden />
            <span className={ROW_TEXT}>
              <b className={ROW_LABEL}>{PARTICIPANTS_WORDS.bringIn}</b>
              <em className={ROW_NOTE}>{PARTICIPANTS_WORDS.bringInNote}</em>
            </span>
          </button>
        </AfterList>
      ) : botDrives ? (
        <AfterList>
          <button
            className={ROW}
            data-action="take-over"
            disabled={takeOver.pending || !takeOver.ready}
            onClick={() => void takeOver.takeOver().then(() => close(), said)}
            type="button"
          >
            <WorkIcon.takeOver aria-hidden />
            <span className={ROW_TEXT}>
              <b className={ROW_LABEL}>{PARTICIPANTS_WORDS.takeOver}</b>
              <em className={ROW_NOTE}>{PARTICIPANTS_WORDS.takeOverNote}</em>
            </span>
          </button>
        </AfterList>
      ) : null}
    </div>
  );
}
