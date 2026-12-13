import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { useId, useMemo, useState } from "react";
import { IconSelector } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  type MemorySourceTool,
  type SourceChoice,
  type SourceGroup,
  sourceGroups,
  sourceMatches,
} from "@/lib/memory";
import { cn } from "@/lib/utils";

/**
 * What a Bot can read into memory, picked from a searchable list grouped by app.
 *
 * It was a plain select of every read action the Bot's apps hold, by their vendor names, in one
 * flat list with no search that ran off the screen (Nathan, 2026-12-09: "I wouldn't know what to
 * pick out of the list without reading documentation"). Here each source shows its readable name
 * and, under it, what it brings into memory; the apps head their own groups; typing narrows the list
 * by name, app or description; and the list scrolls inside its popup, which stays on the screen.
 * The search sits inside the popup, so the field itself reads like the selects beside it.
 */
export function SourcePicker({
  id,
  tools,
  value,
  onChange,
  disabled,
  placeholder = "Choose what to read",
}: {
  id: string;
  tools: readonly MemorySourceTool[];
  /** The chosen source's `ref`, or "" for none. */
  value: string;
  onChange: (choice: SourceChoice) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const groups = useMemo(() => sourceGroups(tools), [tools]);
  const chosen =
    groups
      .flatMap((group) => group.items)
      .find((choice) => choice.ref === value) ?? null;

  return (
    <Combobox<SourceChoice>
      disabled={disabled}
      filter={sourceMatches}
      inputValue={typed}
      isItemEqualToValue={(item, other) => item.ref === other.ref}
      items={groups}
      itemToStringLabel={(choice) => choice.label}
      onInputValueChange={(next, details) => {
        // Choosing a source asks to write its name in the search; the search is cleared on close.
        if (details.reason !== "item-press") setTyped(next);
      }}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTyped("");
      }}
      onValueChange={(choice) => {
        if (choice) onChange(choice);
      }}
      open={open}
      value={chosen}
    >
      <ComboboxPrimitive.Trigger
        // The look of the selects beside it (components/ui/select.tsx): the field's border and fill.
        className="w-full min-w-0 justify-between gap-2 border-input bg-card px-2.5 font-normal shadow-none"
        id={id}
        nativeButton
        render={<Button type="button" variant="outline" />}
      >
        <span
          className={cn(
            "min-w-0 truncate text-left",
            !chosen && "text-muted-foreground",
          )}
        >
          {chosen ? chosen.title : placeholder}
        </span>
        <IconSelector
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </ComboboxPrimitive.Trigger>
      {/*
       * As wide as the field and no wider: the popup's own floor is the field plus 28px, which on a
       * phone ran it past the window's edge. The page's 16px gutter on every side, and the list
       * scrolls inside the popup, which is never taller than the room it has.
       */}
      <ComboboxContent
        className="flex min-w-(--anchor-width) flex-col"
        collisionPadding={16}
      >
        <ComboboxInput
          aria-label="Search sources"
          placeholder="Search what to read"
          search
          showTrigger={false}
        />
        <ComboboxEmpty>
          {typed.trim() ? `No source matches “${typed.trim()}”.` : null}
        </ComboboxEmpty>
        <ComboboxList className="min-h-0 flex-1">
          {(group: SourceGroup) => (
            <ComboboxGroup
              className="not-first:mt-1"
              items={group.items}
              key={group.value}
            >
              <ComboboxLabel>{group.value}</ComboboxLabel>
              <ComboboxCollection>
                {(choice: SourceChoice) => (
                  <SourceOption choice={choice} key={choice.ref} />
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/**
 * One source: its name, and under it what it brings into memory. The option is named by the name
 * and described by the line under it, as a screen reader reads a list of choices with hints.
 */
function SourceOption({ choice }: { choice: SourceChoice }) {
  const id = useId();
  return (
    <ComboboxItem
      aria-describedby={choice.description ? `${id}-what` : undefined}
      aria-labelledby={`${id}-name`}
      className="items-start py-1.5"
      value={choice}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="wrap-anywhere" id={`${id}-name`}>
          {choice.label}
        </span>
        {choice.description ? (
          <span
            className="wrap-anywhere text-muted-foreground text-xs"
            id={`${id}-what`}
          >
            {choice.description}
          </span>
        ) : null}
      </span>
    </ComboboxItem>
  );
}
