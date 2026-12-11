import { type HTMLAttributes, useId } from "react";
import { cn } from "@/lib/utils";

/**
 * The field behind a component's preview in the components gallery, as the design draws it: a blue
 * field with a teal glow from its top-left corner, under a fine grain and CopilotKit's square-dot
 * matrix in white.
 *
 * It fills whatever box it is given (`preserveAspectRatio="none"`): the gradients are soft, so
 * stretching them reads the same at any shape, and nothing of the box is left unfilled. The colors
 * are the design's own and the same in both themes: this is a picture of a stage for the preview,
 * not a surface of the page.
 *
 * The matrix is the empty state's own tile (`--empty-pattern`, assets/patterns/dot-matrix.svg) at
 * its own size, laid on the field the way the design lays it: white, soft light, at half strength.
 * It is drawn over the field rather than in it, so its squares stay square at any shape.
 */
export function SettingsItemBackground({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  // An id fit for `url(#…)` (React's own carries characters a fragment can trip on), one per field
  // so two previews on a page never share a gradient.
  const id = `field${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const field = `${id}-field`;
  const glow = `${id}-glow`;
  const grain = `${id}-grain`;
  return (
    <div
      aria-hidden="true"
      className={cn("relative overflow-hidden", className)}
      data-slot="preview-field"
      {...props}
    >
      <svg
        aria-hidden="true"
        className="absolute inset-0 size-full"
        viewBox="0 0 309 160"
        preserveAspectRatio="none"
        fill="none"
        focusable="false"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <radialGradient
            id={field}
            cx={0}
            cy={0}
            r={10}
            gradientUnits="userSpaceOnUse"
            gradientTransform="matrix(-2.9921 9.5211 -16.961 -9.4756 184.42 64.789)"
          >
            <stop offset={0} stopColor="rgb(49 181 255)" />
            <stop offset={0.5} stopColor="rgb(92 171 255)" />
            <stop offset={1} stopColor="rgb(135 161 255)" />
          </radialGradient>
          <radialGradient
            id={glow}
            cx={0}
            cy={0}
            r={10}
            gradientUnits="userSpaceOnUse"
            gradientTransform="matrix(16.7 19 -18.292 28.583 87.5 -30)"
          >
            <stop offset={0} stopColor="rgb(80 216 209)" />
            <stop
              offset={0.25}
              stopColor="rgb(124 226 221)"
              stopOpacity={0.75}
            />
            <stop offset={0.5} stopColor="rgb(168 236 232)" stopOpacity={0.5} />
            <stop offset={1} stopColor="rgb(255 255 255)" stopOpacity={0} />
          </radialGradient>
          <filter id={grain} x={0} y={0} width="100%" height="100%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency={0.9}
              numOctaves={2}
              seed={7521}
              stitchTiles="stitch"
            />
            <feColorMatrix type="saturate" values="0" />
            <feComponentTransfer>
              <feFuncA type="table" tableValues="0 0.12" />
            </feComponentTransfer>
          </filter>
        </defs>
        <rect width={309} height={160} fill={`url(#${field})`} />
        <rect width={309} height={160} fill={`url(#${glow})`} />
        <rect
          width={309}
          height={160}
          filter={`url(#${grain})`}
          style={{ mixBlendMode: "soft-light" }}
        />
      </svg>
      <div className="absolute inset-0 bg-white opacity-50 mix-blend-soft-light [mask-image:var(--empty-pattern)] [mask-repeat:repeat]" />
    </div>
  );
}
