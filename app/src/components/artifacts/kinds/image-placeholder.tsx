import { IconPhotoOff } from "@tabler/icons-react";
import { cn } from "@/lib/utils";

/**
 * Where a picture can't be shown: a quiet tile saying what it shows. A picture from the web on
 * paper (an export fetches nothing), or one whose address can't be loaded.
 */
export function ImagePlaceholder({
  alt,
  className,
  size = "default",
}: {
  alt: string;
  className?: string;
  /** `large` on a slide, which is drawn big and shown small. */
  size?: "default" | "large";
}) {
  return (
    <span
      aria-label={alt}
      className={cn(
        "flex w-full flex-col items-center justify-center gap-2 bg-muted px-6 py-8 text-center text-muted-foreground",
        size === "large" ? "min-h-40 text-base" : "text-sm",
        className,
      )}
      data-slot="artifact-image-placeholder"
      role="img"
    >
      <IconPhotoOff
        aria-hidden="true"
        className={size === "large" ? "size-8" : "size-6"}
      />
      <span className="max-w-md">{alt}</span>
    </span>
  );
}
