import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { PageCard } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { failureSaid } from "@/lib/load-failure";
import {
  type ResponsibilityRecord,
  updateResponsibilityMutationOptions,
} from "@/lib/responsibilities";
import { useDraft } from "@/lib/use-draft";
import { queryClient } from "@/query-client";

/**
 * A goal's wording: its name, what to do and when it's done, a draft saved by its own button. On the
 * goal's page under Details (Discard changes and Save); with `dialog`, the same fields in a dialog
 * (the new design's plan panel opens Edit goal there), where Save and Cancel close it.
 *
 * Only what the person changed is saved; what they left alone follows the goal (use-draft.ts).
 */
export function GoalDetailsForm({
  goal,
  dialog,
}: {
  goal: ResponsibilityRecord;
  /** Drawn in a dialog rather than on the goal's page: `onDone` closes it. */
  dialog?: { onDone: () => void };
}) {
  const formId = useId();
  const draft = useDraft({
    title: goal.title,
    instruction: goal.instruction,
    successCriteria: goal.successCriteria,
  });
  const { title, instruction, successCriteria } = draft.values;
  const [criteriaMissing, setCriteriaMissing] = useState(false);
  const edit = useMutation(updateResponsibilityMutationOptions(queryClient));
  const changed = draft.changed;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A goal that ends when met has nothing to meet without an outcome. Other goals may
    // have none, so the field is only required for this one.
    if (goal.endsWhenMet && !successCriteria.trim()) {
      setCriteriaMissing(true);
      return;
    }
    // Nothing changed is not a save: in a dialog, close as Cancel would.
    if (!changed) {
      dialog?.onDone();
      return;
    }
    edit.mutate(
      { id: goal.id, patch: draft.changes },
      { onSuccess: () => dialog?.onDone() },
    );
  };

  const fields = (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={`${formId}-title`}>Name</FieldLabel>
        <Input
          id={`${formId}-title`}
          maxLength={160}
          onChange={(event) => draft.set("title", event.target.value)}
          required
          value={title}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${formId}-instruction`}>What to do</FieldLabel>
        <Textarea
          id={`${formId}-instruction`}
          maxLength={6000}
          onChange={(event) => draft.set("instruction", event.target.value)}
          required
          value={instruction}
        />
      </Field>
      <Field data-invalid={criteriaMissing ? true : undefined}>
        {/* As New routine asks it. A goal that ends when met can't leave it empty. */}
        <FieldLabel htmlFor={`${formId}-criteria`}>
          {goal.endsWhenMet ? "Done when" : "Done when (optional)"}
        </FieldLabel>
        <Textarea
          aria-describedby={
            criteriaMissing ? `${formId}-criteria-error` : undefined
          }
          aria-invalid={criteriaMissing ? true : undefined}
          aria-required={goal.endsWhenMet ? true : undefined}
          id={`${formId}-criteria`}
          maxLength={3000}
          onChange={(event) => {
            draft.set("successCriteria", event.target.value);
            setCriteriaMissing(false);
          }}
          value={successCriteria}
        />
        {criteriaMissing ? (
          <FieldError id={`${formId}-criteria-error`}>
            It ends when this is met, so say what done looks like.
          </FieldError>
        ) : null}
      </Field>
      {edit.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(edit.error)}
        </p>
      ) : null}
    </FieldGroup>
  );

  if (dialog)
    return (
      <>
        <DialogHeader>
          <DialogTitle>Edit goal</DialogTitle>
        </DialogHeader>
        <form className="routine-dialog-form" noValidate onSubmit={onSubmit}>
          <DialogBody>{fields}</DialogBody>
          <DialogFooter>
            <Button
              disabled={edit.isPending}
              onClick={dialog.onDone}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={edit.isPending} type="submit">
              {edit.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </>
    );

  return (
    <form id={formId} onSubmit={onSubmit}>
      <PageCard
        className="mt-4"
        footer={
          <>
            <Button
              disabled={!changed || edit.isPending}
              onClick={() => {
                draft.discard();
                setCriteriaMissing(false);
                edit.reset();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Discard changes
            </Button>
            <Button
              disabled={!changed || edit.isPending}
              size="sm"
              type="submit"
            >
              {edit.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        {fields}
      </PageCard>
    </form>
  );
}
