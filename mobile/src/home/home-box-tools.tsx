import MenuView, { type MenuAction } from "@expo/ui/community/menu";
import { useWindowDimensions, View } from "react-native";
import { Icon } from "../components";
import type { AttachFrom } from "../components/composer";
import {
  ATTACH_ACTIONS,
  BarButton,
  type ChipBot,
  type ChipFile,
  DraftChips,
  SpeakButton,
  TagButton,
} from "../components/composer-parts";
import { IconPlus } from "../icons";
import { ScopeLine } from "../main-chat/scope-line";
import type { SendScope } from "../main-chat/send-scope";
import { tagFitsInBar } from "./home-box";

/** The + menu's row that holds @ on a box too narrow for it. */
const TAG_ROW = "tag";

/**
 * Home's message box, its buttons between the Bot and Send (the design's Home composer): + to attach a photo or a file,
 * @ to tag Bots, and the microphone to speak, each 44 points round with a 21-point glyph, the chat box's own buttons.
 * Each is drawn only where Home's send carries it (./home-box.ts). On a box 346 points wide or less @ moves into the +
 * menu, as a list of the Bots to tag, as the design moves options that no longer fit.
 */
export function HomeBoxTools({
  onAttach,
  tag,
  onSpeak,
  disabled,
}: {
  onAttach?: (from: AttachFrom) => void;
  /** The Bots that can still be tagged, and what tagging one does; absent where tags aren't offered. */
  tag?: { bots: readonly ChipBot[]; onTag: (botId: string) => void };
  onSpeak?: () => void;
  disabled?: boolean;
}) {
  const { width } = useWindowDimensions();
  const canTag = Boolean(tag?.bots.length);
  const tagInBar = canTag && tagFitsInBar(width);
  const tagInMenu = canTag && !tagInBar;
  const plus: MenuAction[] = [
    ...(onAttach ? ATTACH_ACTIONS : []),
    ...(tagInMenu && tag
      ? [
          {
            id: TAG_ROW,
            title: "Tag a Bot",
            image: "at" as const,
            subactions: tag.bots.map((bot) => ({
              id: `${TAG_ROW}:${bot.id}`,
              title: bot.name,
            })),
          },
        ]
      : []),
  ];
  if (!plus.length && !tagInBar && !onSpeak) return null;
  return (
    // After the Bot and before Send: the space between them goes to the Bot.
    <View className="ml-auto shrink-0 flex-row items-center">
      {plus.length ? (
        <MenuView
          actions={plus}
          onPressAction={({ nativeEvent }) => {
            const id = nativeEvent.event;
            if (id === "photos" || id === "files") onAttach?.(id);
            else if (id.startsWith(`${TAG_ROW}:`))
              tag?.onTag(id.slice(TAG_ROW.length + 1));
          }}
        >
          <BarButton label="Add" disabled={disabled}>
            <Icon icon={IconPlus} size={21} />
          </BarButton>
        </MenuView>
      ) : null}
      {tagInBar && tag ? (
        <TagButton bots={tag.bots} onTag={tag.onTag} disabled={disabled} />
      ) : null}
      {onSpeak ? <SpeakButton onSpeak={onSpeak} disabled={disabled} /> : null}
    </View>
  );
}

/**
 * Over Home's text: the line that says what Send will do with the Bots tagged ("New Subthread with Sales"), the main
 * chat's own line, then a chip for each Bot tagged and each file picked.
 */
export function HomeBoxDraft({
  scope,
  bots,
  tagged,
  onUntag,
  files,
  onRemoveFile,
}: {
  scope: SendScope | null;
  /** Every Bot that can be named on the line, by id. */
  bots: ReadonlyMap<string, ChipBot>;
  tagged: readonly ChipBot[];
  onUntag: (botId: string) => void;
  files: readonly ChipFile[];
  onRemoveFile?: (key: string) => void;
}) {
  if (!scope && !tagged.length && !files.length) return null;
  return (
    <>
      {scope ? <ScopeLine scope={scope} bots={bots} /> : null}
      <DraftChips
        tagged={tagged}
        onUntag={onUntag}
        files={files}
        {...(onRemoveFile ? { onRemoveFile } : {})}
      />
    </>
  );
}
