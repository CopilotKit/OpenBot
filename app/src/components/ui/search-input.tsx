import type * as React from "react";
import { useLayoutEffect, useState } from "react";
import { IconX } from "@/components/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

/**
 * A search box: a text field that narrows a list, with the clear button a search box has in every
 * other app. Its × shows once something is typed; pressing it, or Escape, empties the box, keeps the
 * cursor in it and shows the whole list again.
 *
 * Built on the input group, so the leading icon and any other addon are passed as children, as they
 * are to `InputGroup`. The field's props are the input's: `value` and `onChange` as with `Input`.
 * `className` goes on the box.
 *
 *   <SearchInput aria-label="Search Bots" placeholder="Search Bots…" value={search}
 *     onChange={(event) => setSearch(event.target.value)}>
 *     <InputGroupAddon><IconSearch /></InputGroupAddon>
 *   </SearchInput>
 *
 * `ComboboxInput`'s `search` gives a picker's search the same clear.
 */
function SearchInput({
  className,
  children,
  onInput,
  onKeyDown,
  ...props
}: Omit<React.ComponentProps<"input">, "type">) {
  // What a field the screen doesn't hold has in it, as typed; a held one says by its `value`.
  const [typed, setTyped] = useState(() => filledWith(props.defaultValue));
  const filled = props.value === undefined ? typed : filledWith(props.value);
  return (
    <InputGroup className={className}>
      <InputGroupInput
        {...props}
        className={searchFieldClasses}
        onInput={(event) => {
          if (props.value === undefined)
            setTyped(event.currentTarget.value !== "");
          onInput?.(event);
        }}
        onKeyDown={(event) => {
          if (!clearOnEscape(event)) onKeyDown?.(event);
        }}
        type="search"
      />
      {children}
      {filled ? <SearchClear /> : null}
    </InputGroup>
  );
}

/** Whether a field's value has anything in it. */
function filledWith(value: unknown): boolean {
  return value !== undefined && value !== null && String(value) !== "";
}

/**
 * A combobox's field as a search box: says whether it has anything in it as the combobox fills it
 * in, for `ComboboxInput`'s × (combobox.tsx).
 */
function SearchFieldReporting({
  onFilled,
  ...props
}: React.ComponentProps<typeof InputGroupInput> & {
  onFilled: (filled: boolean) => void;
}) {
  const filled = filledWith(props.value);
  useLayoutEffect(() => onFilled(filled), [filled, onFilled]);
  return (
    <InputGroupInput
      {...props}
      className={cn(props.className, searchFieldClasses)}
      type="search"
    />
  );
}

/**
 * A search field as a search box draws it: `type="search"` for the keyboard's Search key and the
 * searchbox role, without the browser's own ×, so Safari and Chrome don't show a second one.
 */
const searchFieldClasses =
  "appearance-none [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none";

/**
 * Empties a field as typing would, so the screen's `onChange` runs and the list it narrows shows
 * everything again: the value is set past React's copy of it and an `input` event follows, which is
 * what the browser's own × in a search field does.
 */
function clearSearch(input: HTMLInputElement) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Escape empties a search box that has something in it, and goes no further: the screen's own
 * Escape, and a dialog, menu or picker around the box, wait for the next one. In an empty box Escape
 * does what it did before, such as closing what holds it. One layer at a time, as a search field
 * in macOS, Chrome and Safari, Raycast and the WAI-ARIA combobox pattern take it. While a word is
 * being composed (Japanese, Chinese, Korean input), Escape cancels the composition, not the box.
 * True when it emptied the box.
 */
function clearOnEscape(event: React.KeyboardEvent<HTMLInputElement>): boolean {
  const input = event.currentTarget;
  if (
    event.key !== "Escape" ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    input.value === ""
  )
    return false;
  event.preventDefault();
  event.stopPropagation();
  (
    event as unknown as { preventBaseUIHandler?: () => void }
  ).preventBaseUIHandler?.();
  clearSearch(input);
  return true;
}

/**
 * The × at the end of a search box, drawn by the box only while it has something in it, and hidden
 * while the box can't be changed. It empties the box without taking the cursor out of it.
 */
function SearchClear() {
  return (
    <InputGroupAddon
      align="inline-end"
      className="group-has-[[data-slot=input-group-control]:disabled]/input-group:hidden"
      data-slot="search-clear"
    >
      <InputGroupButton
        aria-label="Clear search"
        onClick={(event) => {
          const input = event.currentTarget
            .closest("[data-slot=input-group]")
            ?.querySelector<HTMLInputElement>(
              "input[data-slot=input-group-control]",
            );
          if (!input) return;
          clearSearch(input);
          input.focus();
        }}
        // Pressed, it leaves the cursor in the box rather than taking it.
        onMouseDown={(event) => event.preventDefault()}
        size="icon-xs"
        variant="ghost"
      >
        <IconX />
      </InputGroupButton>
    </InputGroupAddon>
  );
}

export { clearOnEscape, SearchClear, SearchFieldReporting, SearchInput };
