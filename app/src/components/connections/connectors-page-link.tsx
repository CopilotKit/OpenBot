import {
  CONNECTORS_PAGE_LINK,
  CONNECTORS_PAGE_PATH,
} from "@openbot/shared/connectors-page";
import { Link } from "@tanstack/react-router";

/**
 * "the Connectors page", its name linked to it: how every sentence in the app sends a person to add or
 * reconnect an account. It names the page, never where it sits (today's sidebar, the new design's
 * Settings), so it is true in both designs (shared/connectors-page.ts). A sentence that can't carry a
 * link says `CONNECTORS_PAGE` from the same file.
 *
 * `onFollow` runs as the link is followed: a dialog the sentence is in closes, so the page shows.
 * `children` replaces the words for the one sentence whose words are the new design's own ("Add
 * accounts in Settings under Connectors", New Bot, drawn only in the new design).
 */
export function ConnectorsPageLink({
  onFollow,
  children,
}: {
  onFollow?: () => void;
  children?: string;
}) {
  const link = (
    <Link
      className="underline underline-offset-4"
      data-connectors-page-link=""
      onClick={onFollow}
      to={CONNECTORS_PAGE_PATH}
    >
      {children ?? CONNECTORS_PAGE_LINK}
    </Link>
  );
  return children ? link : <>the {link}</>;
}
