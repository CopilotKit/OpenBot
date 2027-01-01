import { useState } from "react";
import { useColorScheme, View } from "react-native";
import { finishOf, finishPaint } from "../bot-finish";
import { TabHeading } from "../header";
import { FINISH_SAMPLES } from "../orb-samples";
import { BotSubthreadsHeader } from "./bot-header";
import { scopeTitle } from "./scope";
import { ScopeChoices } from "./scope-sheet";

/** Sample Bots, each in a saved finish, in the order a person put them. */
const BOTS = ["Sales", "Growth Analyst", "Legal"].map((name, index) => {
  const sample = FINISH_SAMPLES[index * 4] ?? FINISH_SAMPLES[0];
  return {
    id: `bot-${index}`,
    name,
    avatarSeed: sample?.seed ?? null,
    finish: sample?.finish ?? null,
    pinned: false,
    createdAt: "2026-12-01T09:00:00.000Z",
    lastConversationAt: null,
  };
});

/**
 * The development gallery's Subthreads title, in the new design: "All Bots" or the Bot shown, the choices it opens
 * ("Show subthreads from"), and the head of one Bot's list (Chat with {Bot}, with the dot of a main chat holding
 * something new, its settings, New subthread). Choosing here changes the samples only.
 */
export function SubthreadScopeGallery() {
  const [chosen, setChosen] = useState<string | null>(null);
  const title = scopeTitle(chosen, BOTS);
  const one = BOTS[2] ?? BOTS[0];
  const scheme = useColorScheme();
  return (
    <View className="gap-6">
      {/* The title, and the choices it opens. */}
      <View className="gap-2">
        <TabHeading
          title={title}
          chooser={{
            title,
            label: "Show subthreads from",
            onPress: () => setChosen(null),
          }}
        />
        <ScopeChoices bots={BOTS} chosen={chosen} onPick={setChosen} />
      </View>
      {/* One Bot shown: its name in the title, and the head of its list. */}
      {one ? (
        <View className="gap-2">
          <TabHeading
            title={one.name}
            chooser={{
              title: one.name,
              label: "Show subthreads from",
              onPress: () => {},
            }}
          />
          <BotSubthreadsHeader
            bot={one}
            unread
            dot={finishPaint(finishOf(one)?.finish, scheme).badge}
            onChat={() => {}}
            onSettings={() => {}}
            onNew={() => {}}
          />
        </View>
      ) : null}
    </View>
  );
}
