import { ChannelAvatar, useOneOrb } from "@/components/channels/avatar";
import { IconPinFilled } from "@/components/icons";
import { ImportedFromMark } from "@/components/imports/imported-from";
import type { ConversationView } from "@/lib/settings/conversation-view";
import type { MessageListEmphasis } from "@/lib/settings/message-list";

/**
 * Shared by live conversations and the appearance preference previews.
 *
 * `view` picks the row's shape. Detailed (the default here) is two lines: the Bot's name and its
 * marks, then the title. Compact is one line, as Claude's sidebar lists chats: a small avatar and
 * the title, then the age and the unread dot at the right. It draws no Bot name, and says it to a
 * screen reader.
 *
 * A conversation with something new in it, unread, has its title in bold, and its Bot's orb is
 * bolded too (`BotOrb`'s state `waiting`), as a Bot waiting on the person is in the Bots panel. Where
 * there is no lone orb to bold (a group's avatar, a face, a row under its Bot with no avatar),
 * the row ends in the unread dot instead. The dot has a place of its own at the row's end, kept
 * empty on such a row with nothing unread, so every row's dot is in one column, and the age lines up
 * before it. A row whose orb says it keeps no place for a dot. A row under its Bot in the Bots
 * panel, which has no orb, says it with its bold title alone, as its Bot's bold name says it above
 * it, and keeps no place for a dot either.
 *
 * A conversation a routine spoke in last, with nothing written since (`routine`), has a small clock
 * drawn inside its Bot's orb (`BotOrb`'s `startedBy`), so a routine's conversations read apart from
 * the person's own at a glance. Like the bold rim it needs a lone orb, and draws nothing elsewhere.
 *
 * A conversation imported from another assistant has a small import mark before its age, saying
 * where it came from on hover and to a screen reader ("Imported from ChatGPT"). Before the age, not
 * after it, so an imported row's age ends in the same column as every other row's.
 *
 * While its Bot works, the row says what the Bot is doing at the right, in place of the age, in
 * `in-progress`, as the design draws it: `status`, or "Working" while `busy`. It is work under way
 * with no outcome yet, which is what that color means. No line is added, so a row keeps its height
 * when a Bot starts or stops and the rows under it don't move.
 *
 * The age (the time since the conversation was last used) is always shown, at the row's right, as
 * short as it can be said ("16h", "1d"), so the list reads as a timeline at a glance.
 *
 * A pinned conversation's pin is not in this line: it hangs on the row's corner (`ChannelPin`), so a
 * pinned row's age ends where every other row's does.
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
  routine = false,
  importedFrom,
  revealing = false,
  view = "detailed",
  avatar = true,
  detail,
}: {
  participantIds: string[];
  name: string;
  title: string;
  displayedTitle?: string;
  lastMessageAt?: string;
  emphasis: MessageListEmphasis;
  busy?: boolean;
  /** What the Bot is doing, said in place of the age. "Working" while `busy` if not given. */
  status?: string;
  unread?: boolean;
  /** Whether a routine spoke last and nobody has written since: a clock in the orb. */
  routine?: boolean;
  /** The assistant an imported conversation came from ("ChatGPT"): a small import mark before the age. */
  importedFrom?: string;
  revealing?: boolean;
  view?: ConversationView;
  /** False where the row sits under its Bot already (the Bots panel), so the orb is not said twice. */
  avatar?: boolean;
  /** Compact only: a second, muted line under the title, for a search result (the Bots search). */
  detail?: string;
}) {
  // Whether the row's orb says it is unread: one Bot's orb, drawn (a compact row under its Bot has none).
  const oneOrb = useOneOrb(participantIds);
  const onOrb = oneOrb && (view !== "compact" || avatar);
  // Under its Bot (a compact row with no avatar), the bold title alone says it.
  const underItsBot = view === "compact" && !avatar;
  const unreadDot =
    onOrb || underItsBot ? null : unread ? (
      <span
        className="size-2 shrink-0 rounded-full bg-primary"
        data-slot="unread-dot"
      />
    ) : (
      <span aria-hidden="true" className="size-2 shrink-0" />
    );
  const imported = importedFrom ? (
    <ImportedFromMark importedFrom={{ sourceName: importedFrom }} />
  ) : null;
  /*
   * While the Bot works, its status takes the age's place, in `in-progress`. The age is then only
   * said, not drawn.
   */
  const statusText = status ?? (busy ? "Working" : undefined);
  const time = statusText ? (
    <>
      <span
        className="min-w-0 max-w-2/5 shrink truncate whitespace-nowrap text-xs text-in-progress"
        data-slot="status"
        title={statusText}
      >
        {statusText}
      </span>
      {lastMessageAt ? (
        <span className="sr-only" data-slot="last-used">
          {lastMessageAt}
        </span>
      ) : null}
    </>
  ) : lastMessageAt ? (
    <span
      className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
      data-slot="last-used"
    >
      {lastMessageAt}
    </span>
  ) : null;
  const caret = revealing ? (
    <span className="ml-0.5 inline-block h-3 w-px translate-y-px bg-foreground/70 align-middle" />
  ) : null;

  if (view === "compact") {
    return (
      // A search result's avatar sits beside its title, at the top of its lines.
      <div
        className={`flex min-w-0 flex-1 gap-2 ${detail ? "items-start" : "items-center"}`}
      >
        {avatar ? (
          <div className="shrink-0">
            <ChannelAvatar
              participantIds={participantIds}
              routine={routine}
              size={24}
              typing={busy}
              waiting={unread}
            />
          </div>
        ) : null}
        {/*
         * Not drawn, but read out: the orb is hidden from a screen reader, so without this every row
         * is a title and a time with no Bot. Under its Bot (no avatar) the Bot is said already, and
         * a search result's second line says it too.
         */}
        {avatar && !detail ? (
          <span className="sr-only" data-slot="bot-name">{`${name}, `}</span>
        ) : null}
        {detail ? (
          /*
           * A search result's lines under its title, the full width of the row: its Bot and where
           * the search was found in it, on up to two lines so the words found are in sight in a
           * narrow panel. The age and the marks stay on the title's line. Only a search result has
           * them; every other compact row stays one line.
           */
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <span
                className={`min-w-0 flex-1 truncate text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`}
                title={title}
              >
                {displayedTitle}
                {caret}
              </span>
              {imported}
              {time}
              {unreadDot}
            </span>
            <span
              className="line-clamp-2 min-w-0 break-words text-xs text-muted-foreground"
              data-slot="conversation-detail"
              title={detail}
            >
              {detail}
            </span>
          </span>
        ) : (
          <>
            <span
              className={`min-w-0 flex-1 truncate text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`}
              title={title}
            >
              {displayedTitle}
              {caret}
            </span>
            {imported}
            {time}
            {unreadDot}
          </>
        )}
      </div>
    );
  }

  const primaryText = `text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`;
  const secondaryText = "text-xs text-muted-foreground";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="shrink-0">
        <ChannelAvatar
          participantIds={participantIds}
          routine={routine}
          size={32}
          typing={busy}
          waiting={unread}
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
          {imported}
          {time}
          {unreadDot}
        </div>
        <div
          className={`mt-px truncate ${emphasis === "thread" ? primaryText : secondaryText}`}
          title={title}
        >
          {displayedTitle}
          {caret}
        </div>
      </div>
    </div>
  );
}

/**
 * A pinned conversation's pin, on its row's top-right corner and half outside it, as the design
 * draws it (Figma's Conversations sidebar item): a 12px pin in a 16px place, 6px above the row and
 * 5.5px past its right edge, in the muted text's color. Out of the row's line, so a pinned row's age
 * ends where every other row's does; drawn beside the row's link rather than in it, since the link
 * clips what it paints to its own box (`content-visibility`). The row's parent places it
 * (`relative`). It takes no pointer, so a press on it is the row's.
 */
export function ChannelPin() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute -top-1.5 -right-[5.5px] flex size-4 items-center justify-center"
      data-slot="pinned"
    >
      <IconPinFilled className="size-3 text-muted-foreground" />
    </span>
  );
}
