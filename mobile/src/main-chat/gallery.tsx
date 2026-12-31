/**
 * The main chat's parts in the dev gallery (app/gallery.tsx), in the design's states: the heading of a main chat and of
 * a subthread, the line that says what Send will do, the unread line, the person's bubble in a Bot's finish, the driver
 * bar, and the new message box at rest, ready, tagged, locked and taken over.
 */
import { useState } from "react";
import { View } from "react-native";
import { Composer } from "../components/composer";
import { Text } from "../components/text";
import { DriverBar } from "./driver-bar";
import { BackToBot, MainChatTitle, SubthreadTitle } from "./heading";
import { useChatPaint } from "./paint";
import { ScopeLine, type ScopeBot } from "./scope-line";
import { SentBubble } from "./sent-bubble";
import { UnreadLine } from "./unread-line";

// Samples with no Bot record: no saved finish, drawn in the finish named like each seed.
const RESEARCH: ScopeBot = {
  id: "research",
  name: "Research",
  seed: "research",
  finish: null,
};
const SALES: ScopeBot = {
  id: "sales",
  name: "Sales",
  seed: "sales",
  finish: null,
};
const FINANCE: ScopeBot = {
  id: "finance",
  name: "Finance",
  seed: "finance",
  finish: null,
};
const BOTS = new Map([RESEARCH, SALES, FINANCE].map((bot) => [bot.id, bot]));
const none = () => {};

export function MainChatGallery() {
  const paint = useChatPaint({
    id: RESEARCH.id,
    avatarSeed: RESEARCH.seed,
    finish: null,
  });
  const [draft, setDraft] = useState("Check the signup PRs");
  const [tagged, setTagged] = useState<readonly string[]>([SALES.id]);
  const look = { paint: paint?.composer };
  const tags = {
    bots: [SALES, FINANCE],
    tagged: tagged.flatMap((id) => BOTS.get(id) ?? []),
    onTag: (id: string) => setTagged((held) => [...held, id]),
    onUntag: (id: string) =>
      setTagged((held) => held.filter((one) => one !== id)),
  };
  return (
    <View className="gap-4">
      <Text variant="caption" tone="muted">
        Heading: a main chat
      </Text>
      <View className="items-center">
        <MainChatTitle bot={RESEARCH} onOpenSettings={none} />
      </View>
      <Text variant="caption" tone="muted">
        Heading: a subthread
      </Text>
      <View className="flex-row items-center">
        <BackToBot botName={RESEARCH.name} onPress={none} />
        <View className="flex-1 items-center">
          <SubthreadTitle title="Signup PR review" />
        </View>
        <View className="size-11" />
      </View>
      <Text variant="caption" tone="muted">
        What Send will do
      </Text>
      <ScopeLine
        scope={{ action: "new-subthread", botIds: [SALES.id, FINANCE.id] }}
        bots={BOTS}
      />
      <ScopeLine scope={{ action: "add", botIds: [FINANCE.id] }} bots={BOTS} />
      <Text variant="caption" tone="muted">
        Unread line
      </Text>
      <UnreadLine label="since-you-left" />
      <UnreadLine label="new-messages" />
      <Text variant="caption" tone="muted">
        Sent, in the Bot's finish
      </Text>
      <SentBubble
        text="Can you check the signup PRs before the release?"
        paint={paint}
      />
      <SentBubble text="Sending…" paint={paint} pending />
      <Text variant="caption" tone="muted">
        Driver bar
      </Text>
      <DriverBar
        bot={RESEARCH}
        waiting={{ kind: "none" }}
        paint={paint}
        onTakeOver={none}
      />
      <DriverBar
        bot={RESEARCH}
        waiting={{ kind: "approval" }}
        paint={paint}
        onTakeOver={none}
        onReview={none}
      />
      <DriverBar
        bot={RESEARCH}
        waiting={{ kind: "none" }}
        computerStep
        pending
        paint={paint}
        onTakeOver={none}
      />
      <Text variant="caption" tone="muted">
        Message box: at rest
      </Text>
      <Composer
        look={look}
        value=""
        onChangeText={none}
        onSend={none}
        onAttach={none}
        onSpeak={none}
        placeholder="Message Research"
      />
      <Text variant="caption" tone="muted">
        Message box: ready, with a Bot tagged
      </Text>
      <Composer
        look={look}
        value={draft}
        onChangeText={setDraft}
        onSend={() => setDraft("")}
        onAttach={none}
        tags={tags}
        scope={
          tagged.length ? (
            <ScopeLine
              scope={{ action: "new-subthread", botIds: tagged }}
              bots={BOTS}
            />
          ) : undefined
        }
        placeholder="Message Research"
      />
      <Text variant="caption" tone="muted">
        Message box: a subthread its Bot drives
      </Text>
      <Composer
        look={look}
        value=""
        onChangeText={none}
        onSend={none}
        inPlace={
          <DriverBar
            bot={RESEARCH}
            waiting={{ kind: "none" }}
            paint={paint}
            onTakeOver={none}
          />
        }
        placeholder="Message Research"
      />
      <Text variant="caption" tone="muted">
        Message box: taken over, Hand back on +
      </Text>
      <Composer
        look={look}
        value=""
        onChangeText={none}
        onSend={none}
        onAttach={none}
        menu={[
          {
            id: "hand-back",
            title: "Hand back to Research",
            image: "arrow.uturn.backward",
            onPress: none,
          },
        ]}
        placeholder="Message Research"
      />
    </View>
  );
}
