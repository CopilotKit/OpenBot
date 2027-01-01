import MenuView from "@expo/ui/community/menu";
import type { ReactNode } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { BotOrb, cn, Icon, Text } from "../components";
import type { FinishPaint } from "../finishes";
import { sendPaint } from "../home";
import { IconArrowUp, IconChevronDown } from "../icons";
import { MESSAGE_PROMPT } from "../shared-copy/message-box-words";
import { useRedesignColors } from "../use-redesign-colors";

/** A Bot Home can send to: its id, its name, and the seed its orb is drawn from. */
export type HomeChoice = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  /** The finish the Bot saved, drawn with its seed. */
  finish: string | null | undefined;
};

/**
 * Home's message box: what the person writes, the Bot it goes to, and Send, on the message box's own opaque face (the
 * design's solid fallback for its glass).
 *
 * The Bot sits inside the box, in a pill that opens the platform's own menu of the person's Bots; changing it keeps
 * what was written. Send wears the Bot's own paints: idle while the box is empty, ready once there is something to send.
 * The design's sizes: a 24-point box with 6 points inside it, a 16-point line to write on, and 44-point controls.
 */
export function HomeComposer({
  value,
  onChangeText,
  onSend,
  choices,
  picked,
  onPick,
  paint,
  sending,
  disabled,
  draft,
  tools,
}: {
  /** Over the text: the scope line and the chips of what goes with the message (./home-box-tools.tsx). */
  draft?: ReactNode;
  /** Between the Bot and Send: +, @ and the microphone (./home-box-tools.tsx). */
  tools?: ReactNode;
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  /** The Bots the person can send to, in New chat's order. */
  choices: readonly HomeChoice[];
  /** The Bot it goes to, or none while there is none to pick. */
  picked: HomeChoice | null;
  onPick: (botId: string) => void;
  /** The picked Bot's paints for the scheme in use (bot-finish.ts `finishPaint`). */
  paint: FinishPaint | null;
  sending?: boolean;
  disabled?: boolean;
}) {
  const [placeholderColor] = useCSSVariable(["--color-field-placeholder"]) as (
    | string
    | undefined
  )[];
  const ready = value.trim().length > 0 && Boolean(picked) && !disabled;
  const send = paint ? sendPaint(paint, ready) : null;
  const face = useRedesignColors()?.["composer-face"];
  return (
    <View
      // The message box's face: opaque, so nothing shows through it.
      style={face ? { backgroundColor: face } : undefined}
      className={cn(
        "rounded-[24px] border border-border p-1.5",
        !face && "bg-surface",
      )}
    >
      {draft}
      <TextInput
        // The design's words for Home's box (shared/message-box-words.ts).
        accessibilityLabel={MESSAGE_PROMPT.label}
        multiline
        // The most a message can be, as the API takes it.
        maxLength={16000}
        value={value}
        onChangeText={onChangeText}
        editable={!disabled}
        placeholder={MESSAGE_PROMPT.placeholder}
        placeholderTextColor={placeholderColor}
        className="mx-[13px] mt-[3px] mb-px max-h-[156px] min-h-9 py-1.5 font-normal text-[16px] text-field-foreground leading-6"
      />
      <View className="flex-row items-center justify-between">
        <Recipient choices={choices} picked={picked} onPick={onPick} />
        {tools}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={picked ? `Send to ${picked.name}` : "Send"}
          accessibilityState={{ disabled: !ready || Boolean(sending) }}
          disabled={!ready || sending}
          onPress={onSend}
          hitSlop={4}
          // A Bot's finish is the one colour a screen sets by style (bot-finish.ts).
          style={send ? { backgroundColor: send.fill } : undefined}
          className="size-11 items-center justify-center rounded-full active:opacity-80"
        >
          <IconArrowUp
            size={22}
            strokeWidth={1.75}
            color={send?.ink}
            accessible={false}
          />
        </Pressable>
      </View>
    </View>
  );
}

/** The Bot a message goes to, inside the box, as a pill that opens the person's Bots in the platform's menu. */
function Recipient({
  choices,
  picked,
  onPick,
}: {
  choices: readonly HomeChoice[];
  picked: HomeChoice | null;
  onPick: (botId: string) => void;
}) {
  const pill = (
    <View className="h-11 min-w-0 shrink flex-row items-center gap-[9px] rounded-full pr-[13px] pl-2.5">
      {picked ? (
        <BotOrb seed={picked.seed} finish={picked.finish} name="" size={22} />
      ) : null}
      <Text
        numberOfLines={1}
        className="shrink font-medium text-[15px] leading-5"
      >
        {picked?.name ?? "Choose a Bot"}
      </Text>
      <Icon icon={IconChevronDown} size={14} color="accent-muted" />
    </View>
  );
  if (choices.length === 0) return pill;
  return (
    <MenuView
      title="Send to"
      actions={choices.map((choice) => ({
        id: choice.id,
        title: choice.name,
        state: choice.id === picked?.id ? "on" : "off",
      }))}
      onPressAction={({ nativeEvent }) => onPick(nativeEvent.event)}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={picked ? `Send to ${picked.name}` : "Choose a Bot"}
        accessibilityHint="Opens your Bots to choose who this goes to"
      >
        {pill}
      </View>
    </MenuView>
  );
}
