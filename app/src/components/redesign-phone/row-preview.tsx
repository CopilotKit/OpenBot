import { Drawer } from "@base-ui/react/drawer";
import {
  type ComponentPropsWithoutRef,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconArrowUpRight, IconX } from "@/components/icons";
import { cn } from "@/lib/utils";
import { PhoneSheet } from "./phone-sheet";

/**
 * WHAT HOLDING A SUBTHREAD'S ROW SHOWS ON A PHONE: its options, with a preview of it on top.
 *
 * The prototype's phoneGestures.preview (20511-20534), scene `chatopts`. The row's options sheet
 * (the same options as the row's menu anywhere else) opens with:
 *
 * - in its header, the Bot that owns the subthread (its 22px orb, in its saved finish, and its name)
 *   and where it stands ("Draft", what it needs, what it's doing, or when it last moved);
 * - first, the subthread itself: its title (two lines at most) and its latest words (three lines, the
 *   first 600 characters; "You · " first when the person said them), as a button that opens it.
 *
 * The preview never visits the subthread: showing it reads nothing and marks nothing read. Only the
 * button opens it, through the same path as a tap on the row.
 *
 * A row's SwipeRow calls its `onPreview(anchor)` on a long press, the ContextMenu key or Shift+F10;
 * the caller opens this with that anchor, and focus goes back to it when the sheet closes.
 */

/** The most of the latest words a preview shows (characters). */
export const PREVIEW_TEXT_MAX = 600;

export type PhoneRowPreviewProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The row that was held: focus goes back to it when the sheet closes. */
  anchor: HTMLElement | null;
  /** The Bot that owns the subthread, drawn in the finish it saved (`finish`, null for none). */
  /** The row's Bot; a null seed (no record of it) is drawn as the neutral orb. */
  bot: { name: string; seed: string | null; finish: string | null };
  /** Where it stands: "Draft", what it needs from the person, what it's doing, or a time. */
  status?: string;
  /** The subthread's title. */
  title: string;
  /** Its latest words: the person's draft, else the open question or approval, else the last message. */
  text: string;
  /** The person said `text` themselves (not a draft): "You · " goes first. */
  byYou?: boolean;
  /** Open the subthread, the way a tap on its row does. */
  onOpen: () => void;
  /** The row's options: PhoneSheetItem and PhoneSheetRule. */
  children?: ReactNode;
};

export function PhoneRowPreview({
  open,
  onOpenChange,
  anchor,
  bot,
  status,
  title,
  text,
  byYou = false,
  onOpen,
  children,
}: PhoneRowPreviewProps) {
  const back = useRef<HTMLElement | null>(null);
  back.current = anchor;
  const peekText = useId();
  const body = useRef<HTMLDivElement | null>(null);

  // Each preview opens at its top.
  useEffect(() => {
    if (open) body.current?.closest(".phone-sheet")?.scrollTo({ top: 0 });
  }, [open]);

  const words = `${byYou ? "You · " : ""}${text.slice(0, PREVIEW_TEXT_MAX)}`;
  return (
    <PhoneSheet
      actions={
        <Drawer.Close
          aria-label="Close"
          className="phone-preview-close"
          data-phone-preview-close=""
        >
          <IconX aria-hidden />
        </Drawer.Close>
      }
      className="phone-row-preview"
      finalFocus={back}
      header={
        <div className="phone-preview-owner" data-phone-preview-owner="">
          <BotOrb
            finish={bot.finish}
            name={bot.name}
            seed={bot.seed}
            size={22}
          />
          <span className="phone-preview-bot">
            <bdi>{bot.name}</bdi>
          </span>
          {status ? <small>{status}</small> : null}
        </div>
      }
      kind="menu"
      onOpenChange={onOpenChange}
      open={open}
      title={`${bot.name} · Subthread options`}
    >
      <div className="phone-preview-body" ref={body}>
        <button
          aria-describedby={peekText}
          aria-label={`Open subthread, ${title}`}
          className="phone-sheet-item phone-preview-open"
          data-phone-preview-open=""
          onClick={() => {
            onOpenChange(false);
            onOpen();
          }}
          type="button"
        >
          <span>
            <b dir="auto">{title}</b>
            <em dir="auto" id={peekText}>
              {words}
            </em>
          </span>
          <IconArrowUpRight aria-hidden />
        </button>
        {children}
      </div>
    </PhoneSheet>
  );
}

/** One option in a phone sheet: an icon and its words, 50px tall. `tone="danger"` for Delete. */
export function PhoneSheetItem({
  icon,
  children,
  tone,
  className,
  ...props
}: ComponentPropsWithoutRef<"button"> & {
  icon?: ReactNode;
  tone?: "danger";
}) {
  return (
    <button
      className={cn("phone-sheet-item", className)}
      data-tone={tone}
      type="button"
      {...props}
    >
      {icon}
      <b>{children}</b>
    </button>
  );
}

/** The line between groups of options in a phone sheet. */
export function PhoneSheetRule() {
  return <hr className="phone-sheet-rule" />;
}
