import type { ReactNode } from "react";
import useMeasure from "react-use-measure";
import { cn } from "@/lib/utils";

/**
 * A still, small picture of an artifact: drawn at a page's width and scaled down to fit a card,
 * cut at 16:9. Nothing in it can be pressed or focused.
 */
export function ScaledThumbnail({
  children,
  width = 960,
  className,
  kind,
}: {
  children: ReactNode;
  /** The width the artifact is drawn at before it is scaled. */
  width?: number;
  className?: string;
  kind: string;
}) {
  const [measure, bounds] = useMeasure({ offsetSize: true });
  const scale = bounds.width ? bounds.width / width : 0;
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none relative w-full overflow-hidden rounded-md bg-background ring-1 ring-border select-none",
        className,
      )}
      data-kind={kind}
      data-mode="thumbnail"
      inert
      ref={measure}
      style={{ aspectRatio: "16 / 9" }}
    >
      <div
        className="absolute top-0 left-0 p-4"
        style={{
          width,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          visibility: scale ? "visible" : "hidden",
        }}
      >
        {children}
      </div>
    </div>
  );
}
