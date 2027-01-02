import type { FetchStatus } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { Skeleton } from "@/components/ui/skeleton";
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

/**
 * How long a first read may take before its section says it is loading. The design: "Delay a
 * skeleton for a genuinely empty read by about 160 ms", so a read that answers at once never
 * flashes one.
 */
export const LOADING_SHOWN_AFTER_MS = 160;

/** Whether `on` has held for `afterMs`: false again the moment it stops. */
export function useShownAfter(
  on: boolean,
  afterMs: number = LOADING_SHOWN_AFTER_MS,
): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), afterMs);
    return () => clearTimeout(timer);
  }, [on, afterMs]);
  return on && shown;
}

/**
 * EVERY SETTINGS SECTION WHOSE READ HASN'T ANSWERED SAYS WHICH WAY. A section that drew nothing until
 * its read answered, and a line only on `error`, said nothing at all while the read waited offline
 * (TanStack Query's `paused`) or was being asked again after a failure (the failure is then its
 * `failureReason`): the person couldn't tell "nothing here" from "couldn't load". So, in place of the
 * section's content while it has no data:
 *
 * - the read failed, waits for the connection, or is being asked again: the section's own
 *   "Couldn't load…" sentence ({@link ValueUnknownLine}, calm for OpenBot holding off);
 * - a first read still on its way past {@link LOADING_SHOWN_AFTER_MS}: the app's loading rows
 *   (`LoadingRows`, the shape of the rows to come, one status named by `loading`);
 * - a read that isn't asked (switched off) or answers at once: nothing.
 *
 * As the design's loading guidance has it ("Settings and billing: for missing values reserve the
 * field, show status"), and as the leading design systems do: a skeleton only after a short delay,
 * and an error said in place with its way back.
 */
export function NotReadYet({
  read,
  said,
  loading,
  rows = 1,
  shape = "rows",
  saidElsewhere = false,
  className,
}: {
  read: SettingRead;
  /**
   * The section already says a failed read in a line of its own (above its rows, beside another
   * read's): this then says only that it is waiting, offline or being asked again.
   */
  saidElsewhere?: boolean;
  /** The section's own "Couldn't load …. Try again in a moment." */
  said: string;
  /** What is loading, read once by a screen reader: "Loading your sessions". */
  loading: string;
  /** How many rows the loaded section draws, about: the placeholder keeps their height. */
  rows?: number;
  /**
   * `rows` for a section (its rows to come); `line` inside a row whose title is already drawn, in
   * place of its description (the bar `LoadingRows` draws there).
   */
  shape?: "rows" | "line";
  /** The line's place in the section (its margin, as the section's other lines have). */
  className?: string;
}): ReactNode {
  const unknown = valueUnknown(read);
  const waiting =
    !unknown && read.data === undefined && read.fetchStatus === "fetching";
  const shown = useShownAfter(waiting);
  if (saidElsewhere && read.error) return null;
  if (unknown)
    return <ValueUnknownLine className={className} read={read} said={said} />;
  if (!shown) return null;
  if (shape === "line")
    return (
      <div aria-label={loading} data-value-loading="" role="status">
        <Skeleton
          aria-hidden="true"
          className="h-3 w-3/5 max-w-64 motion-reduce:animate-none"
        />
      </div>
    );
  return (
    <div data-value-loading="">
      <LoadingRows label={loading} rows={rows} />
    </div>
  );
}
