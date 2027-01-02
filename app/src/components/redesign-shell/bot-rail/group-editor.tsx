import { useMutation } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { ClientError } from "@/lib/client";
import { failureSaid } from "@/lib/load-failure";
import {
  createBotGroupMutationOptions,
  deleteBotGroupMutationOptions,
  placeBotMutationOptions,
  updateBotGroupMutationOptions,
} from "@/lib/sidebar-layout/mutations";
import {
  arranged,
  GROUP_NAME_MAX,
  groupNameKey,
  groupNameTaken,
  groupOf,
  groups,
} from "@/lib/sidebar-layout/rail-order";
import type { BotGroup } from "@/lib/sidebar-layout/types";
import { queryClient } from "@/query-client";
import { useShell } from "../shell-state";
import type { Held } from "./rail-drag";
import type { RailModel } from "./rail-model";

/**
 * ONE FORM FOR A NEW GROUP AND AN EDIT, as the design draws it: the group's name (48 characters at
 * most, unlike every other group of the person's), and which Bots are in it, each with the group it
 * moves from. A group is the person's own: only they see it. A Bot dropped on another Bot's orb asks
 * only for the name, with the two orbs above it.
 */
export type GroupEditing =
  | { kind: "new"; seed?: string }
  | { kind: "edit"; groupId: string }
  | {
      kind: "pair";
      bots: [string, string];
      held: Held;
      anchor: HTMLElement | null;
    };

const NAME_TAKEN = "You already have a group with this name.";

export function GroupEditor({
  editing,
  model,
  onClose,
  onSaved,
}: {
  editing: GroupEditing;
  model: RailModel;
  onClose: () => void;
  /** The group was made or changed: the caller announces it and shows it. */
  onSaved: (group: BotGroup, made: boolean) => void;
}) {
  const { order, profiles, nameOf } = model;
  const { small } = useShell();
  const group =
    editing.kind === "edit"
      ? groups(order).find((g) => g.id === editing.groupId)
      : undefined;
  const pair = editing.kind === "pair" ? editing.bots : null;
  const everyone = arranged(order);
  const [name, setName] = useState(group?.name ?? "");
  const [chosen, setChosen] = useState<Set<string>>(
    () =>
      new Set(
        group
          ? group.bots.map((bot) => bot.botId)
          : editing.kind === "new" && editing.seed
            ? [editing.seed]
            : [],
      ),
  );
  const [refused, setRefused] = useState<ReactNode>(null);
  const create = useMutation(createBotGroupMutationOptions(queryClient));
  const update = useMutation(updateBotGroupMutationOptions(queryClient));
  const place = useMutation(placeBotMutationOptions(queryClient));
  const errorId = useId();
  const nameId = useId();
  const membersId = useId();

  const taken = name.trim() !== "" && groupNameTaken(order, name, group?.id);
  const members = pair ?? [...chosen];
  const pending = create.isPending || update.isPending;
  const ready =
    groupNameKey(name) !== "" &&
    !taken &&
    (group !== undefined || members.length > 0);
  const problem = taken ? NAME_TAKEN : refused;

  function refuse(error: Error) {
    if (error instanceof ClientError && error.code === "BOT_GROUP_NAME_TAKEN")
      setRefused(NAME_TAKEN);
    else if (error instanceof ClientError && error.code === "BOT_GROUP_LIMIT")
      setRefused(failureSaid(error));
    else toast.add({ title: failureSaid(error), type: "error" });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!ready || pending) return;
    const trimmed = name.trim();
    try {
      if (!group) {
        if (editing.kind === "pair") editing.held.commit();
        const made = await create.mutateAsync({
          name: trimmed,
          botIds: members,
        });
        onSaved(made.group, true);
        onClose();
        return;
      }
      const was = new Set(group.bots.map((bot) => bot.botId));
      const { group: saved } =
        trimmed !== group.name
          ? await update.mutateAsync({
              groupId: group.id,
              request: { name: trimmed },
            })
          : { group };
      // Who joins comes in at the group's end; who leaves goes right after it.
      for (const botId of everyone) {
        if (chosen.has(botId) && !was.has(botId))
          await place.mutateAsync({ botId, request: { groupId: group.id } });
        else if (!chosen.has(botId) && was.has(botId))
          await place.mutateAsync({
            botId,
            request: { groupId: null, after: { kind: "group", id: group.id } },
          });
      }
      onSaved(saved, false);
      onClose();
    } catch (error) {
      if (editing.kind === "pair") editing.held.close();
      refuse(error as Error);
    }
  }

  const close = () => {
    if (editing.kind === "pair") editing.held.close();
    onClose();
  };

  // Beside the rail for a pair, centred on the two orbs, as the design opens it.
  const beside =
    editing.kind === "pair" && editing.anchor && !small
      ? railSide(editing.anchor)
      : undefined;

  return (
    <Dialog onOpenChange={(open) => !open && close()} open>
      <DialogContent
        className={
          pair
            ? "rail-pair-editor shadow-dialog"
            : "rail-group-editor shadow-dialog"
        }
        showCloseButton={false}
        style={beside}
      >
        <form className="contents" onSubmit={save}>
          <DialogHeader>
            <DialogTitle>{group ? "Edit group" : "New group"}</DialogTitle>
            {pair ? null : (
              <DialogDescription className="sr-only">
                Only visible to you
              </DialogDescription>
            )}
          </DialogHeader>
          {pair ? (
            <div className="rail-pair-names">
              {pair.map((botId) => (
                <span key={botId}>
                  <Orb
                    name={nameOf(botId)}
                    seed={profiles.get(botId)?.avatarSeed}
                    finish={profiles.get(botId)?.finish}
                    size={21}
                  />
                  <bdi>{nameOf(botId)}</bdi>
                </span>
              ))}
            </div>
          ) : null}
          <div className="rail-group-field">
            {pair ? null : <label htmlFor={nameId}>Group name</label>}
            <Input
              aria-describedby={problem ? errorId : undefined}
              aria-invalid={problem ? true : undefined}
              aria-label="Group name"
              autoComplete="off"
              autoFocus
              id={nameId}
              maxLength={GROUP_NAME_MAX}
              onChange={(event) => {
                setName(event.target.value);
                setRefused(null);
              }}
              placeholder={pair ? "Group name" : "e.g. Product team"}
              required
              value={name}
            />
          </div>
          {problem ? (
            <p className="rail-group-error" id={errorId} role="status">
              {problem}
            </p>
          ) : null}
          {pair ? null : (
            <>
              <div className="rail-group-members-title">
                <span id={membersId}>Bots</span>
                <span>{`${chosen.size} selected`}</span>
              </div>
              <fieldset
                aria-labelledby={membersId}
                className="rail-group-members"
              >
                {everyone.map((botId) => (
                  <Choice
                    checked={chosen.has(botId)}
                    from={groupOf(order, botId)}
                    group={group}
                    key={botId}
                    name={nameOf(botId)}
                    onChange={(on) =>
                      setChosen((was) => {
                        const next = new Set(was);
                        if (on) next.add(botId);
                        else next.delete(botId);
                        return next;
                      })
                    }
                    orb={
                      <Orb
                        name={nameOf(botId)}
                        seed={profiles.get(botId)?.avatarSeed}
                        finish={profiles.get(botId)?.finish}
                        size={23}
                      />
                    }
                  />
                ))}
              </fieldset>
            </>
          )}
          <DialogFooter className="rail-group-actions">
            {pair ? null : (
              <small aria-hidden="true">Only visible to you</small>
            )}
            <DialogClose render={<Button type="button" variant="ghost" />}>
              Cancel
            </DialogClose>
            <Button disabled={!ready || pending} type="submit">
              {group ? "Save changes" : "Create group"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A Bot's orb beside its name, which already says who it is. */
function Orb({
  name,
  seed,
  finish,
  size,
}: {
  name: string;
  seed: string | undefined;
  finish: string | null | undefined;
  size: number;
}) {
  return (
    <span aria-hidden="true" className="rail-orb-mark">
      <BotOrb finish={finish} name={name} seed={seed ?? null} size={size} />
    </span>
  );
}

function Choice({
  name,
  orb,
  checked,
  from,
  group,
  onChange,
}: {
  name: string;
  orb: ReactNode;
  checked: boolean;
  from: BotGroup | undefined;
  group: BotGroup | undefined;
  onChange: (checked: boolean) => void;
}) {
  const elsewhere = from && from.id !== group?.id ? from.name : null;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox inside is the control
    <label className="rail-group-choice">
      {orb}
      <bdi>{name}</bdi>
      {elsewhere ? (
        <small title={elsewhere}>
          {checked ? `Moves from ${elsewhere}` : elsewhere}
        </small>
      ) : null}
      <Checkbox
        aria-label={name}
        checked={checked}
        onCheckedChange={onChange}
      />
    </label>
  );
}

/** Beside the rail, centred on the row it was opened from, kept 10px inside the window. */
function railSide(anchor: HTMLElement) {
  const rail = anchor.closest(".bot-rail")?.getBoundingClientRect();
  const row = anchor.getBoundingClientRect();
  return {
    left: Math.round((rail?.right ?? row.right) + 8),
    top: Math.round(Math.max(10, row.top + row.height / 2 - 120)),
    translate: "none",
  };
}

/** Removing a group asks first: its Bots and their chats stay. */
export function RemoveGroup({
  group,
  onClose,
  onRemoved,
}: {
  group: BotGroup;
  onClose: () => void;
  onRemoved: (group: BotGroup) => void;
}) {
  const remove = useMutation(deleteBotGroupMutationOptions(queryClient));
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="shadow-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Remove group?</DialogTitle>
          <DialogDescription>
            Remove <bdi className="font-semibold">{group.name}</bdi> from your
            sidebar? All bots and their chats will stay available.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="ghost" />}>
            Cancel
          </DialogClose>
          <Button
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate(group.id, {
                onSuccess: () => {
                  onRemoved(group);
                  onClose();
                },
                onError: (error) =>
                  toast.add({ title: failureSaid(error), type: "error" }),
              })
            }
            type="button"
            variant="destructive"
          >
            Remove group
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
