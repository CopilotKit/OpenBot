import { useTheme } from "@/components/theme-provider";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type TranslationKey, useTranslation } from "@/i18n";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";

/**
 * Each choice's words, as Settings' namespace in the catalogs has them. `satisfies` holds it to the
 * whole list of choices, so a choice added, renamed or dropped without its words in the catalog is
 * a type error here rather than a key drawn on the screen.
 */
const THEME_CHOICE_KEY = {
  system: "settings.appearance.theme.choice.system",
  light: "settings.appearance.theme.choice.light",
  dark: "settings.appearance.theme.choice.dark",
} as const satisfies Record<ThemePreference, TranslationKey>;

/**
 * Light or dark. System follows the device and is where everybody starts. The choice is kept in this
 * browser, since the system it follows is this device's.
 */
export function ThemeRow() {
  const { theme, setTheme } = useTheme();
  const { t } = useTranslation();

  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{t("settings.appearance.theme.label")}</ItemTitle>
        <ItemDescription>
          {t("settings.appearance.theme.description")}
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
          <SelectTrigger aria-label={t("settings.appearance.theme.label")}>
            <SelectValue>{t(THEME_CHOICE_KEY[theme])}</SelectValue>
          </SelectTrigger>
          {/*
           * Under the trigger, or over it when there is more room there, as the Skin menu is. Where
           * neither side has room for all three choices (a short or zoomed-in window), `sticky`
           * slides the menu over the trigger to keep them in view instead of cutting Dark off.
           */}
          <SelectContent align="end" alignItemWithTrigger={false} sticky>
            {THEME_PREFERENCES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {t(THEME_CHOICE_KEY[choice])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}
