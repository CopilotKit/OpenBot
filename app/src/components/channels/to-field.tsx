import { useQuery } from "@tanstack/react-query";
import { type Ref, useEffect, useState } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  MAX_PEOPLE,
  MAX_RECIPIENTS,
  type PersonRecipient,
  toFieldChange,
} from "@/components/channels/compose-state";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import type { AgentProfile } from "@/lib/agents/queries";
import { DEACTIVATED } from "@/lib/organizations/words";
import {
  type OrganizationPerson,
  peopleSearchQueryOptions,
  peopleSearchText,
} from "@/lib/teams/queries";

/** How long typing rests before the organization's people are searched, as the invite box waits. */
const DEBOUNCE_MS = 120;

/** Somebody in To:, a Bot or a person, as one list so the field holds both. */
export type ToPick =
  | { kind: "bot"; bot: AgentProfile }
  | { kind: "person"; person: PersonRecipient; why?: string | null };

type PickGroup = { value: "Bots" | "People"; items: ToPick[] };

const keyOf = (pick: ToPick) =>
  pick.kind === "bot"
    ? `bot:${pick.bot.id}`
    : `person:${pick.person.email.toLowerCase()}`;
const labelOf = (pick: ToPick) =>
  pick.kind === "bot" ? pick.bot.name : pick.person.name || pick.person.email;

/**
 * What To: holds after the picker reports a change, split by kind. Each kind keeps its own limit, so a
 * pick of one never pushes out somebody of the other: a twenty-first Bot replaces the oldest Bot, as
 * To: always has, and people stop at {@link MAX_PEOPLE} (the list stops offering them there).
 */
export function toFieldPicks(
  current: readonly ToPick[],
  next: readonly ToPick[],
  reason: string,
): { bots: AgentProfile[]; people: PersonRecipient[] } {
  const kept = toFieldChange(current, next, reason);
  return {
    bots: kept
      .flatMap((pick) => (pick.kind === "bot" ? [pick.bot] : []))
      .slice(-MAX_RECIPIENTS),
    people: kept
      .flatMap((pick) =>
        pick.kind === "person"
          ? [{ email: pick.person.email, name: pick.person.name }]
          : [],
      )
      .slice(0, MAX_PEOPLE),
  };
}

/**
 * Who a new conversation is with: Bots and, where shared conversations are offered, people, in one
 * field. Bots are matched by name here; people are found by the organization's own member search,
 * so nobody outside it can be found. Picks are chips, Bots first in the order picked, then people.
 *
 * Never opens by itself: nobody in it means the default Bot answers, or the one named with `@`.
 */
export function ToField({
  bots,
  people,
  roster,
  peopleOffered,
  fallbackName,
  meId,
  open,
  onOpenChange,
  inputRef,
  onChange,
  onNewBot,
}: {
  bots: readonly AgentProfile[];
  people: readonly PersonRecipient[];
  /** Every Bot the person may use. */
  roster: readonly AgentProfile[];
  peopleOffered: boolean;
  /** The default Bot, by name, that answers when nobody is chosen; absent when there is none. */
  fallbackName: string | undefined;
  /** The person themselves, never offered. */
  meId: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inputRef: Ref<HTMLInputElement>;
  onChange: (next: { bots: AgentProfile[]; people: PersonRecipient[] }) => void;
  onNewBot: () => void;
}) {
  const anchor = useComboboxAnchor();
  const [typed, setTyped] = useState("");
  const search = peopleSearchText(useDebounced(typed, DEBOUNCE_MS));
  // People are offered from the moment the list opens, not only once a name is typed: a list of
  // Bots alone read as if To: took nobody else.
  const found = useQuery({
    ...peopleSearchQueryOptions(search),
    enabled: peopleOffered && (open || search !== ""),
  });
  const needle = typed.trim().toLowerCase();

  const value: ToPick[] = [
    ...bots.map((bot) => ({ kind: "bot" as const, bot })),
    ...people.map((person) => ({ kind: "person" as const, person })),
  ];
  const groups: PickGroup[] = [];
  const matchingBots = roster.filter((bot) =>
    bot.name.toLowerCase().includes(needle),
  );
  if (matchingBots.length > 0)
    groups.push({
      value: "Bots",
      items: matchingBots.map((bot) => ({ kind: "bot", bot })),
    });
  // Full of people, the list offers Bots only.
  const morePeople = peopleOffered && people.length < MAX_PEOPLE;
  const foundPeople = morePeople ? (found.data ?? []) : [];
  const offeredPeople = foundPeople.filter((person) => person.id !== meId);
  if (offeredPeople.length > 0)
    groups.push({
      value: "People",
      items: offeredPeople.map((person) => ({
        kind: "person",
        person: { email: person.email, name: person.name },
        why: unavailable(person),
      })),
    });

  const placeholder =
    value.length > 0
      ? peopleOffered
        ? "Add another Bot or person…"
        : "Add another Bot for a group…"
      : fallbackName === undefined
        ? "Choose a Bot…"
        : peopleOffered
          ? `${fallbackName} answers, or choose Bots and people…`
          : `${fallbackName} answers, or choose a Bot…`;

  return (
    <Combobox<ToPick, true>
      autoHighlight
      filter={null}
      inputValue={typed}
      isItemEqualToValue={(one, other) => keyOf(one) === keyOf(other)}
      items={groups}
      itemToStringLabel={labelOf}
      itemToStringValue={keyOf}
      multiple
      onInputValueChange={(next, details) => {
        setTyped(next);
        // Opened as soon as something is typed, before the people found arrive: left to itself the
        // list stays shut while it has nothing to show.
        if (details.reason === "input-change" && next.trim() !== "")
          onOpenChange(true);
      }}
      onOpenChange={onOpenChange}
      onValueChange={(next, details) => {
        setTyped("");
        onChange(toFieldPicks(value, next, details.reason));
      }}
      open={open}
      value={value}
    >
      <ComboboxChips
        className="flex-1 border-none bg-transparent! focus-within:ring-0"
        ref={anchor}
      >
        {value.map((pick) => (
          <ComboboxChip
            className="gap-1.5 pl-1"
            key={keyOf(pick)}
            removeLabel={`Remove ${labelOf(pick)}`}
          >
            {pick.kind === "bot" ? (
              <ChannelAvatar participantIds={[pick.bot.id]} size={16} />
            ) : (
              <PersonAvatar
                className="size-4"
                person={{ ...pick.person, image: null }}
              />
            )}
            {labelOf(pick)}
          </ComboboxChip>
        ))}
        <ComboboxChipsInput placeholder={placeholder} ref={inputRef} />
      </ComboboxChips>
      {/*
       * Allow max-w to constrain the popup even though its anchor is full-width. Wide enough for a
       * name with its email or title, and tall enough that the people under the Bots show without
       * scrolling.
       */}
      <ComboboxContent
        anchor={anchor}
        className="flex min-w-0 max-w-2xl flex-col"
        sideOffset={12}
      >
        <div className="shrink-0 border-b p-1">
          <button
            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              onOpenChange(false);
              onNewBot();
            }}
            type="button"
          >
            <OpenBotOrb size="24px" state="idle" />
            <span className="font-medium">New Bot</span>
            <span className="text-muted-foreground">Create a new Bot</span>
          </button>
        </div>
        <ComboboxEmpty>
          {peopleOffered && found.isFetching
            ? "Searching…"
            : peopleOffered
              ? "No Bots or people found."
              : "No Bots found."}
        </ComboboxEmpty>
        <ComboboxList className="max-h-[min(30rem,calc(var(--available-height)---spacing(9)))] min-h-0">
          {(group: PickGroup) => (
            <ComboboxGroup items={group.items} key={group.value}>
              <ComboboxLabel>{group.value}</ComboboxLabel>
              <ComboboxCollection>
                {(pick: ToPick) => (
                  <ComboboxItem
                    className="h-10"
                    disabled={pick.kind === "person" && Boolean(pick.why)}
                    key={keyOf(pick)}
                    value={pick}
                  >
                    {pick.kind === "bot" ? (
                      <>
                        {/* Its face, hidden from screen readers: the name beside it says who it is. */}
                        <ChannelAvatar
                          participantIds={[pick.bot.id]}
                          size={24}
                        />
                        {pick.bot.name}
                        <span className="ml-1 truncate text-muted-foreground">
                          {pick.bot.title}
                        </span>
                      </>
                    ) : (
                      <>
                        <PersonAvatar
                          className="size-6"
                          person={{ ...pick.person, image: null }}
                        />
                        {labelOf(pick)}
                        {pick.person.name ? (
                          <span className="ml-1 truncate text-muted-foreground">
                            {pick.person.email}
                          </span>
                        ) : null}
                        {pick.why ? (
                          <span className="ml-auto shrink-0 text-muted-foreground text-xs">
                            {pick.why}
                          </span>
                        ) : null}
                      </>
                    )}
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/** Why somebody found can't be added, or null when they can. */
function unavailable(person: OrganizationPerson): string | null {
  if (person.deactivated) return DEACTIVATED;
  if (!person.email.trim()) return "Hasn't signed in yet";
  return null;
}

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
