import { router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Label } from "heroui-native/label";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { Fragment, useState } from "react";
import { Pressable, View } from "react-native";
import { ORGANIZATION_ID } from "../src/api";
import { giveCheckInItemFeedback } from "../src/api/generated/check-ins/check-ins";
import { authClient } from "../src/auth";
import {
  cn,
  Icon,
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";
import { IconCheck } from "../src/icons";
import {
  NOT_USEFUL_REASONS,
  type NotUsefulReason,
  notUsefulRequest,
  OWN_WORDS_MAX,
} from "../src/proactivity";
import { KINDS, queries } from "../src/queries";
import { readAgain } from "../src/query-client";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";

/**
 * Not useful, and why: the sheet the thumbs down opens on an item, as ChatGPT's and Gemini's thumbs down open a short
 * list of reasons with room for the person's own words. Every part of it is optional, so Send works with nothing
 * picked. The Bot reads it the next time it looks, and the item comes off the list as Hide takes it off.
 */
export default function ItemFeedbackSheet() {
  const { itemId = "" } = useLocalSearchParams<{ itemId: string }>();
  const { data: session } = authClient.useSession();
  const item = useLoad(queries.checkInItem(itemId), Boolean(session && itemId));
  const action = useAction();
  const [reasons, setReasons] = useState<NotUsefulReason[]>([]);
  const [ownWords, setOwnWords] = useState("");

  const toggle = (reason: NotUsefulReason) =>
    setReasons((picked) =>
      picked.includes(reason)
        ? picked.filter((one) => one !== reason)
        : [...picked, reason],
    );
  const send = () =>
    void action.run("send", async () => {
      await giveCheckInItemFeedback(
        ORGANIZATION_ID,
        itemId,
        notUsefulRequest(reasons, ownWords),
      );
      readAgain(KINDS.needsYou);
      router.back();
    });

  return (
    <Screen>
      <SheetTitle title="Not useful" />
      <ScrollScreen className="gap-5">
        <View className="gap-1">
          <Text variant="heading">Why wasn't this useful?</Text>
          {item.data ? (
            <Text tone="muted" numberOfLines={2} className="text-sm leading-5">
              {item.data.title}
            </Text>
          ) : null}
        </View>
        <Notice message={item.error} />
        <View
          accessibilityLabel="Why it wasn't useful"
          className="overflow-hidden rounded-lg border border-border bg-surface"
        >
          {NOT_USEFUL_REASONS.map((reason, index) => {
            const on = reasons.includes(reason.value);
            return (
              <Fragment key={reason.value}>
                {index > 0 ? <View className="ml-3 h-px bg-border" /> : null}
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(reason.value)}
                  className="min-h-11 flex-row items-center gap-3 px-3 py-2.5 active:bg-fill"
                >
                  <Text variant="label" className="flex-1 text-sm">
                    {reason.label}
                  </Text>
                  <View
                    className={cn(
                      "size-5 items-center justify-center rounded-md border",
                      on ? "border-accent bg-accent" : "border-border",
                    )}
                  >
                    {on ? (
                      <Icon
                        icon={IconCheck}
                        size={14}
                        color="accent-accent-foreground"
                      />
                    ) : null}
                  </View>
                </Pressable>
              </Fragment>
            );
          })}
        </View>
        <TextField>
          <Label>In your own words</Label>
          <TextArea
            placeholder="Optional"
            value={ownWords}
            maxLength={OWN_WORDS_MAX}
            onChangeText={setOwnWords}
          />
        </TextField>
        <Text variant="caption" tone="muted">
          It comes off your list, and the Bot raises less like it.
        </Text>
        <Notice message={action.error} />
        <Button isDisabled={Boolean(action.busy) || !itemId} onPress={send}>
          {action.busy ? "Sending…" : "Send"}
        </Button>
      </ScrollScreen>
    </Screen>
  );
}
