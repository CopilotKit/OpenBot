import { formatDate, formatTime } from "@openbot/shared/time-text";
import type { ReactNode } from "react";
import { StepIcon } from "@/components/channels/tool-activity";
import { Badge, FigureLink, GalleryFrame } from "@/components/gallery/frame";
import { cn } from "@/lib/utils";

/**
 * What every app's card is drawn in: the gallery's card (`GalleryFrame`), so it reads as the charts,
 * tables and records a Bot draws, under the app's own logo and name. `changed`: the call made or
 * changed what it shows, rather than reading it.
 */
export function ConnectorCardFrame({
  appId,
  appName,
  title,
  changed,
  children,
}: {
  appId: string;
  appName: string;
  title: string;
  changed: boolean;
  children: ReactNode;
}) {
  return (
    <GalleryFrame
      action={changed ? <Badge tone="positive">Updated</Badge> : undefined}
      caption={appName}
      icon={<StepIcon appId={appId} kind="connector" size="size-5" />}
      title={title}
    >
      {children}
    </GalleryFrame>
  );
}

/**
 * Each record with a key of its own, from what it holds: two records alike (a title and a start an
 * app repeats) are told apart by how many came before, so a row keeps its key when rows arrive.
 */
export function keyed<T>(items: readonly T[]): [string, T][] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const said = JSON.stringify(item);
    const count = seen.get(said) ?? 0;
    seen.set(said, count + 1);
    return [`${count}:${said}`, item];
  });
}

/** The card's rows: one thing each, parted by a hairline, as a page's list of rows is. */
export function CardRows({ children }: { children: ReactNode }) {
  return (
    <ul className="-my-1 divide-y divide-border" data-slot="connector-rows">
      {children}
    </ul>
  );
}

/**
 * One row, opening where it came from when the app gave a web address for it (`FigureLink`: a new
 * tab, no referrer), named by what it is.
 */
export function CardRow({
  href,
  name,
  children,
  className,
}: {
  href: string | undefined;
  name: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <li className="py-1">
      <FigureLink
        className={cn("-mx-2 flex gap-3 px-2 py-1.5", className)}
        href={href}
        name={name}
      >
        {children}
      </FigureLink>
    </li>
  );
}

/** A muted line of details under a row's title, parted by dots, skipping what isn't there. */
export function Details({ parts }: { parts: (string | undefined | null)[] }) {
  const said = parts.filter((part): part is string => Boolean(part?.trim()));
  if (said.length === 0) return null;
  return (
    <p className="truncate text-xs text-muted-foreground">{said.join(" · ")}</p>
  );
}

/** A date alone ("2027-01-02") as that day where the person is, not midnight in London. */
export function localDay(value: string): Date {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  return new Date(value);
}

/** The person's day a moment falls on, as a key: "2027-0-2". */
export function dayKey(at: Date): string {
  return `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
}

/** A day as the person's calendar says it: Today, Tomorrow, Yesterday, or "Saturday, Jan 2". */
export function dayName(at: Date, now = new Date()): string {
  const days = Math.round(
    (new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  return formatDate(at, {
    weekday: "long",
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** A clock time where the person is: "9:00 AM". */
export function clock(at: Date): string {
  return formatTime(at, { hour: "numeric", minute: "2-digit" });
}

/**
 * When something was sent or changed, short: a time today, a day and month this year, a date before.
 * Empty for what isn't a time.
 */
export function shortWhen(value: string | undefined, now = new Date()): string {
  if (!value) return "";
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return "";
  if (dayKey(at) === dayKey(now)) return clock(at);
  return formatDate(at, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
