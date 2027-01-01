import { useState } from "react";
import { View } from "react-native";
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
 * ("Show subthreads from"), and the head of one Bot's list (Chat with {Bot}, its settings, New subthread). Choosing
 * here changes the samples only.
 */
export function SubthreadScopeGallery() {
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = BOTS.find((bot) => bot.id === chosen);
  const title = scopeTitle(chosen, BOTS);
  return (
    <View className="gap-4">
      <TabHeading
        title={title}
        chooser={{
          title,
          label: "Show subthreads from",
          onPress: () => setChosen(null),
        }}
      />
      <ScopeChoices
        bots={BOTS}
        order={undefined}
        chosen={chosen}
        onPick={setChosen}
      />
      {shown ? (
        <BotSubthreadsHeader
          bot={shown}
          onChat={() => {}}
          onSettings={() => {}}
          onNew={() => {}}
        />
      ) : null}
    </View>
  );
}
