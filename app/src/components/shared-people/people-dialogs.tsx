import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  DEBOUNCE_MS,
  type InvitableBot,
  useDebounced,
} from "@/components/channels/invite-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { type GroupPersonToAdd, SHARED_PEOPLE_MAX } from "@/lib/groups";
import { personName } from "@/lib/organizations/words";
import {
  type OrganizationPerson,
  peopleSearchQueryOptions,
  peopleSearchText,
} from "@/lib/teams/queries";
import { PersonFace } from "./person-face";

/**
 * The new design's form dialogs for who is in a shared conversation: a confirmation before anybody
 * is taken out, leaves or is made the owner, and the pickers that add people and Bots. Each is the
 * app's Dialog, drawn in the design's form-dialog measures (people.css), its title a question, then
 * one sentence of what follows, then Cancel and the action.
 */

/** A question asked before something that can't be taken back from here. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  action,
  destructive = false,
  pending = false,
  refusal,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  /** The action's button: Remove, Leave, Make owner. */
  action: string;
  /** Drawn as a destructive action: taking somebody out, leaving. */
  destructive?: boolean;
  pending?: boolean;
  /** Why it can't be done now, said before it is tried: the action is off. */
  refusal?: ReactNode;
  /** What the server said when it was tried. */
  error?: ReactNode;
  onConfirm: () => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="people-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogDescription>{description}</DialogDescription>
        {refusal || error ? (
          <p className="people-note text-destructive text-sm" role="alert">
            {refusal ?? error}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={pending || Boolean(refusal)}
            onClick={onConfirm}
            size="sm"
            variant={destructive ? "destructive" : "default"}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** An address as somebody would type one. The server decides whether it can be added. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Add someone: the organization's people, found as they are typed (the server's search, so nobody
 * outside it is found), each with a tickbox, then Add. An address typed in full that nobody found
 * can be ticked too: somebody invited to the organization who hasn't signed in yet is added as
 * pending, and joins at their first sign-in; an address the organization doesn't know is refused,
 * in the server's words.
 *
 * At most {@link SHARED_PEOPLE_MAX} people are in a conversation, pending ones included: ticking
 * more than there is room for turns Add off and says why, before anything is sent.
 */
export function AddPeopleDialog({
  open,
  onOpenChange,
  present,
  pending,
  error,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Who is in it now, pending people included, by id and by address. */
  present: { ids: ReadonlySet<string>; count: number };
  pending: boolean;
  error?: ReactNode;
  onAdd: (people: GroupPersonToAdd[]) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [chosen, setChosen] = useState<Map<string, GroupPersonToAdd>>(
    new Map(),
  );
  useEffect(() => {
    if (open) {
      setTyped("");
      setChosen(new Map());
    }
  }, [open]);
  const search = peopleSearchText(useDebounced(typed, DEBOUNCE_MS));
  const found = useQuery({ ...peopleSearchQueryOptions(search), enabled: open });
  const people = (found.data ?? []).filter(
    (person) =>
      !present.ids.has(person.id) &&
      !present.ids.has(person.email.toLowerCase()),
  );
  const address = typed.trim().toLowerCase();
  const byAddress =
    EMAIL.test(address) &&
    !present.ids.has(address) &&
    !(found.data ?? []).some(
      (person) => person.email.toLowerCase() === address,
    );
  const room = SHARED_PEOPLE_MAX - present.count;
  const full = chosen.size > room;
  const toggle = (person: GroupPersonToAdd, on: boolean) =>
    setChosen((now) => {
      const next = new Map(now);
      if (on) next.set(person.userId, person);
      else next.delete(person.userId);
      return next;
    });
  const asked = (person: OrganizationPerson): GroupPersonToAdd => ({
    userId: person.id,
    email: person.email,
    name: person.name ?? null,
  });
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="people-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Add someone</DialogTitle>
        </DialogHeader>
        <DialogDescription>
          New members can see the whole conversation.
        </DialogDescription>
        <DialogBody>
          <Input
            aria-label="Find someone"
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
            placeholder="Name or email address"
            type="search"
            value={typed}
          />
          {/* biome-ignore lint/a11y/useSemanticElements: a group of tickboxes with one name, as a fieldset would be, without its legend's box. */}
          <div aria-label="People" className="people-picker" role="group">
            {people.map((person) => {
              const why = person.email.trim() ? null : "Hasn't signed in yet";
              const label = personName(person);
              return (
                <PickerRow
                  checked={chosen.has(person.id)}
                  disabled={why !== null}
                  face={<PersonFace label={label} />}
                  key={person.id}
                  label={label}
                  note={why}
                  onChange={(on) => toggle(asked(person), on)}
                />
              );
            })}
            {byAddress ? (
              <PickerRow
                checked={chosen.has(address)}
                face={<PersonFace label={address} />}
                label={address}
                note="Added by email address"
                onChange={(on) =>
                  toggle({ userId: address, email: address, name: null }, on)
                }
              />
            ) : null}
            {/* Anybody ticked and no longer among those found stays ticked, and listed. */}
            {[...chosen.values()]
              .filter(
                (person) =>
                  person.userId !== address &&
                  !people.some((one) => one.id === person.userId),
              )
              .map((person) => (
                <PickerRow
                  checked
                  face={<PersonFace label={personName(person)} />}
                  key={person.userId}
                  label={personName(person)}
                  onChange={(on) => toggle(person, on)}
                />
              ))}
          </div>
          {full ? (
            <p className="people-note" id={`${id}-full`} role="status">
              {room > 0
                ? `There's room for ${room} more. A conversation holds at most ${SHARED_PEOPLE_MAX} people.`
                : `A conversation holds at most ${SHARED_PEOPLE_MAX} people.`}
            </p>
          ) : null}
          {error ? (
            <p className="people-note text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            aria-describedby={full ? `${id}-full` : undefined}
            disabled={chosen.size === 0 || full || pending}
            onClick={() => onAdd([...chosen.values()])}
            size="sm"
          >
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Add a Bot: the person's own Bots not in it yet, each with its orb and a tickbox, then Add. A Bot
 * added works for everyone in the conversation, and one connected from outside OpenBot is told what
 * is said to it here: both are said before anything is added.
 */
export function AddBotDialog({
  open,
  onOpenChange,
  bots,
  pending,
  error,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bots: readonly InvitableBot[];
  pending: boolean;
  error?: ReactNode;
  onAdd: (bots: InvitableBot[]) => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (open) setChosen(new Set());
  }, [open]);
  const picked = bots.filter((bot) => chosen.has(bot.id));
  const outside = picked.filter((bot) => bot.endpoint);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="people-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Add a Bot</DialogTitle>
        </DialogHeader>
        <DialogDescription>
          Everyone in this conversation can ask this Bot.
        </DialogDescription>
        <DialogBody>
          {/* biome-ignore lint/a11y/useSemanticElements: a group of tickboxes with one name, as a fieldset would be, without its legend's box. */}
          <div aria-label="Bots" className="people-picker" role="group">
            {bots.map((bot) => (
              <PickerRow
                checked={chosen.has(bot.id)}
                face={
                  <BotOrb
                    name={bot.name}
                    seed={bot.avatarSeed ?? bot.id}
                    size={24}
                  />
                }
                key={bot.id}
                label={bot.name}
                onChange={(on) =>
                  setChosen((now) => {
                    const next = new Set(now);
                    if (on) next.add(bot.id);
                    else next.delete(bot.id);
                    return next;
                  })
                }
              />
            ))}
          </div>
          {outside.map((bot) => (
            <p className="people-note" key={bot.id}>
              {bot.name} is connected from outside OpenBot, so what is said to
              it here is sent there too.
            </p>
          ))}
          {error ? (
            <p className="people-note text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={picked.length === 0 || pending}
            onClick={() => onAdd(picked)}
            size="sm"
          >
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One row of a picker: a face, a name, and its tickbox; the whole row ticks it. */
function PickerRow({
  face,
  label,
  note,
  checked,
  disabled = false,
  onChange,
}: {
  face: ReactNode;
  label: string;
  note?: string | null;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the tickbox inside it is its control.
    <label>
      {face}
      <span>
        {label}
        {note ? <small>{note}</small> : null}
      </span>
      <Checkbox
        aria-label={note ? `${label}, ${note.toLowerCase()}` : label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
      />
    </label>
  );
}
