import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import type { EntryPlace } from "@/lib/tasks-list/place";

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
          params={{ channelId: place.channelId }}
          to="/channel/$channelId"
        >
          {children}
        </Link>
      );
    case "source":
      return (
        <a {...props} href={place.href} rel="noreferrer" target="_blank">
          {children}
        </a>
      );
    case "answer":
      return (
        <Link
          {...props}
          search={{ entry: place.entryId }}
          to="/chief-of-staff/tasks"
        >
          {children}
        </Link>
      );
  }
}
