/**
 * HOW A SUBTHREAD'S JOB ENDED, IN ITS SUBTHREAD, on the phone as in the web app (app/src/components/main-chat/
 * job-ended.tsx): each line OpenBot said as the job ended (the person's Stop and how far it got, why it couldn't
 * finish), drawn as the Bot's reply at its own moment in the history, and under the last thing said the strip that
 * closes it: the Bot's orb and name, and where the job stands at the end of the line ("Stopped", "Couldn't finish",
 * "Done"), in the muted caption. The strip stands only while that end is where the subthread stands: once the person
 * writes there again, or the job carries on, it goes (`jobEndStands`, ../shared-copy/job-end.ts).
 */
import { memo } from "react";
import { View } from "react-native";
import { BotOrb } from "../components/bot-orb";
import { Message } from "../components/message";
import { Text } from "../components/text";
import { stoppedLabel } from "../routines";
import type { JobEnd } from "../shared-copy/job-end";
import {
  JOB_COULD_NOT_FINISH_WORD,
  JOB_DONE_WORD,
  JOB_STOPPED_WORD,
} from "../shared-copy/job-end-words";

/** A subthread's job, as its screen reads it (`useMainChat`). */
export type SubthreadJob = {
  /** Its Bot still drives the subthread: the job is under way, or there is none. */
  driving: boolean;
  /** The person stopped it: the step their Stop cut off says Stopped. */
  stoppedByYou: boolean;
  /** How it ended, while that is where the subthread stands; null once it moved on. */
  end: JobEnd | null;
  /** The strip's word for `end`. */
  label: string | null;
  botId: string;
  /** Each line it ended on, oldest first, with the message it sits above (null: under the last thing said). */
  endings: readonly { text: string; at: string; before: string | null }[];
};

/**
 * How a job ended, in a word or two, as the web app's strip says it (`jobEndedLabel`): the shared words, and one
 * OpenBot stopped says why ("Stopped at the step limit").
 */
export function jobEndWord(
  end: JobEnd,
  stopReason: string | null | undefined,
): string {
  switch (end) {
    case "done":
      return JOB_DONE_WORD;
    case "stopped":
      return JOB_STOPPED_WORD;
    case "stopped_short":
      return stoppedLabel(stopReason);
    case "failed":
      return JOB_COULD_NOT_FINISH_WORD;
  }
}

/** A line the job ended on, as the Bot's reply. */
export const JobEndingLine = memo(function JobEndingLine({
  text,
}: {
  text: string;
}) {
  return (
    <View testID="job-ending" className="self-stretch">
      <Message from="bot" text={text} />
    </View>
  );
});

/** The strip that closes a subthread whose job ended: the Bot, and where the job stands. */
export const JobEndedStrip = memo(function JobEndedStrip({
  end,
  label,
  bot,
}: {
  end: JobEnd;
  label: string;
  bot: { name: string; seed: string | null; finish: string | null | undefined };
}) {
  return (
    <View
      testID="job-ended-strip"
      accessible
      accessibilityLabel={bot.name ? `${bot.name}: ${label}` : label}
      accessibilityLiveRegion="polite"
      accessibilityValue={{ text: end }}
      className="flex-row items-center gap-2 self-stretch"
    >
      <BotOrb seed={bot.seed} finish={bot.finish} name={bot.name} size={16} />
      {bot.name ? (
        <Text
          variant="caption"
          tone="muted"
          numberOfLines={1}
          className="shrink"
        >
          {bot.name}
        </Text>
      ) : null}
      <Text
        variant="caption"
        tone="muted"
        testID="job-ended-state"
        className="ms-auto"
      >
        {label}
      </Text>
    </View>
  );
});
