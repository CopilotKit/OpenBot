import type {
  GenerateImageResult,
  ImageAspect,
} from "@openbot/shared/generate-image";
import { useReducedMotion } from "motion/react";
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import {
  IconAlertTriangle,
  IconDownload,
  IconExternalLink,
  IconPhotoAi,
  IconPhotoOff,
  IconSparkles,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { attachmentAddress } from "@/lib/channels/attachments";
import { fileSize } from "@/lib/computers/sent-file";
import { cn } from "@/lib/utils";
import { AttachmentLightbox, unavailableSentence } from "./attachment-view";

/**
 * A picture a Bot made for the person (`generate_image`), as it sits in the conversation.
 *
 * WHAT IT IS FOR. The person asked for a picture and wants the picture: in the chat, full screen on a
 * click, and saved under a name that says what it is. So the card is the picture, at its own shape,
 * with what was asked for, which model made it and a Download button. It is the card a sent file
 * draws (`SentFileCard`): the same border, fill and corners, the same lightbox the person's own
 * pictures open in, the same Download button, so it reads as one more thing the Bot handed over.
 *
 * ONE CARD FOR THE WHOLE CALL, SO NOTHING JUMPS. While the model works, the card is already there at
 * the shape the picture will have, painted in piece by piece (frame, picture, caption), with the
 * prompt and "Making the image". When the answer comes the picture fades in inside the same box.
 *
 * Drawn from the call's stored answer alone, so a reopened conversation and a task's thread draw the
 * same card. The picture is read from the conversation's own attachment address, as a sent file is.
 */

/** The width and height each shape is drawn at before the picture says its own. */
const ASPECT_SIZE: Record<ImageAspect, readonly [number, number]> = {
  square: [1, 1],
  portrait: [2, 3],
  landscape: [3, 2],
};

/**
 * The card's width. A sent file's card is up to 24rem across; a tall picture at that width would
 * stand taller than a phone's screen, so a picture is never more than 28rem high and its card narrows
 * with it.
 */
function cardWidth(ratio: number): CSSProperties {
  return { maxWidth: `min(24rem, ${(28 * ratio).toFixed(3)}rem)` };
}

/** What the card says above the reason when no picture was made. */
const NOT_MADE: Record<
  Extract<GenerateImageResult, { ok: false }>["reason"],
  string
> = {
  no_image_model: "No image model to use",
  unknown_model: "That image model isn't available",
  refused: "The image model turned this down",
  needs_verification: "The image model needs verification",
  limit_reached: "Image limit reached",
  too_large: "The image was too large to keep",
  failed: "Couldn't make the image",
};

/** What the link to fix it says, for the reasons that come with one of their own. */
const FIX_LABEL: Partial<
  Record<Extract<GenerateImageResult, { ok: false }>["reason"], string>
> = {
  needs_verification: "Verify your organization",
  limit_reached: "Upgrade your plan",
};

/**
 * When an image limit ends, in the person's own time and plain words: "today at 3:40 PM", "tomorrow
 * at 9:00 AM", "on Tuesday, December 2 at 9:00 AM". Null for a time already past or unreadable, so
 * the card never says a limit resets in the past.
 */
export function resetsWhen(iso: string, now: Date = new Date()): string | null {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime()) || at.getTime() <= now.getTime())
    return null;
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  const startOf = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(at) - startOf(now)) / 86_400_000);
  if (days === 0) return `today at ${clock}`;
  if (days === 1) return `tomorrow at ${clock}`;
  const day = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(at);
  return `on ${day} at ${clock}`;
}

/** "A", "A or B", "A, B or C". */
function orList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/* -------------------------------------------------------------------------------------------------
 * Paint-in. Each part of the card goes from an outline to a filled shape to itself, a part at a time,
 * the frame first and the caption last, so the card looks drawn rather than dropped in. In the app's
 * own colours: a dashed border, then the muted fill skeletons use, then the real thing. With reduced
 * motion, and for a card drawn finished (a reload), every part is drawn as itself at once.
 * ---------------------------------------------------------------------------------------------- */

type PaintPhase = "outline" | "filled" | "drawn";

const PAINT_STEP_MS = 180;
const OUTLINE_MS = 140;
const FILLED_MS = 160;

function usePaintPhase(order: number, paint: boolean): PaintPhase {
  const still = useReducedMotion() === true;
  const animate = paint && !still;
  const [phase, setPhase] = useState<PaintPhase>(animate ? "outline" : "drawn");
  useEffect(() => {
    if (!animate) {
      setPhase("drawn");
      return;
    }
    const start = order * PAINT_STEP_MS;
    const toFilled = setTimeout(() => setPhase("filled"), start + OUTLINE_MS);
    const toDrawn = setTimeout(
      () => setPhase("drawn"),
      start + OUTLINE_MS + FILLED_MS,
    );
    return () => {
      clearTimeout(toFilled);
      clearTimeout(toDrawn);
    };
  }, [animate, order]);
  return phase;
}

/** A line of text that paints in: a muted bar in its place until its turn, the words after. */
function PaintedText({
  phase,
  className,
  children,
}: {
  phase: PaintPhase;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={cn("relative block", className)}>
      <span
        className={cn(
          "transition-opacity duration-200",
          phase === "drawn" ? "opacity-100" : "opacity-0",
        )}
      >
        {children}
      </span>
      {phase === "drawn" ? null : (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-[0.2em] left-0 w-3/4 rounded-md",
            phase === "outline"
              ? "border border-border border-dashed"
              : "bg-muted",
          )}
        />
      )}
    </span>
  );
}

/** The small square beside the words, as a sent file's card has for its kind. */
function IconTile({
  phase = "drawn",
  tone = "muted",
  children,
}: {
  phase?: PaintPhase;
  tone?: "muted" | "destructive";
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-lg border transition-colors duration-200",
        phase === "outline"
          ? "border-border border-dashed bg-transparent"
          : "border-border bg-background",
        tone === "destructive" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "grid place-items-center transition-opacity duration-200",
          phase === "drawn" ? "opacity-100" : "opacity-0",
        )}
      >
        {children}
      </span>
    </span>
  );
}

export type GeneratedImageCardProps = {
  /** What the Bot asked for, from the call's arguments, while there is no answer to read it from. */
  prompt?: string;
  /** The shape the Bot asked for, which the card takes while the picture is being made. */
  aspect?: ImageAspect;
  /** The call's answer, once there is one. */
  result?: GenerateImageResult | null;
  /**
   * There is no answer and none is coming: the turn ended (stopped, or the page closed) before the
   * picture was ready. Otherwise a call with no answer is being made.
   */
  stopped?: boolean;
  /**
   * The runtime's own words for a call it closed without an answer of this tool's shape (a stopped
   * run, a server that restarted). Said as the reason the picture wasn't made.
   */
  closedWith?: string;
};

/**
 * The card for one `generate_image` call, in whichever state it is in: being made, made, or not made.
 */
export function GeneratedImageCard({
  prompt,
  aspect,
  result,
  stopped = false,
  closedWith,
}: GeneratedImageCardProps) {
  if (result && !result.ok)
    return (
      <NotMade
        fixLabel={FIX_LABEL[result.reason]}
        fixUrl={result.fixUrl}
        heading={NOT_MADE[result.reason]}
        message={result.message}
        prompt={prompt}
        resets={
          result.reason === "limit_reached" && result.resetsAt
            ? resetsWhen(result.resetsAt)
            : null
        }
        tone={result.reason === "failed" ? "destructive" : "muted"}
      />
    );
  if (!result && (stopped || closedWith))
    return (
      <NotMade
        heading={
          closedWith
            ? "Couldn't make the image"
            : "Stopped before the image was ready"
        }
        message={closedWith ?? "Ask again to make it."}
        prompt={prompt}
        tone="muted"
      />
    );
  return <Picture aspect={aspect} prompt={prompt} result={result ?? null} />;
}

/** The picture being made, and then made: one figure throughout, so nothing moves when it lands. */
function Picture({
  prompt,
  aspect,
  result,
}: {
  prompt?: string;
  aspect?: ImageAspect;
  result: Extract<GenerateImageResult, { ok: true }> | null;
}) {
  // Painted in only when it starts out being made; a card drawn finished (a reload) is just there.
  const [paint] = useState(() => result === null);
  const frame = usePaintPhase(0, paint);
  const picture = usePaintPhase(1, paint);
  const tile = usePaintPhase(2, paint);
  const words = usePaintPhase(3, paint);

  const image = result?.image;
  const address = image ? attachmentAddress(image.url) : undefined;
  const [wide, high] =
    image?.width && image.height
      ? [image.width, image.height]
      : // Only a shape the card knows: anything else is square until it is known.
        Object.hasOwn(ASPECT_SIZE, aspect ?? "")
        ? ASPECT_SIZE[aspect as ImageAspect]
        : ASPECT_SIZE.square;
  const ratio = wide / high;
  const aspectRatio = `${wide} / ${high}`;
  const [loaded, setLoaded] = useState(false);
  const [failedToLoad, setFailedToLoad] = useState(false);
  // A picture the browser already holds can be complete before React listens for its load.
  const seeIfLoaded = useCallback((element: HTMLImageElement | null) => {
    if (element?.complete && element.naturalWidth > 0) setLoaded(true);
  }, []);

  if (image && failedToLoad)
    return (
      <div
        className="my-2 flex w-full max-w-sm items-center gap-3 rounded-xl border border-destructive border-dashed p-3 text-destructive"
        role="note"
      >
        <IconAlertTriangle aria-hidden className="size-5 shrink-0" />
        <p className="min-w-0 text-sm">{unavailableSentence(image.name)}</p>
      </div>
    );

  const askedFor = result?.prompt || prompt || "";
  const making = !result;

  return (
    <figure
      aria-busy={making || undefined}
      aria-label={
        image ? `Picture from the Bot: ${image.name}` : "Making the image"
      }
      className={cn(
        "my-2 flex w-full flex-col overflow-hidden rounded-xl border transition-colors duration-200",
        frame === "outline"
          ? "border-border border-dashed bg-transparent"
          : "border-border bg-muted/40",
      )}
      data-generated-image={making ? "making" : "made"}
      style={cardWidth(ratio)}
    >
      <div
        className={cn(
          "relative w-full overflow-hidden transition-colors duration-200",
          picture === "outline" ? "bg-transparent" : "bg-muted",
        )}
        style={{ aspectRatio }}
      >
        {/* While there is nothing to show, a soft light moves across where the picture will be. */}
        {!loaded && picture === "drawn" ? (
          <div aria-hidden className="image-painting absolute inset-0">
            <IconPhotoAi className="absolute top-1/2 left-1/2 size-8 -translate-x-1/2 -translate-y-1/2 text-muted-foreground/40" />
          </div>
        ) : null}
        {image && address ? (
          <AttachmentLightbox
            filename={image.name}
            rounded="rounded-none"
            url={address}
          >
            <img
              alt={askedFor || image.name}
              className={cn(
                "block w-full object-contain transition-opacity duration-500",
                loaded ? "opacity-100" : "opacity-0",
              )}
              onError={() => setFailedToLoad(true)}
              onLoad={() => setLoaded(true)}
              ref={seeIfLoaded}
              src={address}
              style={{ aspectRatio }}
            />
          </AttachmentLightbox>
        ) : null}
      </div>
      <figcaption
        className={cn(
          "flex items-center gap-3 border-t p-3 transition-colors duration-200",
          frame === "outline" ? "border-border border-dashed" : "border-border",
        )}
      >
        <IconTile phase={tile}>
          <IconPhotoAi aria-hidden className="size-5" />
        </IconTile>
        <span className="min-w-0 flex-1">
          {making ? (
            <>
              <PaintedText phase={words}>
                <span
                  className="tool-line-running font-medium text-sm"
                  role="status"
                >
                  Making the image
                </span>
              </PaintedText>
              {askedFor ? (
                <PaintedText
                  className="mt-0.5 text-muted-foreground text-xs"
                  phase={words}
                >
                  <span className="line-clamp-2">{askedFor}</span>
                </PaintedText>
              ) : null}
            </>
          ) : (
            <>
              {/* `title` because a long prompt is cut, not wrapped, in the narrow column. */}
              <span
                className="block truncate font-medium text-sm"
                title={askedFor || image?.name}
              >
                {askedFor || image?.name}
              </span>
              {/* The model that made it and the picture's size, on one line even on a phone. */}
              <span
                className="block truncate text-muted-foreground text-xs"
                title={`Made with ${result.model.label}`}
              >
                {result.model.label} ·{" "}
                {image?.width && image.height
                  ? `${image.width} × ${image.height}`
                  : fileSize(image?.sizeBytes ?? 0)}
              </span>
            </>
          )}
        </span>
        {image && address ? (
          <Button
            aria-label={`Download ${image.name}`}
            nativeButton={false}
            render={<a download={image.name} href={address} />}
            size="sm"
            variant="outline"
          >
            <IconDownload data-icon="inline-start" />
            Download
          </Button>
        ) : null}
      </figcaption>
      {result?.otherModels?.length ? (
        <p className="flex items-start gap-2 border-border border-t px-3 py-2 text-muted-foreground text-xs">
          <IconSparkles aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            You can also ask for{" "}
            {orList(result.otherModels.map((model) => model.label))} by name.
          </span>
        </p>
      ) : null}
    </figure>
  );
}

/** No picture: what happened in plain words, and where to fix it when there is a place to. */
function NotMade({
  heading,
  message,
  prompt,
  fixUrl,
  fixLabel,
  resets = null,
  tone,
}: {
  heading: string;
  message: string;
  prompt?: string;
  fixUrl?: string;
  /** What the link says; "Open <its site>" when the reason has no words of its own. */
  fixLabel?: string;
  /** When an image limit ends, in words (`resetsWhen`), or null when nobody said. */
  resets?: string | null;
  tone: "muted" | "destructive";
}) {
  let host = "";
  try {
    host = fixUrl ? new URL(fixUrl).hostname : "";
  } catch {
    host = "";
  }
  return (
    <div
      aria-label={heading}
      className="my-2 flex w-full max-w-sm flex-col gap-3 rounded-xl border border-border bg-muted/40 p-3"
      data-generated-image="not-made"
      role="note"
    >
      <div className="flex items-start gap-3">
        <IconTile tone={tone}>
          <IconPhotoOff aria-hidden className="size-5" />
        </IconTile>
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-sm">{heading}</span>
          <span className="mt-0.5 block text-muted-foreground text-sm">
            {message}
          </span>
          {resets ? (
            <span className="mt-0.5 block font-medium text-sm">
              It resets {resets}.
            </span>
          ) : null}
          {prompt ? (
            <span
              className="mt-1.5 line-clamp-2 block text-muted-foreground/80 text-xs"
              title={prompt}
            >
              Asked for: {prompt}
            </span>
          ) : null}
        </span>
      </div>
      {fixUrl && host ? (
        <div className="flex justify-end">
          <Button
            nativeButton={false}
            render={
              <a href={fixUrl} rel="noopener noreferrer" target="_blank" />
            }
            size="sm"
            variant="outline"
          >
            {fixLabel ?? `Open ${host}`}
            <IconExternalLink data-icon="inline-end" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
