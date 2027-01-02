import { Fragment, type ReactNode, useSyncExternalStore } from "react";
import { onEraChange, pageEra } from "@/lib/page-person";

/**
 * Everything inside is built for the person the page is for.
 *
 * Keyed by the page's era (lib/page-person.ts), which moves each time the page's person is forgotten:
 * a sign-out, or another person arriving without a page load (embedded, the host switching people).
 * So every screen, dialog and box is built again, and nothing a component held for the last person
 * (words in the message box, text typed in a dialog or the search box, a message being edited, a
 * send put back after it failed) is on the next person's screen. As a reload would leave it.
 */
export function PersonBoundary({ children }: { children: ReactNode }) {
  const era = useSyncExternalStore(onEraChange, pageEra, pageEra);
  return <Fragment key={era}>{children}</Fragment>;
}
