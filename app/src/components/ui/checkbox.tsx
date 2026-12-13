import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { IconCheck } from "@/components/icons";

import { cn } from "@/lib/utils";

/*
 * The edge is `muted-foreground`, not `input`. An unticked tickbox is nothing but its edge, and
 * `input` is the faint line of a field, about 1.3:1 against the page, a card or a muted row in light
 * and dark: on a Bot's Agents page in dark the agents not yet chosen showed no box at all. WCAG 2.2's
 * 1.4.11 asks for 3:1 between a control and what is beside it; `muted-foreground` is the app's
 * secondary text, at 4.5:1 or more on every surface in every skin. Ticked, focused and invalid keep
 * their own edges. app/tests/checkbox-contrast.test.tsx measures what the browser paints.
 *
 * PARTLY TICKED (`indeterminate`) is filled as a ticked box is, with a dash for the tick.
 *
 * UNDER THE POINTER an empty box's edge turns `foreground`, and a ticked one's fill eases to
 * `primary/80`, as the button's does. An invalid box keeps its `destructive` edge.
 *
 * KEYBOARD FOCUS IS THE BUTTON'S SOLID RING: the edge turns `ring`, ticked or not, and 3px more of
 * it are drawn outside, 4px in all. AN INVALID BOX IS RED, as the design draws it: filled with
 * `destructive/10` under a `destructive` edge, and ticked or partly ticked it is filled with
 * `destructive`, as a chosen radio's dot turns `destructive`. It keeps that edge under the focus
 * ring and doesn't change under the pointer. No halo hides the ring. Disabled is half strength.
 * Flat, as the radio is: no shadow.
 */
function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "group/checkbox peer flex size-4 shrink-0 items-center justify-center rounded-sm border-1 border-muted-foreground outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out data-unchecked:hover:not-data-disabled:not-aria-invalid:border-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive aria-invalid:bg-destructive/10 dark:aria-invalid:bg-destructive/20 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:text-primary-foreground aria-invalid:data-checked:border-destructive aria-invalid:data-checked:bg-destructive aria-invalid:data-indeterminate:border-destructive aria-invalid:data-indeterminate:bg-destructive data-checked:hover:not-data-disabled:not-aria-invalid:border-primary/80 data-checked:hover:not-data-disabled:not-aria-invalid:bg-primary/80 data-indeterminate:hover:not-data-disabled:not-aria-invalid:border-primary/80 data-indeterminate:hover:not-data-disabled:not-aria-invalid:bg-primary/80 data-checked:not-aria-invalid:focus-visible:border-ring data-indeterminate:not-aria-invalid:focus-visible:border-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current"
      >
        <IconCheck className="size-3 group-data-indeterminate/checkbox:hidden" />
        <span
          aria-hidden="true"
          className="hidden h-0.5 w-2 rounded-full bg-current group-data-indeterminate/checkbox:block"
        />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
