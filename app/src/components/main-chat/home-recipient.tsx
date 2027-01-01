import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { recipientRows } from "@openbot/shared/home-recipient";
import {
  useVirtualizer,
  type Range as VirtualRange,
} from "@tanstack/react-virtual";
import {
  type ComponentProps,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronDown, IconSearch } from "@/components/icons";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";
import { useFocusBand } from "@/hooks/use-focus-band";
import { SCROLL_ROOT, useScrollParent } from "@/hooks/use-scroll-parent";
import type { AgentProfile } from "@/lib/agents/queries";
import { EASE_OUT } from "@/lib/motion";

const editorOf = (trigger: HTMLElement | null) =>
  trigger
    ?.closest("[data-slot=composer]")
    ?.querySelector<HTMLElement>(".prompt-area-editor");

/**
 * WHO A MESSAGE WRITTEN ON HOME GOES TO, IN THE BOX ITSELF: the design's `#homeRecipient`. A pill
 * with the Bot's orb and name that opens "Send to", a list of the person's Bots with a search ("Search
 * Bots"), in their own order and ranked as the design ranks them (shared/home-recipient.ts). Choosing a
 * Bot keeps the words in the box and their caret, and the box takes that Bot's colours.
 *
 * Only in the new design, where Home sends into the Bot's main chat: there the recipient is always
 * shown, in place of the line above the box that named the default Bot.
 */
export function HomeRecipient({
  bots,
  current,
  onChoose,
  disabled = false,
  inConversation = false,
}: {
  /** The person's Bots, in their own order. */
  bots: readonly AgentProfile[];
  /** The Bot a message goes to now. */
  current: AgentProfile;
  onChoose: (botId: string) => void;
  disabled?: boolean;
  /**
   * In a conversation's box (a new subthread's draft) rather than Home's: the pill is the height of
   * the controls beside it, and its list opens above the box, which sits at the foot of the page.
   */
  inConversation?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Move the chosen Bot to the top only on the next open. Re-ranking as it is picked
  // swaps the rows under the pointer during the popup's exit.
  const [first, setFirst] = useState(current.id);
  const trigger = useRef<HTMLButtonElement>(null);
  // Moving from an editable to a search input clears the selection in both Blink and WebKit.
  // Remember it on blur, before either a click or Tab transfers focus to the picker.
  const caret = useRef<Range | null>(null);
  useLayoutEffect(() => {
    const editor = editorOf(trigger.current);
    if (!editor) return;
    const remember = () => {
      const selection = editor.ownerDocument.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      caret.current =
        range && editor.contains(range.commonAncestorContainer)
          ? range.cloneRange()
          : null;
    };
    editor.addEventListener("blur", remember);
    return () => editor.removeEventListener("blur", remember);
  }, []);
  const orb = useRef<HTMLSpanElement>(null);
  const previous = useRef(current.id);
  useLayoutEffect(() => {
    if (previous.current === current.id) return;
    previous.current = current.id;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The design's illuminate(): only the new orb, never the editor or the button.
    const animation = orb.current?.animate?.(
      [
        { opacity: 0.48, transform: "scale(0.85)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 185, easing: `cubic-bezier(${EASE_OUT})` },
    );
    return () => animation?.cancel();
  }, [current.id]);
  const rows = useMemo(
    () => recipientRows(bots, query, first, (bot) => bot.roleDescription),
    [bots, query, first],
  );
  // Stay on one path as a search narrows the list and clears again. Base UI keeps
  // the full keyboard order, including the options outside the visible window.
  const windowed = bots.length > 40;
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  return (
    <Combobox<AgentProfile>
      disabled={disabled}
      // The rows are ranked here, as the design ranks them; nothing is filtered again.
      filteredItems={rows}
      inputValue={query}
      isItemEqualToValue={(one, two) => one.id === two.id}
      items={rows}
      itemToStringLabel={(bot) => bot.name}
      onInputValueChange={setQuery}
      onItemHighlighted={
        windowed
          ? (_, { index, reason }) => {
              setHighlight(
                index < 0 ? null : { index, reveal: reason !== "pointer" },
              );
            }
          : undefined
      }
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setFirst(current.id);
          setQuery("");
        }
      }}
      onValueChange={(bot) => {
        if (bot) onChoose(bot.id);
      }}
      open={open}
      value={current}
      virtualized={windowed}
    >
      <ComboboxPrimitive.Trigger
        aria-label={`Send to ${current.name}, choose a Bot`}
        className="home-recipient"
        data-in-conversation={inConversation ? "" : undefined}
        data-slot="home-recipient"
        nativeButton
        ref={trigger}
        render={<button type="button" />}
      >
        <span aria-hidden className="flex-none leading-none" ref={orb}>
          <BotOrb
            finish={current.finish}
            name={current.name}
            seed={current.avatarSeed}
            size={inConversation ? 16 : 22}
          />
        </span>
        <span className="home-recipient-name" dir="auto">
          {current.name}
        </span>
        <IconChevronDown aria-hidden className="home-recipient-chevron" />
      </ComboboxPrimitive.Trigger>
      <ComboboxContent
        align="start"
        aria-label="Choose a Bot"
        className="home-recipient-menu w-[min(285px,calc(100vw-32px))] min-w-0"
        // Back in the box once a Bot is chosen, where the person goes on writing.
        finalFocus={() => {
          // Closing the menu can outlast the next press. Don't steal focus back from a
          // different control or a second popup that has already opened.
          const focused = document.activeElement;
          if (
            focused &&
            focused !== document.body &&
            focused !== trigger.current &&
            !focused.closest(".home-recipient-menu")
          )
            return false;
          const editor = editorOf(trigger.current);
          const range = caret.current;
          if (editor && range) {
            editor.addEventListener(
              "focus",
              () => {
                if (!editor.contains(range.commonAncestorContainer)) return;
                const selection = editor.ownerDocument.getSelection();
                selection?.removeAllRanges();
                selection?.addRange(range);
              },
              { once: true },
            );
          }
          return editor ?? true;
        }}
        collisionPadding={16}
        side={inConversation ? "top" : "bottom"}
        sideOffset={8}
      >
        <p className="px-3 pt-3 pb-1 font-[560] text-13 text-muted-foreground">
          Send to
        </p>
        <ComboboxInput
          aria-label="Search Bots"
          className="sticky top-0 z-10"
          placeholder="Search Bots"
          search
          showTrigger={false}
        >
          <InputGroupAddon className="pl-3">
            <IconSearch aria-hidden className="size-4.5" />
          </InputGroupAddon>
        </ComboboxInput>
        {rows.length === 0 ? (
          <p className="px-3 py-4 text-center text-muted-foreground text-sm">
            No matching Bots
          </p>
        ) : null}
        {windowed ? (
          <LongRecipients rows={rows} highlight={highlight} query={query} />
        ) : (
          <ComboboxList className={LIST_HEIGHT}>
            <ComboboxCollection>
              {(bot: AgentProfile) => <Recipient key={bot.id} bot={bot} />}
            </ComboboxCollection>
          </ComboboxList>
        )}
      </ComboboxContent>
    </Combobox>
  );
}

const LIST_HEIGHT = "max-h-[min(20rem,calc(var(--available-height)-6.5rem))]";
type Highlight = { index: number; reveal: boolean };

/** Keep aria-activedescendant in the page even when the person scrolls with
 * a wheel. Home, End and arrow wrap can jump outside the overscan in one key. */
function LongRecipients({
  rows,
  highlight,
  query,
}: {
  rows: readonly AgentProfile[];
  highlight: Highlight | null;
  query: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useScrollParent(box);
  const active = highlight?.index ?? -1;
  const { rangeExtractor: aroundFocus, focusProps } = useFocusBand(6, rows);
  const rangeExtractor = useCallback(
    (range: VirtualRange) => {
      const shown = new Set(aroundFocus(range));
      shown.add(0);
      shown.add(range.count - 1);
      if (active >= 0 && active < range.count) shown.add(active);
      return [...shown].sort((a, b) => a - b);
    },
    [active, aroundFocus],
  );
  const getItemKey = useCallback(
    (index: number) => rows[index]?.id ?? index,
    [rows],
  );
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize: () => 39,
    overscan: 6,
    rangeExtractor,
    scrollPaddingEnd: 8,
  });
  const previousQuery = useRef(query);
  useLayoutEffect(() => {
    if (previousQuery.current === query) return;
    previousQuery.current = query;
    list.scrollToOffset(0);
  }, [list, query]);
  useLayoutEffect(() => {
    if (!scroller || !highlight?.reveal || highlight.index >= rows.length)
      return;
    // A no-op scrollToIndex still reconciles its target on the next frame,
    // pulling someone back if they wheel away from an already visible option.
    const target = list.getOffsetForIndex(highlight.index, "auto");
    if (target && target[0] !== list.scrollOffset)
      list.scrollToIndex(highlight.index, { align: "auto" });
  }, [list, scroller, highlight, rows.length]);
  return (
    // A zero-height empty list draws no rows until ResizeObserver runs. Keep it
    // measurable so Escape to clear, immediately followed by End, names a real option.
    <ComboboxList className={`${LIST_HEIGHT} min-h-px`} {...SCROLL_ROOT}>
      <div
        className="relative"
        ref={box}
        style={{ height: list.getTotalSize() }}
        {...focusProps}
      >
        {list.getVirtualItems().map((item) => {
          const bot = rows[item.index];
          if (!bot) return null;
          return (
            <Recipient
              key={bot.id}
              bot={bot}
              index={item.index}
              aria-posinset={item.index + 1}
              aria-setsize={rows.length}
              data-index={item.index}
              ref={list.measureElement}
              style={{ position: "absolute", top: item.start }}
            />
          );
        })}
      </div>
    </ComboboxList>
  );
}

function Recipient({
  bot,
  ...props
}: ComponentProps<typeof ComboboxItem> & { bot: AgentProfile }) {
  return (
    <ComboboxItem
      className="min-h-[39px] gap-2.5 py-1.5 pl-2 font-[450] phone:min-h-11"
      value={bot}
      {...props}
    >
      <span aria-hidden className="flex-none leading-none">
        <BotOrb
          finish={bot.finish}
          name={bot.name}
          seed={bot.avatarSeed}
          size={22}
        />
      </span>
      <span className="min-w-0 truncate" dir="auto">
        {bot.name}
      </span>
    </ComboboxItem>
  );
}
