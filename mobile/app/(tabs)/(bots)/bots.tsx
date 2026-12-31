import { router, Stack } from "expo-router";
import { View } from "react-native";
import { authClient } from "../../../src/auth";
import { orderBots } from "../../../src/bot-order";
import {
  BotTile,
  EmptyState,
  Notice,
  Refresh,
  Screen,
  ScreenList,
} from "../../../src/components";
import { useTabRoot } from "../../../src/header";
import { IconPlus, IconRobot } from "../../../src/icons";
import { RedesignedBots } from "../../../src/personal-order/bots-screen";
import { queries } from "../../../src/queries";
import { useLoad } from "../../../src/use-load";
import { usePull } from "../../../src/use-pull";
import { useRedesign } from "../../../src/use-redesign";

/** Your Bots: in the new design where it is on for this person (src/personal-order), else as it has always been. */
export default function Bots() {
  const { data: session } = authClient.useSession();
  const offer = useRedesign(Boolean(session));
  return offer.on ? <RedesignedBots offer={offer} /> : <TodaysBots />;
}

/** Your Bots: every Bot this person can use, a row each, each opening its page. A new Bot is the + in the header. */
function TodaysBots() {
  const { data: session } = authClient.useSession();
  const bots = useLoad(queries.bots(), Boolean(session));
  const pull = usePull(bots.refresh);
  // Pinned first, then the newest made or talked to, so a Bot just made is at the top.
  const listed = orderBots((bots.data ?? []).filter((bot) => !bot.hidden));
  // With the new design off, today's header exactly.
  const header = useTabRoot("(bots)", [
    {
      label: "New Bot",
      sf: "plus",
      icon: IconPlus,
      onPress: () => router.push("/new-bot"),
    },
  ]);
  return (
    <Screen>
      <Stack.Screen options={header} />
      <ScreenList
        className="flex-1"
        data={listed}
        keyExtractor={(bot) => bot.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="pt-5 pb-6"
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        ListHeaderComponent={
          bots.error ? (
            <View className="px-4 pb-2">
              <Notice message={bots.error} />
            </View>
          ) : undefined
        }
        renderItem={({ item: bot }) => (
          <BotTile
            name={bot.name}
            seed={bot.avatarSeed || bot.id}
            title={bot.title}
            onPress={() =>
              router.push({ pathname: "/bot", params: { botId: bot.id } })
            }
          />
        )}
        ListEmptyComponent={
          bots.data ? (
            <EmptyState
              icon={IconRobot}
              title="No Bots yet"
              description="Make your first Bot with the + button."
            />
          ) : undefined
        }
      />
    </Screen>
  );
}
