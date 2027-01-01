import * as Crypto from "expo-crypto";
import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { authClient } from "../src/auth";
import {
  BotOrb,
  Composer,
  KeyboardBar,
  Notice,
  Screen,
  Text,
} from "../src/components";
import { sendNewSubthread } from "../src/main-chat/api";
import { useChatPaint } from "../src/main-chat/paint";
import { queries } from "../src/queries";
import { redesignOffer } from "../src/redesign";
import {
  MESSAGE_PROMPT,
  messagePrompt,
} from "../src/shared-copy/message-box-words";
import { unsentSaid } from "../src/unsent";
import { useLoad } from "../src/use-load";

/**
 * A NEW SUBTHREAD, BLANK UNTIL ITS FIRST SEND: New subthread opens it (src/main-chat/new-subthread.ts), with the Bot it
 * goes to and the message box, and nothing is made yet. Send starts the subthread from the Bot's main chat with the
 * message in it, and the subthread opens in its place (src/main-chat/api.ts `sendNewSubthread`). Going back without
 * sending leaves nothing behind, as the web app's New subthread, a blank chat made on its first send.
 *
 * Without main chats there are no subthreads: the address goes to the tabs.
 */
export default function NewSubthread() {
  const { botId = "", mainId } = useLocalSearchParams<{
    botId?: string;
    mainId?: string;
  }>();
  const { data: session } = authClient.useSession();
  const deployment = useLoad(queries.deployment(), Boolean(session));
  const bots = useLoad(queries.bots(), Boolean(session));
  const bot = bots.data?.find((one) => one.id === botId);
  const paint = useChatPaint(bot);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Made once for this blank subthread, so a try again is the same message in the same subthread.
  const messageId = useRef(Crypto.randomUUID());
  const startKey = useRef(Crypto.randomUUID());

  if (deployment.data && !redesignOffer(deployment.data).mainConversations)
    return <Redirect href="/" />;

  async function send() {
    const message = text.trim();
    if (!message || busy || !botId) return;
    setBusy(true);
    setError("");
    try {
      const channelId = await sendNewSubthread({
        botId,
        ...(mainId ? { mainId } : {}),
        text: message,
        id: messageId.current,
        startKey: startKey.current,
      });
      router.replace({
        pathname: "/conversation",
        params: { channelId, agentId: botId },
      });
    } catch (failure) {
      // Said as every send says it (src/unsent.ts): the server's sentence, never a status.
      setError(unsentSaid(failure, "Couldn't start the subthread. Try again."));
      setBusy(false);
    }
  }

  const name = bot?.name ?? "";
  const prompt = name ? messagePrompt(name) : MESSAGE_PROMPT;
  return (
    <Screen>
      <Stack.Screen options={{ title: "New subthread" }} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View className="flex-1 items-center justify-center gap-3 px-8">
          {bot ? (
            <BotOrb
              seed={bot.avatarSeed || null}
              finish={bot.finish}
              name={name}
              size={40}
            />
          ) : null}
          <Text
            accessibilityRole="header"
            className="text-center font-semibold text-[17px]"
          >
            {name ? `New subthread with ${name}` : "New subthread"}
          </Text>
          <Text className="text-center text-[14px] text-muted">
            It starts when you send your first message.
          </Text>
          <Notice message={error || bots.error} />
        </View>
        <KeyboardBar className="px-3 pt-1">
          <Composer
            look={{ ...(paint ? { paint: paint.composer } : {}) }}
            value={text}
            onChangeText={setText}
            onSend={() => void send()}
            // The new design's words (shared/message-box-words.ts): who the first message goes to.
            placeholder={prompt.placeholder}
            label={prompt.label}
            sending={busy}
            disabled={!botId || Boolean(bots.error && !bots.data)}
            autoFocus
          />
        </KeyboardBar>
      </KeyboardAvoidingView>
    </Screen>
  );
}
