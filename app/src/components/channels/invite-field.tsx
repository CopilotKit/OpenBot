import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { PersonAvatar } from "@/components/organizations/person-avatar";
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
import { DEACTIVATED } from "@/lib/organizations/words";
import {
  type OrganizationPerson,
  peopleSearchQueryOptions,
  peopleSearchText,
} from "@/lib/teams/queries";

/** How long typing rests before the organization's people are searched. */
export const DEBOUNCE_MS = 120;

/** A Bot the person may bring into the conversation. */
export type InvitableBot = {
  id: string;
  name: string;
  avatarSeed?: string;
  finish?: string | null;
  /** Connected from outside OpenBot: what is said to it here is sent there too. */
  endpoint?: string | null;
};

/** Who an invite is for: somebody in the organization, or one of the person's Bots. */
export type InviteChoice =
  | { kind: "person"; person: OrganizationPerson }
  | { kind: "bot"; bot: InvitableBot };

type ChoiceGroup = { value: "People" | "Bots"; items: InviteChoice[] };

const keyOf = (choice: InviteChoice) =>
  choice.kind === "person"
    ? `person:${choice.person.id}`
    : `bot:${choice.bot.id}`;
const labelOf = (choice: InviteChoice) =>
  choice.kind === "person"
    ? (choice.person.name ?? choice.person.email)
    : choice.bot.name;

/**
 * One box and an Invite button under a conversation's member list, for bringing in a person or a
 * Bot, the way a chat app's "Add people" works. Typing searches the organization's people (the
 * server's search, so nobody outside it is found) and the person's own Bots that are not in it yet.
 * Picking one fills the box; Invite brings them in. In a shared conversation, a Bot picked says first
 * that everyone here will be able to ask it, since inviting it shares it with them.
 */
export function InviteField({
  bots,
  unavailable,
  onInvite,
  pending,
  placeholder,
  sharesBots,
}: {
  /** The person's own Bots that may be invited, none when Bots can't be added here. */
  bots: readonly InvitableBot[];
  /** Why somebody found can't be invited ("In this conversation"), or null when they can. */
  unavailable: (person: OrganizationPerson) => string | null;
  onInvite: (choice: InviteChoice) => void;
  pending: boolean;
  placeholder: string;
  /** A shared conversation: a Bot brought in works for everyone in it, and the box says so first. */
  sharesBots: boolean;
}) {
  const [typed, setTyped] = useState("");
  const [chosen, setChosen] = useState<InviteChoice | null>(null);
  /*
   * Held here: the list opens as soon as something is typed, before the people found arrive, and
   * a combobox left to itself stays shut when it has nothing to show at that moment.
   */
  const [open, setOpen] = useState(false);
  const search = peopleSearchText(useDebounced(typed, DEBOUNCE_MS));
  // Once somebody is picked the box shows their name, which is not a search.
  const searching = search !== "" && chosen === null;
  const found = useQuery({
    ...peopleSearchQueryOptions(search),
    enabled: searching,
  });
  const needle = typed.trim().toLowerCase();
  const groups: ChoiceGroup[] = [];
  const people = searching ? (found.data ?? []) : [];
  if (people.length > 0)
    groups.push({
      value: "People",
      items: people.map((person) => ({ kind: "person", person })),
    });
  const matching = bots.filter((bot) =>
    bot.name.toLowerCase().includes(needle),
  );
  if (matching.length > 0)
    groups.push({
      value: "Bots",
      items: matching.map((bot) => ({ kind: "bot", bot })),
    });

  const invite = () => {
    if (!chosen) return;
    onInvite(chosen);
    setChosen(null);
    setTyped("");
  };

  return (
    <div className="grid gap-2">
      <div className="flex items-start gap-2">
        <Combobox<InviteChoice>
          filter={null}
          inputValue={typed}
          isItemEqualToValue={(one, other) => keyOf(one) === keyOf(other)}
          items={groups}
          itemToStringLabel={labelOf}
          onInputValueChange={(next, details) => {
            setTyped(next);
            if (details.reason === "input-change" && next.trim() !== "")
              setOpen(true);
            // Typing on after a pick starts a new search.
            if (chosen && next !== labelOf(chosen)) setChosen(null);
          }}
          onOpenChange={setOpen}
          onValueChange={(choice) => setChosen(choice ?? null)}
          open={open}
          // A click on the empty box lists the Bots to invite; with none, nothing opens until typing.
          openOnInputClick={bots.length > 0}
          value={chosen}
        >
          <ComboboxInput
            aria-label={placeholder}
            className="min-w-0 flex-1"
            onKeyDown={(event) => {
              // Enter on a pick already in the box invites it.
              if (
                event.key === "Enter" &&
                chosen &&
                typed === labelOf(chosen)
              ) {
                event.preventDefault();
                invite();
              }
            }}
            placeholder={placeholder}
            showTrigger={false}
          />
          <ComboboxContent>
            {needle ? (
              <ComboboxEmpty>
                {searching && found.isFetching ? "Searching…" : "No matches"}
              </ComboboxEmpty>
            ) : null}
            <ComboboxList>
              {(group: ChoiceGroup) => (
                <ComboboxGroup items={group.items} key={group.value}>
                  <ComboboxLabel>{group.value}</ComboboxLabel>
                  <ComboboxCollection>
                    {(choice: InviteChoice) => (
                      <InviteOption
                        choice={choice}
                        key={keyOf(choice)}
                        why={
                          choice.kind === "person"
                            ? unavailable(choice.person)
                            : null
                        }
                      />
                    )}
                  </ComboboxCollection>
                </ComboboxGroup>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        <Button disabled={!chosen || pending} onClick={invite} size="sm">
          Invite
        </Button>
      </div>
      {sharesBots && chosen?.kind === "bot" ? (
        <div className="grid gap-1 text-sm text-muted-foreground">
          <p>
            Everyone in this conversation will be able to ask {chosen.bot.name}{" "}
            here.
          </p>
          {chosen.bot.endpoint ? (
            <p>
              {chosen.bot.name} is connected from outside OpenBot, so what is
              said to it here is sent there too.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One person or Bot offered under the box. */
function InviteOption({
  choice,
  why,
}: {
  choice: InviteChoice;
  why: string | null;
}) {
  return (
    <ComboboxItem
      aria-label={
        choice.kind === "person"
          ? [
              choice.person.name ?? choice.person.email,
              choice.person.name ? choice.person.email : null,
              choice.person.deactivated ? DEACTIVATED.toLowerCase() : null,
              why?.toLowerCase() ?? null,
            ]
              .filter(Boolean)
              .join(", ")
          : choice.bot.name
      }
      className="gap-3 py-1.5"
      disabled={why !== null}
      value={choice}
    >
      {choice.kind === "person" ? (
        <PersonAvatar className="size-6" person={choice.person} />
      ) : (
        <BotOrb
          finish={choice.bot.finish}
          name={choice.bot.name}
          seed={choice.bot.avatarSeed ?? choice.bot.id}
          size={24}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {labelOf(choice)}
          {choice.kind === "person" && choice.person.deactivated ? (
            <span className="ml-1.5 font-normal text-muted-foreground text-xs">
              {DEACTIVATED}
            </span>
          ) : null}
        </span>
        {choice.kind === "person" && choice.person.name ? (
          <span className="block truncate text-muted-foreground text-xs">
            {choice.person.email}
          </span>
        ) : null}
      </span>
      {why ? (
        <span className="shrink-0 text-muted-foreground text-xs">{why}</span>
      ) : null}
    </ComboboxItem>
  );
}

/** `value`, once it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
