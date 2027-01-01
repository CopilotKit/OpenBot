import { IconSearch } from "@/components/icons";
import { useSkinHead } from "@/components/redesign-shell/head-slot";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import {
  COMMAND_MENU_KEYS,
  CommandMenuKeys,
  openCommandMenu,
} from "./command-menu";

/**
 * Search, at the end of a page's head in the new design (the design's `#homeSearch`): Home's and a
 * conversation's, on a desktop and a phone. It opens the same search as ⌘K or Ctrl+K.
 *
 * While the side panel is open its head has the search, as the design keeps one in the active
 * surface only, so this one steps aside. Today's design has none here.
 */
export function HeadSearchButton() {
  const drawn = useRedesignDrawn();
  const panel = useSidePanelIfAny();
  // A skin's bar with a search of its own keeps the one search (head-slot.tsx).
  const skinHead = useSkinHead();
  if (!drawn || panel?.current || (skinHead.element && skinHead.ownSearch))
    return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-haspopup="dialog"
            aria-keyshortcuts={COMMAND_MENU_KEYS}
            aria-label="Search OpenBot"
            className="head-search"
            data-head-search=""
            onClick={openCommandMenu}
            size="icon"
            variant="ghost"
          >
            <IconSearch aria-hidden />
          </Button>
        }
      />
      <TooltipContent side="bottom">
        Search OpenBot <CommandMenuKeys />
      </TooltipContent>
    </Tooltip>
  );
}
