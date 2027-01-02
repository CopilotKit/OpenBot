import { createContext, type ReactNode, useContext } from "react";
import { statusInk } from "@/components/ui/status-tint";
import { useToolPlace } from "@/lib/copilot/tool-place";
import { cn } from "@/lib/utils";
import { CHAT_CARD, ChatFold } from "./fold";

/**
 * Inside an artifact a frame draws no card: its title over its content, set apart by space alone.
 * An artifact is already one thing on its own page, and a card around each part of it was a box in a
 * box: a dashboard of ten parts drew ten edges. In a conversation a frame stays a card, which marks
 * it off from the words around it.
 */
export const UnboxedFrames = createContext(false);

/**
 * A Bot's card in a conversation: its title, its body, and what acts on it.
 *
 * In a conversation the body is folded to fit the chat it is drawn in (`ChatFold`): what is longer
 * than the card has room for in what the conversation shows is cut and faded at its foot, with Show
 * all under it. The title row and the `footer` (a form's submit button) stay outside the fold, so what the card
 * is and what it asks for are always in view. Inside an artifact, or on paper, nothing is folded: an
 * artifact is where long content goes to be read whole.
 */
export function GalleryFrame({
  title,
  caption,
  action,
  footer,
  className,
  pendingTitle,
  icon,
  state,
  children,
}: {
  /**
   * Where a card that waits on the person stands, carried on the card: "waiting", "answered", or how
   * it closed without their answer ("not-answered", "not-run", `lib/copilot/unanswered.ts`).
   */
  state?: string;
  /** For a frame placed in a layout of its own, such as a dashboard's grid: its width and margin. */
  className?: string;
  /** A mark before the title: the logo of the app an app's card shows the answer of. */
  icon?: ReactNode;
  title?: string;
  /** One line under the title. The Bot's reason for showing this, not a description of the widget. */
  caption?: string;
  /** Buttons that act on what is shown, drawn beside the title rather than under the body. */
  action?: ReactNode;
  /** What acts on the whole card from under it, such as a form's submit: never folded away. */
  footer?: ReactNode;
  /** Keep the title row in place while the first arguments are arriving. */
  pendingTitle?: boolean;
  children: ReactNode;
}) {
  const unboxed = useContext(UnboxedFrames);
  // The call it was drawn for, so Show in chat lands on it (`findChatPlace`).
  const toolCallId = useToolPlace()?.toolCallId;
  const heading = (
    <div className="min-w-0">
      {title ? (
        <p className="truncate text-sm font-medium">{title}</p>
      ) : pendingTitle ? (
        <div className="flex h-5 w-32 items-center">
          <GalleryPlaceholder className="h-2.5 w-full" />
        </div>
      ) : null}
      {caption ? (
        <p className="mt-0.5 text-xs text-muted-foreground">{caption}</p>
      ) : null}
    </div>
  );
  return (
    <figure
      {...(unboxed ? {} : CHAT_CARD)}
      data-slot="gallery-frame"
      data-state={state}
      data-tool-call-id={toolCallId}
      data-unboxed={unboxed ? "" : undefined}
      className={cn(
        "my-2 w-full max-w-2xl",
        !unboxed && "overflow-hidden rounded-xl border border-border bg-card",
        className,
      )}
    >
      {(title || action || pendingTitle) && (
        <figcaption
          className={cn(
            "flex items-start justify-between gap-4",
            unboxed ? "pb-2" : "px-4 pt-3.5",
          )}
        >
          {icon ? (
            <div className="flex min-w-0 items-start gap-2.5">
              <div className="mt-0.5 shrink-0">{icon}</div>
              {heading}
            </div>
          ) : (
            heading
          )}
          {action ? <div className="shrink-0">{action}</div> : null}
        </figcaption>
      )}
      {unboxed ? (
        <div>{children}</div>
      ) : (
        // The fold spans the card's width and pads inside it, so a body that runs to the card's
        // edges (an artifact's table, `-mx-4`) is never cut at its sides.
        <div className="py-3">
          <ChatFold className="px-4" controlsClassName="px-4 pt-1.5">
            {children}
          </ChatFold>
        </div>
      )}
      {footer ? (
        <div className={unboxed ? "pt-3" : "px-4 pb-3"}>{footer}</div>
      ) : null}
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

const TONES: Record<Tone, string> = {
  neutral: "bg-foreground/5 text-foreground/70",
  positive: "bg-success/10 text-success",
  caution: statusInk.warning,
  negative: statusInk.destructive,
};

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
      data-badge={tone}
    >
      {children}
    </span>
  );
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
