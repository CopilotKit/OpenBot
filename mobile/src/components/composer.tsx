import MenuView, { type MenuAction } from "@expo/ui/community/menu";
import {
  type ComponentRef,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useCSSVariable } from "uniwind";
import { sendWaitsOn } from "../held-files";
import {
  IconArrowUp,
  IconAt,
  IconFile,
  IconMicrophone,
  IconPhoto,
  IconPlayerStopFilled,
  IconPlus,
  IconX,
} from "../icons";
import type { SkipApprovals } from "../skip-approvals";
import { BotOrb } from "./bot-orb";
import { cn } from "./cn";
import { Icon } from "./icon";
import { IconButton } from "./icon-button";
import { type ComposerModels, ModelPicker } from "./model-picker";
import { SkipApprovalsButton } from "./skip-approvals";
import { Text } from "./text";

export type { ComposerModels } from "./model-picker";

/** Where a file to attach comes from: the phone's photos, or its files. */
export type AttachFrom = "photos" | "files";

/** A file waiting to go with the next message: still uploading, or held by the server. */
export type ComposerFile = {
  key: string;
  name: string;
  image: boolean;
  /** A photo's own address on the phone, for its thumbnail. */
  preview?: string;
  uploading: boolean;
};

/**
 * Stop for the Bot's run in progress: offered in place of send while the box is empty, as the web app's
 * composer does. Something typed brings send back, since that is the thing that can't wait.
 */
export type ComposerStop = {
  onStop: () => void;
  /** The Bots asked to stop are ending: the button waits. */
  stopping?: boolean;
  /** What a screen reader calls it: "Stop the Bot", or "Stop the Bots" in a group. */
  label?: string;
};

/** A Bot that can be tagged in the message box, by its orb and name. */
export type TaggableBot = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  /** The finish the Bot saved, drawn with its seed. */
  finish: string | null | undefined;
};

/**
 * Tagging Bots in the message box (the new design's main chat and subthreads): a tag button beside attach lists the
 * Bots that can be tagged here, and each one tagged sits over the text as a chip, its orb and name, until it is taken
 * off or the message is sent. A tag is a choice the person made, never a name read out of the words.
 */
export type ComposerTags = {
  /** The Bots that can be tagged here, in the order to list them. */
  bots: readonly TaggableBot[];
  /** The Bots tagged, in the order they were tagged. */
  tagged: readonly TaggableBot[];
  onTag: (botId: string) => void;
  onUntag: (botId: string) => void;
};

/** A row the + menu adds beside the attaching ones: Hand back, in a subthread the person took over. */
export type ComposerMenuRow = {
  id: string;
  title: string;
  /** An SF Symbol on iOS. */
  image?: MenuAction["image"];
  onPress: () => void;
};

/**
 * The new design's message box (the design's `#composer` at a phone's size): an opaque face (the design's solid
 * fallback for its glass) 26px round, 24px while the line over the text says what Send will do, 6px in, the text in
 * 16px on a 24px line, and its buttons 44px round. Send is the Bot's: its ready fill and ink while there is something
 * to send, its idle ones while there isn't.
 */
export type ComposerLook = {
  /** The chat Bot's message-box paints (../bot-finish.ts), or undefined until the Bot is read. */
  paint?: {
    idleFill: string;
    idleInk: string;
    readyFill: string;
    readyInk: string;
  };
  /**
   * The box writes the answer to one request the dock has open (../dock/dock-reply.ts): named for it, focused each time
   * it opens, and Send only while the request can still take the answer. The screen hands it the reply's words and
   * leaves out what doesn't apply to an answer (files, tags, the model, approvals).
   */
  reply?: { label: string; sendable: boolean; opened: number };
};

/**
 * The message box, shaped as the web app's: the text across the full width, the files going with it
 * above, and under it attach and model on the left, with speak and send (or Stop) on the right. A flat card at
 * rest that lights in the focus color while someone types in it, the one control that does
 * (docs/app-guidelines.md, "The look").
 *
 * In the new design (`look`), it also takes what a main chat adds: the line at its top that says what Send will do
 * (`scope`), Bots tagged in it (`tags`), rows on its + menu (`menu`), and in a subthread a Bot drives, the bar that
 * stands in place of the text and its buttons (`inPlace`).
 */
export function Composer({
  value,
  onChangeText,
  onSend,
  onAttach,
  files = [],
  onRemoveFile,
  models,
  skip,
  onSpeak,
  stop,
  placeholder = "Message",
  disabled,
  sending,
  autoFocus,
  look,
  scope,
  inPlace,
  tags,
  menu,
}: {
  /** The new design's look; absent, today's box. */
  look?: ComposerLook;
  /** The line at the top that says what Send will do, while Bots are tagged. */
  scope?: ReactNode;
  /** Drawn in place of the text and its buttons: the driver bar in a subthread a Bot drives. */
  inPlace?: ReactNode;
  tags?: ComposerTags;
  menu?: readonly ComposerMenuRow[];
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  onAttach?: (from: AttachFrom) => void;
  files?: ComposerFile[];
  onRemoveFile?: (key: string) => void;
  models?: ComposerModels;
  /** Skip approvals here: drawn only where it may be turned on. */
  skip?: SkipApprovals;
  onSpeak?: () => void;
  stop?: ComposerStop;
  placeholder?: string;
  disabled?: boolean;
  sending?: boolean;
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const placeholderColor = useCSSVariable("--color-field-placeholder") as
    | string
    | undefined;
  // A file still uploading isn't held yet, so Send waits for it (held-files.ts).
  const canSend =
    value.trim().length > 0 &&
    !disabled &&
    !sending &&
    !models?.saving &&
    sendWaitsOn(files) === null;
  const showStop = Boolean(stop) && !value.trim() && files.length === 0;
  if (look)
    return (
      <NewComposer
        look={look}
        value={value}
        onChangeText={onChangeText}
        onSend={onSend}
        onAttach={onAttach}
        files={files}
        onRemoveFile={onRemoveFile}
        models={models}
        skip={skip}
        onSpeak={onSpeak}
        stop={showStop ? stop : undefined}
        placeholder={placeholder}
        disabled={disabled}
        sending={sending}
        autoFocus={autoFocus}
        canSend={canSend}
        scope={scope}
        inPlace={inPlace}
        tags={tags}
        menu={menu}
        placeholderColor={placeholderColor}
      />
    );
  return (
    <View
      className={cn(
        "gap-1 rounded-3xl border bg-surface px-2 pt-2 pb-2",
        focused ? "border-focus" : "border-border",
        disabled && "opacity-60",
      )}
    >
      {files.length ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-2 px-1 pb-1"
        >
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
      ) : null}
      <TextInput
        accessibilityLabel={placeholder}
        multiline
        // The most a message can be, as the API takes it.
        maxLength={16000}
        autoFocus={autoFocus}
        value={value}
        onChangeText={onChangeText}
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={placeholderColor}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="max-h-36 min-h-10 px-2 pt-1.5 pb-1 font-normal text-base text-field-foreground"
      />
      <View className="flex-row items-center justify-between">
        <View className="min-w-0 shrink flex-row items-center gap-1">
          {onAttach ? (
            <MenuView
              actions={[
                { id: "photos", title: "Photo Library", image: "photo" },
                { id: "files", title: "Files", image: "folder" },
              ]}
              onPressAction={({ nativeEvent }) =>
                onAttach(nativeEvent.event === "files" ? "files" : "photos")
              }
            >
              <View
                accessible
                accessibilityRole="button"
                accessibilityLabel="Add a file"
                className={cn(
                  "size-8 items-center justify-center rounded-full",
                  disabled && "opacity-40",
                )}
              >
                <Icon icon={IconPlus} size={20} />
              </View>
            </MenuView>
          ) : null}
          {models ? <ModelPicker models={models} /> : null}
          {skip?.available ? (
            <SkipApprovalsButton skip={skip} disabled={disabled} />
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center gap-1">
          {onSpeak ? (
            <IconButton
              icon={IconMicrophone}
              label="Speak a message"
              size="sm"
              onPress={onSpeak}
              disabled={disabled}
            />
          ) : null}
          {showStop && stop ? (
            <IconButton
              icon={IconPlayerStopFilled}
              label={
                stop.stopping ? "Stopping" : (stop.label ?? "Stop the Bot")
              }
              size="sm"
              variant="primary"
              onPress={stop.onStop}
              disabled={stop.stopping}
            />
          ) : (
            <IconButton
              icon={IconArrowUp}
              label={sending ? "Sending" : "Send"}
              size="sm"
              variant="primary"
              onPress={onSend}
              disabled={!canSend}
            />
          )}
        </View>
      </View>
    </View>
  );
}

/** One of the new box's 44px round buttons, its glyph 21px (the design's `.cb`). */
function BarButton({
  label,
  disabled,
  children,
}: {
  label: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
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

function NewComposer({
  look,
  value,
  onChangeText,
  onSend,
  onAttach,
  files,
  onRemoveFile,
  models,
  skip,
  onSpeak,
  stop,
  placeholder,
  disabled,
  sending,
  autoFocus,
  canSend,
  scope,
  inPlace,
  tags,
  menu,
  placeholderColor,
}: {
  look: ComposerLook;
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  onAttach?: (from: AttachFrom) => void;
  files: ComposerFile[];
  onRemoveFile?: (key: string) => void;
  models?: ComposerModels;
  skip?: SkipApprovals;
  onSpeak?: () => void;
  /** Offered in place of Send now. */
  stop?: ComposerStop;
  placeholder: string;
  disabled?: boolean;
  sending?: boolean;
  autoFocus?: boolean;
  canSend: boolean;
  scope?: ReactNode;
  inPlace?: ReactNode;
  tags?: ComposerTags;
  menu?: readonly ComposerMenuRow[];
  placeholderColor?: string;
}) {
  const paint = look.paint;
  const tagged = tags?.tagged ?? [];
  const untagged = (tags?.bots ?? []).filter(
    (bot) => !tagged.some((one) => one.id === bot.id),
  );
  // The + menu: attaching, then what this chat adds (Hand back).
  const plus: MenuAction[] = [
    ...(onAttach
      ? ([
          { id: "photos", title: "Photo Library", image: "photo" },
          { id: "files", title: "Files", image: "folder" },
        ] as const)
      : []),
    ...(menu ?? []).map(
      (row): MenuAction => ({
        id: `row:${row.id}`,
        title: row.title,
        ...(row.image ? { image: row.image } : {}),
      }),
    ),
  ];
  const reply = look.reply;
  const ready = canSend && (reply ? reply.sendable : true);
  // The box takes the focus each time the dock opens a reply in it.
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const opened = reply?.opened;
  useEffect(() => {
    if (opened !== undefined) input.current?.focus();
  }, [opened]);
  const sendFill = paint
    ? { backgroundColor: ready ? paint.readyFill : paint.idleFill }
    : undefined;
  const sendInk = paint ? (ready ? paint.readyInk : paint.idleInk) : undefined;
  return (
    <View
      className={cn(
        "border border-border bg-surface p-1.5",
        scope ? "rounded-[24px]" : "rounded-[26px]",
        disabled && !inPlace && "opacity-60",
      )}
    >
      {scope}
      {inPlace ?? (
        <>
          {files.length || tagged.length ? (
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
                    onPress={() => tags?.onUntag(bot.id)}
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
          ) : null}
          <TextInput
            ref={input}
            accessibilityLabel={reply?.label ?? placeholder}
            multiline
            maxLength={16000}
            autoFocus={autoFocus}
            value={value}
            onChangeText={onChangeText}
            editable={!disabled}
            placeholder={placeholder}
            placeholderTextColor={placeholderColor}
            className="mx-[13px] mt-[3px] mb-px max-h-[156px] min-h-9 py-1.5 font-normal text-[16px] leading-6 text-field-foreground"
          />
          <View className="flex-row items-center justify-between">
            <View className="min-w-0 shrink flex-row items-center">
              {plus.length ? (
                <MenuView
                  actions={plus}
                  onPressAction={({ nativeEvent }) => {
                    const id = nativeEvent.event;
                    if (id === "photos" || id === "files") onAttach?.(id);
                    else menu?.find((row) => `row:${row.id}` === id)?.onPress();
                  }}
                >
                  <BarButton label="Add" disabled={disabled}>
                    <Icon icon={IconPlus} size={21} />
                  </BarButton>
                </MenuView>
              ) : null}
              {tags && untagged.length ? (
                <MenuView
                  actions={untagged.map((bot) => ({
                    id: bot.id,
                    title: bot.name,
                  }))}
                  onPressAction={({ nativeEvent }) =>
                    tags.onTag(nativeEvent.event)
                  }
                >
                  <BarButton label="Tag a Bot" disabled={disabled}>
                    <Icon icon={IconAt} size={21} />
                  </BarButton>
                </MenuView>
              ) : null}
              {models ? <ModelPicker models={models} /> : null}
              {skip?.available ? (
                <SkipApprovalsButton skip={skip} disabled={disabled} />
              ) : null}
            </View>
            <View className="shrink-0 flex-row items-center">
              {onSpeak ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Speak a message"
                  accessibilityState={{ disabled: Boolean(disabled) }}
                  disabled={disabled}
                  onPress={onSpeak}
                  className="mr-[3px] size-11 items-center justify-center rounded-full active:bg-fill"
                >
                  <Icon icon={IconMicrophone} size={21} />
                </Pressable>
              ) : null}
              {stop ? (
                // Stop is the ink's, as the design's stop button: never the Bot's colour.
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    stop.stopping ? "Stopping" : (stop.label ?? "Stop the Bot")
                  }
                  accessibilityState={{ disabled: Boolean(stop.stopping) }}
                  disabled={stop.stopping}
                  onPress={stop.onStop}
                  className={cn(
                    "size-11 items-center justify-center rounded-full bg-foreground active:scale-95",
                    stop.stopping && "opacity-60",
                  )}
                >
                  <Icon
                    icon={IconPlayerStopFilled}
                    size={14}
                    color="accent-background"
                  />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={sending ? "Sending" : "Send"}
                  accessibilityState={{ disabled: !ready }}
                  disabled={!ready}
                  hitSlop={4}
                  onPress={onSend}
                  className={cn(
                    "size-11 items-center justify-center rounded-full active:scale-95",
                    !paint && (ready ? "bg-accent" : "bg-fill"),
                  )}
                  style={sendFill}
                >
                  {sendInk ? (
                    <IconArrowUp size={22} color={sendInk} strokeWidth={1.85} />
                  ) : (
                    <Icon
                      icon={IconArrowUp}
                      size={22}
                      strokeWidth={1.85}
                      color={
                        ready ? "accent-accent-foreground" : "accent-muted"
                      }
                    />
                  )}
                </Pressable>
              )}
            </View>
          </View>
        </>
      )}
    </View>
  );
}
