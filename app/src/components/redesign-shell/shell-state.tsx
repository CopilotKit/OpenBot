import { PHONE } from "@openbot/tokens/redesign";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import { useDevicePreference } from "@/lib/sidebar-layout/device";

/**
 * What the new design's frame shares with its parts: which list the second column shows (Home's, or
 * one Bot's), whether Bot names are shown, whether the rails are open or the page is in focus mode,
 * and one place to announce a change to a screen reader.
 */

/** The list the second column shows: every subthread (Home), or one Bot's. */
export type ShellScope = { kind: "home" } | { kind: "bot"; botId: string };

export type ShellState = {
  scope: ShellScope;
  /** Whether the Bot rail shows names (248px) or orbs only (66px). Remembered on this device. */
  namesOpen: boolean;
  setNamesOpen: (open: boolean) => void;
  /**
   * Mod+B. On a desktop: whether the subthread list is shown (the Bot rail always is, outside focus
   * mode). On a small screen: whether both rails are open over the page.
   */
  railsOpen: boolean;
  setRailsOpen: (open: boolean) => void;
  /** Focus mode hides both rails, on a desktop only (Shift+Mod+B). Entering it closes the side panel. */
  focusMode: boolean;
  setFocusMode: (on: boolean) => void;
  /** A small screen: the rails are an overlay with a scrim there. */
  small: boolean;
  /** Say something to a screen reader, politely, once. */
  announce: (message: string) => void;
  /**
   * Whether the page's own head draws the rails toggle, at its start and in its row, as the design's
   * chat head does: then the frame draws none of its own over the page's corner.
   */
  toggleInHead: boolean;
  /** A head drawing the toggle says so while it is drawn; the returned function takes it back. */
  claimToggle: () => () => void;
};

const ShellContext = createContext<ShellState | null>(null);

/** The frame's state, or null outside the new design's frame. */
export function useOptionalShell(): ShellState | null {
  return useContext(ShellContext);
}

/**
 * The frame's state. Outside the new design's frame there is no frame: the state then is a frame
 * with nothing open that changes nothing (and announces nothing). Never a throw, for the reason
 * `useSidePanel` gives.
 */
export function useShell(): ShellState {
  return useContext(ShellContext) ?? NO_SHELL;
}

const NO_SHELL: ShellState = {
  scope: { kind: "home" },
  namesOpen: false,
  setNamesOpen: () => {},
  railsOpen: false,
  setRailsOpen: () => {},
  focusMode: false,
  setFocusMode: () => {},
  small: false,
  announce: () => {},
  toggleInHead: false,
  claimToggle: () => () => {},
};

/** The rails toggle: where focus goes when the control that opened something is gone. */
export const RAILS_TOGGLE_ID = "shell-rails-toggle";
/** Both rails, and the subthread list on its own: what the rails toggle controls. */
export const RAILS_ID = "shell-rails";
export const LIST_ID = "shell-subthreads";

/** The phone layout, the same test as the `phone:` variant: one definition, in the tokens. */
export const SMALL_SCREEN = PHONE;

export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const list = window.matchMedia(query);
    const changed = () => setMatches(list.matches);
    changed();
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, [query]);
  return matches;
}

/**
 * Which list the URL is in: a Bot's chat or one of its conversations shows that Bot's list. Read
 * outside the frame too: the search menu names the Bot the page is about ("Chat with {Bot}").
 */
export function useScopeFromUrl(): ShellScope {
  const location = useRouterState({ select: (state) => state.location });
  const channelId = /^\/(?:channel|group)\/([^/]+)/.exec(
    location.pathname,
  )?.[1];
  const channel = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: channelId !== undefined && channelId !== "new",
  }).data;
  // The ids of the person's own Bots, to lead with one of theirs (`leadBotOf`).
  const mine = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.map((one) => one.id),
  }).data;
  const agent = (location.search as { agent?: unknown }).agent;
  if (location.pathname === "/bot" && typeof agent === "string")
    return { kind: "bot", botId: agent };
  // A new conversation, or a new subthread's draft, for a Bot: that Bot's list.
  if (
    (location.pathname === "/channel/new" ||
      location.pathname === "/new-subthread") &&
    typeof agent === "string"
  )
    return { kind: "bot", botId: agent };
  const lead = leadBotOf(channel?.agentIds ?? [], mine);
  if (lead) return { kind: "bot", botId: lead };
  return { kind: "home" };
}

/**
 * THE BOT WHOSE LIST A CONVERSATION OPENS IN: its first Bot the person has. A shared conversation
 * can lead with a Bot somebody else brought in, which the person can't use elsewhere: its list
 * headed "Chat with" and a blank orb, a main chat they can't open. So the first of its Bots that is
 * theirs leads; with none of its Bots theirs, no Bot does, and the list they were in stays. While
 * their Bots are still being read, the conversation's own first Bot, as before.
 */
export function leadBotOf(
  agentIds: readonly string[],
  mine: readonly string[] | undefined,
): string | undefined {
  if (mine === undefined) return agentIds[0];
  return agentIds.find((id) => mine.includes(id));
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const small = useMedia(SMALL_SCREEN);
  const fromUrl = useScopeFromUrl();
  // Keep the last Bot's list while a page that names no Bot is open, as the rail's selection does.
  const last = useRef(fromUrl);
  if (fromUrl.kind === "bot" || last.current.kind === "home")
    last.current = fromUrl;
  const scope = fromUrl.kind === "bot" ? fromUrl : last.current;
  const [namesOpen, setNamesOpen] = useDevicePreference(
    "names-open",
    false,
    (stored) => (typeof stored === "boolean" ? stored : undefined),
  );
  const [railsOpen, setRailsOpen] = useState(!small);
  const [focusMode, setFocusMode] = useState(false);
  useEffect(() => setRailsOpen(!small), [small]);
  const [said, setSaid] = useState("");
  const announce = useCallback((message: string) => {
    // A repeated message is said again: clear first, then set.
    setSaid("");
    queueMicrotask(() => setSaid(message));
  }, []);
  // How many heads draw the toggle now: one page's head, or none while a page without one is open.
  const [heads, setHeads] = useState(0);
  const claimToggle = useCallback(() => {
    setHeads((count) => count + 1);
    return () => setHeads((count) => count - 1);
  }, []);
  const toggleInHead = heads > 0;
  const state = useMemo<ShellState>(
    () => ({
      scope,
      namesOpen: namesOpen && !small,
      setNamesOpen,
      railsOpen,
      setRailsOpen,
      focusMode: focusMode && !small,
      setFocusMode,
      small,
      announce,
      toggleInHead,
      claimToggle,
    }),
    [
      scope,
      namesOpen,
      setNamesOpen,
      railsOpen,
      focusMode,
      small,
      announce,
      toggleInHead,
      claimToggle,
    ],
  );
  return (
    <ShellContext.Provider value={state}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-shell-announcer=""
      >
        {said}
      </div>
    </ShellContext.Provider>
  );
}
