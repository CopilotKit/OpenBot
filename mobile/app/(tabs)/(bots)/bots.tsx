import { router, Stack } from "expo-router";
import { View } from "react-native";
import { authClient } from "../../../src/auth";
import { inPersonalOrder } from "../../../src/bot-order";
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
  const deployment = useLoad(queries.deployment(), Boolean(session));
  // The order the person arranged on any device, where this OpenBot keeps one.
  const order = useLoad(
    queries.botOrder(),
    Boolean(session) && deployment.data?.personalOrder === true,
  );
  const pull = usePull(async () => {
    await Promise.all([bots.refresh(), order.refresh()]);
  });
  // The person's own order; else pinned first, then the newest made or talked to.
  const listed = inPersonalOrder(
    (bots.data ?? []).filter((bot) => !bot.hidden),
    order.data,
  );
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
            finish={bot.finish}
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
