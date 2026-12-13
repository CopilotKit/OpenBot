import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconSelector } from "@/components/icons";
import { botsByName } from "@/components/manage/paged-bots";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { labelWithOwner } from "@/lib/agents/owners";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import { useBotSearch } from "@/lib/agents/search";
import type { ListBotsScope } from "@/lib/api/generated/model";
import { loadFailureText } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

/** One row of the picker: a Bot, or a choice that isn't one (every Bot, the default). */
type Choice = { value: string; label: string };

/**
 * A picker of one Bot, for Admin's screens, that asks the server as a name is typed.
 *
 * It was a plain select holding every Bot in the organization, which under Admin is tens of
 * thousands, all read before the screen drew. Here the list opens on the first page by name, a
 * search asks the server, and Show more reads the next page: Base UI's async combobox, with the
 * search inside the popup so the field itself reads like any other select.
 *
 * `extras` come first and are not Bots ("Every Bot", "This organization's default"). A value that is
 * neither an extra nor a Bot this person can see (a pattern a rule names, a Bot that is gone) is
 * shown as it is written, through `unknown`.
 */
export function BotPicker({
  scope,
  value,
  onChange,
  extras = [],
  unknown = (written) => written,
  id,
  label,
  className,
}: {
  scope: ListBotsScope;
  value: string;
  onChange: (value: string) => void;
  extras?: readonly Choice[];
  /** What the field says for a value it can't name. */
  unknown?: (value: string) => string;
  id?: string;
  /** The field's accessible name, where no visible label names it. */
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const { typed, setTyped, query } = useBotSearch();
  const pages = useInfiniteQuery({
    ...botsByName(scope, { search: query }),
    enabled: open,
  });
  const extra = extras.find((choice) => choice.value === value);
  // The chosen Bot, by id, with its owner: it may be on no page read yet.
  const chosen = useQuery({
    ...botsByIdQueryOptions([value], scope),
    enabled: !extra && value !== "",
  });
  const named = (bot: AgentProfile) =>
    scope === "organization" ? labelWithOwner(bot) : bot.name;
  const chosenBot = chosen.data?.find((bot) => bot.id === value);
  const current: Choice = extra ?? {
    value,
    label: chosenBot
      ? named(chosenBot)
      : chosen.isPending && value !== ""
        ? ""
        : unknown(value),
  };
  const typedLower = query.toLowerCase();
  const items: Choice[] = [
    // Not Bots, so the server's search doesn't reach them: matched here, by their words.
    ...extras.filter((choice) =>
      choice.label.toLowerCase().includes(typedLower),
    ),
    ...(pages.data?.pages ?? [])
      .flatMap((page) => page.bots)
      .map((bot) => ({ value: bot.id, label: named(bot) })),
  ];

  return (
    <Combobox<Choice>
      // The server searches; nothing is filtered again here.
      filter={null}
      inputValue={typed}
      isItemEqualToValue={(item, other) => item.value === other.value}
      items={items}
      itemToStringLabel={(choice) => choice.label}
      onInputValueChange={(next, details) => {
        // Picking a row asks to clear the search; it is cleared when the popup closes instead.
        if (details.reason === "item-press") return;
        setTyped(next);
      }}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTyped("");
      }}
      onValueChange={(choice) => {
        if (choice) onChange(choice.value);
      }}
      open={open}
      value={current}
    >
      <ComboboxPrimitive.Trigger
        aria-label={label}
        className={cn(
          // The look of the selects beside it (components/ui/select.tsx): the field's border and fill.
          "w-full min-w-0 justify-between gap-2 border-input bg-card px-2.5 font-normal shadow-none",
          className,
        )}
        id={id}
        nativeButton
        render={<Button type="button" variant="outline" />}
      >
        <span className="min-w-0 truncate text-left">{current.label}</span>
        <IconSelector
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </ComboboxPrimitive.Trigger>
      {/*
       * As wide as the field and no wider: the popup's own floor is the field plus 28px, which on a
       * phone ran it past the window's edge. The page's 16px gutter on either side.
       */}
      <ComboboxContent className="min-w-(--anchor-width)" collisionPadding={16}>
        <ComboboxInput
          aria-label="Search Bots"
          className="w-auto"
          placeholder="Search by name"
          search
          showTrigger={false}
        />
        {pages.error ? (
          <p className="px-3 py-2 text-destructive text-sm" role="alert">
            {loadFailureText(
              pages.error,
              "Couldn't load your Bots. Try again in a moment.",
            )}
          </p>
        ) : !pages.isPending && items.length === 0 ? (
          <p className="px-3 py-6 text-center text-muted-foreground text-sm">
            {query ? `No Bot matches "${query}".` : "No Bots yet."}
          </p>
        ) : null}
        <ComboboxList>
          {(choice: Choice) => (
            <ComboboxItem key={choice.value} value={choice}>
              <span className="min-w-0 break-words">{choice.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
        {pages.hasNextPage ? (
          <div className="border-t p-1">
            <Button
              className="w-full"
              disabled={pages.isFetchingNextPage}
              onClick={() => void pages.fetchNextPage()}
              // The focus stays in the search, where the arrows and Enter work.
              onMouseDown={(event) => event.preventDefault()}
              size="sm"
              type="button"
              variant="ghost"
            >
              {pages.isFetchingNextPage ? "Loading…" : "Show more"}
            </Button>
          </div>
        ) : null}
      </ComboboxContent>
    </Combobox>
  );
}
