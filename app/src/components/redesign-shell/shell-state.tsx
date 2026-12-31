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
  /** Whether the rails are shown; Mod+B toggles them. On a small screen they open over the page. */
  railsOpen: boolean;
  setRailsOpen: (open: boolean) => void;
  /** Focus mode hides both rails and the side panel on a desktop (Shift+Mod+B). */
  focusMode: boolean;
  setFocusMode: (on: boolean) => void;
  /** A small screen: the rails are an overlay with a scrim there. */
  small: boolean;
  /** Say something to a screen reader, politely, once. */
  announce: (message: string) => void;
};

const ShellContext = createContext<ShellState | null>(null);

export function useShell(): ShellState {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell is used inside the new design's frame only.");
  return shell;
}

/** The same small-screen test the design uses: a narrow window, or a short and fairly narrow one. */
export const SMALL_SCREEN = "(max-width: 820px), (max-width: 950px) and (max-height: 500px)";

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

/** Which list the URL is in: a Bot's chat or one of its conversations shows that Bot's list. */
function useScopeFromUrl(): ShellScope {
  const location = useRouterState({ select: (state) => state.location });
  const channelId = /^\/(?:channel|group)\/([^/]+)/.exec(location.pathname)?.[1];
  const channel = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: channelId !== undefined && channelId !== "new",
  }).data;
  const agent = (location.search as { agent?: unknown }).agent;
  if (location.pathname === "/bot" && typeof agent === "string")
    return { kind: "bot", botId: agent };
  if (location.pathname === "/channel/new" && typeof agent === "string")
    return { kind: "bot", botId: agent };
  const lead = channel?.agentIds[0];
  if (lead) return { kind: "bot", botId: lead };
  return { kind: "home" };
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const small = useMedia(SMALL_SCREEN);
  const fromUrl = useScopeFromUrl();
  // Keep the last Bot's list while a page that names no Bot is open, as the rail's selection does.
  const last = useRef(fromUrl);
  if (fromUrl.kind === "bot" || last.current.kind === "home") last.current = fromUrl;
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
    }),
    [scope, namesOpen, setNamesOpen, railsOpen, focusMode, small, announce],
  );
  return (
    <ShellContext.Provider value={state}>
      {children}
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-shell-announcer="">
        {said}
      </div>
    </ShellContext.Provider>
  );
}
