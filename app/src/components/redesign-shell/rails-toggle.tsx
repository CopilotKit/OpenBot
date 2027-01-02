import { useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect } from "react";
import { IconLayoutSidebar } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  getHotkey,
  hotkeyAriaShortcuts,
  hotkeyHint,
  matchesHotkey,
} from "@/lib/hotkeys/hotkeys";
import { useSkinId } from "@/skins/store";
import { skinDrawsTopBar } from "@/skins/types";
import { LIST_ID, RAILS_ID, RAILS_TOGGLE_ID, useShell } from "./shell-state";
import { useSidePanel } from "./side-panel/side-panel";

/**
 * The button that shows or hides the rails, and the frame's own keys.
 *
 * On a desktop, Mod+B hides the subthread list and keeps the Bot rail; Shift+Mod+B is focus mode,
 * which hides both. On a small screen the rails open over the page, with a scrim, and the page is
 * inert until they close. Either key closes the side panel first, as the design does.
 */

/**
 * Show or hide the rails, and keep focus somewhere a keyboard can find. `focusMode` hides both rails
 * on a desktop (Shift+Mod+B, and Search's Enter focus mode).
 */
export function useRailsNavigation() {
  const shell = useShell();
  const panel = useSidePanel();
  const { small, setRailsOpen, setFocusMode } = shell;
  return useCallback(
    (open: boolean, focusMode = false) => {
      if (open && small) panel.close({ focus: false });
      setRailsOpen(open);
      setFocusMode(!small && !open && focusMode);
      requestAnimationFrame(() => {
        if (open && small) {
          document
            .getElementById(RAILS_ID)
            ?.querySelector<HTMLElement>("button, a[href], [tabindex='0']")
            ?.focus();
        } else if (!open) {
          document
            .getElementById(RAILS_TOGGLE_ID)
            ?.focus({ preventScroll: true });
        }
      });
    },
    [panel, small, setRailsOpen, setFocusMode],
  );
}

/** What the toggle says it will do, as the design words it. */
function toggleLabel(
  shell: ReturnType<typeof useShell>,
  atHome: boolean,
): string {
  // Bots on Home itself, as the design's toggle says there; Subthreads on a page opened from a list.
  if (shell.small)
    return shell.scope.kind === "home" && atHome ? "Bots" : "Subthreads";
  if (shell.focusMode) return "Exit focus mode";
  return shell.railsOpen ? "Hide subthreads" : "Show subthreads";
}

/**
 * The toggle. The design draws it as its chat head's first button, in the head's row, so the title
 * starts after it (`inHead`: a page's head puts it there through `SidebarToggle`, and while one does
 * the frame draws no other). A page with no head of its own gets the frame's, at the page's corner.
 */
export function RailsToggle({ inHead = false }: { inHead?: boolean }) {
  const shell = useShell();
  const navigate = useRailsNavigation();
  const { claimToggle } = shell;
  /*
   * A skin that draws its own bar over the page (`SkinVariant.Top`) keeps the toggle there, as the
   * frame's, and a page's head draws none of its own. Asked of the id, not the registry: this toggle
   * is in every page's head, Settings' too, and the registry brings every skin's screens.
   */
  const skinBar = skinDrawsTopBar(useSkinId());
  const atHome = useRouterState({
    select: (state) => state.location.pathname === "/",
  });
  const drawn = !(inHead && skinBar);
  useLayoutEffect(
    () => (inHead && drawn ? claimToggle() : undefined),
    [inHead, drawn, claimToggle],
  );
  if (!drawn) return null;
  const expanded = shell.railsOpen && !shell.focusMode;
  const label = toggleLabel(shell, atHome);
  const hotkey = getHotkey(shell.focusMode ? "focus-mode" : "toggle-sidebar");
  const hint = hotkeyHint(hotkey);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-controls={shell.small || shell.focusMode ? RAILS_ID : LIST_ID}
            aria-expanded={expanded}
            aria-keyshortcuts={hotkeyAriaShortcuts(hotkey)}
            aria-label={label}
            className="shell-rails-toggle aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
            data-in-head={inHead ? "" : undefined}
            id={RAILS_TOGGLE_ID}
            onClick={() => navigate(!expanded)}
            size="icon"
            variant="ghost"
          >
            <IconLayoutSidebar aria-hidden />
          </Button>
        }
      />
      <TooltipContent side="bottom">
        {label}
        {hint ? <span className="text-background/60">{hint}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Mod+B and Shift+Mod+B anywhere in the frame, even while typing a message (they're never a
 * character), and Escape closing the rails when they're open over the page.
 */
export function useShellHotkeys(): void {
  const shell = useShell();
  const panel = useSidePanel();
  const navigate = useRailsNavigation();
  const { small, railsOpen, focusMode } = shell;
  useEffect(() => {
    const toggle = getHotkey("toggle-sidebar").combo;
    const focus = getHotkey("focus-mode").combo;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (matchesHotkey(event, toggle) || matchesHotkey(event, focus)) {
        event.preventDefault();
        panel.close({ focus: false });
        if (matchesHotkey(event, focus) && !small)
          navigate(focusMode, !focusMode);
        else navigate(!(railsOpen && !focusMode));
        return;
      }
      if (event.key === "Escape" && small && railsOpen) navigate(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panel, navigate, small, railsOpen, focusMode]);
}
