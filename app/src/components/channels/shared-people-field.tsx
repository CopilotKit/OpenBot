import { IconX } from "@/components/icons";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { Button } from "@/components/ui/button";
import {
  MAX_PEOPLE,
  type PersonRecipient,
} from "@/components/channels/compose-state";

/**
 * The people a new conversation is started with. Anyone picked here makes it a shared conversation:
 * its Bots work for the conversation, and everyone in it reads every reply.
 */
export function SharedPeopleField({
  people,
  onChange,
}: {
  people: readonly PersonRecipient[];
  onChange: (next: PersonRecipient[]) => void;
}) {
  const picked = new Set(people.map((person) => person.email.toLowerCase()));
  return (
    <div className="flex flex-col gap-2 border-b border-border px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">People:</span>
        {people.map((person) => (
          <span
            className="flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-sm"
            key={person.email}
          >
            {person.name || person.email}
            <Button
              aria-label={`Remove ${person.name || person.email}`}
              onClick={() =>
                onChange(people.filter((one) => one.email !== person.email))
              }
              size="icon-xs"
              variant="ghost"
            >
              <IconX />
            </Button>
          </span>
        ))}
      </div>
      {people.length < MAX_PEOPLE ? (
        <PeopleTypeahead
          autoFocus={false}
          label="People to start this conversation with"
          onChoose={(person) =>
            onChange([...people, { email: person.email, name: person.name }])
          }
          unavailable={(person) =>
            picked.has(person.email.toLowerCase()) ? "Picked" : null
          }
        />
      ) : null}
      {people.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Bots here work for the conversation. They can't use anyone's personal
          accounts, and everyone here can ask them.
        </p>
      ) : null}
    </div>
  );
}
