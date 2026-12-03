"use client";

import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { useMemo } from "react";

import { cn } from "@/lib/utils";

/**
 * shadcn's Slider, in its Base UI flavor. Two changes are the look's (docs/app-guidelines.md,
 * "The look"): the thumb is `bg-background`, a token, not `bg-white`, and as a control pressed on a
 * surface it takes `shadow-xs`, as the Switch's knob does.
 *
 * One is for a screen reader. Base UI draws the slider itself as an `input` inside each thumb, so a
 * name given to the root never reached it: `aria-label` is handed on to the thumbs, and
 * `getAriaValueText` says a value in words ("Large" for 2) where a number means nothing alone.
 */
function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  "aria-label": ariaLabel,
  getAriaValueText,
  ...props
}: SliderPrimitive.Root.Props & {
  getAriaValueText?: SliderPrimitive.Thumb.Props["getAriaValueText"];
}) {
  const values = useMemo(
    () =>
      Array.isArray(value)
        ? value
        : Array.isArray(defaultValue)
          ? defaultValue
          : [min],
    [value, defaultValue, min],
  );

  return (
    <SliderPrimitive.Root
      className={cn(
        "data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full",
        className,
      )}
      data-slot="slider"
      defaultValue={defaultValue}
      max={max}
      min={min}
      thumbAlignment="edge"
      value={value}
      {...props}
    >
      <SliderPrimitive.Control
        className="relative flex w-full touch-none select-none items-center data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-40 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col data-disabled:opacity-50"
        data-slot="slider-control"
      >
        <SliderPrimitive.Track
          className="relative grow select-none overflow-hidden rounded-full bg-muted data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:h-full data-[orientation=horizontal]:w-full data-[orientation=vertical]:w-1.5"
          data-slot="slider-track"
        >
          <SliderPrimitive.Indicator
            className="select-none bg-primary data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full"
            data-slot="slider-range"
          />
        </SliderPrimitive.Track>
        {values.map((_, index) => (
          <SliderPrimitive.Thumb
            className="relative block size-4 shrink-0 select-none rounded-full border border-primary bg-background shadow-xs ring-ring/50 transition-[color,box-shadow] after:absolute after:-inset-2 hover:ring-3 focus-visible:outline-hidden focus-visible:ring-3 active:ring-3 data-disabled:pointer-events-none"
            data-slot="slider-thumb"
            getAriaLabel={ariaLabel ? () => ariaLabel : undefined}
            getAriaValueText={getAriaValueText}
            // biome-ignore lint/suspicious/noArrayIndexKey: one thumb per value, in order, as shadcn's.
            key={index}
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
