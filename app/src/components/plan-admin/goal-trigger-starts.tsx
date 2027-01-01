import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import {
  IconDots,
  IconPencil,
  IconPlayerPlay,
  IconPlus,
  IconTrash,
} from "@/components/icons";
import {
  PlanRowButton,
  RowChevron,
  RowIcon,
  RowWords,
} from "@/components/planning/rows";
import {
  describeFilter,
  KIND_LABEL,
  TriggerSetup,
  triggersNote,
} from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  useGoalEventSources,
  useOffersTriggerSamples,
} from "@/lib/deployment/queries";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import {
  type ResponsibilityRecord,
  removeTriggerMutationOptions,
  sampleTriggerMutationOptions,
  setTriggerEnabledMutationOptions,
  type TriggerRecord,
} from "@/lib/responsibilities";
import {
  describeEvent,
  eventIdentifier,
  neverStartsWords,
  subscriptionStarts,
} from "@/lib/routines/events";
import { queryClient } from "@/query-client";
import { TriggerFormDialog } from "./trigger-form";

/*
 * A GOAL'S TRIGGERS AND APP EVENTS, IN ITS STARTS (the plan panel's goal view). The design's Starts
 * lists a goal's schedules, the app event it is subscribed to and its triggers, with Schedule and
 * Trigger beside its heading. The goal view draws the heading, its note and the schedules, and
 * leaves two places for these (planning/goal-starts-slot.tsx): `TriggerStartsAdd` beside the
 * heading, and `TriggerStartRows` under the schedules.
 *
 * - An app event it is subscribed to: the event in words, its exact name under them, and, where
 *   nothing on this OpenBot ever sends it, why it never starts the goal and what to do instead.
 * - A trigger: its switch (on runs the goal on its events), what it listens for, and its options
 *   sheet: how to wire it up, its URL or address to copy, its key (show, copy, copy as a header,
 *   replace), the vendor's signing secret pasted or replaced, Run sample, Edit trigger, and Remove
 *   trigger, asked first.
 * - Trigger: Add trigger (trigger-form.tsx). A new trigger's sheet opens at once, with its key.
 *
 * Every write is the goal page's own (responsibilities/triggers.tsx, lib/responsibilities.ts), and
 * Run sample is the server's `runGoalTriggerSample`, offered where it says it serves it. The goal view says when a
 * paused or completed goal's starts won't start it; these rows add why while OpenBot is read-only.
 */

/** Trigger, beside Starts: adds one as the goal page's Add trigger does, then opens its sheet. */
export function TriggerStartsAdd({ goal }: { goal: ResponsibilityRecord }) {
  const triggers = useGoalTriggers(goal.id);
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<{
    trigger: TriggerRecord;
    secret: string | null;
  } | null>(null);
  if (goal.status === "completed") return null;
  // The list's copy once it has it, so a change made in the sheet shows there too.
  const shown = made
    ? (triggers.data?.find((one) => one.id === made.trigger.id) ?? made.trigger)
    : null;
  return (
    <>
      <Button
        className="plan-add"
        onClick={() => setAdding(true)}
        size="sm"
        type="button"
        variant="ghost"
      >
        <IconPlus aria-hidden />
        Trigger
      </Button>
      {adding ? (
        <TriggerFormDialog
          goal={goal}
          onClose={() => setAdding(false)}
          onSaved={(created) => {
            setAdding(false);
            // Its sheet opens at once, with the key it was made with.
            setMade({ trigger: created.trigger, secret: created.secret });
          }}
        />
      ) : null}
      {shown ? (
        <TriggerSheet
          freshSecret={made?.secret ?? null}
          goal={goal}
          onClose={() => setMade(null)}
          onSecret={(secret) =>
            setMade((was) => (was ? { ...was, secret } : was))
          }
          trigger={shown}
        />
      ) : null}
    </>
  );
}

/** Under the goal's schedules: its app events and its triggers, each a row. */
export function TriggerStartRows({ goal }: { goal: ResponsibilityRecord }) {
  const triggers = useGoalTriggers(goal.id);
  const matched = useGoalEventSources();
  const readOnly = useReadOnly();
  const [opened, setOpened] = useState<{
    id: string;
    secret: string | null;
  } | null>(null);
  const completed = goal.status === "completed";
  const list = triggers.data ?? [];
  const kinds = list.filter((one) => one.enabled).map((one) => one.kind);
  // Paused and completed are said by the goal view above; read-only only here.
  const note =
    goal.status === "active" ? triggersNote("active", readOnly) : null;
  const shown = list.find((one) => one.id === opened?.id) ?? null;
  return (
    <div data-goal-starts="">
      {note && list.length > 0 ? <p className="plan-intro">{note}</p> : null}
      {goal.subscriptions.map((subscription) => {
        const starts =
          matched && triggers.data
            ? subscriptionStarts(subscription, matched, kinds)
            : undefined;
        return (
          <div
            className="plan-row"
            data-event={`${subscription.source}:${subscription.eventType}`}
            data-starts={
              starts === undefined ? undefined : starts ? "yes" : "never"
            }
            key={`${subscription.source}:${subscription.eventType}`}
          >
            <RowWords
              meta={eventIdentifier(subscription)}
              title={describeEvent(subscription)}
            >
              {/* Saved before such events were refused: said plainly, with what to do instead. */}
              {starts === false ? (
                <em data-never-starts="">
                  {/* Its own colour on the words: the panel's line colour is set on the em itself. */}
                  <span className="text-destructive">
                    {neverStartsWords(subscription)}
                  </span>
                </em>
              ) : null}
            </RowWords>
          </div>
        );
      })}
      {triggers.error ? (
        <p className="plan-reason" role="alert">
          {failureSaid(triggers.error)}
        </p>
      ) : null}
      {list.map((trigger) => (
        <TriggerStartRow
          completed={completed}
          key={trigger.id}
          onOptions={() => setOpened({ id: trigger.id, secret: null })}
          trigger={trigger}
        />
      ))}
      {shown ? (
        <TriggerSheet
          freshSecret={opened?.secret ?? null}
          goal={goal}
          onClose={() => setOpened(null)}
          onSecret={(secret) =>
            setOpened((was) => (was ? { ...was, secret } : was))
          }
          trigger={shown}
        />
      ) : null}
    </div>
  );
}

/** A trigger as a Starts row: its switch, what it listens for, and its options beside it. */
function TriggerStartRow({
  trigger,
  completed,
  onOptions,
}: {
  trigger: TriggerRecord;
  completed: boolean;
  onOptions: () => void;
}) {
  const toggle = useMutation(setTriggerEnabledMutationOptions(queryClient));
  const name = KIND_LABEL[trigger.kind];
  const sub = describeFilter(trigger.config);
  const id = `goal-trigger-${trigger.id}`;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1"
      data-trigger-id={trigger.id}
      data-trigger-state={trigger.enabled ? "on" : "paused"}
    >
      <div className="plan-row plan-switch min-w-0 flex-1 items-center pr-1">
        <span className="plan-row-words">
          <b>
            <label htmlFor={id}>{name}</label>
          </b>
          <em>{sub}</em>
        </span>
        <Switch
          aria-label={`Trigger · ${name} · ${sub}`}
          checked={trigger.enabled}
          disabled={completed || toggle.isPending}
          id={id}
          onCheckedChange={(enabled) => {
            // Turning it off is always open; on, it would start work that can't run.
            if (enabled && stopIfReadOnly()) return;
            toggle.mutate({ trigger, enabled });
          }}
        />
      </div>
      <Button
        aria-label={`Trigger options for ${name}`}
        className="text-muted-foreground"
        onClick={onOptions}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <IconDots aria-hidden />
      </Button>
      {toggle.error ? (
        <p className="plan-reason basis-full" role="alert">
          {failureSaid(toggle.error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Why a trigger's sample can't run now, in the design's words, or null when it can. A completed goal
 * offers no Run sample at all.
 */
function sampleBlocked(
  goal: ResponsibilityRecord,
  trigger: TriggerRecord,
): string | null {
  if (goal.status === "paused") return "This goal is paused.";
  if (goal.status !== "active") return `This goal is ${goal.status}.`;
  if (!trigger.enabled) return "This trigger is paused.";
  if (goal.running === true) return "The goal is already running.";
  return null;
}

/**
 * A trigger's options sheet, as the design draws it: what it listens for, how to wire it up (URL,
 * address, key, signing secret), then Run sample (the goal now, with a sample of an event it listens
 * for, where the server offers it), Edit trigger (what it listens for, keeping its address and key)
 * and Remove trigger, which asks first and keeps its past runs. A completed goal's trigger can only
 * be removed.
 */
function TriggerSheet({
  trigger,
  goal,
  freshSecret,
  onSecret,
  onClose,
}: {
  trigger: TriggerRecord;
  goal: ResponsibilityRecord;
  freshSecret: string | null;
  onSecret: (secret: string) => void;
  onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const remove = useMutation(removeTriggerMutationOptions(queryClient));
  const sample = useMutation(sampleTriggerMutationOptions(queryClient));
  const offersSample = useOffersTriggerSamples();
  const completed = goal.status === "completed";
  const name = KIND_LABEL[trigger.kind];
  const blocked = sampleBlocked(goal, trigger);
  const sampleLine = sample.isSuccess
    ? "Started. Its reply appears in the goal's conversation."
    : (blocked ?? "Try a matching event in this conversation.");
  return (
    <>
      <Dialog
        onOpenChange={(next) => !next && onClose()}
        open={!confirming && !editing}
      >
        <DialogContent data-trigger-sheet={trigger.id}>
          <DialogHeader>
            <DialogTitle>{name} trigger</DialogTitle>
            <DialogDescription>
              {describeFilter(trigger.config)} · {goal.title}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
            <TriggerSetup
              freshSecret={freshSecret}
              onChanged={(secret) => {
                if (secret) onSecret(secret);
              }}
              trigger={trigger}
            />
            <div className="-mx-2.5 flex flex-col" data-trigger-actions="">
              {offersSample && !completed ? (
                <PlanRowButton
                  className="disabled:cursor-not-allowed disabled:opacity-60"
                  data-sample-state={
                    sample.isSuccess ? "started" : blocked ? "blocked" : "ready"
                  }
                  disabled={Boolean(blocked) || sample.isPending}
                  onClick={() => {
                    if (stopIfReadOnly()) return;
                    sample.mutate(trigger);
                  }}
                >
                  <RowIcon icon={IconPlayerPlay} />
                  <RowWords title="Run sample">
                    <em aria-live="polite">
                      {sample.isPending ? "Starting…" : sampleLine}
                    </em>
                  </RowWords>
                  <RowChevron />
                </PlanRowButton>
              ) : null}
              {completed ? null : (
                <PlanRowButton
                  onClick={() => {
                    sample.reset();
                    setEditing(true);
                  }}
                >
                  <RowIcon icon={IconPencil} />
                  <RowWords title="Edit trigger" />
                  <RowChevron />
                </PlanRowButton>
              )}
              <PlanRowButton
                onClick={() => {
                  remove.reset();
                  setConfirming(true);
                }}
              >
                <RowIcon icon={IconTrash} />
                <RowWords title="Remove trigger" />
                <RowChevron />
              </PlanRowButton>
            </div>
            {sample.error ? (
              <p className="plan-reason" role="alert">
                {failureSaid(sample.error)}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={onClose} size="sm" type="button" variant="outline">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {editing ? (
        <TriggerFormDialog
          goal={goal}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
          trigger={trigger}
        />
      ) : null}
      <Dialog
        onOpenChange={(next) => !next && setConfirming(false)}
        open={confirming}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove trigger?</DialogTitle>
            <DialogDescription>
              This goal will ignore the {name} trigger. Previous runs will stay.
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <p className="plan-reason" role="alert">
              {failureSaid(remove.error)}
            </p>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(trigger, {
                  onSuccess: () => {
                    setConfirming(false);
                    onClose();
                  },
                })
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
