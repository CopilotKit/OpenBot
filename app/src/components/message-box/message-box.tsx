import type * as React from "react";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type ComposerMenuRow,
  messageOptionsTitle,
} from "@/components/channels/composer/message-options";
import {
  IconArrowUp,
  IconFile,
  IconPlayerStopFilled,
  IconPlus,
  IconX,
} from "@/components/icons";
import { PhoneSheet } from "@/components/redesign-phone/phone-sheet";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MESSAGE_PROMPT } from "@/lib/channels/message-box-words";
import { cn } from "@/lib/utils";
import { useBoxMotion } from "./use-box-motion";
import { useUnderlap } from "./use-underlap";

/*
 * THE NEW DESIGN'S MESSAGE BOX, as parts a screen builds with: the stack and its glass, Send, a quick
 * reply and the + menu. Drawn only under the `redesign` switch; its whole look is in
 * message-box.css, keyed on the `data-slot`s here, so today's design never sees it.
 *
 * ONE GLASS. The stack draws one non-interactive layer under everything in it (a question above the
 * box, and the box), and only that layer filters what is behind it. Nothing inside the stack filters
 * again, and the + menu, and every menu, opens in a portal outside it: an element with a backdrop
 * filter becomes the containing block of what is fixed inside it, and a second filter inside a
 * blurred one samples nothing (Filter Effects 2, "backdrop root").
 */

/**
 * A row of the + menu under "Attach a file". The contract the main chat builds on: one shape with
 * today's box (`ComposerMenuRow`), so the row the + names (Hand back) is named by both.
 */
export type MessageBoxMenuRow = ComposerMenuRow;

const StackDock = createContext<ReactNode>(null);

/**
 * THE DECISION DOCK ON THE BOX'S GLASS (the design's `#composeStack` with `#requestDock` in it). A
 * conversation hands its dock to whichever stack it draws, the message box or the driver bar in its
 * place, and the stack draws it first, on its one glass: one blur over the dock and the box together,
 * the transcript running on under both. Drawn above the stack instead, the dock was a second opaque
 * surface, and anything above the box switches the overlap off, so the messages stopped at a hard
 * edge over it.
 */
export function MessageBoxDock({
  dock,
  children,
}: {
  dock: ReactNode;
  children: ReactNode;
}) {
  return <StackDock.Provider value={dock}>{children}</StackDock.Provider>;
}

/**
 * The stack: the glass, then what sits on it. In a conversation it also makes the transcript run on
 * under it (`useUnderlap`): the last message stays readable over a spacer as tall as the overlap.
 */
export function MessageBoxStack({
  place,
  question,
  children,
  className,
}: {
  /** A conversation's box (16px blur) or Home's (its own 13px). */
  place: "conversation" | "home";
  /** A question or request drawn on the same glass, above the box. */
  question?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const stack = useRef<HTMLDivElement>(null);
  useUnderlap(stack, place === "conversation");
  useBoxMotion(stack, place);
  const handed = useContext(StackDock);
  // The conversation's dock, first, then the box's own question: one surface over them all.
  const dock = place === "conversation" ? handed : null;
  const top = dock || question;
  return (
    <div
      // The corner the glass and the box take (message-box.css), a phone's on a phone.
      className={cn(
        place === "home"
          ? "rounded-composer-home phone:rounded-composer-home-phone"
          : "rounded-composer phone:rounded-composer-phone",
        className,
      )}
      data-place={place}
      data-question={top ? "" : undefined}
      data-slot="message-box-stack"
      ref={stack}
    >
      <div aria-hidden="true" data-slot="message-box-glass" />
      {dock}
      {question}
      {children}
    </div>
  );
}

/** A phone, or a short landscape window: where the design takes its phone measures. */
export const PHONE_QUERY =
  "(max-width: 820px), (max-width: 950px) and (max-height: 500px)";

/** Narrower than this, the box draws its words on a row of their own (the design's 456px). */
const ONE_ROW_MIN_WIDTH = 456;

/** Taller than one 24px line: the words have wrapped. */
const ONE_LINE_MAX = 25;

/**
 * Whether the box draws its words across a row of their own, above the controls, rather than between
 * them: always at Home and on a phone, in a box narrower than 456px, and once the words wrap. Once
 * they have wrapped the box keeps the two rows until it is empty again, so a line that fits again in
 * the wider row doesn't flip the box back and forth as the person types.
 */
export function useFullDraft(
  boxRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  home: boolean,
  empty: boolean,
): boolean {
  const [wrapped, setWrapped] = useState(false);
  const [narrow, setNarrow] = useState(false);
  if (empty && wrapped) setWrapped(false);
  useLayoutEffect(() => {
    if (!enabled || empty || wrapped) return;
    const editor = boxRef.current?.querySelector("[contenteditable]");
    if (editor && editor.scrollHeight > ONE_LINE_MAX) setWrapped(true);
  });
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!enabled || !box || typeof ResizeObserver === "undefined") return;
    const phone = window.matchMedia(PHONE_QUERY);
    const check = () =>
      setNarrow(phone.matches || box.offsetWidth < ONE_ROW_MIN_WIDTH);
    check();
    const sizes = new ResizeObserver(check);
    sizes.observe(box);
    phone.addEventListener("change", check);
    return () => {
      sizes.disconnect();
      phone.removeEventListener("change", check);
    };
  }, [boxRef, enabled]);
  return enabled && (home || narrow || wrapped);
}

/** The design's short placeholder, for a box too narrow for its own on one line. */
export const SHORT_PLACEHOLDER = MESSAGE_PROMPT.placeholder;

/**
 * THE PLACEHOLDER IS ONE LINE, NEVER CUT. The box's words row is one 24px line while it's empty, so a
 * placeholder wider than the row wrapped under it and was cut off at a phone's width. The design's
 * rule (its `resizeMessage`): say the box's own placeholder while it fits the row, and the short
 * "Message…" once it would wrap. Measured against the row's width as it is now, the box's own font,
 * and again whenever the box changes size, so a wider window gets the full words back.
 */
export function useFittingPlaceholder(
  boxRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  placeholder: string,
): string {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!enabled || !box) return;
    const canvas = document.createElement("canvas");
    const pen = canvas.getContext?.("2d");
    if (!pen) return;
    const check = () => {
      const editor = box.querySelector<HTMLElement>(".prompt-area-editor");
      if (!editor || editor.clientWidth === 0) return;
      const style = getComputedStyle(editor);
      pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      setFits(pen.measureText(placeholder).width <= editor.clientWidth);
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(check);
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [boxRef, enabled, placeholder]);
  return enabled && !fits ? SHORT_PLACEHOLDER : placeholder;
}

/**
 * Send, as the new design draws it: the Bot's ready fill the moment there is something to send, and
 * its empty fill, natively disabled and at full strength, when there isn't. Stop is its own neutral
 * square (`MessageBoxStop`). Drawn so inside a glass box (`data-glass`, message-box.css).
 */
export function MessageBoxSend({
  ready,
  label,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size" | "type"> & {
  ready: boolean;
  label: string;
}) {
  return (
    <Button
      aria-label={label}
      data-slot="composer-send"
      data-state={ready ? "ready" : "idle"}
      disabled={!ready}
      size="icon"
      type="submit"
      {...props}
    >
      {children ?? <IconArrowUp />}
    </Button>
  );
}

/** Stop: a neutral square in the same place as Send, with its own name. */
export function MessageBoxStop(
  props: Omit<React.ComponentProps<typeof Button>, "variant" | "size">,
) {
  return (
    <Button
      aria-label="Stop the Bot"
      data-slot="composer-stop"
      data-testid="composer-stop"
      size="icon"
      type="button"
      {...props}
    >
      <IconPlayerStopFilled />
    </Button>
  );
}

/**
 * A quick reply: Button's `choice` (the Bot's choice fill and ink, its edge inside, a deeper tint
 * under the pointer), named so the box's forced-colours outline finds it.
 */
export function QuickReply(
  props: Omit<React.ComponentProps<typeof Button>, "variant">,
) {
  return (
    <Button data-slot="quick-reply" type="button" variant="choice" {...props} />
  );
}

function watchPhone(changed: () => void) {
  const phone = window.matchMedia(PHONE_QUERY);
  phone.addEventListener("change", changed);
  return () => phone.removeEventListener("change", changed);
}

/** Whether the design takes its phone measures now (`PHONE_QUERY`). */
export function usePhone(): boolean {
  return useSyncExternalStore(
    watchPhone,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

/**
 * On a phone, Message options open as a sheet from the bottom (the design's `#phoneSheet`, which takes
 * the + menu in): its title and Close at the top, then Attach a file and the rows, each a 54px row.
 */
function PhoneOptions({
  menuRows,
  attachments,
  noFilesReason,
  disabled,
  onAttach,
}: {
  menuRows: readonly MessageBoxMenuRow[];
  attachments: boolean;
  noFilesReason?: string;
  disabled: boolean;
  onAttach: () => void;
}) {
  const [open, setOpen] = useState(false);
  const choose = (then: () => void) => () => {
    setOpen(false);
    then();
  };
  const row =
    "flex min-h-[54px] w-full items-center gap-3 rounded-lg px-2.5 py-[9px] text-start text-15 font-[510] hover:bg-muted active:bg-muted [&_svg]:size-5";
  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Message options"
        data-slot="composer-attach"
        disabled={disabled}
        onClick={() => setOpen(true)}
        size="icon"
        title={messageOptionsTitle(menuRows, attachments)}
        type="button"
        variant="ghost"
      >
        <IconPlus />
      </Button>
      <PhoneSheet
        actions={
          <Button
            aria-label="Close"
            onClick={() => setOpen(false)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <IconX />
          </Button>
        }
        onOpenChange={setOpen}
        open={open}
        title="Message options"
      >
        <div data-slot="message-box-menu">
          {attachments ? (
            <button className={row} onClick={choose(onAttach)} type="button">
              <IconFile />
              Attach a file
            </button>
          ) : noFilesReason ? (
            <p
              className="px-2.5 py-[9px] text-muted-foreground text-sm"
              data-slot="composer-no-files"
              role="note"
            >
              {noFilesReason}
            </p>
          ) : null}
          {menuRows.map((one) => (
            <button
              className={row}
              key={one.id}
              onClick={choose(one.onSelect)}
              type="button"
            >
              {one.icon}
              {one.label}
            </button>
          ))}
        </div>
      </PhoneSheet>
    </>
  );
}

/**
 * The + at the start of the box. With nothing but files behind it, it is "Attach a file" and opens
 * the file picker. With rows (`menuRows`), it is "Message options": a menu with Attach a file first
 * and the rows under it; on a phone, a sheet from the bottom (`PhoneOptions`).
 */
export function MessageBoxPlus({
  menuRows = [],
  attachments,
  noFilesReason,
  disabled,
  onAttach,
}: {
  menuRows?: readonly MessageBoxMenuRow[];
  /** Files can be attached here. */
  attachments: boolean;
  /**
   * Where files can't be attached, why: said in the menu, where Attach a file would be, as today's
   * box says it (`MessageOptions`). A choice taken away without a word reads as broken.
   */
  noFilesReason?: string;
  disabled: boolean;
  onAttach: () => void;
}) {
  const phone = usePhone();
  if (menuRows.length === 0 && !(noFilesReason && !attachments))
    return attachments ? (
      <Button
        aria-label="Attach a file"
        data-slot="composer-attach"
        // A box that can't take another message hasn't lost the ability to attach.
        disabled={disabled}
        onClick={onAttach}
        size="icon"
        type="button"
        variant="ghost"
      >
        <IconPlus />
      </Button>
    ) : null;
  if (phone)
    return (
      <PhoneOptions
        {...(noFilesReason ? { noFilesReason } : {})}
        attachments={attachments}
        disabled={disabled}
        menuRows={menuRows}
        onAttach={onAttach}
      />
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Message options"
            data-slot="composer-attach"
            disabled={disabled}
            size="icon"
            title={messageOptionsTitle(menuRows, attachments)}
            type="button"
            variant="ghost"
          />
        }
      >
        <IconPlus />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-max"
        data-slot="message-box-menu"
        side="top"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Message options</DropdownMenuLabel>
          {attachments ? (
            <DropdownMenuItem onClick={onAttach}>
              <IconFile />
              Attach a file
            </DropdownMenuItem>
          ) : noFilesReason ? (
            <p
              className="max-w-64 px-2 py-1.5 text-muted-foreground text-xs"
              data-slot="composer-no-files"
              role="note"
            >
              {noFilesReason}
            </p>
          ) : null}
          {menuRows.map((row) => (
            <DropdownMenuItem key={row.id} onClick={row.onSelect}>
              {row.icon}
              {row.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
