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
import { boxHintOf } from "../dock/held-hint";
import { sendWaitsOn } from "../held-files";
import {
  IconArrowUp,
  IconFile,
  IconMicrophone,
  IconPhoto,
  IconPlayerStopFilled,
  IconPlus,
  IconX,
} from "../icons";
import { plusOffersHandBack } from "../shared-copy/hand-back-words";
import type { SkipApprovals } from "../skip-approvals";
import { SEND_SPOT, useSwapPress } from "../swap-press";
import { useRedesignColors } from "../use-redesign-colors";
import { cn } from "./cn";
import {
  ATTACH_ACTIONS,
  BarButton,
  DraftChips,
  SpeakButton,
  TagButton,
} from "./composer-parts";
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
  /** The + says it offers this row (Hand back): "Attach a file or hand back to {Bot}", as the web app's does. */
  named?: boolean;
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
  label,
  disabled,
  sending,
  autoFocus,
  look,
  scope,
  hint,
  inPlace,
  tags,
  menu,
}: {
  /** The new design's look; absent, today's box. */
  look?: ComposerLook;
  /** The line at the top that says what Send will do, while Bots are tagged. */
  scope?: ReactNode;
  /**
   * Why nothing happened, in a line at the top drawn as the scope line is: a held "yes" (../dock/held-hint.ts). The
   * box says it as its accessibility hint. New design only.
   */
  hint?: string | null;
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
  /**
   * What a screen reader calls the box, where it differs from what the empty box shows: the new design's
   * "Message {Bot}…" is named "Message {Bot}" (shared/message-box-words.ts). Absent, the placeholder.
   */
  label?: string;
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
  /*
   * SEND TURNS INTO STOP IN THE SAME PLACE once the Bot starts on what was sent, and back once it ends: a double tap
   * on Send stopped the Bot it had just started. One gate for the place (../swap-press.ts): a tap in the second after
   * it turned is ignored.
   */
  // The send spot: a Stop drawn there in a box drawn afresh after Send settles too.
  const primary = useSwapPress(showStop ? "stop" : "send", {
    place: SEND_SPOT,
  });
  const sendOnce = () => primary.press(onSend);
  const stopOnce = stop
    ? { ...stop, onStop: () => primary.press(stop.onStop) }
    : undefined;
  if (look)
    return (
      <NewComposer
        look={look}
        value={value}
        onChangeText={onChangeText}
        onSend={sendOnce}
        onAttach={onAttach}
        files={files}
        onRemoveFile={onRemoveFile}
        models={models}
        skip={skip}
        onSpeak={onSpeak}
        stop={showStop ? stopOnce : undefined}
        placeholder={placeholder}
        label={label ?? placeholder}
        disabled={disabled}
        sending={sending}
        autoFocus={autoFocus}
        canSend={canSend}
        scope={scope}
        hint={hint ?? null}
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
        accessibilityLabel={label ?? placeholder}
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
              onPress={stopOnce?.onStop}
              disabled={stop.stopping}
            />
          ) : (
            <IconButton
              icon={IconArrowUp}
              label={sending ? "Sending" : "Send"}
              size="sm"
              variant="primary"
              onPress={sendOnce}
              disabled={!canSend}
            />
          )}
        </View>
      </View>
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
  label,
  disabled,
  sending,
  autoFocus,
  canSend,
  scope,
  hint,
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
  /** What a screen reader calls the box. */
  label: string;
  disabled?: boolean;
  sending?: boolean;
  autoFocus?: boolean;
  canSend: boolean;
  scope?: ReactNode;
  hint: string | null;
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
    ...(onAttach ? ATTACH_ACTIONS : []),
    ...(menu ?? []).map(
      (row): MenuAction => ({
        id: `row:${row.id}`,
        title: row.title,
        ...(row.image ? { image: row.image } : {}),
      }),
    ),
  ];
  const named = menu?.find((row) => row.named);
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
  // The design's opaque face for the box, where the new design's colours are.
  const face = useRedesignColors()?.["composer-face"];
  return (
    <View
      style={face ? { backgroundColor: face } : undefined}
      className={cn(
        "border border-border p-1.5",
        !face && "bg-surface",
        scope ? "rounded-[24px]" : "rounded-[26px]",
        disabled && !inPlace && "opacity-60",
      )}
    >
      {scope}
      {hint && !inPlace ? (
        // The scope line's place and type (../main-chat/scope-line.tsx), wrapping rather than cut short. Read as the
        // box's hint, so it is no live region, and on its own it is plain text.
        <View className="px-2.5 pt-0.5 pb-1.5" testID="composer-hint">
          <Text className="min-h-6 py-px text-[12px] leading-[21px] text-muted">
            {hint}
          </Text>
        </View>
      ) : null}
      {inPlace ?? (
        <>
          <DraftChips
            tagged={tagged}
            onUntag={(botId) => tags?.onUntag(botId)}
            files={files}
            {...(onRemoveFile ? { onRemoveFile } : {})}
          />
          <TextInput
            ref={input}
            accessibilityLabel={reply?.label ?? label}
            {...boxHintOf(reply ? null : hint)}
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
                  <BarButton
                    label="Add"
                    {...(named
                      ? {
                          hint: plusOffersHandBack(
                            named.title,
                            Boolean(onAttach),
                          ),
                        }
                      : {})}
                    disabled={disabled}
                  >
                    <Icon icon={IconPlus} size={21} />
                  </BarButton>
                </MenuView>
              ) : null}
              {tags && untagged.length ? (
                <TagButton
                  bots={untagged}
                  onTag={tags.onTag}
                  disabled={disabled}
                />
              ) : null}
              {models ? <ModelPicker models={models} /> : null}
              {skip?.available ? (
                <SkipApprovalsButton skip={skip} disabled={disabled} />
              ) : null}
            </View>
            <View className="shrink-0 flex-row items-center">
              {onSpeak ? (
                <SpeakButton
                  onSpeak={onSpeak}
                  disabled={disabled}
                  className="mr-[3px]"
                />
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
