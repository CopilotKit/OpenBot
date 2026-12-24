import { SearchField } from "heroui-native/search-field";
import { type ComponentRef, useRef } from "react";
import { View } from "react-native";
import { IconPlus } from "../icons";
import { IconButton } from "./icon-button";
import { KeyboardBar } from "./keyboard-bar";

/**
 * The bar at the bottom of a list, in reach of a thumb: search what is listed, and start a new
 * one beside it. Inside a `KeyboardAvoidingView`, it stays above the keyboard while the person
 * types (./keyboard-bar.tsx).
 *
 * Its clear button is the one every search field has (./search-field.tsx): shown once something
 * is typed, named "Clear search", and a press empties the field and leaves it focused.
 */
export function SearchBar({
  value,
  onChange,
  placeholder,
  newLabel,
  onNew,
}: {
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  newLabel?: string;
  onNew?: () => void;
}) {
  const input = useRef<ComponentRef<typeof SearchField.Input>>(null);
  return (
    <KeyboardBar className="border-t border-border px-4 pt-2">
      <View className="flex-row items-center gap-2">
        <SearchField value={value} onChange={onChange} className="flex-1">
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input
              ref={input}
              placeholder={placeholder}
              accessibilityLabel={placeholder}
            />
            {/* HeroUI's clear button empties the field through `onChange("")`; this keeps the field focused. */}
            <SearchField.ClearButton
              accessibilityLabel="Clear search"
              onPress={() => input.current?.focus()}
            />
          </SearchField.Group>
        </SearchField>
        {onNew && newLabel ? (
          <IconButton
            icon={IconPlus}
            label={newLabel}
            variant="outline"
            onPress={onNew}
          />
        ) : null}
      </View>
    </KeyboardBar>
  );
}
