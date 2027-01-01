import * as Crypto from "expo-crypto";
import { Redirect, router, Stack } from "expo-router";
import { Button } from "heroui-native/button";
import { useEffect, useRef, useState } from "react";
import { Image, useWindowDimensions, View } from "react-native";
import {
  KeyboardAvoidingView,
  useKeyboardState,
} from "react-native-keyboard-controller";
import { useUniwind } from "uniwind";
import { authClient } from "../src/auth";
import { finishOf, finishPaint } from "../src/bot-finish";
import { Notice, Screen, Text } from "../src/components";
import { attachingOffered } from "../src/held-files";
import {
  fieldOpacity,
  fieldSize,
  fieldTint,
  homeOffered,
  homeRecipient,
} from "../src/home";
import { type HomeChoice, HomeComposer } from "../src/home/home-composer";
import { HomeField } from "../src/home/home-field";
import { HomePlanChip } from "../src/home/plan-chip";
import { useHomeBox } from "../src/home/use-home-box";
import { keepHomeRecipient, readHomeRecipient } from "../src/home-recipient";
import { sendFromHome } from "../src/home-send";
import { queries } from "../src/queries";
import { redesignOffer } from "../src/redesign";
import { useListedBots } from "../src/use-listed-bots";
import { useLoad } from "../src/use-load";

/** OpenBot's own orb, as the app icon draws it. */
const ORB = require("../assets/orb.png");

/**
 * Home, in the new design, opened from the Home button at the start of every tab's header: OpenBot's orb and name, one
 * message box with the Bot it goes to, and a still field of dots behind it in that Bot's colour. Nothing else: no
 * feed, no counter, no second search.
 *
 * Sending delivers the message to the picked Bot and opens the conversation it went to: the Bot's main chat where the
 * server serves main chats, else the one New chat opens with it (../src/home-send.ts). Between the Bot and Send, the
 * box's + attaches photos and files, and its @ tags Bots, which starts a subthread with them as the main chat does
 * (../src/home/use-home-box.tsx); each only where that send carries it. What was written stays in the
 * box until it is delivered, and a failure says why beside it. While the keyboard is up OpenBot's name steps aside, so
 * the box, its Bot and Send stay in sight.
 *
 * Without the new design there is no Home: its address goes to the tabs.
 */
export default function Home() {
  const { data: session } = authClient.useSession();
  const deployment = useLoad(queries.deployment(), Boolean(session));
  const offer = redesignOffer(deployment.data);
  const person = session?.user.id ?? "";
  const bots = useLoad(queries.bots(), Boolean(session));
  // The person's own order of their Bots, as the Bots tab lists them: only where this OpenBot keeps one.
  const order = useLoad(
    queries.botOrder(),
    Boolean(session) && offer.personalOrder,
  );
  const { theme } = useUniwind();
  const scheme = theme === "dark" ? "dark" : "light";
  const { width, height } = useWindowDimensions();
  const typing = useKeyboardState((state) => state.isVisible);

  const [remembered, setRemembered] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The message's own id, made once and kept until it is delivered, so a second try is the same message.
  const messageId = useRef(Crypto.randomUUID());
  // Where the box's middle is, in the page, for the field to turn around.
  const [box, setBox] = useState<{ x: number; y: number; width: number }>();

  useEffect(() => {
    if (!person) return;
    let live = true;
    void readHomeRecipient(person).then((id) => {
      if (live) setRemembered((now) => now ?? id);
    });
    return () => {
      live = false;
    };
  }, [person]);

  // Home is the new design's: its Bots are every list's (../src/coordinator.ts), the coordinator's left out.
  const shown = useListedBots(bots.data, offer.on, Boolean(session));
  // In the Bots tab's order (the person's own, else pinned then latest), so "to" and @ list them as the tab does.
  const offered = homeOffered(shown ?? [], order.data, offer.personalOrder);
  const bot = homeRecipient(offered, remembered);
  const choices: HomeChoice[] = offered.map((one) => ({
    id: one.id,
    name: one.name,
    seed: one.avatarSeed || null,
    finish: one.finish,
  }));
  const picked = choices.find((choice) => choice.id === bot?.id) ?? null;
  const paint = bot ? finishPaint(finishOf(bot)?.finish, scheme) : null;
  const none = Boolean(shown) && offered.length === 0;
  const unusable = !bot || Boolean(bots.error && !bots.data);
  // What goes with the message beside its words: files and tags, with the box's +, @ and microphone.
  const homeBox = useHomeBox({
    mainConversations: offer.mainConversations,
    attaching: attachingOffered(deployment.data),
    choices,
    picked: bot?.id,
    sending: busy,
    disabled: unusable,
  });

  // Only once this OpenBot has said what it offers: until then Home waits rather than leaving.
  if (deployment.data && !offer.on) return <Redirect href="/" />;

  async function send() {
    const message = text.trim();
    if (!bot || !message || busy) return;
    setBusy(true);
    setError("");
    try {
      const tagged = homeBox.tagged;
      const channelId = await sendFromHome({
        botId: bot.id,
        text: message,
        id: messageId.current,
        mainConversations: offer.mainConversations,
        tagged,
        files: homeBox.files,
        ...homeBox.attempt(bot.id),
      });
      void keepHomeRecipient(person, bot.id);
      messageId.current = Crypto.randomUUID();
      setText("");
      homeBox.sent();
      router.push({
        pathname: "/conversation",
        // A tag started a subthread with the Bots tagged, and it opens as the main chat's tagged send opens it.
        params: tagged.length ? { channelId } : { channelId, agentId: bot.id },
      });
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't send your message. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  const size = fieldSize(width, height, box?.width ?? width - 32);
  return (
    <Screen>
      {/* The free trial's count in the header, where the design puts trial usage on a phone (src/plan-chip.ts). */}
      <Stack.Screen
        options={{
          headerRight: () => <HomePlanChip signedIn={Boolean(session)} />,
          // iOS 26 sets a bar item in glass; the chip is the design's plain line, as the tabs' own headings are.
          unstable_headerRightItems: () => [
            {
              type: "custom" as const,
              element: <HomePlanChip signedIn={Boolean(session)} />,
              hidesSharedBackground: true,
            },
          ],
        }}
      />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View className="flex-1 justify-center pb-[6%]">
          {paint && box ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                left: box.x - size / 2,
                top: box.y - size / 2,
              }}
            >
              <HomeField
                size={size}
                tint={fieldTint(paint, scheme)}
                opacity={fieldOpacity(scheme)}
              />
            </View>
          ) : null}
          {typing ? null : (
            <View className="mb-7 flex-row items-center justify-center gap-2.5 self-center bg-background px-2">
              <Image
                source={ORB}
                accessibilityIgnoresInvertColors
                style={{ width: 40, height: 40 }}
              />
              <Text
                accessibilityRole="header"
                className="font-semibold text-[28px] tracking-[-1.1px] leading-8"
              >
                OpenBot
              </Text>
            </View>
          )}
          <View
            // As wide as the screen less 16 points a side, and 580 at most, in the middle.
            className="w-full max-w-[612px] self-center px-4"
            onLayout={(event) => {
              const { x, y, width: w, height: h } = event.nativeEvent.layout;
              setBox({ x: x + w / 2, y: y + h / 2, width: w - 32 });
            }}
          >
            <HomeComposer
              value={text}
              onChangeText={setText}
              onSend={() => void send()}
              choices={choices}
              picked={picked}
              onPick={setRemembered}
              paint={paint}
              sending={busy}
              disabled={unusable}
              draft={homeBox.draft}
              tools={homeBox.tools}
            />
          </View>
          <View className="mx-4 mt-3 gap-3">
            <Notice message={error || homeBox.error || bots.error} />
            {bots.error && !bots.data ? (
              <Button variant="outline" onPress={() => void bots.refresh()}>
                Try again
              </Button>
            ) : null}
            {none ? (
              <Button onPress={() => router.push("/new-bot")}>New Bot</Button>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
