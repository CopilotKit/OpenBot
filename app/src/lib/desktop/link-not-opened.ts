import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { recordProblem } from "./problems";

/**
 * A LINK OPENBOT DESKTOP COULDN'T OPEN, SAID TO THE PERSON.
 *
 * Inside OpenBot Desktop a link outside the window goes to the person's browser or mail app: a site
 * outside OpenBot through the window's guard, a `mailto:` or `tel:` link and another address on this
 * computer through the window's own shim (desktop/src-tauri/src/outside-links.js). When the system
 * refused (no app for the link, a browser that wouldn't start, a refusal from the shell), the click
 * did nothing and nobody said why: the shell wrote it to its log, or Tauri's own link script left
 * it as a promise nobody handled ("Command plugin:shell|open not allowed by ACL", 186 times on
 * OpenBot Desktop from Nov 25 to Dec 12 2026).
 *
 * Now OpenBot Desktop dispatches `openbot:link-not-opened` on the window with the address and what
 * the system said. The page says the link didn't open, with the address to copy, as a browser
 * leaves the address in reach when it can't follow a link. Cancelling the event tells the shim the
 * page said it.
 */
export const DESKTOP_LINK_NOT_OPENED = "openbot:link-not-opened";

/** `openbot:link-not-opened`'s detail, as OpenBot Desktop sends it (`outside_links::not_opened_script`). */
export type DesktopLinkNotOpened = { url: string; said: string };

/** The longest address shown in the toast; the copy is always the whole of it. */
const SHOWN = 120;

function isNotOpened(detail: unknown): detail is DesktopLinkNotOpened {
  const told = detail as Partial<DesktopLinkNotOpened> | null;
  return typeof told?.url === "string" && typeof told.said === "string";
}

/** Say one link didn't open, and keep why for the troubleshooting logs. */
export function tellLinkNotOpened(
  told: DesktopLinkNotOpened,
  clipboard: Pick<Clipboard, "writeText"> | undefined = globalThis.navigator
    ?.clipboard,
) {
  recordProblem({
    kind: "page-error",
    message: `A link didn't open: ${told.said}`,
  });
  const shown =
    told.url.length > SHOWN ? `${told.url.slice(0, SHOWN - 1)}…` : told.url;
  toast.add({
    title: "Couldn't open that link",
    description: `Copy it and open it yourself: ${shown}`,
    type: "error",
    actionProps: {
      children: "Copy link",
      onClick: () => {
        void clipboard?.writeText(told.url).catch(() => {
          // A refused clipboard leaves the address on screen, where it can still be read.
        });
      },
    },
  });
}

/** Listens for OpenBot Desktop's word on a link it couldn't open, for as long as the app is open. */
export function useDesktopLinkNotOpened() {
  useEffect(() => {
    const heard = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isNotOpened(detail)) return;
      event.preventDefault();
      tellLinkNotOpened(detail);
    };
    window.addEventListener(DESKTOP_LINK_NOT_OPENED, heard);
    return () => window.removeEventListener(DESKTOP_LINK_NOT_OPENED, heard);
  }, []);
}
