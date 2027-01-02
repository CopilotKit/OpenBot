import { router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Label } from "heroui-native/label";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { authClient } from "../src/auth";
import {
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";
import { handBack, refusalSaid } from "../src/main-chat/api";
import {
  HAND_BACK_NOTE_MAX,
  handBackDetail,
  handBackSummary,
  handBackTitle,
  handBackWork,
  type Waiting,
} from "../src/main-chat/driver";
import { drivenChat } from "../src/main-chat/place";
import { queries } from "../src/queries";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";

const WAITING: Readonly<Record<string, Waiting["kind"]>> = {
  question: "question",
  approval: "approval",
  pause: "pause",
  request: "request",
};

/**
 * Hand a subthread the person took over back to its Bot, from the message box's + menu: the design's hand-back dialog
 * as the phone's sheet. "{Bot} will report back in your chat." with what stays as it is (a decision still needed, a
 * question left open, the computer, the draft), and an optional instruction of up to 2000 characters, said in the
 * subthread as the person's message. The server refuses it while a message the person sent there still waits for the
 * Bot's next step (HAND_BACK_BLOCKED), and when somebody changed who drives it since (DRIVER_CHANGED): the sheet says
 * so in the server's words, and the subthread is read again behind it.
 */
export default function HandBackSheet() {
  const {
    channelId = "",
    bot = "",
    work,
    waiting = "",
    computer,
    unsent,
  } = useLocalSearchParams<{
    channelId: string;
    /** The Bot's name. */
    bot: string;
    /** The work going back: the job's own name, else the subthread's (`handBackWork`). */
    work?: string;
    /** What the Bot waits on the person for: question, approval, pause or request. */
    waiting?: string;
    /** "1" while the Bot is on its computer. */
    computer?: string;
    /** "1" while something is typed in the message box and not sent. */
    unsent?: string;
  }>();
  const { data: session } = authClient.useSession();
  const conversation = useLoad(
    queries.conversation(channelId),
    Boolean(session && channelId),
  ).data?.conversation;
  const action = useAction();
  const [note, setNote] = useState("");
  const name = bot || "the Bot";
  // The Bot and the work first: the work as the menu named it (the job's own name), else the subthread's as the
  // server names it, never the Bot's own name (`handBackWork`).
  const title = handBackTitle(
    name,
    handBackWork(name, work, conversation?.name),
  );
  const detail = handBackDetail({
    waiting: { kind: WAITING[waiting] ?? "none" },
    computerStep: computer === "1",
    unsent: unsent === "1",
  });
  const send = () =>
    void action.run("handBack", async () => {
      if (!conversation) return;
      try {
        await handBack(channelId, drivenChat(conversation).run, note);
      } catch (error) {
        throw new Error(
          refusalSaid(error, "Couldn't hand this subthread back. Try again."),
        );
      }
      AccessibilityInfo.announceForAccessibility(
        `${name} is driving this subthread.`,
      );
      router.back();
    });

  return (
    <Screen>
      <SheetTitle title={title} />
      <ScrollScreen className="gap-5">
        <View className="gap-1">
          <Text variant="heading">{title}</Text>
          <Text tone="muted" className="text-sm leading-5">
            {handBackSummary(name, detail)}
          </Text>
        </View>
        <TextField isDisabled={Boolean(action.busy)}>
          <Label>Instructions (optional)</Label>
          <TextArea
            placeholder={`What should ${name} do next?`}
            value={note}
            maxLength={HAND_BACK_NOTE_MAX}
            onChangeText={setNote}
          />
        </TextField>
        <Notice message={action.error} />
        <View className="flex-row justify-end gap-2">
          <Button variant="ghost" onPress={() => router.back()}>
            Cancel
          </Button>
          <Button
            isDisabled={Boolean(action.busy) || !conversation}
            onPress={send}
          >
            {action.busy ? "Handing back…" : "Hand back"}
          </Button>
        </View>
      </ScrollScreen>
    </Screen>
  );
}
