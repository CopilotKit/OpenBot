import { useSelector } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { IconCalendarTime } from "@/components/icons";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { routinesOf } from "@/components/routines/new-routine-page";
import { RoutineDetailMissing } from "@/components/routines/routine-detail-missing";
import {
  ScheduleWhen,
  useRoutineForm,
} from "@/components/routines/schedule-when";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { UpdateRoutineRequest } from "@/lib/api/generated/model";
import { changedFields } from "@/lib/changed-fields";
import { submitForm } from "@/lib/form-submit";
import { failureSaid } from "@/lib/load-failure";
import {
  browserTimeZone,
  cronFrom,
  ROUTINE_FORM_DEFAULTS,
  type RoutineFormValues,
  routineFormSchema,
  scheduleFrom,
} from "@/lib/routines/form";
import { updateRoutineMutationOptions } from "@/lib/routines/mutations";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { queryClient } from "@/query-client";

/** The fields this page draws, each with the first rule its answer breaks. */
type Edited = "title" | "instruction" | "time";
type Messages = Partial<Record<Edited, string>>;

const EDITED: readonly Edited[] = ["title", "instruction", "time"];

/** The rules New routine holds a routine on, for the fields this page draws. */
function brokenRules(values: RoutineFormValues): Messages {
  const messages: Messages = {};
  const parsed = routineFormSchema.safeParse(values);
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const name = issue.path[0] as Edited;
      if (EDITED.includes(name)) messages[name] ??= issue.message;
    }
  return messages;
}

function sameMessages(a: Messages, b: Messages): boolean {
  const names = Object.keys(a) as Edited[];
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => a[name] === b[name])
  );
}

/**
 * Every time zone the browser knows, with the routine's own and the person's first. A zone the
 * browser doesn't list (an older alias the routine was saved with) is still offered, so opening the
 * page never changes it.
 */
function timeZones(current: string): string[] {
  let known: string[] = [];
  try {
    known = Intl.supportedValuesOf("timeZone");
  } catch {
    known = [];
  }
  return [...new Set([current, browserTimeZone(), "UTC", ...known])];
}

/**
 * Edit routine at `/routines/schedules/$routineId/edit`, reached from Edit on the routine's page. It
 * was a dialog over that page; more than one value is edited, so it is a screen of its own.
 *
 * Read from the routines list, as the routine's page is. `agentId` is the Bot whose Routines page it
 * came from, kept on the way back to the routine so the routine's own back link still returns there.
 */
export function EditRoutineRoutePage({
  routineId,
  agentId,
}: {
  routineId: string;
  agentId?: string;
}) {
  const routines = useQuery(routinesQueryOptions());
  const routine = routines.data?.routines.find((row) => row.id === routineId);
  if (!routine)
    return (
      <RoutineDetailMissing
        back={routinesOf(agentId)}
        icon={IconCalendarTime}
        kind="routine"
        read={routines}
      />
    );
  return (
    <EditRoutinePage agentId={agentId} key={routine.id} routine={routine} />
  );
}

/**
 * Edit routine: its name, what the Bot does, when it runs and the time zone that's read in. The same
 * fields and the same schedule picker as New routine, prefilled with what it is now, in one card.
 * Saving changes only what was changed, and the routine keeps its id, its conversation and its runs.
 * Save and Cancel both return to the routine's page.
 *
 * A schedule the picker can't express (a Bot wrote "every other Tuesday") is offered first, by the
 * words its row uses, and kept unless another is picked. A routine that runs a goal does what its
 * goal says, so it has no What to do here.
 *
 * With `dialog`, the same form is drawn in a dialog (the new design's plan panel opens it there), and
 * Save and Cancel close it.
 */
export function EditRoutinePage({
  routine,
  agentId,
  dialog,
}: {
  routine: RoutineRecord;
  agentId?: string;
  /** Drawn in a dialog rather than on its own page: `onDone` closes it. */
  dialog?: { onDone: () => void };
}) {
  const navigate = useNavigate();
  const toRoutine = linkOptions({
    to: "/routines/schedules/$routineId",
    params: { routineId: routine.id },
    search: agentId ? { agentId } : {},
  });
  const update = useMutation(updateRoutineMutationOptions(queryClient));
  /*
   * Taken once, when the page opened: a refetch landing while it is open must not reset the answers,
   * and a save compares with these, never with the routine as it was refetched since. Another tab
   * may have saved a new time meanwhile; a rename here must not send this page's old time back over
   * it (changed-fields.ts).
   */
  const [opened] = useState(() => {
    const schedule = scheduleFrom(routine.cron);
    return {
      saved: {
        title: routine.title ?? "",
        instruction: routine.instruction,
        cron: routine.cron,
        timezone: routine.timezone,
      },
      schedule,
      values: {
        ...ROUTINE_FORM_DEFAULTS,
        ...(schedule ?? {}),
        agentId: routine.botId,
        channelId: routine.conversation.id,
        instruction: routine.instruction,
        title: routine.title ?? "",
      } satisfies RoutineFormValues,
    };
  });
  const [keeping, setKeeping] = useState(opened.schedule === null);
  const [timeZone, setTimeZone] = useState(routine.timezone);
  const [zones] = useState(() => timeZones(routine.timezone));
  const runsGoal = routine.goalId !== null;
  const done = async () => {
    if (dialog) dialog.onDone();
    else await navigate(toRoutine);
  };

  const form = useRoutineForm(opened.values, async (value) => {
    if (Object.keys(brokenRules(value)).length > 0) return;
    const changes = changedFields(opened.saved, {
      title: value.title.trim(),
      instruction: runsGoal ? undefined : value.instruction.trim(),
      cron: keeping ? undefined : cronFrom(value),
      timezone: timeZone,
    }) as UpdateRoutineRequest;
    // Nothing changed is not a save: go back as Cancel would.
    if (Object.keys(changes).length === 0) {
      await done();
      return;
    }
    try {
      await update.mutateAsync({ id: routine.id, changes });
    } catch {
      // Said under the fields, from `update.error`. Staying here says it wasn't saved.
      return;
    }
    await done();
  });

  // A message shows once its field was worked on, or on every field once Save was pressed.
  const shown = useSelector(
    form.store,
    (state) => {
      const pressed = state.submissionAttempts > 0;
      const messages: Messages = {};
      for (const [name, message] of Object.entries(
        brokenRules(state.values),
      ) as [Edited, string][])
        if (pressed || state.fieldMeta[name]?.isTouched)
          messages[name] = message;
      return messages;
    },
    { compare: sameMessages },
  );

  // Each press of Save with a message showing moves focus to the first field that has one.
  const formRef = useRef<HTMLFormElement>(null);
  const attempts = useSelector(form.store, (state) => state.submissionAttempts);
  const focusedFor = useRef(0);
  useEffect(() => {
    if (attempts === focusedFor.current) return;
    focusedFor.current = attempts;
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [attempts]);

  const saving = update.isPending;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!saving) void submitForm(form);
  };
  const buttons = (
    <>
      {saving ? (
        <Button disabled variant="outline">
          Cancel
        </Button>
      ) : dialog ? (
        <Button onClick={dialog.onDone} type="button" variant="outline">
          Cancel
        </Button>
      ) : (
        <Button
          render={(props) => <Link {...props} {...toRoutine} />}
          variant="outline"
        >
          Cancel
        </Button>
      )}
      <Button disabled={saving} type="submit">
        {saving ? "Saving…" : "Save"}
      </Button>
    </>
  );

  if (dialog)
    return (
      <>
        <DialogHeader>
          <DialogTitle>Edit routine</DialogTitle>
        </DialogHeader>
        <form
          className="routine-dialog-form"
          noValidate
          onSubmit={onSubmit}
          ref={formRef}
        >
          <DialogBody>{fields()}</DialogBody>
          <DialogFooter>{buttons}</DialogFooter>
        </form>
      </>
    );

  return (
    <PageShell
      // Not a link while the change is on its way, as Cancel isn't: leaving would hide its answer.
      backButton={{ label: "Routine", linkProps: toRoutine, disabled: saving }}
      description="It keeps its runs and its conversation."
      title="Edit routine"
    >
      <form noValidate onSubmit={onSubmit} ref={formRef}>
        <PageCard footer={buttons}>{fields()}</PageCard>
      </form>
    </PageShell>
  );

  /** The fields, the same on the page and in the dialog. */
  function fields() {
    return (
      <FieldGroup>
        <form.Field name="title">
          {(field) => {
            const isInvalid = field.name in shown;
            return (
              <Field data-invalid={isInvalid}>
                <FieldLabel htmlFor={field.name}>Name</FieldLabel>
                <FieldDescription>
                  Optional. The Routines page shows it by this name.
                </FieldDescription>
                <Input
                  aria-describedby={
                    isInvalid ? `${field.name}-error` : undefined
                  }
                  aria-invalid={isInvalid}
                  disabled={saving}
                  id={field.name}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="Morning leads"
                  value={field.state.value}
                />
                {isInvalid ? (
                  <FieldError id={`${field.name}-error`}>
                    {shown[field.name]}
                  </FieldError>
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        {runsGoal ? null : (
          <form.Field name="instruction">
            {(field) => {
              const isInvalid = field.name in shown;
              return (
                <Field data-invalid={isInvalid}>
                  <FieldLabel htmlFor={field.name}>What to do</FieldLabel>
                  <FieldDescription>
                    Write it as one run of the work. Leave the schedule out.
                  </FieldDescription>
                  <Textarea
                    aria-describedby={
                      isInvalid ? `${field.name}-error` : undefined
                    }
                    aria-invalid={isInvalid}
                    disabled={saving}
                    id={field.name}
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Send me a summary of yesterday's new leads"
                    rows={3}
                    value={field.state.value}
                  />
                  {isInvalid ? (
                    <FieldError id={`${field.name}-error`}>
                      {shown[field.name]}
                    </FieldError>
                  ) : null}
                </Field>
              );
            }}
          </form.Field>
        )}

        <ScheduleWhen
          describe={
            keeping ? ". Pick another to change it." : `, ${timeZone} time.`
          }
          disabled={saving}
          form={form}
          keep={
            opened.schedule === null
              ? {
                  words: routine.schedule,
                  keeping,
                  onKeepingChange: (next) => {
                    setKeeping(next);
                    update.reset();
                  },
                }
              : undefined
          }
          label="Schedule"
          timeError={shown.time}
        />

        <Field>
          <FieldLabel htmlFor="timezone">Time zone</FieldLabel>
          <Combobox
            autoHighlight
            disabled={saving}
            items={zones}
            onValueChange={(value: string | null) => {
              if (value) setTimeZone(value);
              update.reset();
            }}
            value={timeZone}
          >
            <ComboboxInput
              className="w-full"
              disabled={saving}
              id="timezone"
              placeholder="Search time zones"
              search
            />
            <ComboboxContent>
              <ComboboxEmpty>No matches.</ComboboxEmpty>
              <ComboboxList>
                {(zone: string) => (
                  <ComboboxItem key={zone} value={zone}>
                    {zone}
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
          <FieldDescription>
            The schedule's times are read in this time zone.
          </FieldDescription>
        </Field>

        {update.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(update.error)}
          </p>
        ) : null}
      </FieldGroup>
    );
  }
}
