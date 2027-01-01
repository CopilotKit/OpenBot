import { View } from "react-native";
import { FINISH_SAMPLES } from "../orb-samples";
import { subthreadPeek } from "./peek";
import { SubthreadPeek } from "./peek-card";

const salesSample = FINISH_SAMPLES[12] ?? FINISH_SAMPLES[0];
const growthSample = FINISH_SAMPLES[0];
const SALES = {
  name: "Sales",
  avatarSeed: salesSample?.seed ?? null,
  finish: salesSample?.finish ?? null,
};
const GROWTH = {
  name: "Growth Analyst",
  avatarSeed: growthSample?.seed ?? null,
  finish: growthSample?.finish ?? null,
};
const NOW = new Date("2026-12-31T15:00:00.000Z");
const subthread = {
  lastMessageBotId: "sales",
  lastMessagePersonId: null,
  lastMessageIsNotice: false,
  lastMessageAt: "2026-12-31T14:12:00.000Z",
  createdAt: "2026-12-31T09:00:00.000Z",
  busy: false,
  work: [],
};

/**
 * The development gallery's subthread previews, in the new design: what holding a row shows above its menu on iOS. A
 * Bot waiting on the person, with a long answer cut at three lines; and the person's own last message, with its time.
 */
export function SubthreadPeekGallery() {
  return (
    <View className="gap-4">
      <SubthreadPeek
        bot={SALES}
        peek={subthreadPeek(
          {
            ...subthread,
            lastMessage:
              "I compared the three renewal options against last year's usage. Option B saves the most if seats stay flat, but Option C protects you if the team grows past 40. Which should I send to Acme?",
          },
          "Renewal pricing for Acme, with the seat options side by side",
          "input",
          NOW,
        )}
      />
      <SubthreadPeek
        bot={GROWTH}
        peek={subthreadPeek(
          {
            ...subthread,
            lastMessageBotId: null,
            lastMessage: "Go with the weekly cohort view.",
          },
          "Signups after the pricing launch",
          undefined,
          NOW,
        )}
      />
    </View>
  );
}
