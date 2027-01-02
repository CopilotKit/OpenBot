/**
 * The dock's hard cases, one gallery part each, for a headless screenshot of the real card: a question written as a
 * list with bold (beside the chat's reply of the same words, and the question card's "why"), a long Keep going? whose
 * words scroll under pinned answers, an approval with a line break, a share that carries files, an organization
 * change with its rows and who it reaches, two questions at once, one question in parts
 * (asked a part at a time, one whose first part is its field, and one whose controls need more than a short phone's
 * room), and the dock in place on the message box.
 */
import type { ReactNode } from "react";
import { View } from "react-native";
import type { BotRequest } from "../api/generated/model";
import { Message } from "../components";
import { Composer } from "../components/composer";
import { useChatPaint } from "../main-chat/paint";
import { QuestionCard, type Question, useAnswering } from "../task-cards";
import { GalleryDock } from "./gallery-dock";
import { SAMPLE_APPROVAL, SAMPLE_PAUSED, SAMPLE_QUESTIONS } from "./samples";

const LIST_WORDS = [
  "I found three places near the office:",
  "",
  "- **Tony's** in North Beach, the classic",
  "- **Golden Boy**, by the slice, cash only",
  "- **Delfina**, closed on Mondays",
  "",
  "Which one should I book for Friday?",
].join("\n");

const LIST_QUESTION = {
  ...SAMPLE_QUESTIONS[0],
  id: "look-list",
  subject: "Where should I book?",
  message: LIST_WORDS,
  options: ["Tony's", "Golden Boy", "Delfina"],
  questions: undefined,
} as unknown as BotRequest;

const LONG_PAUSED = {
  ...SAMPLE_PAUSED,
  id: "look-long",
  message: [
    "It took 40 steps on the competitor review and is still finding new sources.",
    "",
    "**What it did so far**",
    "",
    "- Read the pricing pages of all eight competitors",
    "- Compared their free plans, seat prices and annual discounts",
    "- Pulled the last two quarters of release notes for each",
    "- Checked three analyst reports for market share",
    "- Matched each product's integrations against ours",
    "- Read 42 public reviews for common complaints",
    "- Drafted the summary table for the first five",
    "",
    "**What is left**",
    "",
    "- Three competitors' enterprise plans are behind a sales call",
    "- Two release-note pages moved and need a second look",
    "- The summary table needs the last three rows",
  ].join("\n"),
  pausedRun: {
    ...(SAMPLE_PAUSED as { pausedRun: object }).pausedRun,
    summary:
      "Read 18 sources, 6 still to check. The last 10 steps each found something new.",
  },
} as unknown as BotRequest;

const BREAK_APPROVAL = {
  ...SAMPLE_APPROVAL,
  id: "look-break",
  message:
    "Direct traffic had the strongest activation rate at 46%.\nReferrals followed at 42% and paid search at 31%.",
} as unknown as BotRequest;

/** A group reply that carries a file, waiting on its owner's share: the card draws its words and the file. */
const FILE_SHARE = {
  ...SAMPLE_APPROVAL,
  id: "look-share-file",
  subject: "Reply in Launch planning",
  message: null,
  approval: {
    id: "look-share-file",
    action: {
      botId: "gallery-bot",
      toolRef: "openbot/share_private_information",
      effect: "share_private",
      scope: "group:channel_group:members:6f0c",
      threadId: "gallery-launch",
      args: {
        audience: "this group conversation",
        recipients: 2,
        contentDigest: "5b1e",
        preview:
          "Here's the budget for the launch, split by team. Marketing is the only line over plan.",
        files: [
          {
            id: "6888e790-0e95-409b-8116-90bd3aa0d8b6",
            name: "group-budget.csv",
            mimeType: "text/csv",
            sizeBytes: 96,
          },
          {
            id: "0b5c2f7e-3a61-4c0f-9d7e-1f2a8b4c6d90",
            name: "launch-plan-q1.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2_411_724,
          },
        ],
      },
      target: { kind: "group", id: "channel_group" },
    },
  },
} as unknown as BotRequest;

/** An organization change in the dock: why it asks, the summary, the row before and after, and who it reaches. */
const SETTINGS_CHANGE = {
  ...SAMPLE_APPROVAL,
  id: "look-settings",
  subject: "Change your organization's settings",
  message: null,
  approval: {
    id: "look-settings",
    action: {
      botId: "gallery-bot",
      toolRef: "openbot-settings/update_organization_settings",
      effect: "write",
      scope: "openbot-settings",
      threadId: "gallery-launch",
      args: { settings: { proactiveDailyRuns: 22 } },
      target: {
        url: "builtin://openbot-settings",
        change: {
          before: { proactiveDailyRuns: 81 },
          after: { proactiveDailyRuns: 22 },
          changes: [
            {
              label: "Daily limit",
              before: "Up to 81 check-ins a day per Bot for each person",
              after: "Up to 22 check-ins a day per Bot for each person",
            },
          ],
          summary:
            "Daily limit: Up to 22 check-ins a day per Bot for each person",
          affected: {
            count: 14,
            people: [
              {
                name: "Priya Raman",
                email: "priya@northwind.test",
                effect: "changes",
              },
              {
                name: "Marcus Bell",
                email: "marcus@northwind.test",
                effect: "changes",
              },
            ],
            summary: "Everyone in OpenBot (14 people)",
          },
        },
      },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Changes to your organization ask you every time.",
        closed: true,
      },
    },
  },
  allowedDecisions: ["allow_once", "deny"],
} as unknown as BotRequest;

const PARTS_QUESTION = {
  ...SAMPLE_QUESTIONS[0],
  id: "look-parts",
  subject: "Two things before I start",
  message: null,
  options: null,
  question: {
    parts: [
      {
        header: "Renewals",
        question: "Should I include renewals in the pipeline comparison?",
        options: ["Yes", "No"],
      },
      {
        header: "Regions",
        question: "Which regions should the comparison cover?",
        options: ["All regions", "EMEA only"],
      },
    ],
  },
} as unknown as BotRequest;

/** A question in parts whose first part takes words only: its field is drawn at once, whole under the words. */
const WORDS_PARTS_QUESTION = {
  ...SAMPLE_QUESTIONS[0],
  id: "look-parts-words",
  subject: "Two things before I start",
  message: null,
  options: null,
  question: {
    parts: [
      {
        header: "Accounts",
        question: "Which accounts should the pipeline comparison leave out?",
      },
      {
        header: "Regions",
        question: "Which regions should the comparison cover?",
        options: ["All regions", "EMEA only"],
      },
    ],
  },
} as unknown as BotRequest;

/** A question in parts whose controls need more than an SE's room: the room grows to hold them whole. */
const LONG_PARTS_QUESTION = {
  ...SAMPLE_QUESTIONS[0],
  id: "look-parts-long",
  subject: "Three things before I start the pipeline comparison",
  message:
    "The comparison covers the last two quarters. A few deals closed early or changed owner, so I'd rather ask than guess.",
  options: null,
  question: {
    parts: [
      {
        header: "Renewals",
        question:
          "Should I include renewals, expansions and the two multi-year deals that closed early?",
        options: ["Yes, all of them", "Only renewals", "Leave them all out"],
      },
      { header: "Regions", question: "Which regions?" },
      {
        header: "Owner",
        question: "Who should get it?",
        options: ["Me", "The team"],
      },
    ],
  },
} as unknown as BotRequest;

const WHY_QUESTION = {
  id: "look-why",
  question: "Where should I book?",
  why: LIST_WORDS,
} as unknown as Question;

/**
 * The dock where the conversation screen puts it (app/conversation.tsx): straight on top of the message box, whose
 * top edge closes the card's open bottom.
 */
function DockInPlace({
  sample,
  request,
}: {
  sample: string;
  request: BotRequest;
}) {
  const paint = useChatPaint({
    id: "research",
    avatarSeed: "research",
    finish: null,
  });
  return (
    <View className="-mx-4">
      <GalleryDock sample={sample} requests={[request]} />
      <Composer
        look={{ paint: paint?.composer }}
        value=""
        onChangeText={() => {}}
        onSend={() => {}}
        placeholder="Message Research…"
      />
    </View>
  );
}

function WhyCard() {
  const answering = useAnswering({
    refreshApprovals: async () => undefined,
    refreshList: async () => undefined,
  });
  return (
    <View className="gap-1 rounded-xl border border-border bg-surface p-3">
      <QuestionCard
        question={WHY_QUESTION}
        botName="Research"
        answering={answering}
      />
    </View>
  );
}

type PartProps = {
  only?: string;
  title: string;
  redesign?: boolean;
  children: ReactNode;
};

export function DockLookGallery({
  only,
  Part,
}: {
  only?: string;
  Part: (props: PartProps) => ReactNode;
}) {
  return (
    <>
      <Part only={only} title="Dock look: list and bold" redesign>
        <View className="-mx-4 gap-4">
          <GalleryDock sample="look-list" requests={[LIST_QUESTION]} />
          <View className="px-4">
            <Message from="bot" text={LIST_WORDS} />
          </View>
        </View>
      </Part>
      <Part only={only} title="Dock look: why card" redesign>
        <WhyCard />
      </Part>
      <Part only={only} title="Dock look: long keep going" redesign>
        <View className="-mx-4">
          <GalleryDock sample="look-long" requests={[LONG_PAUSED]} />
        </View>
      </Part>
      <Part only={only} title="Dock look: approval break" redesign>
        <View className="-mx-4">
          <GalleryDock sample="look-break" requests={[BREAK_APPROVAL]} />
        </View>
      </Part>
      <Part only={only} title="Dock look: share with files" redesign>
        <View className="-mx-4">
          <GalleryDock sample="look-share-file" requests={[FILE_SHARE]} />
        </View>
      </Part>
      <Part only={only} title="Dock look: settings change" redesign>
        <View className="-mx-4">
          <GalleryDock sample="look-settings" requests={[SETTINGS_CHANGE]} />
        </View>
      </Part>
      <Part only={only} title="Dock look: two questions" redesign>
        <View className="-mx-4">
          <GalleryDock sample="look-two" requests={SAMPLE_QUESTIONS} />
        </View>
      </Part>
      <Part only={only} title="Dock look: parts" redesign>
        <View className="-mx-4">
          <GalleryDock sample="look-parts" requests={[PARTS_QUESTION]} />
        </View>
      </Part>
      <Part only={only} title="Dock look: parts, words" redesign>
        <DockInPlace sample="look-parts-words" request={WORDS_PARTS_QUESTION} />
      </Part>
      <Part only={only} title="Dock look: parts, long" redesign>
        <DockInPlace sample="look-parts-long" request={LONG_PARTS_QUESTION} />
      </Part>
      <Part only={only} title="Dock look: in place" redesign>
        <DockInPlace sample="look-place" request={PARTS_QUESTION} />
      </Part>
    </>
  );
}
