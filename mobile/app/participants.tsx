import MenuView from "@expo/ui/community/menu";
import { router, useLocalSearchParams } from "expo-router";
import { AccessibilityInfo, View } from "react-native";
import { authClient } from "../src/auth";
import { Icon, Notice, ScrollScreen, SheetTitle } from "../src/components";
import { IconArrowsExchange, IconAt } from "../src/icons";
import { refusalSaid, takeOver } from "../src/main-chat/api";
import { composerLocked } from "../src/main-chat/driver";
import { chatPlaceOf, drivenChat } from "../src/main-chat/place";
import { canTag } from "../src/main-chat/send-scope";
import { openConversationWith } from "../src/open-conversation";
import { queries } from "../src/queries";
import { BotFace } from "../src/shared-conversation/faces";
import { askToMention } from "../src/shared-conversation/mention-request";
import { MemberRow } from "../src/shared-conversation/people-sheet";
import {
  PARTICIPANTS_WORDS,
  participants,
} from "../src/shared-copy/participants";
import { useAction } from "../src/use-action";
import { useListedConversation } from "../src/use-listed-bots";
import { useLoad } from "../src/use-load";
import { usePickableBots } from "../src/use-pickable-bots";
import { useRedesign } from "../src/use-redesign";

/**
 * A SUBTHREAD'S PARTICIPANTS, from its Subthread options: the web app's Participants panel (the design's `teamContent`)
 * as the phone's sheet, by the one rule both apps read (shared/participants.ts).
 *
 * - Where the person drives, each Bot's row says "Mention in this subthread": the sheet closes and the Bot is tagged in
 *   the message box (src/main-chat/use-main-chat.tsx takes it), where the person writes on. After the list, Mention a
 *   Bot offers their other Bots in the platform's menu, as the box's @ does; the one picked is tagged the same way, and
 *   Send adds it to this subthread only, with the line that only this subthread is shared.
 * - Where its Bot drives, the rows say who leads it and open each Bot's chat, and after the list is Take over, which
 *   keeps every message, file and Bot, as the driver bar's does.
 * - A Bot in it that the person can't use (no longer shared with them, or deleted) is never listed.
 */
export default function Participants() {
  const { channelId = "" } = useLocalSearchParams<{ channelId: string }>();
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session && channelId);
  const read = useLoad(queries.conversation(channelId), signedIn);
  const bots = useLoad(queries.bots(), signedIn);
  const redesign = useRedesign(signedIn);
  const pickable = usePickableBots(bots.data, redesign, Boolean(session));
  // Each Bot named by the one rule (../src/use-listed-bots.ts): the coordinator's is the checks across Bots, in the
  // neutral orb, never "Chief of Staff", as the driver bar and Back name it.
  const names = useListedConversation(redesign.on, Boolean(session));
  const action = useAction();
  const conversation = read.data?.conversation;
  const mine = bots.data?.map((bot) => {
    const said = names.shown(bot.id, bot.name);
    return said.checks
      ? { ...bot, name: said.name, avatarSeed: null, finish: null }
      : bot;
  });
  if (!conversation || !mine)
    return (
      <ScrollScreen>
        <SheetTitle title={PARTICIPANTS_WORDS.title} />
        <Notice message={read.error || bots.error} />
      </ScrollScreen>
    );
  const chat = drivenChat(conversation);
  const place = chatPlaceOf(conversation);
  const { rows, after } = participants({
    members: conversation.botIds,
    usable: mine,
    botDrives: composerLocked(chat),
    composes: !composerLocked(chat),
  });
  // Mention a Bot: the Bots the box's @ offers here, less the ones already listed above.
  const listed = new Set(rows.map((row) => row.bot.id));
  const others = (pickable ?? []).filter(
    (bot) => !listed.has(bot.id) && (!place || canTag(place, bot.id)),
  );
  const mention = (bot: { id: string; name: string }) => {
    askToMention(channelId, { kind: "bot", id: bot.id, name: bot.name });
    router.back();
  };
  const takeOverNow = () =>
    void action.run("takeOver", async () => {
      try {
        await takeOver(conversation.id, chat.run);
      } catch (error) {
        throw new Error(
          refusalSaid(error, "Couldn't take over this subthread. Try again."),
        );
      }
      AccessibilityInfo.announceForAccessibility(
        `You took over ${conversation.name}. You can send a message.`,
      );
      router.back();
    });
  return (
    <ScrollScreen className="gap-3">
      <SheetTitle title={PARTICIPANTS_WORDS.title} />
      <Notice message={action.error} />
      <View>
        {rows.map(({ bot, note, does }, index) => (
          <MemberRow
            key={bot.id}
            first={index === 0}
            face={<BotFace bot={bot} size={25} />}
            title={bot.name}
            line={note}
            onPress={() =>
              does === "mention"
                ? mention(bot)
                : void openConversationWith(bot.id, true).catch(() => {})
            }
          />
        ))}
        {after === "mention" && others.length > 0 ? (
          <MenuView
            actions={others.map((bot) => ({ id: bot.id, title: bot.name }))}
            onPressAction={({ nativeEvent }) => {
              const bot = others.find((one) => one.id === nativeEvent.event);
              if (bot) mention(bot);
            }}
          >
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={PARTICIPANTS_WORDS.bringIn}
              accessibilityHint={PARTICIPANTS_WORDS.bringInNote}
            >
              <MemberRow
                first={rows.length === 0}
                face={<Icon icon={IconAt} size={19} color="accent-muted" />}
                title={PARTICIPANTS_WORDS.bringIn}
                line={PARTICIPANTS_WORDS.bringInNote}
              />
            </View>
          </MenuView>
        ) : null}
        {after === "take-over" ? (
          <MemberRow
            first={rows.length === 0}
            face={
              <Icon icon={IconArrowsExchange} size={19} color="accent-muted" />
            }
            title={PARTICIPANTS_WORDS.takeOver}
            line={PARTICIPANTS_WORDS.takeOverNote}
            onPress={action.busy ? undefined : takeOverNow}
          />
        ) : null}
      </View>
    </ScrollScreen>
  );
}
