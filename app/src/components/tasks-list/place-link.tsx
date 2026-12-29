import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { showInChat } from "@/lib/channels/show-in-chat";
import { openItemDialog } from "@/lib/item-dialog";
import type { EntryPlace } from "@/lib/tasks-list/place";

/** A press the browser opens in another tab or window: a modifier held, or not the main button. */
export function isNewTabPress(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

/**
 * A link to where an entry opens (lib/tasks-list/place.ts `entryPlace`): its conversation, its source
 * in the app it came from (in a new tab, as the Tasks list's "Open gmail.com" does), or its row on
 * the Tasks list. Given no place, nothing: a caller draws its words plain, never as a link.
 *
 * Takes the props of whatever it stands in for (a Button's `render`, a row's class), so one link is
 * drawn every way the surfaces need it.
 */
export function PlaceLink({
  place,
  children,
  onClick,
  ...props
}: {
  place: NonNullable<EntryPlace>;
  children?: ReactNode;
} & Omit<ComponentProps<"a">, "href" | "target" | "rel" | "children">) {
  switch (place.kind) {
    case "conversation":
      return (
        <Link
          {...props}
          onClick={(event) => {
            onClick?.(event);
            /*
             * THE PRESS LANDS ON WHAT IT IS FOR, WHETHER OR NOT THE CONVERSATION IS OPEN ALREADY: its
             * approval's card is put in view and marked. Asked for here, not on arrival, because a
             * link to the page already open goes nowhere new (found in dogfooding, 20 Dec 2026:
             * Review on Needs you did nothing over its own conversation). A press that opens a new tab
             * leaves this one where it is.
             */
            if (
              place.approvalId &&
              !event.defaultPrevented &&
              !isNewTabPress(event)
            )
              showInChat(place.channelId, {
                messageId: null,
                approvalId: place.approvalId,
              });
          }}
          params={{ channelId: place.channelId }}
          to="/channel/$channelId"
        >
          {children}
        </Link>
      );
    case "source":
      return (
        <a
          {...props}
          href={place.href}
          onClick={onClick}
          rel="noreferrer"
          target="_blank"
        >
          {children}
        </a>
      );
    case "item":
      /*
       * Opens the item in its dialog over this screen (Guido, 2026-12-21). Still a link to its own
       * page, so a press that opens a new tab gets the page, and a sheet it sits in closes as it
       * does for any link (`closeOnGoing`).
       */
      return (
        <a
          {...props}
          data-opens-item=""
          href={`/items/${encodeURIComponent(place.itemId)}`}
          onClick={(event) => {
            onClick?.(event);
            if (event.defaultPrevented || isNewTabPress(event)) return;
            event.preventDefault();
            openItemDialog(place.itemId);
          }}
        >
          {children}
        </a>
      );
    case "answer":
      return (
        <Link
          {...props}
          onClick={onClick}
          search={{ entry: place.entryId }}
          to="/chief-of-staff/tasks"
        >
          {children}
        </Link>
      );
  }
}
