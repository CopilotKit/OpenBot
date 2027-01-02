import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  DEBOUNCE_MS,
  type InvitableBot,
  useDebounced,
} from "@/components/channels/invite-field";
import { PersonFace } from "@/components/shared-chat/person-face";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { type GroupPersonToAdd, SHARED_PEOPLE_MAX } from "@/lib/groups";
import { personName } from "@/lib/organizations/words";
import {
  type OrganizationPerson,
  peopleSearchQueryOptions,
  peopleSearchText,
} from "@/lib/teams/queries";
import {
  DIALOG,
  DIALOG_ALERT,
  DIALOG_BUTTON,
  DIALOG_FOOTER,
  DIALOG_HEADER,
  DIALOG_NOTE,
  DIALOG_TEXT,
  DIALOG_TITLE,
  PICK,
  PICK_BOX,
  PICK_LABEL,
  PICK_NOTE,
  PICK_TEXT,
  PICKER,
  PICKER_BODY,
  PICKER_EMPTY,
} from "./people-look";

/**
 * The new design's form dialogs for who is in a shared conversation: a confirmation before anybody
 * is taken out, leaves or is made the owner, and the pickers that add people and Bots. Each is the
 * app's Dialog in the design's form-dialog measures: its title a question or a task, one sentence of
 * what follows, then Cancel and the action.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  action,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
  /** The action's button, beside Cancel. */
  action: ReactNode;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={DIALOG} showCloseButton={false}>
        <DialogHeader className={DIALOG_HEADER}>
          <DialogTitle className={DIALOG_TITLE}>{title}</DialogTitle>
        </DialogHeader>
        <DialogDescription className={DIALOG_TEXT}>
          {description}
        </DialogDescription>
        {children}
        <DialogFooter className={DIALOG_FOOTER}>
          <Button
            className={DIALOG_BUTTON}
            onClick={() => onOpenChange(false)}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
          {action}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What went wrong, or why it can't be done now, in the dialog. */
function Alert({ children }: { children: ReactNode }) {
  return children ? (
    <p className={DIALOG_ALERT} role="alert">
      {children}
    </p>
  ) : null;
}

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
    <FormDialog
      action={
        <Button
          className={DIALOG_BUTTON}
          disabled={pending || Boolean(refusal)}
          onClick={onConfirm}
          size="sm"
          variant={destructive ? "destructive" : "default"}
        >
          {action}
        </Button>
      }
      description={description}
      onOpenChange={onOpenChange}
      open={open}
      title={title}
    >
      <Alert>{refusal ?? error}</Alert>
    </FormDialog>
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
  shared = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Who is in it now, pending people included, by id and by address. */
  present: { ids: ReadonlySet<string>; count: number };
  pending: boolean;
  error?: ReactNode;
  onAdd: (people: GroupPersonToAdd[]) => void;
  /** A shared conversation takes someone by address before they sign in; a plain group doesn't. */
  shared?: boolean;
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
  const found = useQuery({
    ...peopleSearchQueryOptions(search),
    enabled: open,
  });
  const people = (found.data ?? []).filter(
    (person) =>
      !present.ids.has(person.id) &&
      !present.ids.has(person.email.toLowerCase()),
  );
  const address = typed.trim().toLowerCase();
  const byAddress =
    shared &&
    EMAIL.test(address) &&
    !present.ids.has(address) &&
    !(found.data ?? []).some(
      (person) => person.email.toLowerCase() === address,
    );
  const carried = [...chosen.values()].filter(
    (person) =>
      person.userId !== address &&
      !people.some((one) => one.id === person.userId),
  );
  /*
   * NOTHING FOUND FOR WHAT WAS TYPED: the design's line for a people search that finds nobody, once
   * the search for what is typed now has answered. An empty picker said nothing at all.
   */
  const searched =
    typed.trim() !== "" &&
    search === peopleSearchText(typed) &&
    !found.isFetching;
  const nothing =
    searched && people.length === 0 && !byAddress && carried.length === 0;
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
    <FormDialog
      action={
        <Button
          aria-describedby={full ? `${id}-full` : undefined}
          className={DIALOG_BUTTON}
          disabled={chosen.size === 0 || full || pending}
          onClick={() => onAdd([...chosen.values()])}
          size="sm"
        >
          Add
        </Button>
      }
      description="New members can see the whole conversation."
      onOpenChange={onOpenChange}
      open={open}
      title="Add someone"
    >
      <PickerBody>
        <SearchInput
          aria-label="Find someone"
          autoComplete="off"
          className="tap:min-h-11"
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Name or email address"
          value={typed}
        />
        {/* biome-ignore lint/a11y/useSemanticElements: a group of tickboxes with one name, as a fieldset would be, without its legend's box. */}
        <div aria-label="People" className={PICKER} role="group">
          {people.map((person) => {
            const why = person.email.trim() ? null : "Hasn't signed in yet";
            const label = personName(person);
            return (
              <PickerRow
                checked={chosen.has(person.id)}
                disabled={why !== null}
                face={<PersonFace name={label} />}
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
              face={<PersonFace name={address} />}
              label={address}
              note="Added by email address"
              onChange={(on) =>
                toggle({ userId: address, email: address, name: null }, on)
              }
            />
          ) : null}
          {/* Anybody ticked and no longer among those found stays ticked, and listed. */}
          {carried.map((person) => (
            <PickerRow
              checked
              face={<PersonFace name={personName(person)} />}
              key={person.userId}
              label={personName(person)}
              onChange={(on) => toggle(person, on)}
            />
          ))}
        </div>
        {nothing ? (
          <p className={PICKER_EMPTY} role="status">
            No matches. Try a different name.
          </p>
        ) : null}
        {full ? (
          <p className={DIALOG_NOTE} id={`${id}-full`} role="status">
            {room > 0
              ? `There's room for ${room} more. A conversation holds at most ${SHARED_PEOPLE_MAX} people.`
              : `A conversation holds at most ${SHARED_PEOPLE_MAX} people.`}
          </p>
        ) : null}
        <Alert>{error}</Alert>
      </PickerBody>
    </FormDialog>
  );
}

/**
 * A picker's body. Not the Dialog's own scrolling body: that clips at a 4px gutter, and the design
 * fills a picked row 7px past the text on each side. The picker scrolls itself instead.
 */
export function PickerBody({ children }: { children: ReactNode }) {
  return <div className={PICKER_BODY}>{children}</div>;
}

/** A Bot Add a Bot offers: as the invite field has it, with its saved finish. */
export type OfferedBot = InvitableBot & { finish?: string | null };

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
  shared = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The person's own Bot records, each drawn in its saved finish. */
  bots: readonly OfferedBot[];
  pending: boolean;
  error?: ReactNode;
  onAdd: (bots: OfferedBot[]) => void;
  /** A shared conversation; false for a plain group, where each person asks the Bots they may use. */
  shared?: boolean;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (open) setChosen(new Set());
  }, [open]);
  const picked = bots.filter((bot) => chosen.has(bot.id));
  const outside = picked.filter((bot) => bot.endpoint);
  return (
    <FormDialog
      action={
        <Button
          className={DIALOG_BUTTON}
          disabled={picked.length === 0 || pending}
          onClick={() => onAdd(picked)}
          size="sm"
        >
          Add
        </Button>
      }
      description={
        shared
          ? "Everyone in this conversation can ask this Bot."
          : "Everyone in this group who can use this Bot can ask it."
      }
      onOpenChange={onOpenChange}
      open={open}
      title="Add a Bot"
    >
      <PickerBody>
        {/* biome-ignore lint/a11y/useSemanticElements: a group of tickboxes with one name, as a fieldset would be, without its legend's box. */}
        <div aria-label="Bots" className={PICKER} role="group">
          {bots.map((bot) => (
            <PickerRow
              checked={chosen.has(bot.id)}
              face={
                <BotOrb
                  finish={bot.finish ?? null}
                  name={bot.name}
                  seed={bot.avatarSeed ?? null}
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
          <p className={DIALOG_NOTE} key={bot.id}>
            {bot.name} is connected from outside OpenBot, so what is said to it
            here is sent there too.
          </p>
        ))}
        <Alert>{error}</Alert>
      </PickerBody>
    </FormDialog>
  );
}

/** One row of a picker: a face, a name, and its tickbox; the whole row ticks it. */
export function PickerRow({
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
  const id = useId();
  // The tickbox beside its label, as the app's other checklists have it: one inside a label would
  // be ticked twice by a press on it, once for the press and once for the label.
  return (
    <div className={PICK}>
      <label className={PICK_LABEL} htmlFor={id}>
        {face}
        <span className={PICK_TEXT}>
          {label}
          {note ? <small className={PICK_NOTE}>{note}</small> : null}
        </span>
      </label>
      <Checkbox
        aria-label={note ? `${label}, ${note.toLowerCase()}` : label}
        checked={checked}
        className={PICK_BOX}
        disabled={disabled}
        id={id}
        onCheckedChange={(next) => onChange(next === true)}
      />
    </div>
  );
}
