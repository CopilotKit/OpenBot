import { useEffect, useRef } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconCheck } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  type Suggestion,
  suggestionKey,
} from "@/lib/channels/new-conversation-suggestions";
import { formatHotkey, keyOf } from "@/lib/hotkeys/hotkeys";
import { cn } from "@/lib/utils";

/**
 * The card in the middle of a new conversation, before its first message: who to start with, Bots
 * and then people, each a click or Option and a digit away. Choosing is never needed (OpenBot picks
 * the Bot from the message), so the card offers and the message box keeps the caret.
 *
 * WHY OPTION AND A DIGIT: Command or Control with a digit switches browser tabs before the page sees
 * it, and Command+F is the browser's find. Option and a digit reaches the page in every browser but
 * Firefox on Linux, where rows still work by click. On a Mac it writes "¡" and the like, so the digit
 * is read from the physical key (`keyOf`), and the keystroke is kept out of the box.
 *
 * The listener is on the window, in the capture phase, while the card is drawn: the keys work from
 * the message box, from To: and from anywhere else on this screen, and nowhere once it is gone.
 */
export function NewConversationCard({
  rows,
  picked,
  onToggle,
  keys,
}: {
  rows: readonly Suggestion[];
  /** The `suggestionKey` of every Bot and person in To: now. */
  picked: ReadonlySet<string>;
  onToggle: (row: Suggestion) => void;
  /** Whether Option and a digit pick rows. */
  keys: boolean;
}) {
  // Read inside the listener, so it is added once and always toggles the rows as drawn now.
  const latest = useRef({ rows, onToggle });
  latest.current = { rows, onToggle };
  useEffect(() => {
    if (!keys) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      const digit = Number(keyOf(event));
      const row = latest.current.rows[digit - 1];
      if (!Number.isInteger(digit) || digit < 1 || !row) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onToggle(row);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [keys]);

  if (rows.length === 0) return null;
  const bots = rows.filter((row) => row.kind === "bot");
  const people = rows.filter((row) => row.kind === "person");
  const place = (row: Suggestion) => rows.indexOf(row) + 1;
  return (
    <section
      aria-labelledby="new-conversation-card-heading"
      className="w-full max-w-md px-4"
      data-slot="new-conversation-card"
    >
      <h2 className="font-medium text-base" id="new-conversation-card-heading">
        New conversation with
      </h2>
      <p className="mt-1 text-muted-foreground text-sm">
        Pick Bots and people, or just write. OpenBot picks the right Bot.
      </p>
      {[
        { label: "Bots", group: bots },
        { label: "People", group: people },
      ].map(({ label, group }) =>
        group.length > 0 ? (
          <div className="mt-4" key={label}>
            <p className="px-2 pb-1 font-medium text-muted-foreground text-xs">
              {label}
            </p>
            <ul className="grid gap-0.5">
              {group.map((row) => (
                <li key={suggestionKey(row)}>
                  <SuggestionRow
                    onToggle={onToggle}
                    picked={picked.has(suggestionKey(row))}
                    place={place(row)}
                    row={row}
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </section>
  );
}

function SuggestionRow({
  row,
  place,
  picked,
  onToggle,
}: {
  row: Suggestion;
  place: number;
  picked: boolean;
  onToggle: (row: Suggestion) => void;
}) {
  const name =
    row.kind === "bot" ? row.bot.name : (row.person.name ?? row.person.email);
  const detail =
    row.kind === "bot"
      ? row.bot.title
      : row.person.name
        ? row.person.email
        : null;
  return (
    <button
      aria-keyshortcuts={`Alt+${place}`}
      aria-pressed={picked}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        picked && "bg-muted",
      )}
      data-name={name}
      onClick={() => onToggle(row)}
      type="button"
    >
      {row.kind === "bot" ? (
        <BotOrb
          name={row.bot.name}
          seed={row.bot.avatarSeed ?? row.bot.id}
          size={28}
        />
      ) : (
        <PersonAvatar
          className="size-7"
          person={{ ...row.person, image: null }}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{name}</span>
        {detail ? (
          <span className="block truncate text-muted-foreground text-xs">
            {detail}
          </span>
        ) : null}
      </span>
      {picked ? (
        <IconCheck aria-hidden className="size-4 shrink-0 text-foreground" />
      ) : null}
      {/* Keycaps only where there is a keyboard to press them with. */}
      <span
        aria-hidden="true"
        className="hidden shrink-0 gap-0.5 sm:flex [@media(pointer:coarse)]:hidden"
      >
        {formatHotkey({ key: String(place), alt: true }).map((part) => (
          <kbd
            className="rounded border border-border bg-muted px-1 font-sans text-[10px] text-muted-foreground leading-4"
            key={part}
          >
            {part}
          </kbd>
        ))}
      </span>
    </button>
  );
}
