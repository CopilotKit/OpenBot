import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * A SEGMENTED CONTROL: two or three choices side by side, one pressed, as the new design's
 * Appearance (Light, Dark) draws it. A group of toggle buttons with `aria-pressed`, the pattern the
 * design and the WAI-ARIA practices give a set of mutually exclusive buttons, so each choice is a
 * button to a screen reader and Tab reaches each one.
 *
 * A pale track 3px in, and a paper pill that slides under the pressed choice in 190ms. Each choice
 * may lead with a 16px glyph.
 */
export function Segmented<Value extends string>({
  className,
  label,
  onValueChange,
  options,
  value,
}: {
  className?: string;
  /** What the choices are of ("Appearance"); the group's accessible name. */
  label: string;
  onValueChange: (value: Value) => void;
  options: readonly {
    value: Value;
    label: string;
    icon?: React.ComponentType<{ className?: string }>;
  }[];
  value: Value;
}) {
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  return (
    <div
      aria-label={label}
      className={cn(
        "relative isolate inline-grid auto-cols-fr grid-flow-col gap-0.5 rounded-md bg-muted p-[3px]",
        // The pill: one choice wide, under the pressed one.
        "before:absolute before:inset-y-[3px] before:left-[3px] before:-z-10 before:w-[calc((100%-6px-(var(--count)-1)*2px)/var(--count))] before:translate-x-[calc(var(--index)*(100%+2px))] before:rounded-md before:bg-background before:transition-transform before:duration-[190ms] before:ease-out motion-reduce:before:transition-none",
        className,
      )}
      data-count={options.length}
      data-slot="segmented"
      role="group"
      style={
        {
          "--count": options.length,
          "--index": index,
        } as React.CSSProperties
      }
    >
      {options.map((option) => {
        const Icon = option.icon;
        const pressed = option.value === value;
        return (
          <button
            aria-pressed={pressed}
            className={cn(
              "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 py-1 font-[540] text-12.5 text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring tap:min-h-[38px] [&_svg]:size-4 [&_svg]:shrink-0",
              pressed && "text-foreground",
            )}
            data-slot="segmented-option"
            key={option.value}
            onClick={() => {
              if (!pressed) onValueChange(option.value);
            }}
            type="button"
          >
            {Icon ? <Icon /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
