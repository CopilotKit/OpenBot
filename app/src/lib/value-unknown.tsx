import type { FetchStatus } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { loadFailure } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

/** What a settings control's read says about itself: the parts of a `useQuery` result this reads. */
export type SettingRead = {
  readonly data: unknown;
  readonly error: unknown;
  readonly failureCount: number;
  readonly failureReason: unknown;
  readonly fetchStatus: FetchStatus;
};

/**
 * Whether a setting's value isn't known and won't be until the server answers: nothing read yet, and
 * the read failed, is waiting for the connection (offline, or OpenBot not answering: TanStack Query
 * calls it `paused`), or has failed at least once and is being asked again (the failure is then its
 * `failureReason`, not its `error`, until the last try).
 *
 * A first read that is simply on its way is not this: it is loading, and answers in a moment.
 */
export function valueUnknown(read: SettingRead): boolean {
  if (read.data !== undefined) return false;
  return (
    Boolean(read.error) ||
    read.fetchStatus === "paused" ||
    read.failureCount > 0
  );
}

/**
 * EVERY SETTINGS CONTROL WHOSE VALUE ISN'T KNOWN SAYS SO, BESIDE IT. A switch or a menu that shows a
 * setting read from the server can't be pressed until that setting has been read, or it would save
 * over a choice nobody saw. Drawn alone, though, it reads as Off and as broken: with the browser
 * offline, the read paused, and its screen said nothing at all, only a disabled Off switch (seen on
 * the new design's Notifications, Proactivity). So each such control puts this line under its name:
 * the screen's own "Couldn't load…" sentence, or the server's calm one when OpenBot is holding off
 * (`loadFailure`). Nothing while the value is known, or while a first read is simply on its way.
 *
 * As the design guidance that covers it says: a disabled control says why it is disabled (W3C's WCAG
 * 3 draft, "Disabled controls explained"; Cloudscape, "Disabled and read-only states").
 */
export function ValueUnknownLine({
  read,
  said,
  className,
}: {
  read: SettingRead;
  /** The control's own "Couldn't load your …. Try again in a moment." */
  said: string;
  className?: string;
}): ReactNode {
  if (!valueUnknown(read)) return null;
  const failed = read.error ?? read.failureReason;
  return (
    <p
      className={cn("text-destructive text-sm", className)}
      data-value-unknown=""
      role="alert"
    >
      {failed ? loadFailure(failed, said) : said}
    </p>
  );
}
