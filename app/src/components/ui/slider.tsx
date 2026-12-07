"use client";

import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { cva, type VariantProps } from "class-variance-authority";
import { useMemo } from "react";

import { cn } from "@/lib/utils";

const sliderTrackVariants = cva(
  "relative grow select-none overflow-hidden rounded-full bg-muted data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full",
  {
    variants: {
      variant: {
        default:
          "data-[orientation=horizontal]:h-1 data-[orientation=vertical]:w-1",
        steps:
          "data-[orientation=horizontal]:h-5 data-[orientation=vertical]:w-5",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

const sliderThumbVariants = cva(
  "relative block shrink-0 select-none rounded-full border-primary bg-background shadow-xs outline-hidden ring-ring/50 transition-[color,box-shadow] after:absolute after:-inset-2 hover:ring-3 has-focus-visible:ring-3 active:ring-3 data-disabled:pointer-events-none",
  {
    variants: {
      variant: {
        default: "size-3 border",
        steps: "size-6 border-2",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

/** The most stops `steps` marks: past this a slider is a range, and its dots would be a line. */
const MOST_STOPS = 12;

/**
 * shadcn's Slider, in its Base UI flavor (base-nova, as the other primitives): a `h-1` track and a
 * `size-3` thumb. Three changes are the look's (docs/app-guidelines.md, "The look"): the thumb is
 * `bg-background`, a token, not `bg-white`; as a control pressed on a surface it takes `shadow-xs`,
 * as the Switch's knob does; and its edge is `primary`, not shadcn's `ring`, since the ring's color
 * marks focus alone.
 *
 * One is for the keyboard. Base UI focuses the `input` inside a thumb, never the thumb, so a ring on
 * the thumb's own `:focus-visible` never showed: the ring is drawn when the thumb has the focus
 * (`has-focus-visible`).
 *
 * One is for a screen reader. Base UI draws the slider itself as an `input` inside each thumb, so a
 * name given to the root never reached it: `aria-label` is handed on to the thumbs, and
 * `getAriaValueText` says a value in words ("Large" for 2) where a number means nothing alone.
 *
 * A tap on a touch screen needs Base UI 1.9.0 or later. Before it, a finger's `touchstart`, which the
 * browser sends after its `pointerdown`, started the press over again and forgot the value the tap
 * had set, so `onValueCommitted` never came (Base UI #5779): on a phone the thumb moved and nothing
 * was picked. tests/model-picker-touch.test.tsx taps it with a finger.
 *
 * `variant="steps"` is for a choice of a few stops rather than a range, as ChatGPT draws its thinking
 * slider: a thick pill of a track, a dot at each stop, and a larger thumb that sits on the track. It
 * has no filled range, since the stops are choices, not an amount. Horizontal only.
 */
function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  step = 1,
  variant = "default",
  "aria-label": ariaLabel,
  getAriaValueText,
  ...props
}: SliderPrimitive.Root.Props &
  VariantProps<typeof sliderTrackVariants> & {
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
  const stops = Math.floor((max - min) / step) + 1;
  const dots = variant === "steps" && stops >= 2 && stops <= MOST_STOPS;

  return (
    <SliderPrimitive.Root
      className={cn(
        "data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full",
        className,
      )}
      data-slot="slider"
      data-variant={variant}
      defaultValue={defaultValue}
      max={max}
      min={min}
      step={step}
      thumbAlignment="edge"
      value={value}
      {...props}
    >
      <SliderPrimitive.Control
        className="relative flex w-full touch-none select-none items-center data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-40 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col data-disabled:opacity-50"
        data-slot="slider-control"
      >
        <SliderPrimitive.Track
          className={sliderTrackVariants({ variant })}
          data-slot="slider-track"
        >
          {variant === "steps" ? null : (
            <SliderPrimitive.Indicator
              className="select-none bg-primary data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full"
              data-slot="slider-range"
            />
          )}
        </SliderPrimitive.Track>
        {dots
          ? Array.from({ length: stops }, (_, index) => (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/40"
                data-slot="slider-stop"
                // biome-ignore lint/suspicious/noArrayIndexKey: one dot per stop, in order.
                key={index}
                // Where the thumb's centre stops: a thumb's half in from each end (`edge`), the
                // steps' size-6 thumb.
                style={{
                  left: `calc(var(--spacing) * 3 + (100% - var(--spacing) * 6) * ${index / (stops - 1)})`,
                }}
              />
            ))
          : null}
        {values.map((_, index) => (
          <SliderPrimitive.Thumb
            className={sliderThumbVariants({ variant })}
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

export { Slider, sliderThumbVariants, sliderTrackVariants };
