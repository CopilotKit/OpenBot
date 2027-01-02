import { router } from "expo-router";
import { Pressable, View } from "react-native";
import { BotOrb } from "../components/bot-orb";
import { Icon } from "../components/icon";
import { Text } from "../components/text";
import { IconChevronRight } from "../icons";
import { queries } from "../queries";
import { useLoad } from "../use-load";
import { handRowOf, type RowBot } from "./hand-row";

/**
 * The rows under a Bot's reply for the work it handed out (./hand-row.ts): one for each job this reply
 * is the live mention of. Each reads its task, so it turns Needs your input, Done or Stopped in place
 * as the server says the work moved.
 */
export function HandRows({ jobs }: { jobs: readonly string[] }) {
  if (jobs.length === 0) return null;
  return (
    <View className="gap-0.5">
      {jobs.map((taskId) => (
        <HandRow key={taskId} taskId={taskId} />
      ))}
    </View>
  );
}

/**
 * The design's live work reference on a phone (its "Delegation in progress" captures): the Bot's 17px
 * orb with the other Bot's tucked under it, the subject in 13px muted words cut short rather than
 * wrapped, and a chevron into the work; while it works, the Bot's orb breathes, as its working line
 * does. As tall as a tap needs (44pt). A screen reader hears the subject, then who works on it and
 * where it stands.
 */
function HandRow({ taskId }: { taskId: string }) {
  const task = useLoad(queries.task(taskId)).data;
  const bots = useLoad(queries.bots()).data;
  // Drawn once its task is read: a row that can't say who works on it says nothing yet.
  if (!task) return null;
  const botOf = (id: string): RowBot | undefined => {
    const bot = bots?.find((one) => one.id === id);
    return bot
      ? {
          id: bot.id,
          name: bot.name,
          seed: bot.avatarSeed || null,
          finish: bot.finish,
        }
      : undefined;
  };
  const row = handRowOf(task, botOf);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={row.title}
      accessibilityHint={row.said}
      onPress={() =>
        router.push({ pathname: "/conversation", params: row.opens })
      }
      className="min-h-11 max-w-full flex-row items-center gap-2 self-start active:opacity-60"
    >
      <View className="shrink-0 flex-row" testID="hand-row-orbs">
        <BotOrb
          seed={row.lead.seed}
          finish={row.lead.finish}
          name={row.lead.name}
          size={17}
          state={row.state === "working" ? "working" : "idle"}
        />
        {row.partner ? (
          <View className="-ml-1.5">
            <BotOrb
              seed={row.partner.seed}
              finish={row.partner.finish}
              name={row.partner.name}
              size={17}
            />
          </View>
        ) : null}
      </View>
      <Text
        numberOfLines={1}
        className="min-w-0 shrink text-[13px] font-medium leading-[19px] text-muted"
      >
        {row.title}
      </Text>
      <Icon icon={IconChevronRight} size={13} color="accent-muted" />
    </Pressable>
  );
}
