import React from "react";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useRedesign } from "@/lib/deployment/queries";
import {
  formatHotkey,
  HOTKEYS,
  type Hotkey,
  hotkeyAriaShortcuts,
  hotkeyCombos,
  hotkeyWords,
  isHotkeyAvailable,
} from "@/lib/hotkeys/hotkeys";

/**
 * Settings → General's Keyboard shortcuts rows: every app shortcut that works here, with its keys on
 * this computer, in OpenBot Desktop or a browser.
 *
 * Drawn from the same registry the listeners match against, so this list is what the keys
 * actually do rather than what somebody remembered they did. Read-only on purpose: these
 * are not rebindable, and a row with nothing to click says so by having nothing to click.
 */
export function KeyboardShortcutRows() {
  const redesign = useRedesign();
  const hotkeys = (HOTKEYS as readonly Hotkey[]).filter(
    (hotkey) => isHotkeyAvailable(hotkey) && (!hotkey.redesignOnly || redesign),
  );
  return (
    <PageRows>
      {hotkeys.map((hotkey, index) => (
        <React.Fragment key={hotkey.id}>
          <Item
            aria-keyshortcuts={hotkeyAriaShortcuts(hotkey)}
            data-hotkey={hotkey.id}
            size="sm"
          >
            <ItemContent>
              <ItemTitle>{hotkeyWords(hotkey, redesign).label}</ItemTitle>
              <ItemDescription>
                {hotkeyWords(hotkey, redesign).description}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* Every set of keys that does it here, "or" between them: ⌘N, or ⌘⇧O, in OpenBot Desktop. */}
              <span className="flex items-center gap-1">
                {hotkeyCombos(hotkey).map((combo, comboIndex) => (
                  <React.Fragment key={formatHotkey(combo).join("+")}>
                    {comboIndex > 0 ? (
                      <span className="px-0.5 text-muted-foreground text-xs">
                        or
                      </span>
                    ) : null}
                    {formatHotkey(combo).map((part) => (
                      <kbd
                        className="rounded-md border bg-muted px-1.5 py-0.5 font-sans text-xs text-muted-foreground"
                        key={part}
                      >
                        {part}
                      </kbd>
                    ))}
                  </React.Fragment>
                ))}
              </span>
            </ItemActions>
          </Item>
          {index !== hotkeys.length - 1 && <Separator />}
        </React.Fragment>
      ))}
    </PageRows>
  );
}
