import type { ReactNode } from "react";
import { Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BotOrb, Icon, Text } from "../components";
import { IconCheck, IconLayoutGrid } from "../icons";
/** A Bot the sheet lists, drawn in the finish it saved. */
export type ScopeSheetBot = {
  id: string;
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/**
 * "SHOW SUBTHREADS FROM": what the Subthreads tab's title opens, as the design's chooser. All Bots first, then the
 * person's Bots in their own order (the Bots tab's), each with its orb, the one shown ticked. Picking one shows its
 * subthreads and puts the sheet away.
 *
 * The phone's own sheet (iOS's page sheet, swiped down to put away; Android's full-screen dialog) holds the design's
 * content, as the Bots tab's group sheet does.
 */
export function ScopeSheet({
  open,
  bots,
  chosen,
  onPick,
  onClose,
}: {
  open: boolean;
  /** Every Bot picker's Bots (usePickableBots): in the person's own order, none hidden, not the coordinator's. */
  bots: readonly ScopeSheetBot[];
  /** The Bot shown, or null for All Bots. */
  chosen: string | null;
  onPick: (botId: string | null) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={open}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : undefined}
      onRequestClose={onClose}
    >
      <View
        className="flex-1 bg-background"
        style={{ paddingBottom: Math.max(12, insets.bottom) }}
      >
        <ScrollView>
          <ScopeChoices bots={bots} chosen={chosen} onPick={onPick} />
        </ScrollView>
      </View>
    </Modal>
  );
}

/**
 * The sheet's content: its heading, All Bots, then the Bots given, in the order given (the picker's: the person's
 * own). The gallery draws it too.
 */
export function ScopeChoices({
  bots: choices,
  chosen,
  onPick,
}: {
  bots: readonly ScopeSheetBot[];
  chosen: string | null;
  onPick: (botId: string | null) => void;
}) {
  return (
    <View>
      <View className="items-center px-[21px] pt-4 pb-2">
        <Text
          accessibilityRole="header"
          className="font-semibold text-[17px] leading-[22px]"
        >
          Show subthreads from
        </Text>
      </View>
      <View className="gap-0.5 px-[11px] pb-4">
        <Choice
          name="All Bots"
          chosen={chosen === null}
          onPress={() => onPick(null)}
          mark={<Icon icon={IconLayoutGrid} size={18} color="accent-muted" />}
        />
        {choices.map((bot) => (
          <Choice
            key={bot.id}
            name={bot.name}
            chosen={chosen === bot.id}
            onPress={() => onPick(bot.id)}
            mark={
              <BotOrb
                seed={bot.avatarSeed ?? null}
                finish={bot.finish}
                name=""
                size={24}
              />
            }
          />
        ))}
      </View>
    </View>
  );
}

/** One choice: its mark, its name, and a tick on the one shown. */
function Choice({
  name,
  chosen,
  mark,
  onPress,
}: {
  name: string;
  chosen: boolean;
  mark: ReactNode;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ selected: chosen }}
      onPress={onPress}
      className="min-h-11 flex-row items-center gap-3 rounded-[3px] px-2.5 active:bg-fill"
    >
      <View className="size-6 items-center justify-center">{mark}</View>
      <Text
        numberOfLines={1}
        weight={chosen ? 550 : 400}
        className="min-w-0 flex-1 text-[15px] leading-5"
      >
        {name}
      </Text>
      {chosen ? <Icon icon={IconCheck} size={18} color="accent-muted" /> : null}
    </Pressable>
  );
}
