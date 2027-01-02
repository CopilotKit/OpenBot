import { Button } from "heroui-native/button";
import { memo, useState } from "react";
import { Pressable, View } from "react-native";
import { useAppLogos } from "../app-logos";
import { plainMarkdown } from "../plain-markdown";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconFilePlus,
  IconFileText,
  IconFolder,
  IconHandStop,
  IconPlayerStop,
  IconPlug,
  IconSearch,
  IconSubtask,
  IconTerminal2,
  IconTool,
  IconWorld,
  type TablerIcon,
} from "../icons";
import {
  type StepKind,
  type StepLine,
  stepIssues,
  summarise,
} from "../run-steps";
import { listWords } from "../shared-copy/inbox-words";
import { useRedesign } from "../use-redesign";
import { AppLogo } from "./app-logo";
import { BotMarkdown } from "./bot-markdown";
import { cn } from "./cn";
import { Icon } from "./icon";
import { statusInk } from "./status-tint";
import { Text } from "./text";

/** Each kind of step's icon, the web app's (`KIND_ICONS` in tool-activity.tsx). */
const KIND_ICONS: Record<StepKind, TablerIcon> = {
  search: IconSearch,
  fetch: IconFileText,
  browser: IconWorld,
  connector: IconPlug,
  tool: IconTool,
  file: IconFileText,
  directory: IconFolder,
  command: IconTerminal2,
  saved: IconFilePlus,
  subtask: IconSubtask,
};

/**
 * A step as text: what was done, and what it was done to after it, muted. A step that didn't happen says so in the web
 * app's colours, refused in red, broken in amber and a subtask OpenBot didn't start muted, with the reason in full
 * beside it.
 */
function StepText({ step, quiet }: { step: StepLine; quiet?: boolean }) {
  if (step.outcome)
    return (
      <Text
        tone={
          step.outcome === "refused"
            ? "danger"
            : step.outcome === "not-started" ||
                step.outcome === "not-yet" ||
                step.outcome === "interrupted"
              ? // OpenBot's own limit or rule, never a block: the line's muted colour (EBNX14). So too a step
                // waiting for its computer, and one whose outcome nobody knows: neither is an issue.
                "muted"
              : "warning"
        }
        className="flex-1 text-sm leading-5"
      >
        {step.label}
        {(step.reason ?? step.detail) ? (
          <Text tone="muted" className="text-sm leading-5">{`  ${
            step.reason ?? step.detail
          }`}</Text>
        ) : null}
      </Text>
    );
  return (
    <Text
      tone={quiet ? "muted" : undefined}
      numberOfLines={1}
      className="flex-1 text-sm leading-5"
    >
      {step.label}
      {step.detail ? (
        <Text
          tone="muted"
          className={cn("text-sm leading-5", quiet && "opacity-70")}
        >{`  ${step.detail}`}</Text>
      ) : null}
    </Text>
  );
}

/**
 * What a Bot did between two things it said, folded into one quiet line, as the web app's transcript
 * folds a run of steps: what they did, in one phrase ("Searched the web and read 2 pages"), which opens
 * to each one. A single step is its own line. The transcript keeps the Bot's words and the person's in
 * front, and the working out behind a tap.
 *
 * Each step is a line in the web app's words (../run-steps.ts), after its kind's icon: what was done,
 * and what it was done to after it, muted, cut short at the end of the line. Never what the tool
 * answered. Opened, the steps hang from the line on a thin branch, the last one closing it. Drawn
 * again only when the steps say something else.
 */
export const StepsLine = memo(
  Steps,
  (before, after) =>
    before.steps.length === after.steps.length &&
    before.steps.every((step, at) => sameStep(step, after.steps[at])),
);

/**
 * What leads a step: the app's own logo for a step that used an app, where OpenBot has it (../app-logos.ts), as the web
 * app's line stacks its apps' logos; otherwise its kind's icon.
 */
function StepMark({
  step,
  logos,
}: {
  step: StepLine;
  logos: ReadonlyMap<string, string>;
}) {
  const icon = (
    <Icon icon={KIND_ICONS[step.kind]} size={14} color="accent-muted" />
  );
  const logo = step.server ? logos.get(step.server) : undefined;
  if (!logo) return icon;
  return <AppLogo logo={logo} size={14} fallback={icon} />;
}

/** Whether two steps read the same. */
function sameStep(a: StepLine, b: StepLine | undefined): boolean {
  return (
    b !== undefined &&
    a.label === b.label &&
    a.detail === b.detail &&
    a.kind === b.kind &&
    a.pages === b.pages &&
    a.app === b.app &&
    a.outcome === b.outcome &&
    a.reason === b.reason &&
    a.server === b.server
  );
}

function Steps({ steps }: { steps: StepLine[] }) {
  const logos = useAppLogos();
  const [open, setOpen] = useState(false);
  const [only] = steps;
  if (!only) return null;
  // As tall as a Bot's working row and set in as far (`MessageWorking`), which this row takes the place of when a
  // run's steps are over: the words change, and nothing on the page moves.
  if (steps.length === 1)
    return (
      <View className="min-h-6 flex-row items-start gap-2 py-0.5">
        <View className="w-5 items-center pt-[3px]">
          <StepMark step={only} logos={logos} />
        </View>
        <StepText step={only} quiet />
      </View>
    );
  const summary = summarise(steps);
  // Beside the phrase, the steps that didn't happen: "1 issue", as the web app's folded line says it.
  const issues = stepIssues(steps);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={summary}
        accessibilityHint={open ? "Hides each step" : "Shows each step"}
        hitSlop={8}
        onPress={() => setOpen((now) => !now)}
        className="min-h-6 max-w-full flex-row items-center gap-2 self-start active:opacity-60"
      >
        <View className="w-5 items-center">
          <StepMark step={only} logos={logos} />
        </View>
        <Text
          tone="muted"
          numberOfLines={1}
          className="shrink text-sm leading-5"
        >
          {summary}
          {issues ? (
            <Text
              tone="muted"
              className="text-sm leading-5"
            >{`  ${issues}`}</Text>
          ) : null}
        </Text>
        <Icon
          icon={open ? IconChevronDown : IconChevronRight}
          size={12}
          color="accent-muted"
        />
      </Pressable>
      {open ? (
        <View className="mt-1 ml-2.5">
          {steps.map((step, index) => {
            const last = index === steps.length - 1;
            return (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: the steps of one run, in their order
                key={index}
                className="min-h-7 flex-row items-center"
              >
                {/* The branch: down past every step but the last, which it turns into and ends at. */}
                <View className="w-4 self-stretch">
                  <View
                    className={cn(
                      "absolute top-0 left-0 w-px bg-border",
                      last ? "h-1/2" : "bottom-0",
                    )}
                  />
                  <View className="absolute top-1/2 left-0 h-px w-3 bg-border" />
                </View>
                <View className="flex-1 flex-row items-center gap-2 py-1">
                  <StepMark step={step} logos={logos} />
                  <StepText step={step} />
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Why the server refused a turn, under the message it is about: the web app's notice, one outlined row with the
 * sentence in the foreground and a warning beside it.
 */
export function RefusalNotice({ said }: { said: string }) {
  return (
    <View className="flex-row items-start gap-3 rounded-lg border border-border bg-surface p-3">
      <View className="pt-0.5">
        <Icon icon={IconAlertTriangle} size={16} color="accent-danger" />
      </View>
      <Text accessibilityRole="alert" className="flex-1 text-sm leading-5">
        {said}
      </Text>
    </View>
  );
}

/**
 * OpenBot's note on a run it stopped (../run-guard-notice.ts): the web app's notice, one outlined row with a raised hand
 * in muted ink, not a warning in red, since nothing failed and what the Bot got done is above. Never the Bot's words.
 *
 * Where it is the conversation's last word and the Bot is free, Continue under it sends the reply the note names, as
 * the web app's does. Its own line under the sentence, as a phone's column has no room beside it; the conversation
 * cards' capsule, as the app card's Continue presses.
 */
export function RunGuardNotice({
  text,
  onContinue,
}: {
  text: string;
  /** Sends the reply that carries the stopped work on. Absent on an older stop, or while the Bot is busy. */
  onContinue?: () => void;
}) {
  return (
    <View
      role="note"
      accessibilityLabel="Note from OpenBot"
      className="flex-row items-start gap-3 rounded-lg border border-border bg-surface p-3"
    >
      <View className="pt-0.5">
        <Icon icon={IconHandStop} size={16} color="accent-muted" />
      </View>
      <View className="flex-1 gap-2.5">
        <Text className="text-sm leading-5">{text}</Text>
        {onContinue ? (
          <Button
            size="sm"
            variant="secondary"
            className="h-8 min-w-[76px] self-start rounded-full px-3.5"
            hitSlop={8}
            accessibilityLabel="Continue"
            accessibilityHint="Asks the Bot to carry on where it stopped"
            onPress={onContinue}
          >
            <Button.Label className="font-semibold text-[13px]">
              Continue
            </Button.Label>
          </Button>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Under a turn that was stopped before the Bot finished (the person's Stop, or on the server): the web app's "How the
 * turn ended" row for a stop, the same outlined row as OpenBot's note above, with a stop in muted ink. Said as a
 * status, never as an alert or in red: nothing failed, and what the Bot saved is above it. No Continue: the person
 * carries on by typing, and their next message puts it away.
 */
export function TurnStoppedNotice({ text }: { text: string }) {
  return (
    <View
      accessibilityLabel="How the turn ended"
      className="flex-row items-start gap-3 rounded-lg border border-border bg-surface p-3"
    >
      <View className="pt-0.5">
        <Icon icon={IconPlayerStop} size={16} color="accent-muted" />
      </View>
      <Text
        accessibilityLiveRegion="polite"
        className="flex-1 text-sm leading-5"
      >
        {text}
      </Text>
    </View>
  );
}

/**
 * A Bot's computer waiting on the person (../browser-wait.ts): the web app's card for it
 * (app/src/components/computer/help-request-card.tsx `BrowserWaitCard`), drawn as the decision card below is. What the
 * Bot needs, "Waiting on you" (or "You have control" once a person holds the wheel), then Take control, which opens the
 * Bot's Computer, and Cancel request. It stays until the computer says the request is answered.
 */
export function ComputerWaitCard({
  botName,
  reason,
  holding,
  onTakeControl,
  onCancel,
  busy,
  error,
}: {
  botName: string;
  reason?: string;
  /** A person holds the wheel now: nothing is left to take or cancel here. */
  holding: boolean;
  onTakeControl?: () => void;
  /** Absent for a value the Bot asked for, which is typed or declined on the Computer. */
  onCancel?: () => void;
  busy?: boolean;
  error?: string;
}) {
  const title = `${botName} needs your input`;
  return (
    <View
      accessibilityLabel={`Waiting on you: ${title}`}
      className="overflow-hidden rounded-xl border border-border bg-surface"
    >
      <View className="flex-row items-start gap-4 px-4 pt-3 pb-2">
        <View className="min-w-0 flex-1">
          <Text className="font-medium text-sm leading-5">{title}</Text>
          {/* What the Bot needs, in its words: drawn as the chat draws its reply, a list a list. */}
          {reason ? (
            <View className="mt-0.5">
              <BotMarkdown size="card-muted" text={reason} />
            </View>
          ) : null}
        </View>
        <View className="h-5 justify-center">
          <View
            className={cn(
              "rounded-md px-1.5 py-0.5",
              holding ? "bg-fill" : statusInk.warning,
            )}
          >
            <Text
              variant="caption"
              tone={holding ? "muted" : "warning"}
              className="font-medium"
            >
              {holding ? "You have control" : "Waiting on you"}
            </Text>
          </View>
        </View>
      </View>
      {error ? (
        <Text
          tone="danger"
          accessibilityRole="alert"
          className="px-4 pb-2 text-sm leading-5"
        >
          {error}
        </Text>
      ) : null}
      {holding ? null : (
        <View className="flex-row justify-end gap-2 border-border border-t px-4 py-2.5">
          {onCancel ? (
            <Button
              size="sm"
              variant="outline"
              className="h-8 min-w-[76px] rounded-full px-3.5"
              hitSlop={8}
              isDisabled={busy}
              accessibilityLabel="Cancel request"
              accessibilityHint="Tells the Bot nobody will take over"
              onPress={onCancel}
            >
              <Button.Label className="font-semibold text-[13px]">
                {busy ? "Cancelling…" : "Cancel request"}
              </Button.Label>
            </Button>
          ) : null}
          {onTakeControl ? (
            <Button
              size="sm"
              className="h-8 min-w-[76px] rounded-full px-3.5"
              hitSlop={8}
              isDisabled={busy}
              accessibilityLabel="Take control"
              accessibilityHint="Opens the Bot's computer so you can do this step"
              onPress={onTakeControl}
            >
              <Button.Label className="font-semibold text-[13px]">
                Take control
              </Button.Label>
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );
}

/**
 * A request from a Bot's computer that is over, under the step it named: one outlined row saying what came of it and
 * what the Bot asked, as the web app's line (`HelpEnded`).
 */
export function ComputerWaitEnded({
  title,
  done,
  reason,
}: {
  title: string;
  /** The person did it: a check in green. Otherwise nobody did, a warning. */
  done: boolean;
  reason?: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={title}
      className="flex-row items-start gap-3 rounded-lg border border-border bg-surface p-3"
    >
      <View className="pt-0.5">
        <Icon
          icon={done ? IconCircleCheck : IconAlertTriangle}
          size={16}
          color={done ? "accent-success" : "accent-warning"}
        />
      </View>
      <View className="flex-1 gap-0.5">
        <Text className="font-medium text-sm leading-5">{title}</Text>
        <Text tone="muted" className="text-xs leading-4">
          {reason
            ? `The Bot asked: “${plainMarkdown(reason)}”`
            : "The Bot asked you to take over its browser."}
        </Text>
      </View>
    </View>
  );
}

/**
 * Something a Bot needs the person to decide, in the chat where it asked: the web app's decision card
 * (app/src/components/decisions/decision-card.tsx). What it wants to do and why, "Waiting on you", what it would do
 * it with, then each answer with what it does under it. One is picked, and the button says it. A card, since it is
 * the one thing in the transcript that waits on a tap.
 */
export function DecisionCard({
  title,
  caption,
  children,
  options,
  onSubmit,
  busy,
  error,
}: {
  title: string;
  caption?: string;
  children?: React.ReactNode;
  options: { value: string; label: string; description?: string }[];
  onSubmit: (value: string) => void;
  busy?: boolean;
  error?: string;
}) {
  const [picked, setPicked] = useState(options[0]?.value ?? "");
  const pickedOption = options.find((option) => option.value === picked);
  // The chip's word: the new design's one signal for what waits on the person, or today's.
  const waiting = listWords(useRedesign().on).waiting;
  return (
    <View
      accessibilityLabel={`Waiting for your approval: ${title}`}
      className="overflow-hidden rounded-xl border border-border bg-surface"
    >
      <View className="flex-row items-start gap-4 px-4 pt-3 pb-2">
        <View className="min-w-0 flex-1">
          <Text className="font-medium text-sm leading-5">{title}</Text>
          {caption ? (
            <Text tone="muted" className="mt-0.5 text-xs leading-4">
              {caption}
            </Text>
          ) : null}
        </View>
        <View className="h-5 justify-center">
          <View className={`rounded-md px-1.5 py-0.5 ${statusInk.warning}`}>
            <Text variant="caption" tone="warning" className="font-medium">
              {waiting}
            </Text>
          </View>
        </View>
      </View>
      {children ? <View className="px-4 pb-3">{children}</View> : null}
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={title}
        className="border-border border-t"
      >
        {options.map((option) => {
          const on = picked === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: busy }}
              accessibilityLabel={option.label}
              accessibilityHint={option.description}
              disabled={busy}
              onPress={() => setPicked(option.value)}
              className={cn(
                "flex-row items-start gap-3 border-border border-b px-4 py-2.5",
                on ? "bg-accent/5" : "active:bg-foreground/5",
              )}
            >
              <View
                className={cn(
                  "mt-0.5 size-3.5 rounded-full",
                  on
                    ? "border-[4.5px] border-accent"
                    : "border border-foreground/25",
                )}
              />
              <View className="min-w-0 flex-1">
                <Text className="font-medium text-sm leading-5">
                  {option.label}
                </Text>
                {option.description ? (
                  <Text tone="muted" className="mt-0.5 text-xs leading-4">
                    {option.description}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <Text
          tone="danger"
          accessibilityRole="alert"
          className="px-4 pt-2 text-sm leading-5"
        >
          {error}
        </Text>
      ) : null}
      <View className="flex-row justify-end px-4 py-2.5">
        {/* A compact capsule, as the conversation's other cards press: the one answer picked, said on it. */}
        <Button
          size="sm"
          className="h-8 min-w-[76px] rounded-full px-3.5"
          hitSlop={8}
          isDisabled={busy || !pickedOption}
          onPress={() => onSubmit(picked)}
        >
          <Button.Label className="font-semibold text-[13px]">
            {busy ? "Sending…" : (pickedOption?.label ?? "Send")}
          </Button.Label>
        </Button>
      </View>
    </View>
  );
}
