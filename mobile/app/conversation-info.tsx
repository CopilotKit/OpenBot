import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { View } from "react-native";
import { authClient } from "../src/auth";
import {
  BotOrb,
  BotTile,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
} from "../src/components";
import { groupBotsOf } from "../src/group-bots";
import { queries } from "../src/queries";
import { useSharedOffered } from "../src/shared-conversation/offered";
import { membersQuery } from "../src/shared-conversation/people";
import { PEOPLE_IN_GROUP } from "../src/shared-copy/people-actions";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/**
 * A group chat's details, pushed from its header as iMessage pushes a group's: the Bots in it, side by
 * side, and a row for each, every Bot in it for everyone in it, that opens the page of one the person
 * may use.
 */
export default function ConversationInfo() {
  const { channelId = "" } = useLocalSearchParams<{ channelId: string }>();
  const { data: session } = authClient.useSession();
  const conversation = useLoad(
    queries.conversation(channelId),
    Boolean(session && channelId),
  );
  const bots = useLoad(queries.bots(), Boolean(session));
  const offered = useSharedOffered(Boolean(session));
  const redesign = useRedesign(Boolean(session));
  // Who is in it, as everyone in it reads them: a Bot only another member may use is named and drawn too.
  const listed = useLoad(
    membersQuery(channelId),
    Boolean(session && channelId),
  );
  const members = groupBotsOf(
    conversation.data?.conversation.botIds ?? [],
    listed.data,
    bots.data,
  );
  const names = members.map((bot) => bot.name).join(", ");
  return (
    <ScrollScreen>
      {/* In the new design, the options menu's People in this group opens it: titled as the row says. */}
      {redesign.on ? (
        <Stack.Screen options={{ title: PEOPLE_IN_GROUP }} />
      ) : null}
      <Notice message={conversation.error || bots.error} />
      <View className="items-center gap-3">
        <View className="flex-row">
          {members.slice(0, 4).map((bot, index) => (
            <View key={bot.id} className={index > 0 ? "-ml-5" : undefined}>
              <BotOrb
                seed={bot.seed}
                finish={bot.finish}
                name={bot.name}
                size={64}
              />
            </View>
          ))}
        </View>
        <View className="items-center gap-1">
          <Text variant="heading" className="text-center">
            {conversation.data?.conversation.name || names}
          </Text>
          {members.length ? (
            <Text tone="muted" className="text-center text-sm">
              {members.length} Bots · each answers in turn
            </Text>
          ) : null}
        </View>
      </View>
      <Section title="Bots">
        <View className="overflow-hidden rounded-lg border border-border bg-surface">
          {members.map((bot) => (
            <BotTile
              key={bot.id}
              name={bot.name}
              seed={bot.seed}
              finish={bot.finish}
              title={bot.title}
              // Only a Bot the person may use opens its page; one only another member may use is listed alone.
              onPress={
                bot.opens
                  ? () =>
                      router.push({
                        pathname: "/bot",
                        params: { botId: bot.id },
                      })
                  : undefined
              }
            />
          ))}
        </View>
      </Section>
      {/*
        Offered shared conversations, a person starts one with everyone here, as the web app's group People does. The
        group stays as it is, as Microsoft Teams and ChatGPT start a new group chat from one rather than changing it.
      */}
      {offered && conversation.data ? (
        <Rows iconless>
          <Row
            title="Start a shared conversation"
            description="Starts a new conversation with everyone here. This group stays as it is."
            trailing={
              <Button
                size="sm"
                variant="secondary"
                accessibilityLabel="Start a shared conversation"
                onPress={() =>
                  router.push({
                    pathname: "/new-conversation",
                    params: { from: channelId },
                  })
                }
              >
                Start
              </Button>
            }
          />
        </Rows>
      ) : null}
    </ScrollScreen>
  );
}
