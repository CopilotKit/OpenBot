import { useCallback, useEffect } from "react";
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
import { LIST_ID, RAILS_ID, RAILS_TOGGLE_ID, useShell } from "./shell-state";
import { useSidePanel } from "./side-panel/side-panel";

/**
 * The button that shows or hides the rails, and the frame's own keys.
 *
 * On a desktop, Mod+B hides the subthread list and keeps the Bot rail; Shift+Mod+B is focus mode,
 * which hides both. On a small screen the rails open over the page, with a scrim, and the page is
 * inert until they close. Either key closes the side panel first, as the design does.
 */

/** Show or hide the rails, and keep focus somewhere a keyboard can find. */
function useNavigation() {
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
function toggleLabel(shell: ReturnType<typeof useShell>): string {
  if (shell.small) return shell.scope.kind === "home" ? "Bots" : "Subthreads";
  if (shell.focusMode) return "Exit focus mode";
  return shell.railsOpen ? "Hide subthreads" : "Show subthreads";
}

export function RailsToggle() {
  const shell = useShell();
  const navigate = useNavigation();
  const expanded = shell.railsOpen && !shell.focusMode;
  const label = toggleLabel(shell);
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
            className="shell-rails-toggle"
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
  const navigate = useNavigation();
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
