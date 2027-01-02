import { type AnyRouter, useRouter } from "@tanstack/react-router";
import {
  type ComponentType,
  createContext,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconArrowLeft, IconSearch, IconX } from "@/components/icons";
import {
  COMMAND_MENU_KEYS,
  CommandMenuKeys,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  addressKey,
  addressOf,
  chatOfPath,
  type PanelAddress,
  type PanelName,
  readAddress,
  searchWith,
} from "@/lib/sidebar-layout/panel-address";
import {
  type PanelFrame,
  PanelPath,
  type PanelPlace,
} from "@/lib/sidebar-layout/panel-path";
import { RAILS_TOGGLE_ID, useMedia, useShell } from "../shell-state";
import { preloadPanelViews } from "./lazy-view";

/**
 * THE SIDE PANEL: beside the page on a wide window, over it below 1,120px, with its own Back.
 *
 * A panel can be reached from several places, so Back goes to the panel this one was opened from
 * (`PanelPath`), never to the browser's last page, and lands where the person left it: the same
 * scroll, the same control focused. Closing it forgets the way back and puts focus where it was
 * before the panel opened, or on the rails toggle when that control is gone.
 *
 * Below 1,120px it is the design system's Sheet, so the dialog role, aria-modal, the focus trap and
 * the inert page all come from the primitive.
 *
 * The panel shown lives in the address (lib/sidebar-layout/panel-address.ts): opening one where none
 * was open adds a step to the browser's history, so Back closes it; moving inside it replaces that
 * step; closing takes it off. An address that names a panel (a reload, a copied link, Back or
 * Forward) opens it again through its entry in `addresses` (panel-addresses.tsx).
 */

/** A panel opened in the frame: its name is one the address knows (`PANEL_NAMES`). */
export type SidePanelPlace = Omit<PanelPlace, "name"> & { name: PanelName };

/** Below this the panel opens over the page. */
export const COMPACT_PANEL = "(max-width: 1119px)";

const TITLE_ID = "side-panel-title";
const BODY_ID = "side-panel-body";
const PANEL_ID = "side-panel";

export type SidePanel = {
  /**
   * Open `content` as the panel `place`, titled `label`. Opening a panel on the way back unwinds to it.
   * `actions` are the panel's own controls, drawn in its head just before Close and kept with it on
   * the way back.
   */
  open: (
    place: SidePanelPlace,
    label: string,
    content: ReactNode,
    options?: PanelOptions,
  ) => void;
  /** Go back to the panel this one was opened from. */
  back: () => void;
  /** Close the panel. `focus: false` leaves focus where it is (a shortcut that moves on anyway). */
  close: (options?: { focus?: boolean }) => void;
  /** The tab the panel shown is on, where it has tabs (a Bot's plan), kept in its address. */
  setTab: (tab: string | null) => void;
  /** The panel shown, or null. */
  current: PanelPlace | null;
};

/**
 * Opens again the panel an address names (panel-addresses.tsx): drawn inside the panel's provider,
 * so it opens through `useSidePanel` as a press would. It calls `reopen` with the opens to make, at
 * once or once what they need is read (a Bot's name), or `drop` where the address names nothing it
 * can open.
 */
export type PanelRestorer = ComponentType<{
  address: PanelAddress;
  /** The conversation the page is, where it is one. */
  chat: string | null;
  reopen: (opens: () => void) => void;
  drop: () => void;
}>;

/** How each panel opens from its address. */
export type PanelAddresses = Record<PanelName, PanelRestorer>;

const SidePanelContext = createContext<SidePanel | null>(null);

/**
 * The side panel. Outside the new design's frame there is none: the handle then opens nothing, and
 * says no panel is shown.
 *
 * NEVER A THROW. Found on staging, in WebKit: parts drawn in both designs (a main chat's options,
 * the artifacts pages) asked for the panel while the page was drawn outside the frame, and the throw
 * ("useSidePanel is used inside the new design's frame only.") took the page down. A part that only
 * makes sense in the frame checks `useInNewFrame` and isn't drawn outside it; no part can bring the
 * page down by asking.
 */
export function useSidePanel(): SidePanel {
  return useContext(SidePanelContext) ?? NO_SIDE_PANEL;
}

const NO_SIDE_PANEL: SidePanel = {
  open: () => {},
  back: () => {},
  close: () => {},
  setTab: () => {},
  current: null,
};

/** The side panel where there is one (the new design's frame), else null: for parts drawn in both designs. */
export function useSidePanelIfAny(): SidePanel | null {
  return useContext(SidePanelContext);
}

/**
 * Whether this is drawn inside the new design's frame, for a page drawn in both designs to decide
 * whether to draw a part that works only there (one that reads the side panel or the shell).
 *
 * FOUND ON STAGING, in WebKit: a main chat drew its options, which need the frame, from a flag that
 * said main chats are on, while the page was drawn outside the frame; the options threw "useSidePanel
 * is used inside the new design's frame only." The flag and the `data-redesign` mark can each disagree
 * with the tree for a moment; the frame's own context cannot.
 */
export function useInNewFrame(): boolean {
  return useContext(SidePanelContext) !== null;
}

export type PanelOptions = {
  /**
   * What the head's title draws in place of `label`, such as the phone's Subthreads chooser. `label`
   * still names the panel for Back.
   */
  title?: ReactNode;
  /** The panel's own controls, in its head just before Close. */
  actions?: ReactNode;
  /** Fill the screen (the phone's Subthreads and Bots tabs). */
  fullScreen?: boolean;
  /** Drawn first in the panel's head, where Back would be (the phone's Home button). */
  phoneHeader?: ReactNode;
  /** Drawn below the panel's body (the phone's tab bar). */
  phoneFooter?: ReactNode;
};

/** What a panel draws, and the tab it is on: kept with it on the way back. */
type Drawn = PanelOptions & { content: ReactNode; tab?: string | null };

type Shown = Drawn & { place: PanelPlace; label: string };

type HostState = {
  compact: boolean;
  shown: Shown | null;
  backLabel: string | null;
  width: number | null;
  setWidth: (width: number | null) => void;
  titleRef: React.RefObject<HTMLHeadingElement | null>;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  panelRef: React.RefObject<HTMLElement | null>;
  back: () => void;
  close: (options?: { focus?: boolean }) => void;
};

const HostContext = createContext<HostState | null>(null);

/** The element a click started on, kept for a moment: Safari doesn't focus a button it clicks. */
function useClickedElement() {
  const clicked = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const control = target?.closest<HTMLElement>(
        "button, a[href], [role=button], [role=menuitem], [role=option], [tabindex]",
      );
      if (!control) return;
      clicked.current = control;
      /*
       * Kept until the click has been handled everywhere. Not a microtask: a real click runs the
       * microtasks between this listener and React's, which cleared it before the panel read it.
       */
      setTimeout(() => {
        if (clicked.current === control) clicked.current = null;
      });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return clicked;
}

const visible = (
  element: HTMLElement | null | undefined,
): element is HTMLElement =>
  !!element?.isConnected && element.getClientRects().length > 0;

export function SidePanelProvider({
  children,
  addresses,
}: {
  children: ReactNode;
  /**
   * How each panel opens from its address (panel-addresses.tsx). Given, the panel lives in the
   * address; left out (a test of the panel alone), it lives only on screen.
   */
  addresses?: PanelAddresses;
}) {
  const shell = useShell();
  const path = useRef(new PanelPath()).current;
  // The content and actions of each panel on the way back, so Back can draw it again.
  const contents = useRef(new WeakMap<PanelFrame, Drawn>()).current;
  const [shown, setShown] = useState<Shown | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [backLabel, setBackLabel] = useState<string | null>(null);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const opener = useRef<HTMLElement | null>(null);
  const returning = useRef<PanelFrame | null | "title">(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const clicked = useClickedElement();
  const { small, setRailsOpen } = shell;
  const compact = useMedia(COMPACT_PANEL);
  // A sheet over the page is never resized; a wide window starts again from the default.
  useEffect(() => {
    if (compact) setWidth(null);
  }, [compact]);
  // Every panel's view loads once the page under it has drawn, so one opened later draws at once.
  useEffect(() => {
    void preloadPanelViews();
  }, []);

  /** The panel shown now, as a frame on the way back. */
  const capture = useCallback((): PanelFrame | null => {
    const now = shownRef.current;
    if (!now) return null;
    const element =
      clicked.current ?? (document.activeElement as HTMLElement | null);
    const focus =
      element && panelRef.current?.contains(element) && element.id
        ? element.id
        : null;
    const frame = path.capture({
      ...now.place,
      label: now.label,
      top: bodyRef.current?.scrollTop ?? 0,
      focus,
    });
    if (frame) {
      const { place: _place, label: _label, ...drawn } = now;
      contents.set(frame, drawn);
    }
    return frame;
  }, [clicked, contents, path]);

  const show = useCallback(
    (next: Shown, frame: PanelFrame | null) => {
      if (!shownRef.current) {
        const element =
          clicked.current ?? (document.activeElement as HTMLElement | null);
        opener.current = element && element !== document.body ? element : null;
      }
      returning.current = frame ?? "title";
      if (small) setRailsOpen(false);
      setBackLabel(path.back ? path.backLabel() : null);
      /*
       * Known at once, not at the next render: panels opened one after another in one go (an address
       * that names a page of Bot settings opens its parents first) each have the one before as Back.
       */
      shownRef.current = next;
      setShown(next);
    },
    [clicked, path, setRailsOpen, small],
  );

  const { write, writeShown, restoring, reopen, drop } = usePanelAddress(
    addresses,
    shownRef,
    () => dismissRef.current(false),
    () => {
      // Opened from its address: a fresh way back, not one behind whatever was shown.
      path.clear();
      shownRef.current = null;
      setShown(null);
      setBackLabel(null);
    },
  );

  const open = useCallback(
    (
      place: SidePanelPlace,
      label: string,
      content: ReactNode,
      options?: PanelOptions,
    ) => {
      // Where no panel was open, a step of its own in the browser's history: Back closes it.
      const first = shownRef.current === null;
      const source = capture();
      const frame = path.visit(place, source);
      show({ ...options, place, label, content }, frame);
      write(addressOf(place), first ? "push" : "replace");
    },
    [capture, path, show, write],
  );

  const back = useCallback(() => {
    const frame = path.back;
    if (!frame) return;
    path.visit(frame, frame);
    const {
      parent: _parent,
      top: _top,
      focus: _focus,
      label,
      ...place
    } = frame;
    show(
      { place, label, ...(contents.get(frame) ?? { content: null }) },
      frame,
    );
    writeShown();
  }, [contents, path, show, writeShown]);

  const setTab = useCallback(
    (tab: string | null) => {
      const now = shownRef.current;
      if (!now || (now.tab ?? null) === tab) return;
      const next = { ...now, tab };
      shownRef.current = next;
      setShown(next);
      writeShown();
    },
    [writeShown],
  );

  /** Take the panel away; `address`: the address says so too (not when the address closed it). */
  const dismiss = (address: boolean, focus = true) => {
    if (!shownRef.current) return;
    path.clear();
    setBackLabel(null);
    shownRef.current = null;
    setShown(null);
    if (address) write(null, "replace");
    const target = opener.current;
    opener.current = null;
    if (!focus) return;
    // After the panel is gone: the opener may sit under it, or be inert while it is open.
    // Opened again before then, the new panel's title keeps the focus it took.
    requestAnimationFrame(() => {
      if (shownRef.current) return;
      (visible(target)
        ? target
        : document.getElementById(RAILS_TOGGLE_ID)
      )?.focus({
        preventScroll: true,
      });
    });
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  const close = useCallback(
    ({ focus = true }: { focus?: boolean } = {}) =>
      dismissRef.current(true, focus),
    [],
  );

  // Once the panel is drawn: its title takes focus, then a panel returned to gets its place back.
  useLayoutEffect(() => {
    const frame = returning.current;
    if (!shown || !frame) return;
    returning.current = null;
    titleRef.current?.focus({ preventScroll: true });
    if (frame === "title") {
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
      return;
    }
    if (bodyRef.current) bodyRef.current.scrollTop = frame.top;
    if (frame.focus)
      document.getElementById(frame.focus)?.focus({ preventScroll: true });
  }, [shown]);

  const api = useMemo<SidePanel>(
    () => ({ open, back, close, setTab, current: shown?.place ?? null }),
    [open, back, close, setTab, shown],
  );
  const Restorer = restoring && addresses ? addresses[restoring.name] : null;
  const host = useMemo<HostState>(
    () => ({
      compact,
      shown,
      backLabel,
      width,
      setWidth,
      titleRef,
      bodyRef,
      panelRef,
      back,
      close,
    }),
    [compact, shown, backLabel, width, back, close],
  );
  return (
    <SidePanelContext.Provider value={api}>
      <HostContext.Provider value={host}>
        {children}
        {Restorer && restoring ? (
          // A restorer whose script is on its way (lazy-view.ts) suspends here, never the page.
          <Suspense fallback={null}>
            <Restorer
              address={restoring}
              chat={restoring.chat}
              drop={drop}
              key={addressKey(restoring)}
              reopen={reopen}
            />
          </Suspense>
        ) : null}
      </HostContext.Provider>
    </SidePanelContext.Provider>
  );
}

type Restoring = PanelAddress & { chat: string | null };

/**
 * THE PANELS THAT ARE ONE CONVERSATION'S OWN: its canvas, and its Files and links and a file from
 * them. They never go with the person to another page or another conversation, as every other panel
 * does: carried, one canvas opened in a chat stood over every page after it (the whole screen, on a
 * phone; staging build 282). ChatGPT's canvas and Claude's artifacts belong to the chat that made
 * them and are reopened from it (help.openai.com/en/articles/9930697,
 * support.claude.com/en/articles/9487310). A reload of the conversation's own address still reopens
 * them: the person asked for that address.
 */
const CONVERSATION_PANELS: ReadonlySet<string> = new Set([
  "canvas",
  "files",
  "file",
  // A subthread's Participants: its Bots, and the box its rows write in.
  "participants",
]);

/**
 * THE PANEL AND THE ADDRESS KEPT TOGETHER. `write` puts the panel shown in the address (or takes it
 * off); every change of the address the panel didn't make itself is read back: Back or Forward to an
 * address without a panel closes it, an address naming another panel opens that one (`restoring`,
 * drawn by the provider until its restorer calls `reopen` or `drop`), and a move to another page that
 * left the open panel out of its address puts it back, since the panel stays open across pages.
 */
function usePanelAddress(
  addresses: PanelAddresses | undefined,
  shownRef: React.RefObject<Shown | null>,
  closeQuietly: () => void,
  startFresh: () => void,
) {
  // Null outside a router (a test of the panel alone).
  const router = useRouter({ warn: false }) as AnyRouter | undefined;
  const on = addresses !== undefined && router !== undefined;
  // The keys of addresses written and not yet seen back from the history.
  const pending = useRef<string[]>([]);
  // While a restorer opens its panels: they are what the address already says.
  const quiet = useRef(false);
  const [restoring, setRestoring] = useState<Restoring | null>(null);
  const restoringRef = useRef(restoring);
  restoringRef.current = restoring;
  const closeRef = useRef(closeQuietly);
  closeRef.current = closeQuietly;
  const freshRef = useRef(startFresh);
  freshRef.current = startFresh;

  const write = useCallback(
    (address: PanelAddress | null, how: "push" | "replace") => {
      if (!on || !router || quiet.current) return;
      const now = readAddress(
        router.options.parseSearch(router.history.location.search),
      );
      const key = addressKey(address);
      if (addressKey(now) === key) return;
      pending.current.push(key);
      void router.navigate({
        to: ".",
        search: (previous: Record<string, unknown>) =>
          searchWith(previous, address),
        hash: true,
        replace: how === "replace",
        resetScroll: false,
        // Only the panel changes, never the page: nothing that guards leaving a page asks.
        ignoreBlocker: true,
      } as never);
    },
    [on, router],
  );

  const shownAddress = useCallback((): PanelAddress | null => {
    const now = shownRef.current;
    return now ? addressOf(now.place, now.tab ?? null) : null;
  }, [shownRef]);

  const writeShown = useCallback(
    () => write(shownAddress(), "replace"),
    [write, shownAddress],
  );

  useEffect(() => {
    if (!on || !router) return;
    const read = (pop: boolean) => {
      const location = router.history.location;
      const address = readAddress(router.options.parseSearch(location.search));
      const key = addressKey(address);
      const ours = pending.current.indexOf(key);
      if (ours >= 0) {
        pending.current.splice(0, ours + 1);
        return;
      }
      if (key === addressKey(shownAddress()) && !restoringRef.current) return;
      if (!address) {
        setRestoring(null);
        const shown = shownRef.current?.place;
        if (pop) closeRef.current();
        // A conversation's own panel stays with its conversation: another page closes it.
        else if (
          shown &&
          CONVERSATION_PANELS.has(shown.name) &&
          shown.chat !== chatOfPath(location.pathname)
        )
          closeRef.current();
        // Another page, and the open panel stays: its address goes with it.
        else if (shown) write(shownAddress(), "replace");
        return;
      }
      setRestoring({ ...address, chat: chatOfPath(location.pathname) });
    };
    // The address the page opened on: a reload, a link, a bookmark.
    read(true);
    return router.history.subscribe(
      ({ action }: { action: { type: string } }) =>
        read(action.type !== "PUSH" && action.type !== "REPLACE"),
    );
  }, [on, router, shownAddress, shownRef, write]);

  const reopen = useCallback(
    (opens: () => void) => {
      freshRef.current();
      quiet.current = true;
      try {
        opens();
      } finally {
        quiet.current = false;
      }
      setRestoring(null);
      // What opened may say it more exactly than the address did (a page's parent, a tab).
      write(shownAddress(), "replace");
    },
    [write, shownAddress],
  );

  const drop = useCallback(() => {
    setRestoring(null);
    write(shownAddress(), "replace");
  }, [write, shownAddress]);

  return { write, writeShown, restoring, reopen, drop };
}

/** The panel itself: the last column of the frame on a wide window, a sheet over the page below. */
export function SidePanelHost() {
  const host = useContext(HostContext);
  const { small } = useShell();
  if (!host?.shown) return null;
  if (host.compact) {
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) host.close();
        }}
      >
        {/*
         * The primitive makes everything outside the sheet inert; aria-modal says so to screen
         * readers that read the attribute rather than the inert page.
         */}
        <SheetContent
          aria-describedby={undefined}
          aria-modal
          className="side-panel"
          data-compact=""
          data-full-screen={host.shown.fullScreen ? "" : undefined}
          data-panel={host.shown.place.name}
          data-phone={small ? "" : undefined}
          finalFocus={false}
          id={PANEL_ID}
          initialFocus={host.titleRef}
          ref={(element) => {
            host.panelRef.current = element;
          }}
          showCloseButton={false}
          side="right"
        >
          <PanelHead compact />
          <PanelBody />
          <PhoneFooter />
        </SheetContent>
      </Sheet>
    );
  }
  return <WidePanel />;
}

function WidePanel() {
  const host = useContext(HostContext);
  if (!host) return null;
  return (
    <aside
      aria-labelledby={TITLE_ID}
      className="side-panel"
      data-panel={host.shown?.place.name}
      id={PANEL_ID}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        // A dialog, menu or list opened from the panel is drawn elsewhere, but React still passes its
        // keys up through here; and just after it opens, focus can still be in the panel. Either way
        // its Escape closes it, never the panel under it (as the Inbox's Escape does, inbox-origin.tsx).
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (
          document.querySelector(
            "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]",
          )
        )
          return;
        event.preventDefault();
        host.close();
      }}
      ref={(element) => {
        host.panelRef.current = element;
      }}
      style={host.width === null ? undefined : { width: host.width }}
    >
      <ResizeGrip />
      <PanelHead />
      <PanelBody />
      <PhoneFooter />
    </aside>
  );
}

function PanelHead({ compact = false }: { compact?: boolean }) {
  const host = useContext(HostContext);
  if (!host?.shown) return null;
  const titleProps = {
    className: "side-panel-title",
    id: TITLE_ID,
    ref: host.titleRef,
    tabIndex: -1,
    children: host.shown.title ?? host.shown.label,
  };
  return (
    <div className="side-panel-head">
      {/*
       * The phone's head control (Home, on the Subthreads and Bots lists) starts the head's own row,
       * where Back would be: the design puts Home in the head only when there is no Back.
       */}
      {host.backLabel ? null : host.shown.phoneHeader}
      {host.backLabel ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                aria-label="Back"
                className="side-panel-back"
                data-panel-back=""
                onClick={host.back}
                size="icon"
                variant="ghost"
              >
                <IconArrowLeft aria-hidden />
              </Button>
            }
          />
          <TooltipContent side="bottom">{host.backLabel}</TooltipContent>
        </Tooltip>
      ) : null}
      {compact ? <SheetTitle {...titleProps} /> : <h2 {...titleProps} />}
      <Suspense fallback={null}>{host.shown.actions}</Suspense>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label="Close panel"
              className="side-panel-close"
              onClick={() => host.close()}
              size="icon"
              variant="ghost"
            >
              <IconX aria-hidden />
            </Button>
          }
        />
        <TooltipContent side="bottom">Close panel</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-haspopup="dialog"
              aria-keyshortcuts={COMMAND_MENU_KEYS}
              aria-label="Search OpenBot"
              className="side-panel-search"
              onClick={openCommandMenu}
              size="icon"
              variant="ghost"
            >
              <IconSearch aria-hidden />
            </Button>
          }
        />
        <TooltipContent side="bottom">
          Search OpenBot <CommandMenuKeys />
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function PanelBody() {
  const host = useContext(HostContext);
  if (!host?.shown) return null;
  return (
    <div className="side-panel-body" id={BODY_ID} ref={host.bodyRef}>
      {/* A view whose script is still on its way (lazy-view.ts) suspends here, not the page. */}
      <Suspense fallback={null}>{host.shown.content}</Suspense>
    </div>
  );
}

function PhoneFooter() {
  const host = useContext(HostContext);
  const footer = host?.shown?.phoneFooter;
  if (!footer) return null;
  return <div className="side-panel-phone-footer">{footer}</div>;
}

/** The panel's narrowest width, and the room the page keeps beside it. */
const MIN_PANEL = 316;
const PAGE_ROOM = 350;

/** The width a drag or a key asks for, held between the panel's narrowest and the room there is. */
export function panelWidth(
  asked: number,
  window: number,
  rails: number,
): number {
  return Math.max(
    MIN_PANEL,
    Math.min(asked, window - rails - PAGE_ROOM, window * 0.55),
  );
}

/**
 * The grip on the panel's edge: drag it to resize, click it to switch between a wide panel (48% of
 * the window) and the default, or press ← and → for 32px at a time.
 */
function ResizeGrip() {
  const host = useContext(HostContext);
  const origin = useRef(0);
  const dragged = useRef(false);
  if (!host) return null;
  const size = (asked: number) => {
    const rails =
      document.querySelector<HTMLElement>(".shell-rails")?.offsetWidth ?? 0;
    host.setWidth(panelWidth(asked, window.innerWidth, rails));
  };
  return (
    <button
      aria-controls={PANEL_ID}
      aria-label="Toggle wider panel"
      className="side-panel-grip"
      onClick={(event) => {
        if (dragged.current && event.detail) return;
        if (host.width === null) size(window.innerWidth * 0.48);
        else host.setWidth(null);
      }}
      onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const now = host.panelRef.current?.offsetWidth ?? 0;
        size(now + (event.key === "ArrowLeft" ? 32 : -32));
      }}
      onPointerDown={(event: ReactPointerEvent<HTMLButtonElement>) => {
        origin.current = event.clientX;
        dragged.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event: ReactPointerEvent<HTMLButtonElement>) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        if (Math.abs(event.clientX - origin.current) < 3) return;
        dragged.current = true;
        size(window.innerWidth - event.clientX);
      }}
      title="Drag to resize or click to toggle width"
      type="button"
    />
  );
}
