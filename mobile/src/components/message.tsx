import { memo, type ReactNode } from "react";
import { View } from "react-native";
import type { TablerIcon } from "../icons";
import { useRedesignColors } from "../use-redesign-colors";
import { BotMarkdown } from "./bot-markdown";
import { BotOrb } from "./bot-orb";
import { cn } from "./cn";
import { Icon } from "./icon";
import { MentionWords } from "./mention-words";
import { Text } from "./text";

/**
 * A message in a conversation, as the web app draws one: what the person said sits on the right
 * in a quiet bubble; Bot replies render Markdown across the page. A reply still being written
 * (`streaming`) fades in what arrives, and shows a table or a code block as its rows and its
 * closing fence come. Drawn again only when what it shows changes.
 */
export const Message = memo(function Message({
  from,
  text,
  pending,
  streaming,
  sender,
}: {
  from: "person" | "bot";
  text: string;
  pending?: boolean;
  /** A Bot's reply it is still writing: drawn as far as it has come, each new part as it arrives. */
  streaming?: boolean;
  /**
   * In a group, somebody else's message: on the left under their name, as the web app's group conversation draws it.
   * The person's own stay on the right with no name.
   */
  sender?: string;
}) {
  if (from === "person" && sender !== undefined)
    return (
      <View className="max-w-[85%] gap-1 self-start">
        <Text variant="caption" tone="muted" className="font-medium">
          {sender}
        </Text>
        <View className="self-start rounded-xl bg-fill px-3.5 py-2.5">
          <Text selectable>
            <MentionWords text={text} />
          </Text>
        </View>
      </View>
    );
  if (from === "person") {
    return (
      <View
        className={cn(
          "max-w-[85%] self-end rounded-xl bg-fill px-3.5 py-2.5",
          pending && "opacity-60",
        )}
      >
        <Text selectable>
          <MentionWords text={text} />
        </Text>
      </View>
    );
  }
  return (
    <View className="self-stretch">
      <BotMarkdown text={text} streaming={streaming} />
    </View>
  );
});

/**
 * A line between messages that says what happened rather than what was said: "You approved
 * computer use.", or a Bot using a tool. Quiet, and set in from the left with its icon.
 */
export const MessageEvent = memo(function MessageEvent({
  icon,
  text,
  tone = "muted",
}: {
  icon?: TablerIcon;
  text: string;
  /** `danger` for what failed. */
  tone?: "muted" | "danger";
}) {
  return (
    <View className="flex-row items-center gap-2 self-stretch py-0.5">
      {icon ? (
        <Icon
          icon={icon}
          size={14}
          color={tone === "danger" ? "accent-danger" : "accent-muted"}
        />
      ) : null}
      <Text variant="caption" tone={tone} className="flex-1">
        {text}
      </Text>
    </View>
  );
});

/**
 * What started a Bot's turn, said where the turn starts, as the web app draws it: the app's own line and the thing it
 * names (the item a person pressed Work on it on, the task their Bot handed off, what another Bot asked for) as a
 * chip, never a message in the person's name (David, 2026-12-08). The chip goes under the line, so a long title wraps
 * in the narrow column.
 */
export const MessageItemOrigin = memo(function MessageItemOrigin({
  icon,
  label = "You asked it to work on",
  title,
}: {
  icon: TablerIcon;
  /** The line over the chip: words, or words with a link in them ("Sent from" a Bot). */
  label?: ReactNode;
  title: string;
}) {
  return (
    <View className="items-start gap-1.5 self-stretch py-0.5">
      <Text variant="caption" tone="muted" className="font-medium">
        {label}
      </Text>
      <View className="max-w-full flex-row items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5">
        <Icon icon={icon} size={14} color="accent-muted" />
        <Text className="shrink text-sm leading-5">{title}</Text>
      </View>
    </View>
  );
});

/** The day and time over the messages sent after a pause: "Today, 11:45 AM". */
export const MessageDay = memo(function MessageDay({
  label,
}: {
  label: string;
}) {
  // The design's soft words for a day where the new design's colours are; else the scheme's muted.
  const soft = useRedesignColors()?.soft;
  return (
    <Text
      variant="caption"
      {...(soft ? { style: { color: soft } } : { tone: "muted" })}
      className="self-center py-2 font-medium"
      accessibilityRole="header"
    >
      {label}
    </Text>
  );
});

/**
 * A Bot's reply that hasn't been written yet: its orb breathing, and what it is doing. Takes the
 * reply's place until the words arrive.
 */
export const MessageWorking = memo(function MessageWorking({
  seed,
  finish,
  name,
  label,
}: {
  seed: string | null;
  /** The finish somebody chose for the Bot, drawn with its seed. */
  finish: string | null | undefined;
  name: string;
  label: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={`${name}: ${label}`}
      className="flex-row items-center gap-2 self-stretch py-0.5"
    >
      <BotOrb
        seed={seed}
        finish={finish}
        name={name}
        size={20}
        state="working"
      />
      <Text variant="caption" tone="muted">
        {label}
      </Text>
    </View>
  );
});
