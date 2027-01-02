/**
 * A Bot's own words in every card that shows them, for the gallery (app/gallery.tsx): a question that holds bold and
 * a list, in the dock's card and its full view; an approval whose words hold the same; the computer asking for help
 * and for a value it must not see; and one line of it where only one line fits. Each is drawn as the chat draws the
 * Bot's reply: a list a list, bold bold, never a run-on line with its marks showing.
 */
import { View } from "react-native";
import type { BotRequest } from "../api/generated/model";
import { ComputerWaitCard, ComputerWaitEnded } from "../components/transcript";
import { type Question, QuestionCard, useAnswering } from "../task-cards";
import { SAMPLE_APPROVAL } from "./samples";
import { GalleryDock } from "./gallery-dock";

/** A question as a Bot writes one: a line with bold, then its choices as a list. */
export const WORDS_ASKED =
  "Which venue should I **book** for the offsite?\n\n- Lisbon, the **Tivoli**\n- Porto, by the river\n- Madrid, near the station";

const base = {
  state: "open",
  askingBotId: "gallery-bot",
  askedFor: "me",
  canAnswer: true,
  answeredIn: "dock",
  updatedAt: "2026-12-31T09:20:00Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  later: null,
  receipt: null,
  version: 1,
  raisedAt: "2026-12-31T09:12:04Z",
  job: {
    taskId: null,
    runId: null,
    title: "Offsite",
    state: "waiting",
    canStop: false,
  },
} as const;

const QUESTION = {
  ...base,
  id: "gallery-words-question",
  botId: "gallery-bot",
  kind: "question",
  conversationId: "gallery-words-offsite",
  subject: WORDS_ASKED,
  message: "The team asked for somewhere **walkable**.",
  source: { kind: "question", id: "gallery-words-question" },
} as unknown as BotRequest;

const APPROVAL = {
  ...SAMPLE_APPROVAL,
  id: "gallery-words-approval",
  conversationId: "gallery-words-launch",
  message:
    "Activation by channel, **direct first**:\n\n- Direct: 46%\n- Referrals: 42%\n- Paid search: 31%",
} as unknown as BotRequest;

const HELP =
  "The site asks for a **verification code**.\n\n- Open the Computer\n- Type the code from your phone\n- Hand control back";

const SECRET =
  "I need the **API key** for the billing dashboard.\n\n- It starts with `sk_live`\n- Paste it on the Computer, not here";

export function BotWordsGallery({
  show,
}: {
  show: "question" | "full" | "approval" | "computer";
}) {
  const answering = useAnswering({
    refreshApprovals: async () => undefined,
    refreshList: async () => undefined,
  });
  if (show === "question")
    return (
      <View className="-mx-4 gap-4">
        <GalleryDock sample="words-question" requests={[QUESTION]} />
      </View>
    );
  if (show === "full")
    return (
      <View className="gap-4">
        <View className="gap-1.5 rounded-xl border border-border bg-surface p-4">
          <QuestionCard
            question={
              {
                id: "gallery-words-question",
                question: WORDS_ASKED,
                why: "The team asked for somewhere **walkable**.",
              } as unknown as Question
            }
            botName="Planner"
            answering={answering}
          />
        </View>
      </View>
    );
  if (show === "approval")
    return (
      <View className="-mx-4 gap-4">
        <GalleryDock sample="words-approval" requests={[APPROVAL]} />
      </View>
    );
  return (
    <View className="gap-3">
      <ComputerWaitCard
        botName="Payroll Helper"
        reason={HELP}
        holding={false}
        onTakeControl={() => {}}
        onCancel={() => {}}
      />
      <ComputerWaitCard
        botName="Billing Helper"
        reason={SECRET}
        holding={false}
        onTakeControl={() => {}}
      />
    </View>
  );
}

/** Where only one line fits: the note left under a step once the computer's request is over. */
export function BotWordsLine() {
  return (
    <ComputerWaitEnded title="Taken over and handed back" done reason={HELP} />
  );
}
