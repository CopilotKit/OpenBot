import { IconMoodSmile } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  defaultEmojiDataResolver,
  type EmojiDataResolver,
  EmojiPicker,
  type EmojiPickerListCategoryHeaderProps,
  type EmojiPickerListEmojiProps,
} from "frimousse";
import { useCallback, useId, useState } from "react";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { EMOJIBASE_ADDRESS } from "@/lib/emoji-data";
import { CONVERSATION_ICON_PALETTES } from "@/lib/orb-palette";
import {
  type ConversationIcon,
  useConversationIcon,
  useConversationIconsShown,
} from "@/lib/settings/conversation-icons";
import { ChannelAvatar } from "./avatar";

/**
 * The Icon control in a conversation's panel: what its row in the conversation list shows, on this
 * device and for this person only. The Bot's orb (no icon), the orb in one of the icon colors
 * (`CONVERSATION_ICON_PALETTES`), or an emoji.
 *
 * Offered only where the list on screen draws the icon (`useConversationIconsShown`): a skin whose
 * list draws no avatar would keep a choice nobody sees.
 *
 * The preview is the row's own avatar, drawn from `botIds`, the conversation's Bots as the page
 * already has them, so it shows even when the conversation is not in the list's loaded pages. Where
 * Bots are drawn as faces there is no orb to color, so the colors are not offered; an emoji still is.
 */
export function ConversationIconPicker({
  channelId,
  botIds,
}: {
  channelId: string;
  botIds: string[];
}) {
  const shown = useConversationIconsShown();
  const { data: user } = useQuery(currentUserQueryOptions());
  const [icon, setIcon] = useConversationIcon(user?.id, channelId);
  const orbs = useBotLook() === "orb";
  const [choosing, setChoosing] = useState(false);
  // Read once the person is known; kept here after a pick, so it holds even when storage refuses.
  const [picked, setPicked] = useState<string[] | null>(null);
  const recent = picked ?? readRecentEmoji(user?.id);
  const titleId = useId();
  const currentId = useId();

  if (!shown) return null;

  const pickEmoji = (emoji: string) => {
    setIcon({ emoji });
    setPicked(rememberEmoji(user?.id, recent, emoji));
    setChoosing(false);
  };

  return (
    <fieldset
      aria-describedby={currentId}
      aria-labelledby={titleId}
      className="grid min-w-0 gap-2"
    >
      <div className="flex items-center gap-3">
        {/* For the eye, as the row's avatar is; what it shows is said in words below. */}
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0"
          data-icon-preview=""
        >
          {botIds.length > 0 ? (
            <ChannelAvatar icon={icon} participantIds={botIds} size={32} />
          ) : null}
        </span>
        <div className="grid min-w-0 flex-1">
          <span className="text-sm font-medium" id={titleId}>
            Icon
          </span>
          <span className="text-xs text-muted-foreground">
            Only you see it, in your conversation list on this device.
          </span>
          <span className="sr-only" id={currentId}>
            {currentIconSaid(icon, orbs, botIds.length > 1)}
          </span>
        </div>
        {icon ? (
          <Button
            aria-label="Reset icon"
            onClick={() => setIcon(null)}
            size="sm"
            variant="ghost"
          >
            Reset
          </Button>
        ) : null}
      </div>
      {orbs ? (
        <div className="mx-auto grid w-full max-w-xs grid-cols-6 justify-items-center gap-y-1">
          {CONVERSATION_ICON_PALETTES.map((colors, palette) => {
            const pressed =
              icon !== null && "palette" in icon && icon.palette === palette;
            return (
              <Button
                aria-label={colors.name}
                aria-pressed={pressed}
                className="rounded-full aria-pressed:border-primary"
                key={colors.name}
                onClick={() => setIcon({ palette })}
                size="icon-sm"
                variant="ghost"
              >
                <span aria-hidden="true" className="contents">
                  <BotOrb colors={colors} name="" seed="" size={20} />
                </span>
              </Button>
            );
          })}
        </div>
      ) : null}
      <Popover onOpenChange={setChoosing} open={choosing}>
        <PopoverTrigger
          aria-describedby={currentId}
          render={<Button className="w-full text-sm!" variant="outline" />}
        >
          <IconMoodSmile />
          Choose emoji
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 gap-2 p-2">
          <PopoverTitle className="sr-only">Choose an emoji</PopoverTitle>
          <EmojiChooser onPick={pickEmoji} recent={recent} />
        </PopoverContent>
      </Popover>
    </fieldset>
  );
}

/**
 * What the conversation's row shows now, in words, for a screen reader: the preview shows it only to
 * the eye. A color shows only where Bots are orbs, as `ChannelAvatar` draws it.
 */
export function currentIconSaid(
  icon: ConversationIcon | null,
  orbs: boolean,
  group: boolean,
): string {
  if (icon && "emoji" in icon) return `Showing the ${icon.emoji} emoji.`;
  const color =
    icon && orbs ? CONVERSATION_ICON_PALETTES[icon.palette]?.name : undefined;
  if (color) return `Showing the Bot's orb in ${color.toLowerCase()}.`;
  if (!orbs)
    return group ? "Showing the Bots' faces." : "Showing the Bot's face.";
  return group ? "Showing the Bots' orbs." : "Showing the Bot's orb.";
}

/**
 * frimousse's picker, drawn with the scheme's tokens. It reads emojibase's files from this app's
 * own address (`EMOJIBASE_ADDRESS`), and only once it is opened.
 */
function EmojiChooser({
  onPick,
  recent,
}: {
  onPick: (emoji: string) => void;
  recent: readonly string[];
}) {
  const [failed, setFailed] = useState(false);
  // The default loader, told about a failure: on its own it would say "Loading" for ever.
  const resolveEmojiData = useCallback<EmojiDataResolver>(
    async (locale, options) => {
      try {
        return await defaultEmojiDataResolver(locale, options);
      } catch (error) {
        if (!options.signal?.aborted) setFailed(true);
        throw error;
      }
    },
    [],
  );
  const recentId = useId();

  return (
    <EmojiPicker.Root
      className="flex h-80 flex-col gap-2"
      columns={8}
      emojibaseUrl={EMOJIBASE_ADDRESS}
      onEmojiSelect={({ emoji }) => onPick(emoji)}
      resolveEmojiData={resolveEmojiData}
    >
      <div className="flex items-center gap-2">
        <EmojiPicker.Search
          aria-label="Search emoji"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          placeholder="Search emoji"
        />
        <EmojiPicker.SkinToneSelector className="flex size-8 shrink-0 items-center justify-center rounded-md text-lg hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />
      </div>
      {recent.length > 0 ? (
        <fieldset aria-labelledby={recentId} className="grid min-w-0 gap-1">
          <span
            className="px-1 text-xs font-medium text-muted-foreground"
            id={recentId}
          >
            Recently used
          </span>
          <div className="flex flex-wrap">
            {recent.map((emoji) => (
              <button
                aria-label={emoji}
                className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                key={emoji}
                onClick={() => onPick(emoji)}
                type="button"
              >
                {emoji}
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}
      <EmojiPicker.Viewport className="relative min-h-0 flex-1 outline-none">
        {failed ? (
          <p
            className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-destructive"
            role="alert"
          >
            Couldn't load the emoji. Close this and try again in a moment.
          </p>
        ) : (
          <EmojiPicker.Loading className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            Loading emoji…
          </EmojiPicker.Loading>
        )}
        <EmojiPicker.Empty className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
          No emoji match your search.
        </EmojiPicker.Empty>
        <EmojiPicker.List
          className="select-none pb-1"
          components={{ CategoryHeader, Emoji }}
        />
      </EmojiPicker.Viewport>
    </EmojiPicker.Root>
  );
}

function CategoryHeader({
  category,
  ...props
}: EmojiPickerListCategoryHeaderProps) {
  return (
    <div
      className="bg-popover px-1 pt-2 pb-1 text-xs font-medium text-muted-foreground"
      {...props}
    >
      {category.label}
    </div>
  );
}

function Emoji({ emoji, ...props }: EmojiPickerListEmojiProps) {
  return (
    <button
      className="flex size-8 items-center justify-center rounded-md text-lg data-active:bg-muted"
      {...props}
    >
      {emoji.emoji}
    </button>
  );
}

/** How many emoji "Recently used" keeps. */
const RECENT_EMOJI = 8;

const RECENT_KEY_PREFIX = "openbot:recent-emoji:";

/** The emoji a person picked last on this device, newest first. None when storage can't be read. */
function readRecentEmoji(userId: string | undefined): string[] {
  if (!userId) return [];
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(RECENT_KEY_PREFIX + userId) ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (emoji): emoji is string =>
              typeof emoji === "string" && emoji.length > 0,
          )
          .slice(0, RECENT_EMOJI)
      : [];
  } catch {
    return [];
  }
}

/** Puts `emoji` first in the person's recent emoji, and returns the list as it now is. */
function rememberEmoji(
  userId: string | undefined,
  recent: readonly string[],
  emoji: string,
): string[] {
  const next = [emoji, ...recent.filter((kept) => kept !== emoji)].slice(
    0,
    RECENT_EMOJI,
  );
  if (!userId) return next;
  try {
    window.localStorage.setItem(
      RECENT_KEY_PREFIX + userId,
      JSON.stringify(next),
    );
  } catch {
    // Not remembered past this page.
  }
  return next;
}
