import { type AnyRouter, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { desktopShell } from "@/lib/desktop/shell";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { useSettingsLauncher } from "@/lib/settings-launcher";
import { KEYBOARD_SHORTCUTS_SECTION } from "./hotkeys";
import { useHotkey } from "./use-hotkey";

/**
 * How long a mouse's back or forward button waits to see whether the window went back by itself.
 * WebView2 may turn the button into the browser's own Back (Windows sends it as a command, which
 * the page can't cancel); WebKit leaves it to the page. Waiting this long, then going back only if
 * nothing has, does it once on either.
 */
const MOUSE_BUTTON_SETTLE_MS = 80;

/** `MouseEvent.button` for a mouse's back and forward buttons (UI Events). */
const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;

/**
 * The app-wide shortcuts, bound once for the whole signed-in app.
 *
 * Mounted in `_authed` rather than `_app`, so a person on settings or admin can start a chat
 * without first clicking back into the app frame. Renders nothing; it exists to be a component
 * because binding needs hooks and `_authed`'s route component is where the whole signed-in tree
 * hangs.
 */
export function AppHotkeys() {
  const navigate = useNavigate();
  const router = useRouter();

  // Same destination as the sidebar's + button: the new-channel composer.
  useHotkey("new-chat", () => {
    navigate({ to: "/channel/new" });
  });

  useHotkey("settings", () => {
    navigate({ to: "/settings" });
  });

  // In the new design the shortcuts are listed in Help, not General.
  const redesign = useRedesignDrawn();
  useHotkey("keyboard-shortcuts", () => {
    navigate({
      to: redesign ? "/settings/help" : "/settings",
      hash: KEYBOARD_SHORTCUTS_SECTION,
    });
  });

  // Focus back to what opened Settings when it closes, in the new design (lib/settings-launcher.ts).
  useSettingsLauncher();

  useHotkey("back", () => goBack(router));
  useHotkey("forward", () => router.history.forward());

  /*
   * A mouse's back and forward buttons, in OpenBot Desktop: a browser has them already. Claude's and
   * ChatGPT's desktop apps take them as Back and Forward too.
   */
  useEffect(() => {
    if (!desktopShell()) return;
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== MOUSE_BACK && event.button !== MOUSE_FORWARD) return;
      event.preventDefault();
      const before = router.history.location.state.__TSR_key;
      const backward = event.button === MOUSE_BACK;
      window.setTimeout(() => {
        if (router.history.location.state.__TSR_key !== before) return;
        if (backward) goBack(router);
        else router.history.forward();
      }, MOUSE_BUTTON_SETTLE_MS);
    };
    // The button's press too, or a browser may take it as the start of its own Back.
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === MOUSE_BACK || event.button === MOUSE_FORWARD)
        event.preventDefault();
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [router]);

  return null;
}

/**
 * Back, never out of OpenBot: at the window's first page there is nothing of OpenBot's to go back
 * to, and before it, in OpenBot Desktop, is the setup screen.
 */
function goBack(router: AnyRouter) {
  if (router.history.canGoBack()) router.history.back();
}
