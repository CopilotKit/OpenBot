import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * THE PAGE'S HEAD IN A SKIN'S BAR: one slot, so a page's head is never drawn twice.
 *
 * A skin that draws its own bar over the page (skins/types.ts `SkinVariant.Top`) puts `SkinHeadSlot`
 * in it, where the page's head tools belong. A page draws its head tools through `InSkinHead`: into
 * that slot while a skin's bar holds one, in the page's own head otherwise. So a page under a skin's
 * bar has one bar, the skin's, holding the page's own buttons, rather than the skin's bar with a
 * second row of the page's buttons floating under it (Home's Workspace and Search, a conversation's
 * tools, Settings' search).
 *
 * The slot also carries what the bar already does for the page: `names` (the bar names the page, so
 * the page's head keeps only its tools, `SkinVariant.names`) and `ownSearch` (the bar has its own
 * search, so the page's is not drawn beside it). A page's title reaches the bar through
 * `useSkinPageTitle`, for a bar that names the page it is on.
 */
type SlotState = {
  element: HTMLElement | null;
  ownSearch: boolean;
  few: boolean;
};

type HeadSlotContextValue = {
  slot: SlotState;
  setSlot: (slot: SlotState) => void;
  names: "bot" | "page" | undefined;
  title: string | null;
  setTitle: (title: string | null) => void;
};

const HeadSlotContext = createContext<HeadSlotContextValue | null>(null);

const NO_SLOT: SlotState = { element: null, ownSearch: false, few: false };

export function HeadSlotProvider({
  names,
  children,
}: {
  names: "bot" | "page" | undefined;
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<SlotState>(NO_SLOT);
  const [title, setTitle] = useState<string | null>(null);
  const value = useMemo(
    () => ({ slot, setSlot, names, title, setTitle }),
    [slot, names, title],
  );
  return (
    <HeadSlotContext.Provider value={value}>
      {children}
    </HeadSlotContext.Provider>
  );
}

/**
 * Where the page's head tools go in a skin's bar. `ownSearch`: the bar has its own search, so a
 * page's search button steps aside rather than stand beside it. `few`: the bar has room for a few
 * buttons only (a phone's), so a head with a row of tools (a conversation's) keeps them.
 */
export function SkinHeadSlot({
  ownSearch = false,
  few = false,
  className,
}: {
  ownSearch?: boolean;
  few?: boolean;
  className?: string;
}) {
  const context = useContext(HeadSlotContext);
  const setSlot = context?.setSlot;
  // A ref callback: the slot is known in the same commit the bar lands in, before anything paints.
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      setSlot?.(element ? { element, ownSearch, few } : NO_SLOT);
    },
    [setSlot, ownSearch, few],
  );
  return (
    <div
      // Never narrower than what it holds: a bar lays itself out round the tools, never over them.
      className={cn("flex shrink-0 items-center", className)}
      data-skin-head-slot=""
      ref={ref}
    />
  );
}

export type SkinHead = {
  /** The slot in the skin's bar, or null where no skin's bar holds one. */
  element: HTMLElement | null;
  ownSearch: boolean;
  /** Room for a few buttons only (`SkinHeadSlot`'s `few`). */
  few: boolean;
  names: "bot" | "page" | undefined;
};

/** The skin's bar as far as a page's head is concerned; outside the frame, no bar. */
export function useSkinHead(): SkinHead {
  const context = useContext(HeadSlotContext);
  return {
    element: context?.slot.element ?? null,
    ownSearch: context?.slot.ownSearch ?? false,
    few: context?.slot.few ?? false,
    names: context?.names,
  };
}

/**
 * A page's head tools: in the skin's bar while it holds the slot (`SkinHeadSlot`), else where they
 * are. `into` false keeps them in the page's head, for a head that still stands as a head of its
 * own (it carries the page's name), where the skin's bar doesn't name the page.
 */
export function InSkinHead({
  children,
  into = true,
}: {
  children: ReactNode;
  into?: boolean;
}) {
  const { element } = useSkinHead();
  if (!into || !element) return <>{children}</>;
  return createPortal(children, element);
}

/** The title a page reports for a skin's bar that names the page it is on (`useSkinPageTitle`). */
export function useReportPageTitle(title: string | null) {
  const context = useContext(HeadSlotContext);
  const setTitle = context?.setTitle;
  // Reported while drawn, and taken back when the page goes, so a bar never names a page left behind.
  const ref = useCallback(
    (element: HTMLElement | null) => {
      setTitle?.(element ? title : null);
    },
    [setTitle, title],
  );
  return ref;
}

/** The title of the page on screen, as the page itself gives it, or null. */
export function useSkinPageTitle(): string | null {
  return useContext(HeadSlotContext)?.title ?? null;
}
