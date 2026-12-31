import { type KeyboardEvent, memo, type ReactNode, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ListIcon } from "./icons";
import { type ListRow, rowFinish } from "./rows";

/** Which section a row is drawn in. */
export type Group = "pinned" | "review" | "rest";

/** What a row's tools and menu can do. Each acts on the row it was asked from. */
export type RowActions = {
  open: (row: ListRow) => void;
  togglePin: (row: ListRow) => void;
  rename: (row: ListRow) => void;
  options: (row: ListRow) => void;
  archive: (row: ListRow) => void;
  remove: (row: ListRow) => void;
  /** Move a pinned row up (-1) or down (1) among the pins shown. */
  shift: (row: ListRow, delta: -1 | 1) => void;
};

/**
 * Something drawn around each row, such as a phone's swipe. It gets the row, which subthread it is
 * (its id, which a swipe keeps across renders, and its title, which names the action), whether it is
 * pinned and a way to pin or unpin it; the row keeps its menu and every other change. A wrapped pinned
 * row still moves by dragging and with Alt+Up/Down.
 */
export type WrapRow = (
  row: ReactNode,
  actions: {
    id: string;
    title: string;
    pinned: boolean;
    togglePin: () => void;
  },
) => ReactNode;

/**
 * ONE SUBTHREAD IN THE LIST. A button that opens it, its title on one line, then what it's doing:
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
  mentions,
  working,
  draft,
  botName,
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
  /** How many messages mentioned the person since they read it: the row's one count. */
  mentions: number;
  working: boolean;
  draft: boolean;
  /** Its Bot's name, said at Home where every Bot's subthreads are listed together. */
  botName: string | undefined;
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
  const flag = draft && !pinned && !current && !unread && mentions === 0;
  const name = [
    row.title,
    botName ?? "",
    unread ? "Unread" : "",
    mentions > 0
      ? `${mentions} ${mentions === 1 ? "mention" : "mentions"}`
      : "",
    pinned ? "Pinned" : "",
    working ? "Working" : "",
    flag ? "Draft" : "",
  ]
    .filter(Boolean)
    .join(", ");

  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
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
      <button
        aria-current={current ? "page" : undefined}
        aria-keyshortcuts={canMove ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
        aria-label={name}
        className={unread ? "is-unread" : undefined}
        data-driver={row.driver}
        data-ref={row.id}
        data-topic=""
        onClick={() => actions.open(row)}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu(true);
        }}
        onKeyDown={keys}
        title={name}
        type="button"
      >
        <span className="topic-title" dir="auto">
          {row.title}
        </span>
        {working && !flag ? (
          <span aria-hidden="true" className="working-mark">
            <span className="typing-dot" />
            <span className="typing-dot" />
            <span className="typing-dot" />
          </span>
        ) : null}
        {flag || unread || mentions > 0 ? (
          <span
            aria-hidden="true"
            className="row-flag"
            title={flag ? "Draft" : undefined}
          >
            {flag ? <ListIcon.draft /> : null}
            {/* A mention's count stands in the unread dot's place: only a mention gets a count. */}
            {mentions > 0 ? (
              <span className="mention-count" data-count={mentions}>
                {mentions}
              </span>
            ) : unread ? (
              <span className="unread-dot" />
            ) : null}
          </span>
        ) : null}
      </button>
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
            <DropdownMenuItem onClick={() => actions.open(row)}>
              <ListIcon.open />
              Open subthread
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => actions.togglePin(row)}>
              <ListIcon.pin />
              {pinned ? "Unpin" : "Pin"}
            </DropdownMenuItem>
            {row.channel.canRename ? (
              <DropdownMenuItem onClick={() => actions.rename(row)}>
                <ListIcon.draft />
                Rename
              </DropdownMenuItem>
            ) : null}
            {group === "pinned" && canMove && index > 0 ? (
              <DropdownMenuItem onClick={() => actions.shift(row, -1)}>
                <ListIcon.up />
                Move up
              </DropdownMenuItem>
            ) : null}
            {group === "pinned" && canMove && index + 1 < pins ? (
              <DropdownMenuItem onClick={() => actions.shift(row, 1)}>
                <ListIcon.down />
                Move down
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => actions.options(row)}>
              <ListIcon.more />
              All subthread options
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {archive ? (
              <DropdownMenuItem
                data-action="archive"
                onClick={() => actions.archive(row)}
              >
                {row.archived ? <ListIcon.unarchive /> : <ListIcon.archive />}
                {row.archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() => actions.remove(row)}
              variant="destructive"
            >
              <ListIcon.remove />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
      </div>
    </div>
  );
});
