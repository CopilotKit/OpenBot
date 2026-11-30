import { IconPhoto } from "@tabler/icons-react";
import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";
import type { PrintAssets } from "../contract";

export const AssetsContext = createContext<PrintAssets>({});

const ASSET = /^asset:([0-9a-f]{64})$/;
const RASTER_DATA = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,/;

/**
 * The address an image is drawn from on paper, or null when it can't be.
 *
 * `asset:<sha256>` comes from the job's assets and `data:` is drawn as it is. Nothing else is
 * fetched: the worker refuses every outside request, and an export that depended on a third-party
 * host would change with it. Those are drawn as a placeholder that keeps the alt text.
 */
export function imageAddress(
  src: string | undefined,
  assets: PrintAssets,
): string | null {
  if (!src) return null;
  const asset = ASSET.exec(src);
  if (asset) {
    const stored = assets[asset[1] as string];
    return stored && RASTER_DATA.test(stored) ? stored : null;
  }
  return RASTER_DATA.test(src) ? src : null;
}

/** One image of an artifact, or its placeholder. Fills its box when `fill` is set. */
export function PrintImage({
  src,
  alt,
  fit = "contain",
  fill = false,
  className,
}: {
  src: string | undefined;
  alt: string;
  fit?: "cover" | "contain";
  fill?: boolean;
  className?: string;
}) {
  const assets = useContext(AssetsContext);
  const address = imageAddress(src, assets);
  if (!address) {
    return <ImagePlaceholder alt={alt} className={className} fill={fill} />;
  }
  return (
    <img
      alt={alt}
      className={cn(
        fill ? "size-full" : "max-w-full",
        fit === "cover" ? "object-cover" : "object-contain",
        className,
      )}
      src={address}
    />
  );
}

/** Where an image from the web would be: a quiet tile with what the image shows. */
export function ImagePlaceholder({
  alt,
  fill,
  className,
}: {
  alt: string;
  fill?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-lg bg-muted px-6 py-8 text-center text-sm text-muted-foreground",
        fill ? "size-full" : "w-full",
        className,
      )}
      data-print-image-placeholder=""
      role="img"
      aria-label={alt}
    >
      <IconPhoto aria-hidden="true" className="size-6" />
      <span className="max-w-md">{alt}</span>
    </span>
  );
}
