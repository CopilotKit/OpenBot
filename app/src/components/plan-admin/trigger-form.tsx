import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { IconChevronDown } from "@/components/icons";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import {
  EMPTY_TRIGGER_FIELDS,
  KIND_HELP,
  KIND_LABEL,
  SLACK_MODE,
  type SlackMode,
  type TriggerFields,
  triggerConfigOf,
  triggerFieldsOf,
  VENDOR_SECRET,
} from "@/components/responsibilities/triggers";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { failureSaid } from "@/lib/load-failure";
import {
  createTriggerMutationOptions,
  type ResponsibilityRecord,
  type TriggerKind,
  type TriggerRecord,
  updateTriggerMutationOptions,
} from "@/lib/responsibilities";
import { queryClient } from "@/query-client";

/*
 * ADD TRIGGER AND EDIT TRIGGER, IN THE PLAN PANEL (the design's trigger form). One form for both:
 * Source picks the kind when adding, and a saved trigger's kind never changes, so editing names it
 * instead. Slack asks When, then its phrases or reactions, then its channels; every other kind asks
 * its repository (GitHub) or allowed senders (email), its events, and one field to match, folded
 * under Match a field until it is used. What the goal page's Add trigger also asks stays: Slack's
 * team ID and a vendor's signing secret, when adding.
 *
 * Each write is the goal page's own: `createGoalTrigger` to add (through the same rule that reads the
 * form, `triggerConfigOf`), `updateGoalTrigger` to save, which keeps the trigger's address and key.
 */

/** The events each kind is usually narrowed to, as the design's examples give them. */
const EXAMPLE_EVENTS: Record<TriggerKind, string> = {
  webhook: "order.updated",
  github: "pull_request.opened",
  linear: "Issue.create",
  sentry: "issue.created",
  pagerduty: "incident.triggered",
  email: "received",
  slack: "",
};

type Issue = { field: keyof TriggerFields; message: string };

/** What stops the form from saving, each said beside its field, as the design says it. */
function issueOf(fields: TriggerFields): Issue | null {
  if (fields.kind === "slack") {
    if (!fields.teamId.trim())
      return { field: "teamId", message: "Enter the Slack team ID." };
    if (fields.mode === "phrase" && !fields.phrases.trim())
      return { field: "phrases", message: "Add at least one phrase." };
    return null;
  }
  const path = fields.fieldPath.trim();
  const equals = fields.fieldEquals.trim();
  if (path && !equals)
    return { field: "fieldEquals", message: "Enter the value to match." };
  if (equals && !path)
    return { field: "fieldPath", message: "Enter the field to check." };
  const repository = fields.repository.trim();
  if (
    fields.kind === "github" &&
    repository &&
    !/^[\w.-]+\/[\w.-]+$/.test(repository)
  )
    return {
      field: "repository",
      message: "Use owner/name or leave this empty.",
    };
  return null;
}

export function TriggerFormDialog({
  goal,
  trigger,
  onClose,
  onSaved,
}: {
  goal: ResponsibilityRecord;
  /** The trigger to edit. Without it, a new one is added. */
  trigger?: TriggerRecord;
  onClose: () => void;
  /** After the server has it: a new trigger's key comes with it, once. */
  onSaved: (saved: { trigger: TriggerRecord; secret: string | null }) => void;
}) {
  const id = useId();
  const editing = trigger !== undefined;
  const [fields, setFields] = useState<TriggerFields>(() =>
    trigger ? triggerFieldsOf(trigger.config) : EMPTY_TRIGGER_FIELDS,
  );
  const [secret, setSecret] = useState("");
  const [issue, setIssue] = useState<Issue | null>(null);
  const create = useMutation(createTriggerMutationOptions(queryClient));
  const update = useMutation(updateTriggerMutationOptions(queryClient));
  const saving = create.isPending || update.isPending;
  const failure = create.error ?? update.error;
  const set = (change: Partial<TriggerFields>) => {
    setFields((was) => ({ ...was, ...change }));
    setIssue(null);
  };
  const { kind } = fields;
  const slack = kind === "slack";
  const invalid = (field: keyof TriggerFields) =>
    issue?.field === field ? true : undefined;
  const errorOf = (field: keyof TriggerFields) =>
    issue?.field === field ? (
      <FieldError id={`${id}-${field}-error`}>{issue.message}</FieldError>
    ) : null;
  const describedBy = (field: keyof TriggerFields) =>
    issue?.field === field ? `${id}-${field}-error` : undefined;

  const submit = () => {
    const found = issueOf(fields);
    if (found) {
      setIssue(found);
      return;
    }
    const config = triggerConfigOf(fields);
    if (trigger)
      update.mutate(
        { trigger, config },
        {
          onSuccess: (result) =>
            onSaved({ trigger: result.trigger, secret: null }),
        },
      );
    else
      create.mutate(
        {
          responsibilityId: goal.id,
          input: {
            config,
            ...(VENDOR_SECRET.has(kind) && secret ? { secret } : {}),
          },
        },
        { onSuccess: onSaved },
      );
  };

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent data-trigger-form={editing ? "edit" : "add"}>
        <DialogHeader>
          <DialogTitle>{editing ? "Edit trigger" : "Add trigger"}</DialogTitle>
          <DialogDescription>
            {editing
              ? `${KIND_LABEL[kind]} · ${goal.title}`
              : "Something outside OpenBot that starts work on this goal."}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
              direct child of DialogContent and keeps scrolling. */}
          <form
            id={`${id}-form`}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <FieldGroup className="gap-4">
              {editing ? null : (
                <Field>
                  <FieldLabel htmlFor={`${id}-kind`}>Source</FieldLabel>
                  <Select
                    items={KIND_LABEL}
                    onValueChange={(value) => {
                      if (value) set({ kind: value as TriggerKind });
                    }}
                    value={kind}
                  >
                    <SelectTrigger className="w-full" id={`${id}-kind`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(KIND_LABEL) as TriggerKind[]).map(
                        (value) => (
                          <SelectItem key={value} value={value}>
                            {KIND_LABEL[value]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {slack ? (
                <>
                  {editing ? null : (
                    <Field data-invalid={invalid("teamId")}>
                      <FieldLabel htmlFor={`${id}-team`}>
                        Slack team ID
                      </FieldLabel>
                      <Input
                        aria-describedby={describedBy("teamId")}
                        aria-invalid={invalid("teamId")}
                        id={`${id}-team`}
                        onChange={(event) =>
                          set({ teamId: event.target.value })
                        }
                        placeholder="T0123ABCD"
                        value={fields.teamId}
                      />
                      {errorOf("teamId")}
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor={`${id}-mode`}>When</FieldLabel>
                    <Select
                      items={SLACK_MODE}
                      onValueChange={(value) => {
                        if (value) set({ mode: value as SlackMode });
                      }}
                      value={fields.mode}
                    >
                      <SelectTrigger className="w-full" id={`${id}-mode`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(SLACK_MODE) as SlackMode[]).map(
                          (value) => (
                            <SelectItem key={value} value={value}>
                              {SLACK_MODE[value]}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </Field>
                  {fields.mode === "phrase" ? (
                    <Field data-invalid={invalid("phrases")}>
                      <FieldLabel htmlFor={`${id}-phrases`}>Phrases</FieldLabel>
                      <Input
                        aria-describedby={describedBy("phrases")}
                        aria-invalid={invalid("phrases")}
                        id={`${id}-phrases`}
                        onChange={(event) =>
                          set({ phrases: event.target.value })
                        }
                        placeholder="renewal, trial ended"
                        value={fields.phrases}
                      />
                      {errorOf("phrases")}
                    </Field>
                  ) : null}
                  {fields.mode === "reaction" ? (
                    <Field>
                      <FieldLabel htmlFor={`${id}-reactions`}>
                        Reactions (optional)
                      </FieldLabel>
                      <Input
                        id={`${id}-reactions`}
                        onChange={(event) =>
                          set({ reactions: event.target.value })
                        }
                        placeholder="eyes, sparkles"
                        value={fields.reactions}
                      />
                    </Field>
                  ) : null}
                  <Field>
                    <FieldLabel htmlFor={`${id}-channels`}>
                      Channel IDs (optional)
                    </FieldLabel>
                    <Input
                      id={`${id}-channels`}
                      onChange={(event) =>
                        set({ channels: event.target.value })
                      }
                      placeholder="All channels this Bot is in"
                      value={fields.channels}
                    />
                  </Field>
                </>
              ) : (
                <>
                  {kind === "github" ? (
                    <Field data-invalid={invalid("repository")}>
                      <FieldLabel htmlFor={`${id}-repository`}>
                        Repository (optional)
                      </FieldLabel>
                      <Input
                        aria-describedby={describedBy("repository")}
                        aria-invalid={invalid("repository")}
                        id={`${id}-repository`}
                        onChange={(event) =>
                          set({ repository: event.target.value })
                        }
                        placeholder="owner/name"
                        value={fields.repository}
                      />
                      {errorOf("repository")}
                    </Field>
                  ) : null}
                  {kind === "email" ? (
                    <Field>
                      <FieldLabel htmlFor={`${id}-senders`}>
                        Allowed senders (optional)
                      </FieldLabel>
                      <Input
                        id={`${id}-senders`}
                        onChange={(event) =>
                          set({ senders: event.target.value })
                        }
                        placeholder="ops@example.com, example.com"
                        value={fields.senders}
                      />
                    </Field>
                  ) : null}
                  <Field>
                    <FieldLabel htmlFor={`${id}-events`}>
                      Events (optional)
                    </FieldLabel>
                    <Input
                      id={`${id}-events`}
                      onChange={(event) =>
                        set({ eventTypes: event.target.value })
                      }
                      placeholder={EXAMPLE_EVENTS[kind]}
                      value={fields.eventTypes}
                    />
                  </Field>
                  <MatchAField
                    errorOf={errorOf}
                    describedBy={describedBy}
                    fields={fields}
                    id={id}
                    invalid={invalid}
                    set={set}
                  />
                  {!editing && VENDOR_SECRET.has(kind) ? (
                    <Field>
                      <FieldLabel htmlFor={`${id}-secret`}>
                        Signing secret (optional)
                      </FieldLabel>
                      <Input
                        autoComplete="new-password"
                        id={`${id}-secret`}
                        onChange={(event) => setSecret(event.target.value)}
                        type="password"
                        value={secret}
                      />
                      <FieldDescription>
                        You can paste it later in the trigger's options.
                      </FieldDescription>
                    </Field>
                  ) : null}
                </>
              )}
              <p className="text-muted-foreground text-xs" data-trigger-note="">
                {KIND_HELP[kind]}
              </p>
            </FieldGroup>
          </form>
          <SharedAppNotice botId={goal.botId} reason="trigger" />
          {failure ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(failure)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={saving} form={`${id}-form`} size="sm" type="submit">
            {editing
              ? saving
                ? "Saving…"
                : "Save"
              : saving
                ? "Adding…"
                : "Add trigger"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One field an event must match, folded away until it is used, as the design's Match a field. */
function MatchAField({
  id,
  fields,
  set,
  invalid,
  errorOf,
  describedBy,
}: {
  id: string;
  fields: TriggerFields;
  set: (change: Partial<TriggerFields>) => void;
  invalid: (field: keyof TriggerFields) => true | undefined;
  errorOf: (field: keyof TriggerFields) => ReactNode;
  describedBy: (field: keyof TriggerFields) => string | undefined;
}) {
  const [open, setOpen] = useState(
    Boolean(fields.fieldPath.trim() || fields.fieldEquals.trim()),
  );
  // A problem in a folded field unfolds it, so the person sees what to fix.
  const shown = open || Boolean(invalid("fieldPath") || invalid("fieldEquals"));
  return (
    <Collapsible onOpenChange={setOpen} open={shown}>
      <CollapsibleTrigger
        className="group flex items-center gap-1.5 font-medium text-muted-foreground text-sm hover:text-foreground"
        render={<button type="button" />}
      >
        <IconChevronDown
          aria-hidden
          className="size-4 transition-transform group-data-[panel-open]:rotate-0 -rotate-90"
        />
        Match a field
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3 grid gap-4">
        <Field data-invalid={invalid("fieldPath")}>
          <FieldLabel htmlFor={`${id}-field`}>Field</FieldLabel>
          <Input
            aria-describedby={describedBy("fieldPath")}
            aria-invalid={invalid("fieldPath")}
            id={`${id}-field`}
            onChange={(event) => set({ fieldPath: event.target.value })}
            placeholder="data.team.key"
            value={fields.fieldPath}
          />
          {errorOf("fieldPath")}
        </Field>
        <Field data-invalid={invalid("fieldEquals")}>
          <FieldLabel htmlFor={`${id}-equals`}>Equals</FieldLabel>
          <Input
            aria-describedby={describedBy("fieldEquals")}
            aria-invalid={invalid("fieldEquals")}
            id={`${id}-equals`}
            onChange={(event) => set({ fieldEquals: event.target.value })}
            placeholder="ENG"
            value={fields.fieldEquals}
          />
          {errorOf("fieldEquals")}
        </Field>
      </CollapsibleContent>
    </Collapsible>
  );
}
