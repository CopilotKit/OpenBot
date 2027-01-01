import { useRef } from "react";
import {
  Pressable,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { useCSSVariable } from "uniwind";
import { IconSearch, IconX } from "../icons";
import { Icon } from "./icon";

/**
 * A search field under a tab's title, drawn as iOS draws the header's own: a quiet rounded field
 * with a magnifier, and a clear button once something is typed. Android's header can only offer
 * search as an icon, so Android uses this, and the two look alike.
 *
 * Every search or filter field in the app is this, `SearchBar` (./search-bar.tsx) or the header's
 * own search, so each has the same clear button: shown only once something is typed, named "Clear
 * search", and on a press it empties the field, which shows the whole list again, and leaves the
 * field focused so the person can type the next search. tests/search-clear.test.ts fails on a
 * search field drawn any other way.
 */
export function SearchField({
  value,
  onChangeText,
  placeholder,
  autoFocus = false,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  /** Focused as it opens, with the keyboard up: a screen that is only a search (the Inbox's). */
  autoFocus?: boolean;
}) {
  const placeholderColor = useCSSVariable("--color-muted") as
    | string
    | undefined;
  const input = useRef<TextInputInstance>(null);
  return (
    <View className="h-10 flex-row items-center gap-2 rounded-xl bg-fill px-3">
      <Icon icon={IconSearch} size={18} color="accent-muted" />
      <TextInput
        ref={input}
        accessibilityLabel={placeholder}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={placeholderColor}
        returnKeyType="search"
        autoCorrect={false}
        autoFocus={autoFocus}
        className="h-10 flex-1 py-0 font-normal text-base text-foreground"
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          hitSlop={8}
          onPress={() => {
            onChangeText("");
            input.current?.focus();
          }}
          className="size-5 items-center justify-center rounded-full bg-muted/40"
        >
          <Icon icon={IconX} size={12} color="accent-background" />
        </Pressable>
      ) : null}
    </View>
  );
}
