import MenuView, { type MenuAction } from "@expo/ui/community/menu";
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { IconAt, IconFile, IconMicrophone, IconPhoto, IconX } from "../icons";
import { BotOrb } from "./bot-orb";
import { cn } from "./cn";
import { Icon } from "./icon";
import { Text } from "./text";

/**
 * The new design's message-box pieces, shared by every box that draws them (the chat's, in composer.tsx, and Home's,
 * in home/home-box-tools.tsx), so a file, a tag, @ and the microphone look and behave the same in each.
 */

/** A Bot that can be tagged in a message box, by its orb and name. */
/** A Bot tagged in a message box, with the finish it saved (null where it saved none). */
export type ChipBot = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  finish: string | null | undefined;
};

/** A file waiting to go with the next message, as its chip shows it. */
export type ChipFile = {
  key: string;
  name: string;
  image: boolean;
  /** A photo's own address on the phone, for its thumbnail. */
  preview?: string;
  uploading: boolean;
};

/** The + menu's attaching rows: the phone's photo library, then its files. */
export const ATTACH_ACTIONS: readonly MenuAction[] = [
  { id: "photos", title: "Photo Library", image: "photo" },
  { id: "files", title: "Files", image: "folder" },
];

/** One of the new box's 44px round buttons, its glyph 21px (the design's `.cb`). */
export function BarButton({
  label,
  hint,
  disabled,
  children,
}: {
  label: string;
  /** What it opens, where the label alone doesn't say: the + that offers Hand back. */
  hint?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(hint ? { accessibilityHint: hint } : {})}
      accessibilityState={{ disabled: Boolean(disabled) }}
      className={cn(
        "size-11 items-center justify-center rounded-full",
        disabled && "opacity-40",
      )}
    >
      {children}
    </View>
  );
}

/** @: lists the Bots that can be tagged here, in the platform's menu; the one picked is tagged. */
export function TagButton({
  bots,
  onTag,
  disabled,
}: {
  /** The Bots not tagged yet. */
  bots: readonly ChipBot[];
  onTag: (botId: string) => void;
  disabled?: boolean;
}) {
  return (
    <MenuView
      actions={bots.map((bot) => ({ id: bot.id, title: bot.name }))}
      onPressAction={({ nativeEvent }) => onTag(nativeEvent.event)}
    >
      <BarButton label="Tag a Bot" disabled={disabled}>
        <Icon icon={IconAt} size={21} />
      </BarButton>
    </MenuView>
  );
}

/** The microphone, beside Send. */
export function SpeakButton({
  onSpeak,
  disabled,
  className,
}: {
  onSpeak: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Speak a message"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onSpeak}
      className={cn(
        "size-11 items-center justify-center rounded-full active:bg-fill",
        className,
      )}
    >
      <Icon icon={IconMicrophone} size={21} />
    </Pressable>
  );
}

/**
 * What goes with the message, over its text: each Bot tagged, as a chip of its orb and name that takes the tag off,
 * then each file, as a chip of its thumbnail or kind and name that takes it off. Drawn only while there is one.
 */
export function DraftChips({
  tagged = [],
  onUntag,
  files = [],
  onRemoveFile,
}: {
  tagged?: readonly ChipBot[];
  onUntag?: (botId: string) => void;
  files?: readonly ChipFile[];
  onRemoveFile?: (key: string) => void;
}) {
  if (!files.length && !tagged.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-2 px-1.5 pt-1"
    >
      {tagged.map((bot) => (
        <View
          key={`tag:${bot.id}`}
          className="max-w-52 flex-row items-center gap-1.5 rounded-full bg-fill py-1 pr-1 pl-1.5"
        >
          <BotOrb
            seed={bot.seed}
            finish={bot.finish}
            name={bot.name}
            size={18}
          />
          <Text numberOfLines={1} className="shrink text-sm">
            {bot.name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Untag ${bot.name}`}
            hitSlop={10}
            onPress={() => onUntag?.(bot.id)}
            className="size-6 items-center justify-center rounded-full active:bg-background"
          >
            <Icon icon={IconX} size={14} color="accent-muted" />
          </Pressable>
        </View>
      ))}
      {files.map((file) => (
        <View
          key={file.key}
          className="max-w-52 flex-row items-center gap-1.5 rounded-lg bg-fill py-1.5 pr-1 pl-2.5"
        >
          {file.preview ? (
            <View className="size-7 overflow-hidden rounded-md bg-background">
              <Image
                source={{ uri: file.preview }}
                className="size-7"
                accessibilityIgnoresInvertColors
              />
              {file.uploading ? (
                <View className="absolute inset-0 items-center justify-center bg-background/60">
                  <ActivityIndicator size="small" />
                </View>
              ) : null}
            </View>
          ) : file.uploading ? (
            <ActivityIndicator size="small" />
          ) : (
            <Icon
              icon={file.image ? IconPhoto : IconFile}
              size={14}
              color="accent-muted"
            />
          )}
          <Text numberOfLines={1} className="shrink text-sm">
            {file.name}
          </Text>
          {onRemoveFile ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${file.name}`}
              hitSlop={8}
              onPress={() => onRemoveFile(file.key)}
              className="size-6 items-center justify-center rounded-full active:bg-background"
            >
              <Icon icon={IconX} size={14} color="accent-muted" />
            </Pressable>
          ) : null}
        </View>
      ))}
    </ScrollView>
  );
}
