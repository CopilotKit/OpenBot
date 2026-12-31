import { WorkButton } from "@/components/licence/work-button";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { IconPlayerPlay } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type {
  BotRoutineDestinationRequest,
  BotRoutineDestinationRequestMode,
  BotRoutineTestRequestWrites,
} from "@/lib/api/generated/model";
import {
  testBotRoutineMutationOptions,
  updateBotRoutineMutationOptions,
} from "@/lib/bot-routines/mutations";
import type {
  BotRoutineDetailRecord,
  BotRoutineTestRecord,
} from "@/lib/bot-routines/queries";
import { EVENT_TITLE } from "@/lib/bot-routines/test-words";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * Test, with the warning first. A test is a real run, now, as the person pressing: its output goes
 * only to them, but whatever it writes to an app really happens unless they choose to simulate the
 * writes. Zapier, Make and n8n all run a step for real when it is tested, and say so before it
 * runs; so this asks every time, and the choice is the person's, never a default.
 */
export function TestRoutineButton({
  botId,
  routineId,
  name,
  tested,
  fromApp,
  onStarted,
}: {
  botId: string;
  routineId: string;
  name: string;
  tested: boolean;
  /**
   * The app whose event starts this routine, where one does. Its test runs on your newest real item
   * from that app, as Zapier's test loads a recent record, and says which it used.
   */
  fromApp?: string | undefined;
  onStarted: (test: BotRoutineTestRecord) => void;
}) {
  const [open, setOpen] = useState(false);
  const start = useMutation(testBotRoutineMutationOptions(queryClient));
  const run = (writes: BotRoutineTestRequestWrites) => {
    start.reset();
    start.mutate(
      { botId, routineId, writes },
      {
        onSuccess: (test) => {
          setOpen(false);
          onStarted(test);
        },
      },
    );
  };
  return (
    <>
      <WorkButton
        data-routine-test=""
        onClick={() => {
          start.reset();
          setOpen(true);
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        <IconPlayerPlay data-icon="inline-start" />
        {tested ? "Test again" : "Test"}
      </WorkButton>
      <Dialog
        onOpenChange={(next) => {
          if (!next && !start.isPending) setOpen(false);
        }}
        open={open}
      >
        <DialogContent data-routine-test-warning="">
          <DialogHeader>
            <DialogTitle>Test runs for real</DialogTitle>
            <DialogDescription>
              {fromApp
                ? `${name} runs now, as you, on your newest ${fromApp} item. The result goes only to you.`
                : `${name} runs now, as you, and the result goes only to you.`}{" "}
              Anything it writes to a service really happens, unless you
              simulate writes.
            </DialogDescription>
          </DialogHeader>
          {start.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(start.error)}
            </p>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              disabled={start.isPending}
              onClick={() => setOpen(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              data-writes="simulated"
              disabled={start.isPending}
              onClick={() => run("simulated")}
              size="sm"
              type="button"
              variant="outline"
            >
              Simulate writes
            </Button>
            <Button
              data-writes="real"
              disabled={start.isPending}
              onClick={() => run("real")}
              size="sm"
              type="button"
            >
              Run for real
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

type Mode = BotRoutineDestinationRequestMode;

const DEFAULT_TITLE = "{routine} · {date}";

type Choice = { value: Mode; title: string; means: string };

const CHOICES: Choice[] = [
  {
    value: "conversation",
    title: "Same conversation every run",
    means: "Every run adds to one conversation with you.",
  },
  {
    value: "new_each_run",
    title: "New conversation each run",
    means: "Each run starts its own conversation.",
  },
  {
    value: "per_event",
    title: "One conversation per event",
    means: "Runs about the same thing share a conversation.",
  },
];

/** The same choices for a routine an app event starts, where each run is one event. */
const EVENT_CHOICES: Choice[] = CHOICES.map((choice) =>
  choice.value === "new_each_run"
    ? {
        value: "new_each_run",
        title: "New conversation for each event",
        means: "Each event starts its own conversation, titled from the event.",
      }
    : choice,
);

/** A mode an older or newer server sent that this app doesn't know is read as one conversation. */
function modeOf(value: string): Mode {
  return value === "new_each_run" || value === "per_event"
    ? value
    : "conversation";
}

/**
 * Change, beside Posts in: where each run posts. One conversation for every run, a new one each run
 * with a title from a template, or one per event (a deal, a ticket), picked by a key from the event
 * that started it. Saved at once (`updateBotRoutine`); the row says where it posts now.
 */
export function PostsInMenu({
  botId,
  routine,
}: {
  botId: string;
  routine: BotRoutineDetailRecord;
}) {
  const saved = routine.destination;
  // A routine an app event starts titles each new conversation from its event by default.
  const fromEvent = Boolean(routine.startedBy);
  const defaultTitle = fromEvent ? EVENT_TITLE : DEFAULT_TITLE;
  const choices = fromEvent ? EVENT_CHOICES : CHOICES;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>(modeOf(saved.mode));
  const [title, setTitle] = useState(saved.titleTemplate ?? defaultTitle);
  const [eventKey, setEventKey] = useState(saved.eventKey ?? "");
  const change = useMutation(updateBotRoutineMutationOptions(queryClient));
  const ids = useId();
  const reset = () => {
    setMode(modeOf(saved.mode));
    setTitle(saved.titleTemplate ?? defaultTitle);
    setEventKey(saved.eventKey ?? "");
    change.reset();
  };
  const destination = (): BotRoutineDestinationRequest => {
    if (mode === "conversation") return { mode };
    const titleTemplate = title.trim() || defaultTitle;
    if (mode === "new_each_run") return { mode, titleTemplate };
    return { mode, titleTemplate, eventKey: eventKey.trim() };
  };
  const keyMissing = mode === "per_event" && !/\{[^{}]+\}/.test(eventKey);
  return (
    <Popover
      onOpenChange={(next) => {
        if (next) reset();
        setOpen(next);
      }}
      open={open}
    >
      <PopoverTrigger
        aria-label={`Change where ${routine.item.name} posts`}
        data-posts-in-change=""
        render={<Button size="sm" type="button" variant="outline" />}
      >
        Change
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (keyMissing) return;
            change.mutate(
              {
                botId,
                routineId: routine.item.id,
                change: { destination: destination() },
              },
              { onSuccess: () => setOpen(false) },
            );
          }}
        >
          <RadioGroup
            aria-label="Where each run posts"
            className="grid gap-2"
            disabled={change.isPending}
            onValueChange={(next) => setMode(modeOf(String(next)))}
            value={mode}
          >
            {choices.map((choice) => (
              <FieldLabel htmlFor={`${ids}-${choice.value}`} key={choice.value}>
                <Field orientation="horizontal">
                  <RadioGroupItem
                    id={`${ids}-${choice.value}`}
                    value={choice.value}
                  />
                  <FieldContent>
                    <FieldTitle>{choice.title}</FieldTitle>
                    <FieldDescription>{choice.means}</FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
          {mode === "per_event" ? (
            <Field>
              <FieldLabel htmlFor={`${ids}-key`}>Event key</FieldLabel>
              <Input
                disabled={change.isPending}
                id={`${ids}-key`}
                maxLength={200}
                onChange={(event) => setEventKey(event.target.value)}
                placeholder="{deal.id}"
                value={eventKey}
              />
              <FieldDescription>
                Runs with the same key share a conversation.
              </FieldDescription>
            </Field>
          ) : null}
          {mode !== "conversation" ? (
            <Field>
              <FieldLabel htmlFor={`${ids}-title`}>
                New conversation title
              </FieldLabel>
              <Input
                disabled={change.isPending}
                id={`${ids}-title`}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                value={title}
              />
            </Field>
          ) : null}
          {change.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(change.error)}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              disabled={change.isPending}
              onClick={() => setOpen(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={change.isPending || keyMissing}
              size="sm"
              type="submit"
            >
              {change.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
