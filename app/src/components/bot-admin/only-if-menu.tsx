import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { IconChevronDown, IconPlus, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type {
  BotRoutineOnlyIfRequest,
  BotRoutineOnlyIfRuleOperator,
} from "@/lib/api/generated/model";
import { updateBotRoutineMutationOptions } from "@/lib/bot-routines/mutations";
import type { BotRoutineDetailRecord } from "@/lib/bot-routines/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

type Operator = BotRoutineOnlyIfRuleOperator;
type CheckedBy = "rule" | "bot";
type Rule = { field: string; operator: Operator; value: string };

/** Each way a rule compares, as the menu says it. */
export const OPERATORS: { value: Operator; label: string }[] = [
  { value: "contains", label: "contains" },
  { value: "not_contains", label: "doesn't contain" },
  { value: "equals", label: "is" },
  { value: "not_equals", label: "isn't" },
  { value: "starts_with", label: "starts with" },
  { value: "is_one_of", label: "is one of" },
  { value: "is_not_one_of", label: "isn't one of" },
  { value: "exists", label: "is set" },
  { value: "not_exists", label: "isn't set" },
];
const MOST_RULES = 10;
const takesValue = (operator: Operator) =>
  operator !== "exists" && operator !== "not_exists";
/** An operator a newer server sent that this app doesn't know is read as equals, as the spec says. */
const operatorOf = (value: string): Operator =>
  OPERATORS.find((one) => one.value === value)?.value ?? "equals";
const blank = (): Rule => ({ field: "", operator: "contains", value: "" });

/**
 * The condition as it is stored and checked (routines/only-if.ts `RoutineOnlyIf`): its words, how it
 * is checked and its rules, field for field, with nothing made up for the screen. Read-only, folded
 * under "See the code behind it" as the prototype has it, so whoever looks after the Bot can see
 * exactly what each event is held to, the way Zapier and Power Automate show a filter's code view.
 */
export function OnlyIfCode({
  onlyIf,
}: {
  onlyIf: NonNullable<BotRoutineDetailRecord["onlyIf"]>;
}) {
  const stored = {
    words: onlyIf.words,
    checkedBy: onlyIf.checkedBy,
    rules: onlyIf.rules.map((rule) => ({
      field: rule.field,
      operator: rule.operator,
      value: rule.value,
    })),
  };
  return (
    <Collapsible data-only-if-code="">
      <CollapsibleTrigger
        render={<Button className="-ml-2" size="xs" variant="ghost" />}
      >
        See the code behind it
        <IconChevronDown
          className="transition-transform in-data-[panel-open]:rotate-180 motion-reduce:transition-none"
          data-icon="inline-end"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <figure aria-label="The condition as it is stored" className="mt-1">
          <pre className="max-h-60 overflow-auto rounded-md bg-muted p-2 font-mono text-foreground text-xs leading-relaxed">
            <code>{JSON.stringify(stored, null, 2)}</code>
          </pre>
        </figure>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Change, beside Only if: the condition each event must meet before the routine runs. A rule on the
 * event's fields by default (exact, and it costs nothing, as Zapier's filters and Power Automate's
 * trigger conditions are), or the Bot decides with one quick yes or no for a condition a rule can't
 * say. Saved at once (`updateBotRoutine`), asked every time on the server; the row says it in words.
 * Only for a routine an app event starts.
 */
export function OnlyIfMenu({
  botId,
  routine,
}: {
  botId: string;
  routine: BotRoutineDetailRecord;
}) {
  const saved = routine.onlyIf ?? null;
  const savedRules = (): Rule[] =>
    saved && saved.rules.length > 0
      ? saved.rules.map((rule) => ({
          field: rule.field,
          operator: operatorOf(rule.operator),
          value: rule.value,
        }))
      : [blank()];
  const [open, setOpen] = useState(false);
  const [checkedBy, setCheckedBy] = useState<CheckedBy>(
    saved?.checkedBy === "bot" ? "bot" : "rule",
  );
  const [rules, setRules] = useState<Rule[]>(savedRules);
  const [words, setWords] = useState(
    saved?.checkedBy === "bot" ? saved.words : "",
  );
  const change = useMutation(updateBotRoutineMutationOptions(queryClient));
  const ids = useId();
  const reset = () => {
    setCheckedBy(saved?.checkedBy === "bot" ? "bot" : "rule");
    setRules(savedRules());
    setWords(saved?.checkedBy === "bot" ? saved.words : "");
    change.reset();
  };
  const ready =
    checkedBy === "bot"
      ? words.trim().length > 0
      : rules.every(
          (rule) =>
            rule.field.trim().length > 0 &&
            (!takesValue(rule.operator) || rule.value.trim().length > 0),
        );
  const asked = (): BotRoutineOnlyIfRequest =>
    checkedBy === "bot"
      ? { checkedBy, words: words.trim() }
      : {
          checkedBy,
          rules: rules.map((rule) => ({
            field: rule.field.trim(),
            operator: rule.operator,
            ...(takesValue(rule.operator) ? { value: rule.value.trim() } : {}),
          })),
        };
  const save = (onlyIf: BotRoutineOnlyIfRequest | null) =>
    change.mutate(
      { botId, routineId: routine.item.id, change: { onlyIf } },
      { onSuccess: () => setOpen(false) },
    );
  const edit = (index: number, next: Partial<Rule>) =>
    setRules((was) =>
      was.map((rule, at) => (at === index ? { ...rule, ...next } : rule)),
    );
  return (
    <Popover
      onOpenChange={(next) => {
        if (next) reset();
        setOpen(next);
      }}
      open={open}
    >
      <PopoverTrigger
        aria-label={`Change when ${routine.item.name} runs`}
        data-only-if-change=""
        render={<Button size="sm" type="button" variant="outline" />}
      >
        Change
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))]">
        <form
          className="flex flex-col gap-3"
          data-only-if-form=""
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) save(asked());
          }}
        >
          <RadioGroup
            aria-label="How it's checked"
            className="grid gap-2"
            disabled={change.isPending}
            onValueChange={(next) =>
              setCheckedBy(String(next) === "bot" ? "bot" : "rule")
            }
            value={checkedBy}
          >
            <FieldLabel htmlFor={`${ids}-rule`}>
              <Field orientation="horizontal">
                <RadioGroupItem id={`${ids}-rule`} value="rule" />
                <FieldContent>
                  <FieldTitle>A rule</FieldTitle>
                  <FieldDescription>
                    Exact, and costs nothing. Every rule must match.
                  </FieldDescription>
                </FieldContent>
              </Field>
            </FieldLabel>
            <FieldLabel htmlFor={`${ids}-bot`}>
              <Field orientation="horizontal">
                <RadioGroupItem id={`${ids}-bot`} value="bot" />
                <FieldContent>
                  <FieldTitle>Let the Bot decide</FieldTitle>
                  <FieldDescription>
                    One quick yes or no on the event, for a condition a rule
                    can't say.
                  </FieldDescription>
                </FieldContent>
              </Field>
            </FieldLabel>
          </RadioGroup>
          {checkedBy === "bot" ? (
            <Field>
              <FieldLabel htmlFor={`${ids}-words`}>Condition</FieldLabel>
              <Textarea
                disabled={change.isPending}
                id={`${ids}-words`}
                maxLength={500}
                onChange={(event) => setWords(event.target.value)}
                placeholder="The email is about a contract"
                rows={2}
                value={words}
              />
            </Field>
          ) : (
            <fieldset className="flex flex-col gap-2" data-only-if-rules="">
              <legend className="sr-only">Rules</legend>
              {rules.map((rule, index) => (
                <div
                  className="flex flex-col gap-1.5 rounded-md border p-2"
                  data-only-if-rule=""
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place and never reordered.
                  key={index}
                >
                  <div className="flex items-center gap-1.5">
                    <Input
                      aria-label={`Field of rule ${index + 1}`}
                      className="min-w-0 flex-1"
                      disabled={change.isPending}
                      maxLength={200}
                      onChange={(event) =>
                        edit(index, { field: event.target.value })
                      }
                      placeholder="subject"
                      value={rule.field}
                    />
                    {rules.length > 1 ? (
                      <Button
                        aria-label={`Remove rule ${index + 1}`}
                        disabled={change.isPending}
                        onClick={() =>
                          setRules((was) => was.filter((_, at) => at !== index))
                        }
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      >
                        <IconX />
                      </Button>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Select
                      disabled={change.isPending}
                      onValueChange={(next) =>
                        edit(index, { operator: operatorOf(String(next)) })
                      }
                      value={rule.operator}
                    >
                      <SelectTrigger
                        aria-label={`Comparison of rule ${index + 1}`}
                        size="sm"
                      >
                        <SelectValue>
                          {
                            OPERATORS.find((one) => one.value === rule.operator)
                              ?.label
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        {OPERATORS.map((one) => (
                          <SelectItem key={one.value} value={one.value}>
                            {one.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {takesValue(rule.operator) ? (
                      <Input
                        aria-label={`Value of rule ${index + 1}`}
                        className="min-w-0 flex-1 basis-32"
                        disabled={change.isPending}
                        maxLength={500}
                        onChange={(event) =>
                          edit(index, { value: event.target.value })
                        }
                        placeholder={
                          rule.operator === "is_one_of" ||
                          rule.operator === "is_not_one_of"
                            ? "inbox, important"
                            : "redline"
                        }
                        value={rule.value}
                      />
                    ) : null}
                  </div>
                </div>
              ))}
              <div className="flex items-center justify-between gap-2">
                <p className="text-muted-foreground text-xs">
                  Case is ignored. A field inside another: sender.email.
                </p>
                {rules.length < MOST_RULES ? (
                  <Button
                    disabled={change.isPending}
                    onClick={() => setRules((was) => [...was, blank()])}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <IconPlus data-icon="inline-start" />
                    Add rule
                  </Button>
                ) : null}
              </div>
            </fieldset>
          )}
          {change.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(change.error)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {saved ? (
              <Button
                className="mr-auto"
                data-only-if-remove=""
                disabled={change.isPending}
                onClick={() => save(null)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Remove condition
              </Button>
            ) : null}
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
              disabled={change.isPending || !ready}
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
