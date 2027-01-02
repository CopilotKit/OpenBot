import { holdsWords } from "@openbot/shared/search-words";
import { type RefObject, useMemo, useState } from "react";
import {
  type BotHighlight,
  BotOptions,
  LARGE_ROSTER,
} from "@/components/agents/bot-options";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Bot = { id: string; name: string };
type Filter = {
  all: Bot;
  searchLabel: string;
  bots: readonly Bot[];
  value?: string;
  onChange: (id: string | undefined) => void;
  trigger: RefObject<HTMLButtonElement | null>;
};

/** The regular menu for a short roster. For a long one the same picker as Send to on Home,
 * with every Bot in keyboard order, including the ones that aren't drawn yet. */
export function SearchBotFilter(props: Filter) {
  if (props.bots.length > LARGE_ROSTER) return <LongBotFilter {...props} />;
  const { all, bots, trigger, value, onChange } = props;
  return (
    <Select
      items={[
        { value: null, label: all.name },
        ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
      ]}
      onValueChange={(next) => onChange(next ?? undefined)}
      value={value ?? null}
    >
      <SelectTrigger
        aria-label="Conversations with a Bot"
        className="search-menu-bot-menu"
        ref={trigger}
        variant="filter"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        <SelectItem value={null}>{all.name}</SelectItem>
        {bots.map((bot) => (
          <SelectItem key={bot.id} value={bot.id}>
            {bot.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function LongBotFilter({
  all,
  bots,
  searchLabel,
  trigger,
  value,
  onChange,
}: Filter) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<BotHighlight | null>(null);
  const options = useMemo(() => [all, ...bots], [all, bots]);
  const rows = useMemo(
    () => options.filter((bot) => holdsWords(bot.name, query)),
    [options, query],
  );
  const chosen = bots.find((bot) => bot.id === value) ?? all;
  return (
    <Combobox<Bot>
      items={options}
      filteredItems={rows}
      inputValue={query}
      itemToStringLabel={(bot) => bot.name}
      isItemEqualToValue={(a, b) => a.id === b.id}
      onInputValueChange={setQuery}
      onItemHighlighted={(_, { index, reason }) =>
        setHighlight(index < 0 ? null : { index, reveal: reason !== "pointer" })
      }
      onOpenChange={(open) => {
        if (open) setQuery("");
      }}
      onValueChange={(bot) => {
        if (bot) onChange(bot.id === all.id ? undefined : bot.id);
      }}
      value={chosen}
      virtualized
    >
      <ComboboxTrigger
        aria-label={`Conversations with a Bot, ${chosen.name}`}
        className="search-menu-bot-menu flex min-w-0 items-center rounded-md focus-visible:ring-3 focus-visible:ring-ring"
        ref={trigger}
      >
        <span className="min-w-0 truncate" dir="auto">
          {chosen.name}
        </span>
      </ComboboxTrigger>
      <ComboboxContent
        align="start"
        aria-label="Choose a Bot"
        className="w-[min(285px,calc(100vw-32px))] min-w-0"
        collisionPadding={16}
      >
        <ComboboxInput
          aria-label={searchLabel}
          placeholder={searchLabel}
          search
          showTrigger={false}
        />
        {!rows.length ? (
          <p className="px-3 py-4 text-center text-muted-foreground text-sm">
            No matching Bots
          </p>
        ) : null}
        <BotOptions
          className="max-h-[min(20rem,calc(var(--available-height)-3rem))]"
          rows={rows}
          query={query}
          highlight={highlight}
        >
          {(bot, item) => (
            <ComboboxItem
              key={bot.id}
              value={bot}
              className="min-h-[39px] pl-2 phone:min-h-11"
              {...item}
            >
              <span className="min-w-0 wrap-anywhere" dir="auto">
                {bot.name}
              </span>
            </ComboboxItem>
          )}
        </BotOptions>
      </ComboboxContent>
    </Combobox>
  );
}
