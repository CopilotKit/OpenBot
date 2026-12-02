import { Button } from "heroui-native/button";
import { memo, useState } from "react";
import { Pressable, View } from "react-native";
import {
  IconChevronDown,
  IconChevronRight,
  IconFilePlus,
  IconFileText,
  IconFolder,
  IconPlug,
  IconSearch,
  IconSubtask,
  IconTerminal2,
  IconTool,
  IconWorld,
  type TablerIcon,
} from "../icons";
import { type StepKind, type StepLine, summarise } from "../run-steps";
import { cn } from "./cn";
import { Icon } from "./icon";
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

/** A step as text: what was done, and what it was done to after it, muted. */
function StepText({ step, quiet }: { step: StepLine; quiet?: boolean }) {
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

/** Whether two steps read the same. */
function sameStep(a: StepLine, b: StepLine | undefined): boolean {
  return (
    b !== undefined &&
    a.label === b.label &&
    a.detail === b.detail &&
    a.kind === b.kind &&
    a.pages === b.pages &&
    a.app === b.app
  );
}

function Steps({ steps }: { steps: StepLine[] }) {
  const [open, setOpen] = useState(false);
  const [only] = steps;
  if (!only) return null;
  // As tall as a Bot's working row and set in as far (`MessageWorking`), which this row takes the place of when a
  // run's steps are over: the words change, and nothing on the page moves.
  if (steps.length === 1)
    return (
      <View className="min-h-6 flex-row items-start gap-2 py-0.5">
        <View className="w-5 items-center pt-[3px]">
          <Icon icon={KIND_ICONS[only.kind]} size={14} color="accent-muted" />
        </View>
        <StepText step={only} quiet />
      </View>
    );
  const summary = summarise(steps);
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
          <Icon icon={KIND_ICONS[only.kind]} size={14} color="accent-muted" />
        </View>
        <Text
          tone="muted"
          numberOfLines={1}
          className="shrink text-sm leading-5"
        >
          {summary}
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
                  <Icon
                    icon={KIND_ICONS[step.kind]}
                    size={14}
                    color="accent-muted"
                  />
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
 * Something a Bot needs the person to decide, in the chat where it asked, as the web app's decision
 * card: what it wants to do, why it asks, what it would do it with, and the answers. A card, since it
 * is the one thing in the transcript that waits on a tap.
 */
export function DecisionCard({
  title,
  caption,
  details,
  choices,
  standing,
  busy,
}: {
  title: string;
  caption?: string;
  details: { label: string; value: string }[];
  choices: { label: string; primary: boolean; onPress: () => void }[];
  standing?: { label: string; onPress: () => void };
  busy?: boolean;
}) {
  return (
    <View
      accessibilityLabel={`Waiting for your approval: ${title}`}
      className="gap-3 rounded-xl border border-border bg-surface p-4"
    >
      <View className="gap-0.5">
        <Text className="font-semibold text-[15px] leading-5">{title}</Text>
        {caption ? (
          <Text tone="muted" className="text-sm leading-5">
            {caption}
          </Text>
        ) : null}
      </View>
      {details.length ? (
        <View className="gap-1">
          {details.map((line) => (
            <View key={line.label} className="flex-row gap-3">
              <Text tone="muted" className="w-20 text-sm leading-5">
                {line.label}
              </Text>
              <Text className="flex-1 text-sm leading-5">{line.value}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <View className="flex-row gap-2">
        {choices.map((choice) => (
          <Button
            key={choice.label}
            size="sm"
            className="flex-1"
            variant={choice.primary ? "primary" : "secondary"}
            isDisabled={busy}
            onPress={choice.onPress}
          >
            {choice.label}
          </Button>
        ))}
      </View>
      {standing ? (
        <Button
          size="sm"
          variant="ghost"
          isDisabled={busy}
          onPress={standing.onPress}
        >
          {standing.label}
        </Button>
      ) : null}
    </View>
  );
}
