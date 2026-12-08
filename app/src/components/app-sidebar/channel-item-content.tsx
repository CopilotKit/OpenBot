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
 * the title, then the pin and the unread dot at the right. It draws no Bot name, and says it to a
 * screen reader.
 *
 * A conversation with something new in it, unread, has its title in bold, and its Bot's orb is
 * bolded too (`BotOrb`'s state `waiting`), as a Bot waiting on the person is in the Bots panel. Where
 * there is no lone orb to bold (a group's avatar, a face, a row under its Bot with no avatar),
 * the row ends in the unread dot instead. The dot has a place of its own at the row's end, kept
 * empty on such a row with nothing unread, so every row's dot is in one column, and the pin and the
 * age line up before it. The pin used to come after the dot, and on a pinned row pushed it out of
 * the column. A row whose orb says it keeps no place for a dot. A row under its Bot in the Bots
 * panel, which has no orb, says it with two short arcs in the dot's color instead, coming out of its
 * title at the first letter's upper-left corner (`.waiting-arcs-left` in styles.css), and keeps no
 * place for a dot either.
 *
 * A conversation a routine spoke in last, with nothing written since (`routine`), has a small clock
 * drawn inside its Bot's orb (`BotOrb`'s `startedBy`), so a routine's conversations read apart from
 * the person's own at a glance. Like the bold rim it needs a lone orb, and draws nothing elsewhere.
 *
 * A conversation imported from another assistant has a small import mark before the pin, saying
 * where it came from on hover and to a screen reader ("Imported from ChatGPT").
 *
 * While its Bot works, the row says what the Bot is doing at the right, in place of the age and in
 * the age's muted style: `status`, or "Working" while `busy`. No line is added, so a row keeps its
 * height when a Bot starts or stops and the rows under it don't move.
 *
 * The age (the time since the conversation was last used) shows while the pointer is on the row or
 * the row has keyboard focus (`group/row` on the row's link). Where there is no hover, a touch
 * screen or the narrow window's sheet, it shows at rest. A screen reader always reads it.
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
  /** What the Bot is doing, said in place of the age. "Working" while `busy` if not given. */
  status?: string;
  unread?: boolean;
  /** Whether a routine spoke last and nobody has written since: a clock in the orb. */
  routine?: boolean;
  /** The assistant an imported conversation came from ("ChatGPT"): a small import mark before the pin. */
  importedFrom?: string;
  pinned?: boolean;
  revealing?: boolean;
  view?: ConversationView;
  /** False where the row sits under its Bot already (the Bots panel), so the orb is not said twice. */
  avatar?: boolean;
}) {
  // Whether the row's orb says it is unread: one Bot's orb, drawn (a compact row under its Bot has none).
  const oneOrb = useOneOrb(participantIds);
  const onOrb = oneOrb && (view !== "compact" || avatar);
  // Under its Bot (a compact row with no avatar), the arcs at the title's corner say it.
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
  const pin = pinned ? (
    <IconPinFilled
      className="size-3 shrink-0 text-muted-foreground"
      data-slot="pinned"
    />
  ) : null;
  const imported = importedFrom ? (
    <ImportedFromMark importedFrom={{ sourceName: importedFrom }} />
  ) : null;
  /*
   * The age is for the row a person is looking at, so with a mouse it waits for the pointer or the
   * keyboard. A touch screen (`pointer-coarse`) and the sheet below 768px (`max-md`) have no hover,
   * so there it shows at rest. Out of sight it stays readable to a screen reader (`sr-only`).
   *
   * While the Bot works, its status takes the age's place, muted like the age and always shown. The
   * age is then only said, not drawn.
   */
  const statusText = status ?? (busy ? "Working" : undefined);
  const time = statusText ? (
    <>
      <span
        className="min-w-0 max-w-2/5 shrink truncate whitespace-nowrap text-xs text-muted-foreground"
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
      className="sr-only shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground group-hover/row:not-sr-only group-focus-visible/row:not-sr-only pointer-coarse:not-sr-only max-md:not-sr-only"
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
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {avatar ? (
          <div className="shrink-0">
            <ChannelAvatar
              participantIds={participantIds}
              routine={routine}
              size={20}
              typing={busy}
              waiting={unread}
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
        {/*
         * Under its Bot, something new: the waiting arcs, at the title's upper-left corner, hung
         * from a place of no width (its `-mr-2` gives back the row's gap), so the title keeps its
         * column.
         */}
        {underItsBot && unread ? (
          <span
            aria-hidden="true"
            className="relative -mr-2 w-0 self-stretch"
            data-slot="unread-arcs"
          >
            <span className="waiting-arcs-left" />
          </span>
        ) : null}
        <span
          className={`min-w-0 flex-1 truncate text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-normal"}`}
          title={title}
        >
          {displayedTitle}
          {caret}
        </span>
        {time}
        {imported}
        {pin}
        {unreadDot}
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
          {time}
          {imported}
          {pin}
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
