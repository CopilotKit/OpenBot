import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect } from "react";
import { postToShell, tabForPath } from "./bridge";
import {
  trackConversationParents,
  isConversationPath,
  conversationParent,
  returnFromConversation,
  tabAtRoot,
} from "./conversation-navigation";
import { nativeShell } from "./shell";

/** `ready` goes once per page load, not once per mount (StrictMode mounts twice in development). */
let readySent = false;

/** For tests: let the next mount say `ready` again. */
export function forgetReadyForTests(): void {
  readySent = false;
}

/**
 * Tells the native shell the router is up, then where the page is after every navigation that
 * settled: the pathname, the shell's tab for it, and whether the page is behind the sign-in gate
 * (`/_authed`), which only a signed-in person reaches. Nothing outside the shell.
 *
 * Mounted once, at the root, so pages outside the gate (`/sign`) are told too.
 */
export function useNativeShellRouteReports(): void {
  const router = useRouter();
  const inShell = nativeShell() !== null;
  const stack =
    inShell && window.__OPENBOT_NATIVE_SHELL__?.conversationStack === true;
  const settled = useRouterState({
    select: (state) =>
      state.status === "idle" && state.resolvedLocation
        ? `${state.matches.some((match) => match.routeId === "/_authed") ? "1" : "0"}${state.resolvedLocation.pathname}`
        : null,
  });

  useLayoutEffect(() => {
    if (inShell) return trackConversationParents(router.history);
  }, [inShell, router]);

  // Take the outgoing screen before React replaces it. Route reports below confirm the destination.
  useLayoutEffect(() => {
    if (!stack) return;
    const off = router.subscribe(
      "onBeforeNavigate",
      ({ fromLocation, toLocation, pathChanged }) => {
        if (!fromLocation || !pathChanged) return;
        const parent = tabAtRoot(fromLocation.pathname);
        const target = tabAtRoot(toLocation.pathname);
        if (parent && isConversationPath(toLocation.pathname))
          postToShell({
            type: "conversation-transition",
            action: "push",
            tab: parent,
          });
        else if (target && isConversationPath(fromLocation.pathname))
          postToShell({
            type: "conversation-transition",
            action: "pop",
            tab: target,
          });
      },
    );
    const back = (event: Event) => {
      if (!isConversationPath(router.history.location.pathname)) return;
      event.preventDefault();
      returnFromConversation(router.history);
    };
    window.addEventListener("openbot:conversation-back", back);
    return () => {
      off();
      window.removeEventListener("openbot:conversation-back", back);
    };
  }, [router, stack]);

  // A layout effect, so `ready` goes before anything a page says from its own effects (`signed-out`).
  useLayoutEffect(() => {
    if (!inShell || readySent) return;
    readySent = true;
    postToShell(
      stack ? { type: "ready", conversationStack: true } : { type: "ready" },
    );
  }, [inShell, stack]);

  useEffect(() => {
    if (!inShell || settled === null) return;
    const path = settled.slice(1);
    postToShell({
      type: "route",
      path,
      tab: isConversationPath(path)
        ? conversationParent(router.history, router.state.location).tab
        : tabForPath(path),
      signedIn: settled.startsWith("1"),
      ...(stack && isConversationPath(path)
        ? { conversation: true as const }
        : {}),
    });
  }, [inShell, settled, router, stack]);
}
