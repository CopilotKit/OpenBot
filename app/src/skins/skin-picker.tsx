import { useMutation, useQueryClient } from "@tanstack/react-query";
import { IconPalette } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { appConfig } from "@/lib/generated/application-config";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import {
  saveSkinMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { ValueUnknownLine } from "@/lib/value-unknown";
import { SKINS } from "./registry";
import { useSkinId } from "./store";
import { SKIN_IDS } from "./types";

/**
 * Choose a skin. It is drawn at once and saved on the person's account, so it follows them to every
 * device. Until the account's preferences have loaded there is nothing to save against, so the
 * control waits for them.
 */
export function SkinPicker() {
  const skin = useSkinId();
  const preferences = useUserPreferences();
  const queryClient = useQueryClient();
  const save = useMutation(
    saveSkinMutationOptions(queryClient, preferences.userId),
  );

  /*
   * The new design's Preferences row, beside Appearance: its icon, its name and the choice at the
   * end, as every row there is drawn. The description moves into the menu, under each skin's name.
   */
  const redesign = useRedesignDrawn();

  return (
    <>
      <Item data-pref={redesign ? "skin" : undefined} size="sm">
        {redesign ? (
          <ItemMedia variant="icon">
            <IconPalette />
          </ItemMedia>
        ) : null}
        <ItemContent>
          <ItemTitle>Skin</ItemTitle>
          {redesign ? null : (
            <ItemDescription>
              Change how {appConfig.brand.productName} looks for you, on every
              device. Every skin keeps everything {appConfig.brand.productName}{" "}
              does.
            </ItemDescription>
          )}
        </ItemContent>
        <ItemActions>
          <Select
            disabled={!preferences.data || save.isPending}
            value={skin}
            onValueChange={(value) => {
              const id = SKIN_IDS.find((known) => known === value);
              if (id && id !== skin) save.mutate(id);
            }}
          >
            <SelectTrigger aria-label="Skin">
              <SelectValue>{SKINS[skin].name}</SelectValue>
            </SelectTrigger>
            {/* Wider than the trigger, so each skin's description has room to wrap. */}
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="w-72"
            >
              {SKIN_IDS.map((id) => (
                <SelectItem className="py-1.5" key={id} value={id}>
                  <span className="flex min-w-0 flex-col gap-0.5 whitespace-normal">
                    <span>{SKINS[id].name}</span>
                    <span className="text-muted-foreground text-xs">
                      {SKINS[id].description}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ItemActions>
      </Item>
      {/* Its menu waits for the account's preferences: while they can't be read, it says why. */}
      <ValueUnknownLine
        className="px-3 pb-3"
        read={preferences}
        said="Couldn't load the skin saved on your account. Try again in a moment."
      />
      {save.isError ? (
        <p className="px-3 pb-3 text-sm text-destructive" role="alert">
          Couldn't save that skin to your account, so {SKINS[skin].name} is
          back. Try again.
        </p>
      ) : null}
    </>
  );
}
