import type { ReactNode } from "react";
import { Badge as StatusBadge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * A card a Bot draws, as the design's kit draws a card in a reply: the card's own surface, hairline
 * border and 12px corners, 20px in, the title in 14px semibold with its one line 12px under it, and
 * 16px between the heading and the body, with no line between them. A figure rather than `Card`,
 * since the heading is its caption; drawn in `Card`'s own classes.
 */

export function GalleryFrame({
  title,
  caption,
  action,
  className,
  pendingTitle,
  children,
}: {
  /** For a frame placed in a layout of its own, such as a dashboard's grid: its width and margin. */
  className?: string;
  title?: string;
  /** One line under the title. The Bot's reason for showing this, not a description of the widget. */
  caption?: string;
  /** Buttons that act on what is shown, drawn beside the title rather than under the body. */
  action?: ReactNode;
  /** Keep the title row in place while the first arguments are arriving. */
  pendingTitle?: boolean;
  children: ReactNode;
}) {
  return (
    <figure
      data-slot="gallery-frame"
      className={cn(
        "my-2 flex w-full max-w-2xl flex-col gap-4 overflow-hidden rounded-lg border border-border bg-card p-5 text-card-foreground",
        className,
      )}
    >
      {(title || action || pendingTitle) && (
        <figcaption className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? (
              <p className="truncate font-semibold text-sm">{title}</p>
            ) : pendingTitle ? (
              <div className="flex h-5 w-32 items-center">
                <GalleryPlaceholder className="h-2.5 w-full" />
              </div>
            ) : null}
            {caption ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{caption}</p>
            ) : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </figcaption>
      )}
      <div className="min-w-0">{children}</div>
    </figure>
  );
}

/** A decorative part of a loading component. Its parent supplies the status. */
export function GalleryPlaceholder({ className }: { className: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "image-painting block rounded-md bg-muted-foreground/15",
        className,
      )}
    />
  );
}

/** Fixed semantic tone vocabulary for model-filled components. */
export type Tone = "neutral" | "positive" | "caution" | "negative";

/** A tone is the app's status badge of that meaning, so a card's badge is every other badge. */
const TONES = {
  // The design's neutral badge is gray ("No change"), as `muted` is.
  neutral: "muted",
  positive: "success",
  caution: "warning",
  negative: "destructive",
} as const satisfies Record<Tone, string>;

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return <StatusBadge variant={TONES[tone] ?? "muted"}>{children}</StatusBadge>;
}

/** Only web addresses become links. Anything else the model wrote is shown as text. */
export function isWebAddress(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

/**
 * A figure that opens where it came from, when the Bot gave a web address for it.
 *
 * Optional: with no address, or with anything but http(s), this is exactly what was drawn before,
 * `wrap` deciding whether that was a `div` with `className` or the children alone. With one, it is
 * an ordinary link opened the way a source under a chart is: a new tab, no referrer, which OpenBot
 * Desktop hands to the person's own browser. Named by `name`, the figure's label and value, since a
 * bar or a row read alone says neither.
 */
export function FigureLink({
  href,
  name,
  className,
  wrap = true,
  children,
}: {
  href: unknown;
  name: string;
  className?: string;
  wrap?: boolean;
  children: ReactNode;
}) {
  if (!isWebAddress(href))
    return wrap ? <div className={className}>{children}</div> : children;
  return (
    <a
      aria-label={name}
      className={cn(
        className ?? "-m-1 block p-1",
        "rounded-md transition-colors hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
      )}
      href={href}
      rel="noreferrer noopener"
      target="_blank"
    >
      {children}
    </a>
  );
}
