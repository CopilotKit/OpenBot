import { type ReactNode, useState } from "react";
import { ImagePlaceholder } from "@/components/artifacts/kinds/image-placeholder";
import { IconPhoto, type Icon as IconType } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { hostOf } from "@/lib/web-resources";

/**
 * Something a Bot drew from another host, held until the person asks for it: a quiet tile in the
 * app's muted fill saying what it is and where it is from, with one button that loads it. Nothing
 * is fetched before the click (lib/web-resources.ts says why). Spans throughout, so it can stand
 * where a picture stands in a paragraph.
 */
export function HeldTile({
  icon: Icon,
  label,
  address,
  action,
  onShow,
  className,
  size = "default",
}: {
  icon: IconType;
  /** What it shows, in the Bot's words (a picture's alt text), or a plain stand-in. */
  label: string;
  /** Where it would load from: its host is named, so the person knows where the click goes. */
  address: string;
  /** The button: "Show image", "Show video". */
  action: string;
  onShow: () => void;
  className?: string;
  /** `large` on a slide, which is drawn big and shown small. */
  size?: "default" | "large";
}) {
  const host = hostOf(address);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a picture in Markdown stands inside a paragraph, where a <figure> may not.
    <span
      aria-label={label}
      className={cn(
        "flex w-full flex-col items-center justify-center gap-2 bg-muted px-6 py-6 text-center text-muted-foreground",
        size === "large" ? "min-h-40 text-base" : "text-sm",
        className,
      )}
      data-slot="held-web-media"
      role="figure"
    >
      <Icon
        aria-hidden="true"
        className={size === "large" ? "size-8" : "size-6"}
      />
      <span className="max-w-md text-foreground">{label}</span>
      {host ? (
        <span className={size === "large" ? "text-sm" : "text-xs"}>
          From {host}
        </span>
      ) : null}
      <Button
        className="mt-1"
        onClick={onShow}
        size={size === "large" ? "default" : "sm"}
        type="button"
        variant="outline"
      >
        {action}
      </Button>
    </span>
  );
}

/**
 * A picture from another host, as Claude draws one: a placeholder with Show image, and the picture
 * itself, straight from its host with no referrer, once the person presses it. On paper (an
 * export) it stays a placeholder; nothing is fetched there.
 */
export function WebImage({
  src,
  alt,
  className,
  imageClassName,
  size = "default",
  onPaper = false,
  render,
}: {
  src: string;
  alt: string;
  /** The tile's classes. */
  className?: string;
  /** The picture's classes, once shown. */
  imageClassName?: string;
  size?: "default" | "large";
  onPaper?: boolean;
  /** Draws the picture once shown, for a surface with its own (a slide's fit, say). */
  render?: (src: string, failed: () => void) => ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = alt.trim() || "A picture from the web";
  if (onPaper || failed)
    return <ImagePlaceholder alt={label} className={className} size={size} />;
  if (!shown)
    return (
      <HeldTile
        action="Show image"
        address={src}
        className={className}
        icon={IconPhoto}
        label={label}
        onShow={() => setShown(true)}
        size={size}
      />
    );
  if (render) return render(src, () => setFailed(true));
  return (
    <img
      alt={alt}
      className={imageClassName}
      decoding="async"
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
      src={src}
    />
  );
}
