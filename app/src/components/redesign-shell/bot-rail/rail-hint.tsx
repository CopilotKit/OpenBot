import {
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
} from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * THE RAIL'S HINTS: a destination's name beside the orbs-only rail, as the design shows it. The
 * first waits 260ms under a mouse; keyboard focus, or a hint already showing, shows the next at once;
 * each goes 85ms after the pointer leaves. Never while names are shown, on a phone, or while a Bot is
 * carried. The control keeps its own name (`aria-label`): the hint only says it on screen.
 */
const HintsOn = createContext(true);

/** The rail's edge sits 8px past a row; the hint opens 3px past the edge. */
const PAST_THE_EDGE = 11;

export function RailHints({
  on,
  children,
}: {
  on: boolean;
  children: ReactNode;
}) {
  return (
    <HintsOn.Provider value={on}>
      <TooltipProvider closeDelay={85} delay={260}>
        {children}
      </TooltipProvider>
    </HintsOn.Provider>
  );
}

export function RailHint({
  label,
  always = false,
  children,
}: {
  label: ReactNode;
  /** Shown with names open too (the names toggle). */
  always?: boolean;
  /** The control, given to the trigger as what it renders. */
  children: ReactElement;
}) {
  const on = useContext(HintsOn);
  return (
    <Tooltip disabled={!on && !always}>
      <TooltipTrigger render={children} />
      <TooltipContent align="center" side="right" sideOffset={PAST_THE_EDGE}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
