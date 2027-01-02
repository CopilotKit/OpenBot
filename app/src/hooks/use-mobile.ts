import { useSyncExternalStore } from "react";

const MOBILE = "(max-width: 767px)";

function mobile(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.(MOBILE).matches === true
  );
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(MOBILE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Read the viewport on the first render. Mounting a desktop sidebar for even one
 * frame starts a conversation read before the person opens the phone sheet. */
export function useIsMobile() {
  return useSyncExternalStore(subscribe, mobile, () => false);
}
