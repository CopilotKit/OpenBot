import type { ComponentProps } from "react";
import { orbName, TILE_INK, tileBackground } from "@/lib/orb-look";
import { cn } from "@/lib/utils";

/**
 * A routine's tile: its glyph on a field in its Bot's colors, the designers' "Gradients/*" drawn as
 * CSS radial gradients, picked by the Bot's seed as its orb is. The size and corners of a row's
 * leading tile (`ItemMedia`'s `icon`), so it can stand in a row's media slot; a 16px glyph unless it
 * sets its own size. The glyph is near black on every field, in light and in dark, as the fields are
 * the Bot's and the same in both.
 *
 * Decorative: the row it leads names the routine.
 */
export function RoutineTile({
  seed,
  className,
  style,
  ...props
}: { seed: string } & ComponentProps<"span">) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-md [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      data-palette={orbName(seed)}
      data-slot="routine-tile"
      style={{
        backgroundImage: tileBackground(seed),
        color: TILE_INK,
        ...style,
      }}
      {...props}
    />
  );
}
