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
import type { JobEnd } from "../shared-copy/job-end";

export { jobEndWord, placeEndings, type SubthreadJob } from "./job-end-rows";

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
