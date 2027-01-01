/**
 * The main chat's parts in the dev gallery (app/gallery.tsx), in the design's states: the bar of a main chat and of a
 * subthread (the way back, the title at its start, the more menu), the line that says what Send will do, the unread line, the person's bubble in a Bot's finish, the driver
 * bar, and the new message box at rest, ready, tagged, locked and taken over.
 */
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { Composer } from "../components/composer";
import { Text } from "../components/text";
import { BackButton } from "../hiding-header";
import { DriverBar } from "./driver-bar";
import { BackToBot, ChatMenu, MainChatTitle, SubthreadTitle } from "./heading";
import { useChatPaint } from "./paint";
import { type ScopeBot, ScopeLine } from "./scope-line";
import { SentBubble } from "./sent-bubble";
import { UnreadLine } from "./unread-line";

// Samples with no Bot record: no saved finish, drawn in the finish named like each seed.
const RESEARCH: ScopeBot = {
  id: "research",
  name: "Research",
  seed: "research",
  finish: "sky",
};
const SALES: ScopeBot = {
  id: "sales",
  name: "Sales",
  seed: "sales",
  finish: "orange",
};
const FINANCE: ScopeBot = {
  id: "finance",
  name: "Finance",
  seed: "finance",
  finish: null,
};
const BOTS = new Map([RESEARCH, SALES, FINANCE].map((bot) => [bot.id, bot]));
const none = () => {};

/** The bar's row as the screen lays it out (../hiding-header.tsx `HidingHeader` with `leading` and `trailing`). */
function Bar({
  leading,
  trailing,
  children,
}: {
  leading: ReactNode;
  trailing: ReactNode;
  children: ReactNode;
}) {
  return (
    <View className="min-h-11 flex-row items-center gap-1">
      {leading}
      <View className="min-w-0 flex-1 flex-row items-center">{children}</View>
      {trailing}
    </View>
  );
}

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
        Bar: a main chat, its more menu with Add people
      </Text>
      <Bar
        leading={<BackButton onPress={none} />}
        trailing={
          <ChatMenu
            kind="main"
            botName={RESEARCH.name}
            addPeople
            onPress={none}
          />
        }
      >
        <MainChatTitle bot={RESEARCH} onOpenSettings={none} />
      </Bar>
      <Text variant="caption" tone="muted">
        Bar: a main chat, a long name
      </Text>
      <Bar
        leading={<BackButton onPress={none} />}
        trailing={
          <ChatMenu
            kind="main"
            botName="Quarterly Growth Analyst"
            addPeople={false}
            onPress={none}
          />
        }
      >
        <MainChatTitle
          bot={{ ...RESEARCH, name: "Quarterly Growth Analyst for Europe" }}
          onOpenSettings={none}
        />
      </Bar>
      <Text variant="caption" tone="muted">
        Bar: a subthread, its title on two lines
      </Text>
      <Bar
        leading={<BackToBot botName={RESEARCH.name} onPress={none} />}
        trailing={
          <ChatMenu
            kind="subthread"
            botName={RESEARCH.name}
            addPeople
            onPress={none}
          />
        }
      >
        <SubthreadTitle title="Enterprise pipeline impact of the signup changes" />
      </Bar>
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
