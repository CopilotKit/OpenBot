import { IconColors, IconMoon, IconSun } from "@/components/icons";
import { useTheme } from "@/components/theme-provider";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Segmented } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";

const THEME_NAMES: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/**
 * Light or dark. System follows the device and is where everybody starts. The choice is kept in this
 * browser, since the system it follows is this device's.
 */
export function ThemeRow() {
  const { theme, setTheme } = useTheme();

  /*
   * The new design's Appearance: the choices side by side. The design shows Light and Dark; System,
   * where everybody starts, stays the third choice.
   */
  if (useRedesignDrawn())
    return (
      <Item data-pref="appearance" size="sm">
        <ItemMedia variant="icon">
          <IconColors />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Appearance</ItemTitle>
        </ItemContent>
        <ItemActions>
          <Segmented
            label="Appearance"
            onValueChange={setTheme}
            options={[
              { value: "light", label: "Light", icon: IconSun },
              { value: "dark", label: "Dark", icon: IconMoon },
              { value: "system", label: "System" },
            ]}
            value={theme}
          />
        </ItemActions>
      </Item>
    );

  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>Theme</ItemTitle>
        <ItemDescription>
          System matches your device's light or dark setting.
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select
          value={theme}
          onValueChange={(value) => {
            const choice = THEME_PREFERENCES.find((known) => known === value);
            if (choice) setTheme(choice);
          }}
        >
          <SelectTrigger aria-label="Theme">
            <SelectValue>{THEME_NAMES[theme]}</SelectValue>
          </SelectTrigger>
          {/*
           * Under the trigger, or over it when there is more room there, as the Skin menu is. Where
           * neither side has room for all three choices (a short or zoomed-in window), `sticky`
           * slides the menu over the trigger to keep them in view instead of cutting Dark off.
           */}
          <SelectContent align="end" alignItemWithTrigger={false} sticky>
            {THEME_PREFERENCES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {THEME_NAMES[choice]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}
