import { IconPinFilled } from "@/components/icons";
import { ChannelAvatar } from "@/components/channels/avatar";
import type { ConversationView } from "@/lib/settings/conversation-view";
import type { MessageListEmphasis } from "@/lib/settings/message-list";

/**
 * Shared by live conversations and the appearance preference previews.
 *
 * `view` picks the row's shape. Detailed (the default here) is two lines: the Bot's name and its
 * marks, then the title. Compact is one line, as Claude's sidebar lists chats: a small avatar and
 * the title, then the unread dot and the pin at the right. It draws no Bot name, and says it to a
 * screen reader.
 *
 * While its Bot works, a row gets one more line under its text: the Bot's live status, muted, as
 * the Grok Bot app lists a Bot under its name. The status is `status`, or "Working" while `busy`.
 *
 * The time since the conversation was last used shows only while the pointer is on the row or the
 * row has keyboard focus (`group/row` on the row's link). At rest a screen reader still reads it.
 */
export function ChannelItemContent({
  participantIds,
  name,
  title,
  displayedTitle = title,
  lastMessageAt,
  emphasis,
  busy = false,
  status,
  unread = false,
  pinned = false,
  revealing = false,
  view = "detailed",
  avatar = true,
}: {
  participantIds: string[];
  name: string;
  title: string;
  displayedTitle?: string;
  lastMessageAt?: string;
  emphasis: MessageListEmphasis;
  busy?: boolean;
  /** What the Bot is doing, said under the row's text. "Working" while `busy` if not given. */
  status?: string;
  unread?: boolean;
  pinned?: boolean;
  revealing?: boolean;
  view?: ConversationView;
  /** False where the row sits under its Bot already (the Bots panel), so the orb is not said twice. */
  avatar?: boolean;
}) {
  const unreadDot = unread ? (
    <span
      className="size-2 shrink-0 rounded-full bg-primary"
      data-slot="unread-dot"
    />
  ) : null;
  const pin = pinned ? (
    <IconPinFilled
      className="size-3 shrink-0 text-muted-foreground/70"
      data-slot="pinned"
    />
  ) : null;
  /*
   * The age is for the row a person is looking at, so it waits for the pointer or the keyboard. Out
   * of sight it stays in the accessibility tree (`sr-only`), so a screen reader still says it.
   */
  const time = lastMessageAt ? (
    <span
      className="sr-only shrink-0 whitespace-nowrap text-[12px] leading-4 text-muted-foreground/70 group-hover/row:not-sr-only group-focus-visible/row:not-sr-only"
      data-slot="last-used"
    >
      {lastMessageAt}
    </span>
  ) : null;
  /*
   * The Bot's live state, a muted line of its own under the text. The orb moves as well, so the
   * line stays quiet: no color, no weight.
   */
  const statusText = status ?? (busy ? "Working" : undefined);
  const statusLine = statusText ? (
    <div
      className="mt-px truncate text-[12px] leading-4 text-muted-foreground"
      data-slot="status"
      title={statusText}
    >
      {statusText}
    </div>
  ) : null;
  const caret = revealing ? (
    <span className="ml-0.5 inline-block h-3 w-px translate-y-px bg-foreground/70 align-middle" />
  ) : null;

  if (view === "compact") {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {avatar ? (
          <div className="shrink-0">
            <ChannelAvatar
              participantIds={participantIds}
              size={20}
              typing={busy}
            />
          </div>
        ) : null}
        {/*
         * Not drawn, but read out: the orb is hidden from a screen reader, so without this every row
         * is a title and a time with no Bot. Under its Bot (no avatar) the Bot is said already.
         */}
        {avatar ? (
          <span className="sr-only" data-slot="bot-name">{`${name}, `}</span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div
            className={`truncate text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-normal"}`}
            title={title}
          >
            {displayedTitle}
            {caret}
          </div>
          {statusLine}
        </div>
        {time}
        {unreadDot}
        {pin}
      </div>
    );
  }

  const primaryText = `text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`;
  const secondaryText = "text-[12px] leading-4 text-muted-foreground";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="shrink-0">
        <ChannelAvatar
          participantIds={participantIds}
          size={32}
          typing={busy}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={`min-w-0 flex-1 truncate ${emphasis === "agent" ? primaryText : secondaryText}`}
            title={name}
          >
            {name}
          </span>
          {time}
          {unreadDot}
          {pin}
        </div>
        <div
          className={`mt-px truncate ${emphasis === "thread" ? primaryText : secondaryText}`}
          title={title}
        >
          {displayedTitle}
          {caret}
        </div>
        {statusLine}
      </div>
    </div>
  );
}
