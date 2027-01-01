import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";
import { authClient } from "../src/auth";
import {
  BotOrb,
  Notice,
  Screen,
  ScrollScreen,
  SearchField,
  SheetTitle,
  Text,
} from "../src/components";
import { queries } from "../src/queries";
import {
  MOVE_CONVERSATION_TITLE,
  MOVING_CONVERSATION,
  moveConversationBusy,
  moveConversationDescription,
} from "../src/shared-copy/conversation-actions";
import { moveSubthread } from "../src/subthreads/writes";
import { useAction } from "../src/use-action";
import { useListedBots } from "../src/use-listed-bots";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/**
 * Move to…, from a subthread's bar menu: the web app's Move dialog as the phone's sheet. What moving it does, a search
 * of the person's Bots, and a press on one moves it at once, as picking a project does in ChatGPT and Claude. The Bot
 * chosen gets the whole subthread as its own history (updateConversation's botId) and answers from then on; a Bot
 * connected over AG-UI is moved to exactly as a built-in one is. While a Bot is still working in it, it says so and
 * offers no Bot. A refusal is said in the server's words.
 */
export default function MoveSubthread() {
  const {
    channelId = "",
    botId = "",
    busy,
  } = useLocalSearchParams<{
    channelId: string;
    /** The Bot it has now. */
    botId: string;
    /** "1" while a Bot is still working in it. */
    busy?: string;
  }>();
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session);
  const redesign = useRedesign();
  const bots = useLoad(queries.bots(), signedIn);
  const listed = useListedBots(bots.data, redesign.on, signedIn);
  const [typed, setTyped] = useState("");
  const action = useAction();
  // One key per Bot picked, so the same pick sent again after a lost answer is carried once.
  const keys = useRef(new Map<string, string>());
  const current = bots.data?.find((bot) => bot.id === botId);
  const name = current?.name ?? "This Bot";
  const shown = useMemo(() => {
    const words = typed.trim().toLowerCase();
    return (listed ?? []).filter(
      (bot) => !words || bot.name.toLowerCase().includes(words),
    );
  }, [listed, typed]);

  const move = (to: { id: string; name: string }) => {
    if (to.id === botId || action.busy) return;
    const key = keys.current.get(to.id) ?? Crypto.randomUUID();
    keys.current.set(to.id, key);
    void action.run("move", async () => {
      await moveSubthread(channelId, to.id, key);
      AccessibilityInfo.announceForAccessibility(
        `Moved to ${to.name}. ${to.name} answers here from now on.`,
      );
      router.back();
    });
  };

  return (
    <Screen>
      <SheetTitle title={MOVE_CONVERSATION_TITLE} />
      <ScrollScreen className="gap-4">
        <View className="gap-1">
          <Text variant="heading">{MOVE_CONVERSATION_TITLE}</Text>
          <Text tone="muted" className="text-sm leading-5">
            {moveConversationDescription(current?.name)}
          </Text>
        </View>
        {busy === "1" ? (
          <Text
            accessibilityRole="text"
            tone="muted"
            className="text-sm leading-5"
          >
            {moveConversationBusy(name)}
          </Text>
        ) : (
          <View className="gap-2">
            <SearchField
              value={typed}
              onChangeText={setTyped}
              placeholder="Search your Bots"
            />
            <View accessibilityLabel="Bots to move it to">
              {shown.map((bot) => {
                const here = bot.id === botId;
                return (
                  <Pressable
                    key={bot.id}
                    accessibilityRole="button"
                    accessibilityLabel={
                      here ? `${bot.name}, current` : `Move to ${bot.name}`
                    }
                    accessibilityState={{
                      disabled: here || Boolean(action.busy),
                    }}
                    disabled={here || Boolean(action.busy)}
                    onPress={() => move(bot)}
                    className="min-h-12 flex-row items-center gap-3 rounded-[3px] px-2 py-2 active:bg-fill"
                  >
                    <BotOrb
                      seed={bot.avatarSeed ?? null}
                      finish={bot.finish}
                      name={bot.name}
                      size={28}
                    />
                    <Text numberOfLines={1} className="flex-1 text-[15px]">
                      {bot.name}
                    </Text>
                    {here ? (
                      <Text tone="muted" className="text-[13px]">
                        Current
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
        {action.busy ? (
          <Text tone="muted" className="text-sm">
            {MOVING_CONVERSATION}
          </Text>
        ) : null}
        <Notice message={action.error || bots.error} />
        <View className="flex-row justify-end">
          <Button
            variant="ghost"
            isDisabled={Boolean(action.busy)}
            onPress={() => router.back()}
          >
            Cancel
          </Button>
        </View>
      </ScrollScreen>
    </Screen>
  );
}
