import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { isComposing } from "@/lib/composing";
import {
  type FieldValue,
  type FormValues,
  type PauseField,
  WHOLE_ANSWER,
} from "@/lib/bot-pause";

/** A choice of this many options or fewer, each short, is drawn as radios; longer ones as a select. */
const RADIOS_UP_TO = 4;
const SHORT_OPTION = 40;

/**
 * The form a Bot's pause asks the person to fill in, drawn from its JSON Schema with the app's own
 * field controls (`lib/bot-pause.ts` says which control each field gets), one field under another
 * so it fits the narrow chat column.
 *
 * Every field is labelled by the Bot's own words where it gave them (`fieldLabels`, then the schema's
 * `title`), with the schema's `description` under it. A required field is marked, and a field the
 * check refused says why under it and is marked invalid. Enter in a one-line field sends the answer,
 * as a form's Enter does.
 */
export function BotPauseForm({
  fields,
  values,
  problems,
  disabled,
  label,
  onChange,
  onSend,
}: {
  fields: readonly PauseField[];
  values: FormValues;
  /** What is wrong, by field name; `WHOLE_ANSWER` for the answer as a whole. */
  problems: Record<string, string>;
  disabled: boolean;
  /** The form's name, for a screen reader: the card's heading. */
  label: string;
  onChange: (name: string, value: FieldValue) => void;
  onSend: () => void;
}) {
  const id = useId();
  const whole = problems[WHOLE_ANSWER];
  return (
    <form
      aria-label={label}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <FieldGroup className="gap-4">
        {fields.map((field) => (
          <PauseFieldControl
            disabled={disabled}
            field={field}
            id={`${id}-${field.name}`}
            key={field.name}
            onChange={(value) => onChange(field.name, value)}
            onSend={onSend}
            problem={problems[field.name]}
            value={values[field.name]}
          />
        ))}
        {whole ? <FieldError>{whole}</FieldError> : null}
      </FieldGroup>
    </form>
  );
}

/** One field's label, with the required mark beside it. */
function LabelWords({ field }: { field: PauseField }) {
  return (
    <>
      {field.label}
      {field.required && field.control !== "check" ? " " : null}
      {field.required && field.control !== "check" ? (
        <span aria-hidden className="text-muted-foreground">
          *
        </span>
      ) : null}
    </>
  );
}

function PauseFieldControl({
  field,
  id,
  value,
  problem,
  disabled,
  onChange,
  onSend,
}: {
  field: PauseField;
  id: string;
  value: FieldValue | undefined;
  problem: string | undefined;
  disabled: boolean;
  onChange: (value: FieldValue) => void;
  onSend: () => void;
}) {
  const helpId = field.help ? `${id}-help` : undefined;
  const problemId = problem ? `${id}-problem` : undefined;
  const describedBy =
    [helpId, problemId].filter(Boolean).join(" ") || undefined;
  const invalid = problem ? true : undefined;
  const help = field.help ? (
    <FieldDescription className="text-xs" id={helpId}>
      {field.help}
    </FieldDescription>
  ) : null;
  const said = problem ? (
    <FieldError className="text-xs" id={problemId}>
      {problem}
    </FieldError>
  ) : null;

  /*
   * A yes or no on its own is the app's Switch, label first and the switch at the row's end, as every
   * on/off in the settings screens is. A lone Checkbox, whose corners are rounded, read as a radio
   * that can't be unticked.
   */
  if (field.control === "check")
    return (
      <Field data-invalid={invalid} orientation="horizontal">
        <FieldContent>
          <FieldLabel className="font-normal text-sm" htmlFor={id}>
            <LabelWords field={field} />
          </FieldLabel>
          {help}
          {said}
        </FieldContent>
        <Switch
          aria-describedby={describedBy}
          aria-invalid={invalid}
          checked={value === true}
          disabled={disabled}
          id={id}
          onCheckedChange={(checked) => onChange(checked)}
        />
      </Field>
    );

  const options = field.options ?? [];
  if (field.control === "choices") {
    const picked = Array.isArray(value) ? value : [];
    return (
      <FieldSet
        aria-describedby={describedBy}
        className="gap-2"
        data-invalid={invalid}
      >
        <FieldLegend className="mb-0 text-sm" variant="label">
          <LabelWords field={field} />
        </FieldLegend>
        {help}
        <div className="flex flex-col gap-2">
          {options.map((option) => (
            <Field key={option.key} orientation="horizontal">
              <Checkbox
                aria-invalid={invalid}
                checked={picked.includes(option.key)}
                disabled={disabled}
                id={`${id}-${option.key}`}
                onCheckedChange={(checked) =>
                  onChange(
                    checked === true
                      ? [...picked, option.key]
                      : picked.filter((key) => key !== option.key),
                  )
                }
              />
              <FieldLabel
                className="font-normal text-sm"
                htmlFor={`${id}-${option.key}`}
              >
                {option.label}
              </FieldLabel>
            </Field>
          ))}
        </div>
        {said}
      </FieldSet>
    );
  }

  if (field.control === "choice") {
    const radios =
      options.length <= RADIOS_UP_TO &&
      options.every((option) => option.label.length <= SHORT_OPTION);
    const chosen = typeof value === "string" ? value : "";
    if (radios)
      return (
        <FieldSet className="gap-2" data-invalid={invalid}>
          <FieldLegend
            className="mb-0 text-sm"
            id={`${id}-legend`}
            variant="label"
          >
            <LabelWords field={field} />
          </FieldLegend>
          {help}
          <RadioGroup
            aria-describedby={describedBy}
            aria-labelledby={`${id}-legend`}
            aria-required={field.required || undefined}
            className="gap-2"
            disabled={disabled}
            onValueChange={(next) => onChange(String(next))}
            value={chosen}
          >
            {/* One line each, as a form's radios are, so a card with a few fields stays short. */}
            {options.map((option) => (
              <Field key={option.key} orientation="horizontal">
                <RadioGroupItem
                  aria-invalid={invalid}
                  id={`${id}-${option.key}`}
                  value={option.key}
                />
                <FieldLabel
                  className="font-normal text-sm"
                  htmlFor={`${id}-${option.key}`}
                >
                  {option.label}
                </FieldLabel>
              </Field>
            ))}
          </RadioGroup>
          {said}
        </FieldSet>
      );
    return (
      <Field data-invalid={invalid}>
        <FieldLabel className="text-sm" htmlFor={id}>
          <LabelWords field={field} />
        </FieldLabel>
        <Select
          disabled={disabled}
          onValueChange={(next) => onChange(String(next ?? ""))}
          value={chosen}
        >
          <SelectTrigger
            aria-describedby={describedBy}
            aria-invalid={invalid}
            aria-required={field.required || undefined}
            className="w-full"
            id={id}
          >
            <SelectValue placeholder="Choose one">
              {options.find((option) => option.key === chosen)?.label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {options.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {help}
        {said}
      </Field>
    );
  }

  const text = typeof value === "string" ? value : "";
  const shared = {
    "aria-describedby": describedBy,
    "aria-invalid": invalid,
    "aria-required": field.required || undefined,
    disabled,
    id,
    name: field.name,
    value: text,
  };
  return (
    <Field data-invalid={invalid}>
      <FieldLabel className="text-sm" htmlFor={id}>
        <LabelWords field={field} />
      </FieldLabel>
      {field.control === "long_text" ? (
        <Textarea
          {...shared}
          className="min-h-20"
          maxLength={field.maxLength}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          inputMode={
            field.control === "integer"
              ? "numeric"
              : field.control === "number"
                ? "decimal"
                : undefined
          }
          max={field.max}
          maxLength={field.maxLength}
          min={field.min}
          onChange={(event) => onChange(event.target.value)}
          // Enter in a one-line field sends the answer, as a form's Enter does.
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposing(event)) {
              event.preventDefault();
              onSend();
            }
          }}
          step={
            field.control === "integer"
              ? 1
              : field.control === "number"
                ? "any"
                : undefined
          }
          type={
            field.control === "integer" || field.control === "number"
              ? "number"
              : field.control === "text"
                ? "text"
                : field.control
          }
        />
      )}
      {help}
      {said}
    </Field>
  );
}
