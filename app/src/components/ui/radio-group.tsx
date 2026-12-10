import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";

import { cn } from "@/lib/utils";

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid w-full gap-2", className)}
      {...props}
    />
  );
}

/*
 * shadcn's radio group (Base UI), drawn as the checkbox beside it is drawn.
 *
 * THE EDGE IS `muted-foreground`, not shadcn's `input`. A radio nobody has chosen is nothing but
 * its edge, and `input` is the faint line of a field, about 1.25:1 against a card in light and
 * 1.38:1 in dark; WCAG 2.2's 1.4.11 asks for 3:1. The checkbox's edge is `muted-foreground` for
 * the same reason (app/tests/checkbox-contrast.test.tsx).
 *
 * A CHOSEN RADIO IS A RING WITH A DOT: the edge turns `primary` and a `primary` dot sits on what
 * the radio stands on, so it never reads as a ticked checkbox.
 *
 * KEYBOARD FOCUS IS THE BUTTON'S SOLID RING: the edge turns `ring`, chosen or not, and 3px more of
 * it are drawn outside, 4px in all. AN INVALID RADIO IS RED, as the design draws it: filled with
 * `destructive/10` under a `destructive` edge, and once chosen its dot is `destructive` too. It
 * keeps that edge under the focus ring; no halo hides the ring. Disabled is half strength, and
 * there is no shadow.
 *
 * UNDER THE POINTER, as the checkbox: an empty radio's edge turns `foreground`, and a chosen one's
 * edge and dot ease to `primary/80`. An invalid radio stays as it is.
 */
function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        "group/radio peer flex aspect-square size-4 shrink-0 items-center justify-center rounded-full border border-muted-foreground outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out data-unchecked:hover:not-data-disabled:not-aria-invalid:border-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive aria-invalid:bg-destructive/10 dark:aria-invalid:bg-destructive/20 data-checked:border-primary aria-invalid:data-checked:border-destructive data-checked:hover:not-data-disabled:not-aria-invalid:border-primary/80 data-checked:not-aria-invalid:focus-visible:border-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="size-2 rounded-full bg-primary transition-colors duration-150 ease-out group-hover/radio:group-not-data-disabled/radio:group-not-aria-invalid/radio:bg-primary/80 group-aria-invalid/radio:bg-destructive"
      />
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
