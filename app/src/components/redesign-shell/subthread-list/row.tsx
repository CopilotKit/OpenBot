import {
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useState,
} from "react";
import { Link } from "@tanstack/react-router";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { conversationEndingsOf } from "@/lib/channels/delete";
import { ownsConversation } from "@/lib/channels/owner";
import { countSaid } from "@/lib/channels/unread";
import { isUnmodifiedClick } from "@/lib/link-clicks";
import { ATTENTION_WORDS } from "@/lib/sidebar-layout/review-waits";
import {
  type Attention,
  inReview,
} from "@/lib/sidebar-layout/subthread-sections";
import type { FROM_HOME } from "../shell-state";
import { ListIcon } from "./icons";
import { type ListRow, rowFinish } from "./rows";

/** Which section a row is drawn in. */
export type Group = "pinned" | "review" | "rest";

/**
 * Where a row goes: its conversation's own address, with the list it was opened from. The row is a
 * link to it, so it opens in a new tab or window, and its address copies, as any link's does.
 */
export type RowAddress = {
  to: "/channel/$channelId" | "/group/$channelId";
  params: { channelId: string };
  state?: typeof FROM_HOME;
};

/** What a row's tools and menu can do. Each acts on the row it was asked from. */
export type RowActions = {
  /** Its address, which the row links to. */
  address: (row: ListRow) => RowAddress;
  /** Open it here: its address, then what leaving the list does (a phone's panel closes). */
  open: (row: ListRow) => void;
  /** What leaving the list does, after the row's link was followed here. */
  followed: (row: ListRow) => void;
  togglePin: (row: ListRow) => void;
  rename: (row: ListRow) => void;
  options: (row: ListRow) => void;
  archive: (row: ListRow) => void;
  remove: (row: ListRow) => void;
  /** Whether Move to… is offered for it (`maySubthreadMove`), and opening its dialog. */
  canMoveTo?: (row: ListRow) => boolean;
  moveTo?: (row: ListRow) => void;
  /** Leave a conversation somebody else started, after asking. */
  leave: (row: ListRow) => void;
  /** Move a pinned row up (-1) or down (1) among the pins shown. */
  shift: (row: ListRow, delta: -1 | 1) => void;
  /** Dismiss from review and Restore to review, where the server offers them (it serves Inbox). */
  dismiss?: (row: ListRow) => void;
  restore?: (row: ListRow) => void;
};

/** The mark a row draws for what it waits on, as the design's `attention` table draws it. */
const WAIT_MARK: Record<Attention, (typeof ListIcon)[keyof typeof ListIcon]> = {
  approval: ListIcon.approvalMark,
  input: ListIcon.replyMark,
  error: ListIcon.attentionInfo,
  offline: ListIcon.attentionInfo,
  paused: ListIcon.paused,
};

/** One of a row's options: its menu's item anywhere, a phone sheet's item when held on a phone. */
export type RowOption = {
  /** Lasting name: `open` is Open subthread, which a phone's preview draws as the subthread itself. */
  key:
    | "open"
    | "pin"
    | "rename"
    | "dismiss"
    | "restore"
    | "move"
    | "up"
    | "down"
    | "options"
    | "archive"
    | "remove"
    | "leave";
  icon: ReactNode;
  label: string;
  run: () => void;
  /** Delete. */
  danger?: boolean;
  /** A line goes before it. */
  ruleBefore?: boolean;
};

/**
 * Whether somebody else owns the conversation (`ownsConversation`: who started it, until somebody
 * else is made its owner). Unknown, from a server that says neither, keeps today's menu.
 */
export function ownedByOther(row: ListRow): boolean {
  return ownsConversation(row.channel) === false;
}

/**
 * Whether Leave is in its menu: for anybody in a conversation somebody else owns, and for the owner
 * of a shared conversation, whose Leave asks first and, while others are in it, says to make somebody
 * else the owner (LeaveConversationDialog). Slack, Google Chat and Teams all offer the owner Leave
 * beside Delete.
 */
export function offersLeave(row: ListRow): boolean {
  return conversationEndingsOf(row.channel).leave;
}

/**
 * Whether Delete is in its menu: never on a main chat, and never for somebody who doesn't own it
 * (Leave says plainly what that does). In a shared conversation its owner's Delete, like anybody's,
 * takes only them out: the others keep it (deleteConversation). Nobody deletes a shared conversation
 * for everyone in it. Both ask the one rule every menu asks (`conversationEndingsOf`).
 */
function offersDelete(row: ListRow): boolean {
  return conversationEndingsOf(row.channel).delete;
}

/** A row's options, in its menu's order: the one list the menu and a phone's preview both draw. */
export function rowOptions({
  row,
  group,
  index,
  pins,
  canMove,
  archive,
  actions,
}: {
  row: ListRow;
  group: Group;
  index: number;
  pins: number;
  canMove: boolean;
  archive: boolean;
  actions: RowActions;
}): RowOption[] {
  const options: (RowOption | false)[] = [
    {
      key: "open",
      icon: <ListIcon.open />,
      label: "Open subthread",
      run: () => actions.open(row),
    },
    {
      key: "pin",
      icon: <ListIcon.pin />,
      label: row.pinned ? "Unpin" : "Pin",
      run: () => actions.togglePin(row),
    },
    ownsConversation(row.channel) === true && {
      key: "rename",
      icon: <ListIcon.draft />,
      label: "Rename",
      run: () => actions.rename(row),
    },
    inReview(row) &&
      actions.dismiss !== undefined && {
        key: "dismiss",
        icon: <ListIcon.close />,
        label: "Dismiss from review",
        run: () => {
          actions.dismiss?.(row);
        },
      },
    !inReview(row) &&
      row.dismissed === true &&
      actions.restore !== undefined && {
        key: "restore",
        icon: <ListIcon.restore />,
        label: "Restore to review",
        run: () => {
          actions.restore?.(row);
        },
      },
    // Move to… another Bot: a subthread the person drives, alone with its Bot and idle (P:9558).
    actions.moveTo !== undefined &&
      actions.canMoveTo?.(row) === true && {
        key: "move",
        icon: <ListIcon.disclose />,
        label: "Move to…",
        run: () => actions.moveTo?.(row),
      },
    group === "pinned" &&
      canMove &&
      index > 0 && {
        key: "up",
        icon: <ListIcon.up />,
        label: "Move up",
        run: () => actions.shift(row, -1),
      },
    group === "pinned" &&
      canMove &&
      index + 1 < pins && {
        key: "down",
        icon: <ListIcon.down />,
        label: "Move down",
        run: () => actions.shift(row, 1),
      },
    {
      key: "options",
      icon: <ListIcon.more />,
      label: "All subthread options",
      run: () => actions.options(row),
    },
    archive && {
      key: "archive",
      icon: row.archived ? <ListIcon.unarchive /> : <ListIcon.archive />,
      label: row.archived ? "Unarchive" : "Archive",
      run: () => actions.archive(row),
      ruleBefore: true,
    },
    // Leave, asking first (the design's row and Subthread options menus for a group somebody else
    // owns), and for a shared conversation's owner beside Delete.
    offersLeave(row) && {
      key: "leave",
      icon: <ListIcon.leave />,
      label: "Leave conversation",
      run: () => actions.leave(row),
      danger: true,
      ruleBefore: !archive,
    },
    offersDelete(row) && {
      key: "remove",
      icon: <ListIcon.remove />,
      // One Delete for every conversation: in a shared one it takes only the person out.
      label: "Delete",
      run: () => actions.remove(row),
      danger: true,
      ruleBefore: !archive && !offersLeave(row),
    },
  ];
  return options.filter((option): option is RowOption => option !== false);
}

/**
 * What holding a row on a phone shows above its options (redesign-phone's PhoneRowPreview): the
 * Bot that owns it, where it stands, its title and its latest words. Worked out when asked, since
 * it reads the row's saved draft.
 */
export type RowPreview = {
  /** Its Bot; seed null with no record of it, drawn as the neutral orb. */
  bot: { name: string; seed: string | null; finish: string | null };
  status?: string;
  title: string;
  text: string;
  byYou: boolean;
  open: () => void;
  options: RowOption[];
};

/**
 * Something drawn around each row, such as a phone's swipe. It gets the row, which subthread it is
 * (its id, which a swipe keeps across renders, and its title, which names the action), whether it is
 * pinned and a way to pin or unpin it, and its preview with its options for a long press; the row
 * keeps its menu and every other change. A wrapped pinned row still moves by dragging and with
 * Alt+Up/Down.
 */
export type WrapRow = (
  row: ReactNode,
  actions: {
    id: string;
    title: string;
    pinned: boolean;
    togglePin: () => void;
    preview: () => RowPreview;
  },
) => ReactNode;

/**
 * Whether a row draws its Bot's name on a second line. Only where the list mixes Bots (Home): a
 * Bot's own list names its Bot above it. There, always on a phone, as the design's phone list of every
 * Bot draws it; on a wider screen, when the person chose Detailed for the Conversation list
 * (Settings > General), as today's detailed rows drew the Bot's name with the title. Compact, where
 * everybody starts, is the design's one-line row.
 */
export function drawsBotLine({
  home,
  phone,
  view,
}: {
  home: boolean;
  phone: boolean;
  view: "compact" | "detailed";
}): boolean {
  return home && (phone || view === "detailed");
}

/**
 * ONE SUBTHREAD IN THE LIST. A link that opens it, its title on one line, then what it's doing:
 * typing dots while a Bot works, a flag (what it waits on, or a draft), a dot while unread. Options
 * and Pin sit over the end of the row, shown on hover or focus; the same menu opens on a right-click,
 * the menu key or Shift+F10. A pinned row moves with Alt+Up and Alt+Down, and by dragging.
 */
export const SubthreadRowView = memo(function SubthreadRowView({
  row,
  group,
  index,
  pins,
  canMove,
  current,
  unread,
  mentions = 0,
  working,
  status,
  draft,
  botName,
  botLine = false,
  emphasis = "thread",
  seed,
  finish,
  archive,
  actions,
}: {
  row: ListRow;
  group: Group;
  /** Its place among the pins shown, and how many are shown, for a pinned row. */
  index: number;
  pins: number;
  canMove: boolean;
  /** The open subthread. */
  current: boolean;
  unread: boolean;
  /** How many messages @mentioned the person since they last read it, drawn as a count. */
  mentions?: number;
  working: boolean;
  /**
   * What the working row is on, said with it ("Waiting on Research", "Waiting on another Bot",
   * "Running a routine"); "Working" when not given.
   */
  status?: string | null;
  draft: boolean;
  /** Its Bot's name, said at Home where every Bot's subthreads are listed together. */
  botName: string | undefined;
  /**
   * Draw the Bot's name on a second line under the title, with what the row waits on or its draft
   * ("Atlas · Needs a reply"), as the design's phone list of every Bot does.
   */
  botLine?: boolean;
  /**
   * Which of the two lines stands out where `botLine` draws both (the person's Message list emphasis):
   * `thread`, the title, as the design draws it; `agent`, the Bot's name.
   */
  emphasis?: "agent" | "thread";
  /** Its Bot's seed, for the Bot's finish: its open fill and unread dot. */
  seed: string | undefined;
  /** Its Bot's saved finish, which wins over its seed's. */
  finish: string | null | undefined;
  /** Whether archive is offered (the server keeps the person's own order). */
  archive: boolean;
  actions: RowActions;
}) {
  const [menu, setMenu] = useState(false);
  const pinned = row.pinned;
  // What it waits on the person for, with what is asked ("Needs a reply", the question): the mark
  // stands in for the working dots and the draft flag, as the design's does.
  const waiting = row.wait && !row.dismissed ? row.wait : undefined;
  // The conversation can report an approval or question before Inbox has its details.
  const mark =
    waiting?.attention ?? (inReview(row) ? row.attention : undefined);
  const Mark = mark ? WAIT_MARK[mark] : undefined;
  const flag = draft && !pinned && !current && !unread && !mentions && !mark;
  const dismissable = inReview(row) && actions.dismiss !== undefined;
  // Keep the phone's visible title and Bot line together in the name a person can speak.
  const secondLine =
    botLine && botName
      ? [botName, mark ? ATTENTION_WORDS[mark] : draft ? "Draft" : ""]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  const name = [
    row.title,
    secondLine ?? botName ?? "",
    unread ? "Unread" : "",
    mentions ? `${mentions} ${mentions === 1 ? "mention" : "mentions"}` : "",
    pinned ? "Pinned" : "",
    mark && !secondLine ? ATTENTION_WORDS[mark] : "",
    waiting?.lead.title ?? "",
    working && !mark ? (status ?? "Working") : "",
    flag && !secondLine ? "Draft" : "",
  ]
    .filter(Boolean)
    .join(", ");

  const keys = (event: KeyboardEvent<HTMLAnchorElement>) => {
    if (
      (event.key === "F10" && event.shiftKey) ||
      event.key === "ContextMenu"
    ) {
      event.preventDefault();
      setMenu(true);
      return;
    }
    if (
      canMove &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      event.preventDefault();
      event.stopPropagation();
      actions.shift(row, event.key === "ArrowDown" ? 1 : -1);
    }
  };

  return (
    <div
      className="railItem"
      data-chat-key={row.id}
      data-group={group}
      data-pinned={pinned ? "" : undefined}
      {...rowFinish(seed, finish)}
    >
      {canMove ? (
        <span aria-hidden="true" className="pin-grip" title="Drag to reorder">
          <ListIcon.grip />
        </span>
      ) : null}
      {/*
       * A link to the subthread, as every row that opens a page is (`rowLinks` in the shell's
       * guard): a press opens it here, and Cmd/Ctrl-click, a middle click and the browser's own
       * "Open link in new tab" and "Copy link" work as on any link. The router follows a plain
       * press in place and leaves a modified one to the browser.
       */}
      <Link
        {...actions.address(row)}
        aria-current={current ? "page" : undefined}
        aria-keyshortcuts={canMove ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
        aria-label={name}
        className={unread ? "is-unread" : undefined}
        data-driver={row.driver}
        data-emphasis={secondLine ? emphasis : undefined}
        data-ref={row.id}
        data-state-key={mark}
        data-topic=""
        // A pinned row moves by dragging it, which a link's own drag would take over.
        draggable={false}
        onClick={(event) => {
          if (isUnmodifiedClick(event)) actions.followed(row);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu(true);
        }}
        onKeyDown={keys}
        title={name}
      >
        {secondLine ? (
          // The design's phone row (prototype chatRow): the title, and under it the Bot's name with
          // what the row waits on, or Draft; a working row's dots say the rest.
          <span className="topic-text">
            <span className="topic-title" dir="auto">
              {row.title}
            </span>{" "}
            <small aria-hidden="true" className="topic-bot" dir="auto">
              {secondLine}
            </small>
          </span>
        ) : (
          <span className="topic-title" dir="auto">
            {row.title}
          </span>
        )}
        {working && !flag && !mark ? (
          <span
            aria-hidden="true"
            className="working-mark"
            title={status ?? "Working"}
          >
            <span className="typing-dot" />
            <span className="typing-dot" />
            <span className="typing-dot" />
          </span>
        ) : null}
        {Mark || flag || unread || mentions ? (
          <span
            aria-hidden="true"
            className="row-flag"
            title={mark ? ATTENTION_WORDS[mark] : flag ? "Draft" : undefined}
          >
            {Mark ? <Mark /> : null}
            {flag ? <ListIcon.draft /> : null}
            {mentions ? (
              <span
                className="mention-count"
                data-mentions={mentions}
                data-shown-count={countSaid(mentions)}
              />
            ) : unread ? (
              <span className="unread-dot" />
            ) : null}
          </span>
        ) : null}
      </Link>
      <div className="row-tools">
        <DropdownMenu modal={false} onOpenChange={setMenu} open={menu}>
          <DropdownMenuTrigger
            aria-label={`Options for ${row.title}`}
            data-row-menu=""
            render={<button type="button" />}
            title="Subthread options"
          >
            <ListIcon.more aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="row-menu">
            {rowOptions({
              row,
              group,
              index,
              pins,
              canMove,
              archive,
              actions,
            }).map((option) => (
              <Fragment key={option.key}>
                {option.ruleBefore ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  data-action={option.key}
                  onClick={option.run}
                  variant={option.danger ? "destructive" : undefined}
                >
                  {option.icon}
                  {option.label}
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {dismissable ? (
          // In For review the end slot dismisses it, where Pin is on every other row.
          <button
            aria-label={`Dismiss ${row.title} from review`}
            className="chat-dismiss"
            data-row-dismiss=""
            onClick={() => actions.dismiss?.(row)}
            title="Dismiss from review"
            type="button"
          >
            <ListIcon.close aria-hidden="true" />
          </button>
        ) : (
          <button
            aria-label={`${pinned ? "Unpin" : "Pin"} ${row.title}`}
            className="pin-shortcut"
            data-row-pin=""
            onClick={() => actions.togglePin(row)}
            title={pinned ? "Unpin" : "Pin"}
            type="button"
          >
            <ListIcon.pin aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
});
