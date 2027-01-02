import { router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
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
import { IconPlus, IconX } from "../src/icons";
import { queries } from "../src/queries";
import { BotFace } from "../src/shared-conversation/faces";
import { useSharedOffered } from "../src/shared-conversation/offered";
import { addBot, removeBot } from "../src/shared-conversation/people";
import {
  botsToInvite,
  groupBots,
} from "../src/shared-conversation/people-rules";
import {
  AddPicker,
  AddRow,
  confirm,
  GlyphButton,
} from "../src/shared-conversation/people-sheet";
import {
  ADD_A_BOT,
  ADD_A_BOT_GROUP_COPY,
  removeBotConfirmation,
} from "../src/shared-conversation/people-words";
import { useLoad } from "../src/use-load";
import { usePickableBots } from "../src/use-pickable-bots";
import { useRedesign } from "../src/use-redesign";

/**
 * A group chat's details, pushed from its header as iMessage pushes a group's: the Bots in it, side by
 * side, and a row for each that opens its page.
 *
 * A group takes another Bot, as the web app's People in this group does (the design's Add a Bot under
 * its Bots), and its owner or a Bot's owner takes one out while two stay: where shared conversations
 * are offered, and in the person's own subthread, as the server takes one (addConversationBot).
 * Slack adds an app from a channel's details and Microsoft Teams adds a bot from a group chat's, the
 * same place.
 */
export default function ConversationInfo() {
  const { channelId = "" } = useLocalSearchParams<{ channelId: string }>();
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session && channelId);
  const conversation = useLoad(queries.conversation(channelId), signedIn);
  const bots = useLoad(queries.bots(), Boolean(session));
  const offered = useSharedOffered(Boolean(session));
  const pickable = usePickableBots(
    bots.data,
    useRedesign(signedIn),
    Boolean(session),
  );
  const [picking, setPicking] = useState<ReadonlySet<string> | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string>();
  const here = conversation.data?.conversation;
  const members = (here?.botIds ?? []).map((id) => {
    const bot = bots.data?.find((item) => item.id === id);
    return {
      id,
      name: bot?.name ?? "Bot",
      seed: bot?.avatarSeed ?? null,
      finish: bot?.finish,
      title: bot?.title,
      mine: bot?.mine === true,
    };
  });
  const names = members.map((bot) => bot.name).join(", ");
  const rule = groupBots({
    offered,
    subthread: Boolean(here?.originConversationId),
    owner: here?.owner === true,
    botsInIt: members.length,
  });
  const invitable = rule.add ? botsToInvite(pickable ?? [], members, "") : [];

  const mark = (id: string, on: boolean) =>
    setBusy((now) => {
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const takeOut = (bot: { id: string; name: string }) =>
    confirm(removeBotConfirmation(bot.name), () => {
      setFailure(undefined);
      mark(bot.id, true);
      removeBot(channelId, bot.id)
        .catch(() => setFailure("That Bot could not be taken out."))
        .finally(() => mark(bot.id, false));
    });

  if (picking) {
    const choices = botsToInvite(pickable ?? [], members, typed).map((bot) => ({
      id: bot.id,
      title: bot.name,
      line: bot.endpoint
        ? "It's connected from outside OpenBot, so what is said to it here is sent there too."
        : undefined,
      why: null,
      face: <BotFace bot={bot} size={24} />,
    }));
    const close = () => {
      setPicking(null);
      setTyped("");
    };
    return (
      <ScrollScreen>
        <AddPicker
          title={ADD_A_BOT}
          copy={ADD_A_BOT_GROUP_COPY}
          typed={typed}
          onType={setTyped}
          choices={choices}
          picked={picking}
          onToggle={(id) =>
            setPicking((now) => {
              const next = new Set(now);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
          onCancel={close}
          onAdd={() => {
            const picked = [...picking];
            close();
            setFailure(undefined);
            for (const botId of picked) {
              mark(botId, true);
              addBot(channelId, botId)
                .catch(() => setFailure("That Bot could not be added."))
                .finally(() => mark(botId, false));
            }
          }}
        />
      </ScrollScreen>
    );
  }

  return (
    <ScrollScreen>
      <Notice message={failure || conversation.error || bots.error} />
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
            {here?.name || names}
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
            <View key={bot.id} className="flex-row items-center pr-1">
              <View className="min-w-0 flex-1">
                <BotTile
                  name={bot.name}
                  seed={bot.seed}
                  finish={bot.finish}
                  title={bot.title}
                  onPress={() =>
                    router.push({
                      pathname: "/bot",
                      params: { botId: bot.id },
                    })
                  }
                />
              </View>
              {rule.remove(bot) ? (
                <GlyphButton
                  icon={IconX}
                  label={`Remove ${bot.name}`}
                  disabled={busy.has(bot.id)}
                  onPress={() => takeOut(bot)}
                />
              ) : null}
            </View>
          ))}
        </View>
        {invitable.length ? (
          <AddRow
            icon={IconPlus}
            title={ADD_A_BOT}
            onPress={() => setPicking(new Set())}
          />
        ) : null}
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
