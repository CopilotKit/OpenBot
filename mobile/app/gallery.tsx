import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { type ReactNode, useEffect, useState } from "react";
import { View } from "react-native";
import { Uniwind, useUniwind } from "uniwind";
import { AppearanceHelpGallery } from "../src/account/appearance-help-gallery";
import { AccountAccessGallery } from "../src/account-access/gallery";
import type { CheckInItem } from "../src/api";
import type {
  ConversationMessage,
  ConversationWait,
  ModelChoiceInput,
} from "../src/api/generated/model";
import type { AppAccess } from "../src/app-access";
import {
  approvalCaption,
  approvalChoices,
  DECISION_WORDS,
  decisionLabel,
} from "../src/approval-words";
import { chatModelOptions } from "../src/chat-model";
import { ItemCard } from "../src/check-ins";
import { ChecksSample } from "../src/checks-gallery";
import {
  AccessLost,
  BotOrb,
  BotTile,
  Card,
  ChoiceList,
  Composer,
  ComputerWaitCard,
  ComputerWaitEnded,
  ConversationGone,
  ConversationRow,
  DecisionCard,
  EmptyState,
  Icon,
  IconButton,
  ListRow,
  Message,
  MessageDay,
  MessageEvent,
  MessageWorking,
  Monogram,
  Notice,
  PersonAvatar,
  RecipientChip,
  RefusalNotice,
  Row,
  RowGlyph,
  Rows,
  RunGuardNotice,
  ScrollScreen,
  SearchBar,
  SearchField,
  Section,
  Segmented,
  SheetTitle,
  SkipApprovalsLine,
  StepsLine,
  SwipeCard,
  SwipeRow,
  Text,
  Toggle,
} from "../src/components";
import {
  AppAccessCardPreview,
  TeamBotConsentCard,
} from "../src/components/app-access-card";
import { KeyFields, ProviderList } from "../src/connect-ai";
import { GalleryDock } from "../src/dock/gallery-dock";
import { DockLookGallery } from "../src/dock/look-gallery";
import {
  SAMPLE_APPROVAL,
  SAMPLE_PAUSED,
  SAMPLE_QUESTIONS,
} from "../src/dock/samples";
import { BotWordsGallery, BotWordsLine } from "../src/dock/words-gallery";
import {
  type Answer,
  DrawnCard,
  DrawnContext,
  type DrawnSetting,
  GALLERY_SAMPLES,
} from "../src/gallery";
import { PlanChipGallery } from "../src/home/plan-chip";
import { ShellGallery } from "../src/home/shell-gallery";
import {
  IconAlertCircle,
  IconBell,
  IconBook,
  IconBrain,
  IconCheck,
  IconEyeOff,
  IconMessages,
  IconPlayerPause,
  IconPlug,
  IconRadar,
  IconSettings,
  IconTool,
  IconTrash,
} from "../src/icons";
import { ImportGallery } from "../src/imports/gallery";
import { InboxGallery } from "../src/inbox/inbox-gallery";
import { REPLY_STOPPED } from "../src/live-run";
import { MainChatGallery } from "../src/main-chat/gallery";
import { JobEndedStrip, JobEndingLine } from "../src/main-chat/job-ended";
import {
  BotColorGallery,
  NewBotGallery,
  NewBotResourcesGallery,
} from "../src/new-bot-gallery";
import { NotificationBlockedView } from "../src/notification-blocked-view";
import { NotificationsGallery } from "../src/notification-gallery";
import { FINISH_SAMPLES } from "../src/orb-samples";
import {
  BotsTabGallery,
  HiddenBotsGallery,
} from "../src/personal-order/bots-gallery";
import { REDESIGN_OFF, type RedesignOffer } from "../src/redesign";
import { PHONE_PROVIDERS, startingForm } from "../src/setup";
// The new design's shared conversation (M7).
import { DriverBar } from "../src/shared-conversation/driver-bar";
import {
  BotFace,
  FacePile,
  PersonFace,
} from "../src/shared-conversation/faces";
import { MessageFiles } from "../src/shared-conversation/message-files";
import {
  AddPicker,
  PeopleSheetView,
} from "../src/shared-conversation/people-sheet";
import {
  BotLine,
  Faces,
  MembershipLine,
  MentionList,
  PersonLine,
  SharedHeading,
  NewDesign as SharedNewDesign,
  Waits,
} from "../src/shared-conversation/shared-conversation";
import { typingLine } from "../src/shared-conversation/words";
import { JOB_STOPPED_WORD } from "../src/shared-copy/job-end-words";
import type { MembershipEvent } from "../src/shared-copy/membership-words";
import { SubthreadsGallery } from "../src/subthreads/gallery";
import {
  OPTIONS_SHEET_SAMPLES,
  SubthreadMenusGallery,
} from "../src/subthreads/menu-gallery";
import { OptionsList } from "../src/subthreads/options-list";
import { SubthreadPeekGallery } from "../src/subthreads/peek-gallery";
import { SubthreadScopeGallery } from "../src/subthreads/scope-gallery";
import { RedesignPreview } from "../src/use-redesign";
import { Overview } from "./chief-of-staff";

/** The gallery's new-design orbs are drawn in the new design, signed in or not. */
const NEW_DESIGN: RedesignOffer = { ...REDESIGN_OFF, on: true };

// Sample Bots with no Bot record behind them, so no saved finish: every orb here passes finish null.
const BOTS = [
  { id: "research", name: "Research", seed: "research", finish: null },
  { id: "analyst", name: "Analyst", seed: "analyst", finish: null },
  { id: "engineer", name: "Engineer", seed: "engineer", finish: null },
  {
    id: "general-assistant",
    name: "General Assistant",
    seed: "general-assistant",
    finish: null,
  },
];

/** The shared conversation's sample Bot, as the server sends one: its seed and its saved finish. */
const SHARED_RESEARCH = {
  id: "research",
  name: "Research",
  avatarSeed: "research",
  finish: "sky",
};

const GALLERY_SKIP = { forBot: false, available: true, saving: false };

const GALLERY_MODELS = {
  source: "openai",
  default: "sol",
  models: [
    {
      id: "sol",
      label: "GPT-6.2-Sol",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    { id: "luna", label: "GPT-6.2-Luna" },
  ],
} satisfies Parameters<typeof chatModelOptions>[0];

const sampleOf = (name: string, variant = "") =>
  GALLERY_SAMPLES.find(
    (sample) => sample.name === name && sample.toolCallId.endsWith(variant),
  ) as (typeof GALLERY_SAMPLES)[number];

/** A paused run's card in every state, under the approval card it is held to. */
const PAUSED: {
  component: (typeof GALLERY_SAMPLES)[number];
  asked: "waiting" | "done";
  answer?: Answer;
}[] = [
  { component: sampleOf("askApproval"), asked: "waiting" },
  ...(["progressing", "found", "looping"] as const).map((verdict) => ({
    component: sampleOf("openbot_run_paused", verdict),
    asked: "waiting" as const,
  })),
  {
    component: {
      ...sampleOf("openbot_run_paused", "progressing"),
      toolCallId: "sample-paused-kept-going",
    },
    asked: "done",
    answer: { kind: "choice", choice: "keep_going" },
  },
  {
    component: {
      ...sampleOf("openbot_run_paused", "looping"),
      toolCallId: "sample-paused-stopped",
    },
    asked: "done",
    answer: { kind: "choice", choice: "stop" },
  },
  {
    component: {
      ...sampleOf("openbot_run_paused", "found"),
      toolCallId: "sample-paused-not-answered",
    },
    asked: "done",
  },
];

/**
 * The Bot cards' samples drawn as a conversation draws them: the activity report reads made-up figures
 * (never a real read), and the questions show one answer each.
 */
const CARDS: DrawnSetting = {
  arriving: new Set(),
  answers: new Map<string, Answer>([
    ["sample-askChoice", { kind: "choice", choice: "staging" }],
  ]),
  readReport: async () => ({
    allowed: true,
    data: {
      days: 7,
      rows: [
        { bot: "research", actions: 42 },
        { bot: "analyst", actions: 17 },
        { bot: "engineer", actions: 5 },
      ],
    },
  }),
  botName: (id) => BOTS.find((bot) => bot.id === id)?.name,
};

/** What a Chief of Staff's first look raises, made up: a Decision still open, an Action started, a note hidden. */
const GALLERY_ITEMS: CheckInItem[] = [
  {
    id: "sample-decision",
    botId: "chief-of-staff",
    title: "Reply to Acme about the renewal discount",
    detail:
      "Decision: Acme asked for 10% off the renewal. I drafted a reply that offers 5% for a two-year term.",
    checkInId: "sample",
    sourceRef: null,
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    sourceApp: "Gmail",
    sourceLink: "https://mail.google.com/",
    status: "open",
    createdAt: "2026-12-07T08:00:00.000Z",
    originBots: [
      { id: "research", name: "Research" },
      { id: "analyst", name: "Analyst" },
    ],
    feedback: null,
  },
  {
    id: "sample-action",
    botId: "chief-of-staff",
    title: "Move Thursday's design review",
    detail: "Action: Two of four people declined. Friday 10:00 works for all.",
    checkInId: "sample",
    sourceRef: null,
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    sourceApp: "Google Calendar",
    sourceLink: null,
    status: "started",
    createdAt: "2026-12-07T08:00:00.000Z",
    originBots: [{ id: "engineer", name: "Engineer" }],
    feedback: {
      verdict: "useful",
      reasons: [],
      ownWords: null,
      at: "2026-12-07T08:05:00.000Z",
    },
  },
  {
    id: "sample-information",
    botId: "chief-of-staff",
    title: "Q4 pipeline closed above target",
    detail:
      "For information: 112% of target, led by two late enterprise deals.",
    checkInId: "sample",
    sourceRef: null,
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    sourceApp: null,
    sourceLink: null,
    status: "dismissed",
    createdAt: "2026-12-07T08:00:00.000Z",
    originBots: [{ id: "analyst", name: "Analyst" }],
    feedback: null,
  },
];

/** A provider's page on Connect your AI: its fields as the person meets them, typed into here. */
function ProviderKeySample({ id }: { id: string }) {
  const provider = PHONE_PROVIDERS.find((one) => one.id === id) ?? null;
  const [form, setForm] = useState(() => startingForm(provider));
  if (!provider) return null;
  return (
    <View className="gap-4">
      <Text variant="heading" className="text-center text-xl">
        {provider.name}
      </Text>
      <KeyFields
        provider={provider}
        form={form}
        busy={false}
        onChange={setForm}
      />
    </View>
  );
}

/** One part of the gallery, shown unless `only` names another. */
function Part({
  only,
  title,
  redesign = false,
  children,
}: {
  only?: string;
  title: string;
  /** A part of the new design: drawn with the new design on (its finishes, its colours), signed in or not. */
  redesign?: boolean;
  children: ReactNode;
}) {
  if (only && !title.toLowerCase().startsWith(only.toLowerCase())) return null;
  return (
    <Section title={title}>
      {redesign ? (
        <RedesignPreview offer={NEW_DESIGN}>{children}</RedesignPreview>
      ) : (
        children
      )}
    </Section>
  );
}

/**
 * Every component in `src/components`, with sample content, in light and dark. Only in a
 * development build: open it at /gallery, or one part of it at /gallery?only=messages (add
 * &theme=dark for dark). Add a component here when you add it to the library.
 */
export default function Gallery() {
  const { theme } = useUniwind();
  // `/gallery?only=messages&theme=dark`: one part, in one theme, for a screenshot without scrolling.
  // `&bare=1` leaves out the header and the heading row, so a tall part (the dock on a short phone) fits one screenshot whole.
  const params = useLocalSearchParams<{
    only?: string;
    theme?: string;
    bare?: string;
  }>();
  useEffect(() => {
    if (params.theme === "light" || params.theme === "dark")
      Uniwind.setTheme(params.theme);
  }, [params.theme]);

  const [segment, setSegment] = useState<"conversations" | "settings">(
    "conversations",
  );
  const [on, setOn] = useState(true);
  const [choice, setChoice] = useState<"allow" | "ask" | "hand_off">("ask");
  const [draft, setDraft] = useState("");
  const [pinned, setPinned] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [modelChoice, setModelChoice] = useState<ModelChoiceInput>({
    model: null,
    effort: null,
  });
  const [query, setQuery] = useState("");
  if (!__DEV__) return <Redirect href="/" />;
  return (
    <View className="flex-1 bg-background">
      {params.bare === "1" ? (
        <Stack.Screen options={{ headerShown: false }} />
      ) : null}
      <ScrollScreen>
        {params.bare === "1" ? null : (
          <View className="flex-row items-center justify-between">
            <Text variant="title">Components</Text>
            <Button
              size="sm"
              variant="outline"
              onPress={() =>
                Uniwind.setTheme(theme === "dark" ? "light" : "dark")
              }
            >
              {theme === "dark" ? "Light" : "Dark"}
            </Button>
          </View>
        )}

        <Part only={params.only} title="Text">
          <View className="gap-1">
            <Text variant="title">Your chats</Text>
            <Text variant="heading">Settings for this Bot</Text>
            <Text variant="label">Find good pizza in San Francisco</Text>
            <Text>Your pizza analysis in San Francisco is complete.</Text>
            <Text tone="muted">Quieter text: descriptions, hints, times.</Text>
            <Text variant="caption" tone="muted">
              Today, 11:45 AM
            </Text>
          </View>
        </Part>

        <Part only={params.only} title="Weights, in the new design" redesign>
          {/* 560 between today's 500 and 600 faces, then as the design sets a Bot's name and Take over. */}
          <View className="gap-1">
            <Text className="font-medium text-[34px] leading-[44px]">
              Research 500
            </Text>
            <Text weight={560} className="text-[34px] leading-[44px]">
              Research 560
            </Text>
            <Text className="font-semibold text-[34px] leading-[44px]">
              Research 600
            </Text>
            <Text weight={560} className="text-[16px] tracking-[-0.022em]">
              Research
            </Text>
            <Text weight={560} className="text-[13px] tracking-[-0.012em]">
              Take over
            </Text>
          </View>
        </Part>

        <Part only={params.only} title="Bot orbs">
          <View className="gap-4">
            {/* The new design: every finish, one each, as a Bot saved in it is drawn. */}
            <RedesignPreview offer={NEW_DESIGN}>
              <View className="gap-4">
                <View className="flex-row flex-wrap items-center gap-3">
                  {FINISH_SAMPLES.map((sample) => (
                    <BotOrb
                      key={sample.finish}
                      finish={sample.finish}
                      seed={sample.seed}
                      name={sample.name}
                      size={64}
                    />
                  ))}
                </View>
                <View className="flex-row flex-wrap items-center gap-3">
                  {FINISH_SAMPLES.map((sample) => (
                    <BotOrb
                      key={sample.finish}
                      finish={sample.finish}
                      seed={sample.seed}
                      name={sample.name}
                      size={28}
                    />
                  ))}
                </View>
                {/* A Bot at work breathes; its finish stays its own. */}
                <View className="flex-row items-center gap-3">
                  <BotOrb
                    finish={FINISH_SAMPLES[0].finish}
                    seed={FINISH_SAMPLES[0].seed}
                    name={`${FINISH_SAMPLES[0].name}, working`}
                    size={28}
                    state="working"
                  />
                  <Text variant="caption" tone="muted">
                    Working
                  </Text>
                </View>
              </View>
            </RedesignPreview>
          </View>
        </Part>

        <Part only={params.only} title="New Bot (new design)">
          <RedesignPreview offer={NEW_DESIGN}>
            <NewBotGallery />
          </RedesignPreview>
        </Part>

        <Part
          only={params.only}
          title="New Bot's Connectors & computer (new design)"
        >
          <RedesignPreview offer={NEW_DESIGN}>
            <NewBotResourcesGallery />
          </RedesignPreview>
        </Part>

        <Part only={params.only} title="Orb color on a Bot's page (new design)">
          <RedesignPreview offer={NEW_DESIGN}>
            <BotColorGallery />
          </RedesignPreview>
        </Part>

        <Part only={params.only} title="Buttons">
          <View className="gap-2">
            <Button>New Bot</Button>
            <Button variant="outline">Sign in with Google</Button>
            <Button variant="secondary">Older chats</Button>
            <Button variant="ghost">Your account</Button>
            <Button variant="danger">Delete</Button>
            <View className="flex-row gap-2">
              <IconButton icon={IconSettings} label="Settings" />
              <IconButton
                icon={IconSettings}
                label="Settings"
                variant="outline"
              />
              <IconButton
                icon={IconSettings}
                label="Settings"
                variant="primary"
              />
              <IconButton icon={IconSettings} label="Settings" disabled />
            </View>
          </View>
        </Part>

        <Part only={params.only} title="Segmented">
          <Segmented
            label="What to show"
            options={[
              { value: "conversations", label: "Chats" },
              { value: "settings", label: "Settings" },
            ]}
            value={segment}
            onChange={setSegment}
          />
        </Part>

        <Part only={params.only} title="Rows">
          <Rows>
            <Row
              icon={IconPlayerPause}
              title="Active"
              description="It works on its routines and follow-ups for you."
              trailing={
                <Toggle value={on} onValueChange={setOn} label="Active" />
              }
            />
            <Row
              icon={IconBell}
              title="Notifications"
              description="Everything"
              onPress={() => {}}
            />
            <Row
              icon={IconBrain}
              title="Memory"
              description="Nothing yet"
              onPress={() => {}}
            />
            <Row
              icon={IconBook}
              title="Skills"
              description="2 skills"
              onPress={() => {}}
            />
            <Row
              icon={IconPlug}
              title="Connectors"
              description="1 connector"
              onPress={() => {}}
            />
            <Row title="Sign out" tone="danger" onPress={() => {}} />
          </Rows>
        </Part>

        <Part only={params.only} title="Choice list">
          <ChoiceList
            label="What a Bot does with gmail/send_email"
            options={[
              { value: "allow", label: "Take action without asking" },
              { value: "ask", label: "Ask before taking action" },
              { value: "hand_off", label: "Hand off to you" },
            ]}
            value={choice}
            onChange={setChoice}
          />
        </Part>

        <Part only={params.only} title="AI providers">
          <ProviderList onChoose={() => {}} />
        </Part>

        <Part only={params.only} title="Every AI provider">
          {/* Starts open: the provider Bots use is behind Show more. */}
          <ProviderList using="bedrock" onChoose={() => {}} />
        </Part>

        <Part only={params.only} title="Amazon Bedrock's key">
          <ProviderKeySample id="bedrock" />
        </Part>

        <Part only={params.only} title="LiteLLM's key">
          <ProviderKeySample id="litellm" />
        </Part>

        <Part only={params.only} title="Cards">
          <Card>
            <Text variant="label" className="font-semibold">
              Reply to Dana about the renewal
            </Text>
            <Text>Her contract ends Friday.</Text>
            <Text variant="caption" tone="muted">
              Juno · From gmail
            </Text>
          </Card>
          <Card highlighted>
            <Text variant="label" className="font-semibold">
              The one a notification opened
            </Text>
          </Card>
        </Part>

        <Part only={params.only} title="Search field">
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder="Search chats"
          />
        </Part>

        <Part only={params.only} title="Chat rows">
          <View className="-mx-4">
            <ConversationRow
              name="Pizza in San Francisco"
              bots={[BOTS[0]]}
              lastMessage="Your pizza analysis in San Francisco is complete! Would you like me to find…"
              when="11:45 AM"
              unread
              onPress={() => {}}
            />
            <ConversationRow
              name="New pizzeria"
              bots={[BOTS[0], BOTS[1]]}
              lastMessage="We just found good places to put up your new pizzeria. Here are the options."
              when="Yesterday"
              working
              onPress={() => {}}
            />
            <ConversationRow
              name="Mobile app"
              bots={[BOTS[2]]}
              lastMessage="I just finished up the mobile app, what would you like me to tackle next?"
              when="Nov 23"
              pinned={pinned}
              onSetPinned={setPinned}
              onPress={() => {}}
            />
          </View>
        </Part>

        <Part only={params.only} title="Bot rows">
          <View className="-mx-4">
            <BotTile
              finish={null}
              name="Research"
              seed="research"
              title="Finds things out, reads the sources, and writes up what it found with links."
              onPress={() => {}}
            />
            <BotTile
              finish={null}
              name="Analyst"
              seed="analyst"
              onPress={() => {}}
            />
          </View>
        </Part>
        <Part only={params.only} title="Bots tab (new design)" redesign>
          <BotsTabGallery />
        </Part>
        <Part
          only={params.only}
          title="Hidden Bots, at the foot of the Bots tab"
        >
          <RedesignPreview offer={NEW_DESIGN}>
            <HiddenBotsGallery />
          </RedesignPreview>
        </Part>
        <Part only={params.only} title="Plan chip, in Home's header">
          <RedesignPreview offer={NEW_DESIGN}>
            <PlanChipGallery />
          </RedesignPreview>
        </Part>
        <Part only={params.only} title="Subthreads, in the new design" redesign>
          <SubthreadsGallery />
        </Part>
        <Part
          only={params.only}
          title="Subthreads by Bot, in the new design"
          redesign
        >
          <SubthreadScopeGallery />
        </Part>
        <Part only={params.only} title="Subthread menus" redesign>
          <SubthreadMenusGallery />
        </Part>
        <Part only={params.only} title="Chat menus" redesign>
          <SubthreadMenusGallery bars />
        </Part>
        {OPTIONS_SHEET_SAMPLES.map((sample) => (
          <Part
            key={sample.kind}
            only={params.only}
            title={`All subthread options, ${sample.kind}`}
            redesign
          >
            <OptionsList
              label={sample.label}
              rows={sample.rows}
              onPress={() => {}}
            />
          </Part>
        ))}
        <Part
          only={params.only}
          title="Subthread preview, in the new design"
          redesign
        >
          <SubthreadPeekGallery />
        </Part>
        <Part only={params.only} title="A list's rows, to the screen's edges">
          <View className="-mx-4">
            <ListRow
              leading={<Monogram name="Acme" />}
              title="Acme"
              description="You're working here"
              trailing={<Icon icon={IconCheck} size={20} />}
            />
            <SwipeRow
              action={{
                label: "Delete Hill Climbing",
                icon: IconTrash,
                tone: "danger",
                onPress: () => {},
              }}
            >
              <ListRow
                leading={<Monogram name="Hill Climbing" />}
                title="Hill Climbing"
                description="Swipe it to the left"
                onPress={() => {}}
              />
            </SwipeRow>
            <SwipeCard
              actions={[
                { name: "work", label: "Work on it", onPress: () => {} },
              ]}
              dismiss={{ label: "Hide", icon: IconEyeOff, onSwipe: () => {} }}
            >
              <ListRow
                leading={<RowGlyph icon={IconRadar} />}
                title="Reply to Acme about the renewal"
                description="Swipe it left to hide it"
              />
            </SwipeCard>
            <ListRow
              leading={<RowGlyph icon={IconBell} />}
              title="Notifications"
              description="Get told when a Bot finishes or needs your input."
              onPress={() => {}}
              chevron
            />
          </View>
        </Part>

        <Part only={params.only} title="Messages">
          <View className="gap-3">
            <MessageDay label="November 23, 10:45 AM" />
            <Message
              from="person"
              text="Could you please find the best pizza places in San Francisco?"
            />
            <Message
              from="bot"
              text="Of course, starting that right now. I'll report back once I'm done."
            />
            <Message
              from="bot"
              text="I need to use the internet to research this. Is it okay if I use my computer?"
            />
            <MessageEvent text="You approved computer use." />
            <MessageEvent icon={IconTool} text="Used 3 tools." />
            <MessageDay label="Today, 11:45 AM" />
            <Message
              from="bot"
              text={
                "**Pizza shortlist**\n\n- North Beach for a classic slice\n- Mission District for sourdough"
              }
            />
            <Message from="person" text="Sending…" pending />
            <MessageWorking
              finish={null}
              seed="research"
              name="Research"
              label="Working…"
            />
            <Notice
              tone="warning"
              message="Waiting for your approval to pay $24.00 on tonys.com."
              action={
                <Button size="sm" variant="outline" className="self-start">
                  Review
                </Button>
              }
            />
            <MessageEvent
              icon={IconAlertCircle}
              tone="danger"
              text={REPLY_STOPPED}
            />
          </View>
        </Part>

        {/* A subthread whose job the person stopped (src/main-chat/job-ended.tsx): then after they wrote again. */}
        <Part only={params.only} title="Ended job" redesign>
          <View className="gap-5">
            <Message from="person" text="List the home folder" />
            <StepsLine
              steps={[
                {
                  label: "Running a command, stopped",
                  detail: "ls ~",
                  kind: "command",
                  outcome: "interrupted",
                },
              ]}
            />
            <JobEndingLine text="Stopped, as you asked. It hadn't finished a step yet." />
            <JobEndedStrip
              end="stopped"
              label={JOB_STOPPED_WORD}
              bot={{ name: "General Assistant", seed: "general", finish: null }}
            />
            <MessageDay label="After writing again" />
            <JobEndingLine text="Stopped, as you asked. It hadn't finished a step yet." />
            <Message from="person" text="Try the desktop folder instead" />
            <Message from="bot" text="Your desktop has 3 items." />
          </View>
        </Part>

        <Part only={params.only} title="Pictures from the web">
          {/* A Bot's reply naming pictures on other websites: each held until Show image. */}
          <View className="gap-3">
            <Message
              from="bot"
              text={[
                "Here is the quarter, with the chart.",
                "",
                "![Revenue chart](https://picsum.photos/seed/openbot/600/300)",
                "",
                "The ![logo](https://picsum.photos/seed/logo/48/48) team signed on Monday.",
              ].join("\n")}
            />
          </View>
        </Part>

        <Part only={params.only} title="Conversation cards">
          {/* As the web app's transcript draws them: the same words, the same presses. */}
          <View className="gap-4">
            <Message
              from="person"
              text="Can you pull the pages I edited this week?"
              sender="Priya Raman"
            />
            <Message from="person" text="And the meeting notes too." />
            <RefusalNotice said="You've used this month's AI. Add a card to keep going." />
            {/* OpenBot's note on a run it stopped: Continue on the last word, nothing on an older one. */}
            <RunGuardNotice
              text="The Bot reached its limit for one run. What it got done is above. To finish the rest, reply here and it carries on where it stopped."
              onContinue={() => {}}
            />
            <RunGuardNotice text="OpenBot stopped this run after 100 steps, the most a run takes when nobody is watching. What the Bot got done is above. To finish the rest, reply here and it carries on where it stopped." />
            <StepsLine
              steps={[
                {
                  label: "Blocked: Send email",
                  kind: "connector",
                  outcome: "refused",
                  reason: "Sending email is turned off for this Bot.",
                },
              ]}
            />
            <StepsLine
              steps={[
                {
                  label: "Search the web",
                  detail: "Notion API changes",
                  kind: "search",
                },
                {
                  label: "Read web pages, didn't work",
                  detail: "developers.notion.com",
                  kind: "fetch",
                  outcome: "failed",
                },
              ]}
            />
            {GALLERY_CARDS.map((card) => (
              <AppAccessCardPreview
                key={card.key}
                access={card.access}
                prompt={card.prompt}
                setting={card.setting}
                continues={card.continues}
              />
            ))}
            <TeamBotConsentCard
              botId=""
              serverId="composio-gmail"
              message="Sales Assistant wants to use your own Gmail account to send this."
            />
            <DecisionCard
              title="Send an email to the design team"
              caption="Sending email asks first in this organization."
              options={approvalChoices(GALLERY_APPROVAL).map((choice) => ({
                value: choice,
                label: decisionLabel(GALLERY_APPROVAL, choice),
                description: DECISION_WORDS[choice].description,
              }))}
              onSubmit={() => {}}
            />
            <DecisionCard
              title="Pay the invoice on vendor.example"
              caption={approvalCaption(GALLERY_HAND_OFF)}
              options={approvalChoices(GALLERY_HAND_OFF).map((choice) => ({
                value: choice,
                label: decisionLabel(GALLERY_HAND_OFF, choice),
                description: DECISION_WORDS[choice].description,
              }))}
              onSubmit={() => {}}
            />
            {/* A Bot's computer waiting on the person: open, held, and what came of it under its step. */}
            <ComputerWaitCard
              botName="Payroll Helper"
              reason="This site presented a Cloudflare security challenge. Take control and complete the check, then hand control back."
              holding={false}
              onTakeControl={() => {}}
              onCancel={() => {}}
            />
            <ComputerWaitCard
              botName="Payroll Helper"
              reason="This site presented a Cloudflare security challenge. Take control and complete the check, then hand control back."
              holding
            />
            <ComputerWaitEnded
              title="Taken over and handed back"
              done
              reason="This site presented a Cloudflare security challenge."
            />
            <ComputerWaitEnded
              title="Nobody took over in time"
              done={false}
              reason="This site presented a Cloudflare security challenge."
            />
          </View>
        </Part>

        <Part only={params.only} title="Proactivity cards">
          {/* A Chief of Staff's first look ends in these: open, then what became of each, as on the web app. */}
          <View className="gap-4">
            <MessageEvent
              icon={IconRadar}
              text="Looking across your connectors and Bots for what needs your input."
            />
            {GALLERY_ITEMS.map((item) => (
              <ItemCard key={item.id} item={item} botName="Operations" />
            ))}
          </View>
        </Part>

        <Part only={params.only} title="A Bot's Markdown">
          <Message
            from="bot"
            text={[
              "## Three picks",
              "",
              "1. **Tony's** in North Beach, *the* classic: $24 a pie",
              "2. **Golden Boy**, by the slice, cash only",
              "3. ~~Delfina~~ closed on Mondays",
              "",
              "- [x] Checked the hours",
              "- [ ] Booked a table",
              "",
              "> Get there before 6, the line is long.",
              "",
              "Run `pizza --near me` or see the [restaurant shortlist and booking notes](https://docs.google.com/document/d/gallery/edit).",
              "",
              "```",
              '{ "open": "5pm", "close": "11pm" }',
              "```",
            ].join("\n")}
          />
        </Part>

        <Part only={params.only} title="Bot cards">
          <DrawnContext.Provider value={CARDS}>
            <View className="gap-3">
              {GALLERY_SAMPLES.map((component) => (
                <DrawnCard
                  key={component.toolCallId}
                  component={component}
                  asked={component.name === "askApproval" ? "waiting" : "done"}
                />
              ))}
            </View>
          </DrawnContext.Provider>
        </Part>

        <Part only={params.only} title="Paused runs">
          {/* A run paused at its limit, in each state, under a Bot's approval card waiting, to hold it to. */}
          <View className="gap-3">
            {PAUSED.map(({ component, asked, answer }) => (
              <DrawnContext.Provider
                key={component.toolCallId}
                value={{
                  ...CARDS,
                  answers: new Map(
                    answer ? [[component.toolCallId, answer]] : [],
                  ),
                }}
              >
                <DrawnCard component={component} asked={asked} />
              </DrawnContext.Provider>
            ))}
          </View>
        </Part>

        <Part only={params.only} title="Decision dock" redesign>
          {/* The dock above the message box, on sample requests: tap through its pager, list, fold and reply. */}
          <View className="-mx-4 gap-4">
            <GalleryDock sample="approval" requests={[SAMPLE_APPROVAL]} />
            <GalleryDock sample="questions" requests={SAMPLE_QUESTIONS} />
            <GalleryDock sample="paused" requests={[SAMPLE_PAUSED]} />
          </View>
        </Part>
        <DockLookGallery only={params.only} Part={Part} />

        {/* A Bot's words that hold bold and a list, in each card that shows them: drawn as the chat draws them. */}
        <Part only={params.only} title="Bot words, dock question" redesign>
          <BotWordsGallery show="question" />
        </Part>
        <Part only={params.only} title="Bot words, full question" redesign>
          <BotWordsGallery show="full" />
        </Part>
        <Part only={params.only} title="Bot words, approval" redesign>
          <BotWordsGallery show="approval" />
        </Part>
        <Part only={params.only} title="Bot words, computer" redesign>
          <BotWordsGallery show="computer" />
        </Part>
        <Part only={params.only} title="Bot words, one line" redesign>
          <BotWordsLine />
        </Part>

        <Part only={params.only} title="Sheet title (Android)">
          <SheetTitle title="New chat" />
        </Part>

        <Part only={params.only} title="Message box">
          <Composer
            value={draft}
            onChangeText={setDraft}
            onSend={() => setDraft("")}
            onAttach={() => {}}
            models={{
              ...chatModelOptions(GALLERY_MODELS, modelChoice),
              onPick: setModelChoice,
            }}
            skip={{ ...GALLERY_SKIP, on: skipping, change: setSkipping }}
            onSpeak={() => {}}
            placeholder="Message Research"
          />
          <SkipApprovalsLine
            skip={{ ...GALLERY_SKIP, on: true, change: () => {} }}
          />
          <SkipApprovalsLine
            skip={{
              ...GALLERY_SKIP,
              on: true,
              forBot: true,
              change: () => {},
            }}
          />
          <Composer
            value=""
            onChangeText={() => {}}
            onSend={() => {}}
            stop={{ onStop: () => {} }}
            placeholder="Message Research"
          />
        </Part>

        <Part only={params.only} title="Stop while the Bot waits" redesign>
          {/* A question waits on the person and no run is going: the box offers Stop, not only an answer. */}
          <View className="-mx-4 gap-2">
            <GalleryDock sample="questions" requests={SAMPLE_QUESTIONS} />
            <View className="px-4">
              <Composer
                look={{}}
                value=""
                onChangeText={() => {}}
                onSend={() => {}}
                stop={{ onStop: () => {}, label: "Stop the Bot" }}
                placeholder="Message Research…"
                label="Message Research"
              />
            </View>
          </View>
        </Part>

        <Part only={params.only} title="Main chat (new design)" redesign>
          <MainChatGallery />
        </Part>

        <Part only={params.only} title="Notices">
          <View className="gap-2">
            <Notice message="Couldn't load your chats. Try again in a moment." />
            <Notice
              tone="warning"
              message="Your sign-in needs renewing before you can do that."
            />
            <Notice
              tone="info"
              message="This chat has ended. Start a new one from the Bot's page."
            />
          </View>
        </Part>

        <Part only={params.only} title="People">
          <View className="flex-row gap-3">
            <PersonAvatar name="Tyler Slaton" />
            <PersonAvatar name="someone@example.com" />
          </View>
        </Part>

        <Part only={params.only} title="A shared conversation's people">
          <View className="gap-3">
            <Rows>
              <Row
                leading={<PersonAvatar name="Ada Lovelace" size={32} />}
                title="You"
                description="Started this conversation"
              />
              <Row
                leading={<PersonAvatar name="Grace Hopper" size={32} />}
                title="Grace Hopper"
                description="grace@example.com"
                trailing={
                  <Button size="sm" variant="secondary">
                    Remove
                  </Button>
                }
              />
              <Row
                leading={<PersonAvatar name="Lin Chen" size={32} />}
                title="Lin Chen"
                description="Adding…"
              />
              <Row
                leading={
                  <BotOrb
                    finish="sky"
                    seed="research"
                    name="Research"
                    size={32}
                  />
                }
                title="Research"
                description="Bot"
                trailing={
                  <Button size="sm" variant="secondary">
                    Remove
                  </Button>
                }
              />
            </Rows>
            <Text variant="caption" tone="muted" className="px-1">
              Grace Hopper was added.
            </Text>
          </View>
        </Part>

        <Part only={params.only} title="To: in New chat">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text tone="muted" className="mr-1 text-sm">
              To:
            </Text>
            <RecipientChip
              leading={
                <BotOrb
                  finish="sky"
                  seed="research"
                  name="Research"
                  size={20}
                />
              }
              name="Research"
              onRemove={() => {}}
            />
            <RecipientChip
              leading={<PersonAvatar name="Grace Hopper" size={20} />}
              name="Grace Hopper"
              onRemove={() => {}}
            />
            <RecipientChip
              leading={<PersonAvatar name="someone@example.com" size={20} />}
              name="someone.with.a.long.address@example.com"
              onRemove={() => {}}
            />
          </View>
        </Part>

        <Part only={params.only} title="Empty state">
          <EmptyState
            icon={IconMessages}
            title="No chats yet"
            description="Start one with the + button."
            action={<Button size="sm">New chat</Button>}
          />
        </Part>

        <Part only={params.only} title="Deleted conversation">
          <ConversationGone onBack={() => {}} />
        </Part>

        <Part only={params.only} title="Notification not opened">
          <NotificationBlockedView
            why="not-member"
            onTryAgain={() => {}}
            onHome={() => {}}
          />
          <NotificationBlockedView
            why="unverified"
            onTryAgain={() => {}}
            onHome={() => {}}
          />
        </Part>

        <Part only={params.only} title="Shared access lost">
          <AccessLost onBack={() => {}} />
        </Part>

        {/* The new design's shared conversation (M7): faces, who drives, the People sheet and its add sheet. */}
        <Part only={params.only} title="Shared, new design" redesign>
          <View className="gap-5">
            <View className="flex-row items-center gap-3">
              <PersonFace name="Ada Lovelace" />
              <BotFace bot={SHARED_RESEARCH} />
              <FacePile
                bots={[
                  SHARED_RESEARCH,
                  {
                    id: "analyst",
                    name: "Analyst",
                    avatarSeed: "analyst",
                    finish: "mint",
                  },
                ]}
                people={[
                  { id: "ada", name: "Ada Lovelace" },
                  { id: "grace", name: "Grace Hopper" },
                ]}
              />
            </View>
            {(
              ["bot", "person", "taking", "someoneElse", "checking"] as const
            ).map((state) => (
              <DriverBar
                key={state}
                state={state}
                bot={SHARED_RESEARCH}
                person="Grace Hopper"
                onTakeOver={() => {}}
                onRefresh={() => {}}
              />
            ))}
            <MessageFiles
              files={[
                { id: "f1", name: "Q4 pipeline.csv", size: "48 KB" },
                { id: "f2", name: "Board deck.pdf", size: "2.4 MB" },
              ]}
            />
            <PeopleSheetView
              people={[
                {
                  id: "me",
                  title: "You",
                  face: "Ada Lovelace",
                  line: "Owner",
                  action: null,
                  busy: false,
                },
                {
                  id: "grace",
                  title: "Grace Hopper",
                  face: "Grace Hopper",
                  action: "Remove",
                  busy: false,
                  onAction: () => {},
                  onMakeOwner: () => {},
                  onPress: () => {},
                },
                {
                  id: "linus",
                  title: "linus@example.com",
                  face: "linus@example.com",
                  line: "Hasn't signed in yet",
                  action: "Remove",
                  busy: false,
                  onAction: () => {},
                },
              ]}
              bots={[
                {
                  bot: { id: "research", name: "Research" },
                  busy: false,
                  onPress: () => {},
                  onRemove: () => {},
                },
                {
                  bot: { id: "analyst", name: "Analyst" },
                  busy: false,
                  onPress: () => {},
                },
              ]}
              onAddSomeone={() => {}}
              onAddBot={() => {}}
            />
            {/* Make owner: after Ada handed it to Grace (Ada now leaves, Grace owns it), and refused. */}
            <PeopleSheetView
              said="Grace Hopper is the owner now."
              people={[
                {
                  id: "me",
                  title: "You",
                  face: "Ada Lovelace",
                  action: "Leave",
                  busy: false,
                  onAction: () => {},
                },
                {
                  id: "grace",
                  title: "Grace Hopper",
                  face: "Grace Hopper",
                  line: "Owner",
                  action: null,
                  busy: false,
                  onPress: () => {},
                },
              ]}
              bots={[
                {
                  bot: { id: "research", name: "Research" },
                  busy: false,
                  onPress: () => {},
                },
              ]}
              onAddSomeone={() => {}}
            />
            <PeopleSheetView
              failure="Only the owner of this conversation can make someone else the owner."
              people={[
                {
                  id: "me",
                  title: "You",
                  face: "Ada Lovelace",
                  line: "Owner",
                  action: null,
                  busy: false,
                },
                {
                  id: "grace",
                  title: "Grace Hopper",
                  face: "Grace Hopper",
                  action: "Remove",
                  busy: false,
                  onAction: () => {},
                  onMakeOwner: () => {},
                },
              ]}
              bots={[]}
            />
            <AddPicker
              title="Add someone"
              copy="New members can see the whole conversation."
              typed=""
              onType={() => {}}
              choices={[
                {
                  id: "grace",
                  title: "Grace Hopper",
                  line: "grace@example.com",
                  why: null,
                  face: <PersonFace name="Grace Hopper" />,
                },
                {
                  id: "linus",
                  title: "Linus Torvalds",
                  line: "linus@example.com",
                  why: "In this conversation",
                  face: <PersonFace name="Linus Torvalds" />,
                },
              ]}
              picked={new Set(["grace"])}
              onToggle={() => {}}
              onCancel={() => {}}
              onAdd={() => {}}
            />
          </View>
        </Part>

        <Part only={params.only} title="Shared lines">
          <View className="items-center">
            <SharedHeading
              title="Launch plan"
              bots={SHARED_BOTS}
              working
              onPress={() => {}}
            />
          </View>
          <View className="gap-5">
            <MembershipLine run={SHARED_ADDED} names={SHARED_NAMES} />
            <PersonLine line={SHARED_LINES.ada} names={SHARED_NAMES} />
            <BotLine
              line={SHARED_LINES.planner}
              bot={SHARED_BOTS[0]}
              names={SHARED_NAMES}
              reply={undefined}
              stopping={false}
              onStop={() => {}}
            />
            <PersonLine line={SHARED_LINES.mine} names={SHARED_NAMES} />
            <BotLine
              line={SHARED_LINES.running}
              bot={SHARED_BOTS[0]}
              names={SHARED_NAMES}
              reply={undefined}
              stopping={false}
              onStop={() => {}}
            />
            <BotLine
              line={SHARED_LINES.stopped}
              bot={SHARED_BOTS[0]}
              names={SHARED_NAMES}
              reply={undefined}
              stopping={false}
              onStop={() => {}}
            />
          </View>
        </Part>

        {/* Who left and Bots others brought in, named and drawn as the server says (../src/conversation-names.ts). */}
        <Part only={params.only} title="Names of who left" redesign>
          <SharedNewDesign.Provider value>
            <View className="gap-5">
              <MembershipLine run={FORMER_LEFT} names={FORMER_NAMES} />
              <PersonLine line={FORMER_LINES.lin} names={FORMER_NAMES} />
              <BotLine
                line={FORMER_LINES.forecaster}
                bot={FORMER_BOTS.forecaster}
                names={FORMER_NAMES}
                reply={undefined}
                stopping={false}
                onStop={() => {}}
              />
              <BotLine
                line={FORMER_LINES.archivist}
                bot={FORMER_BOTS.archivist}
                names={FORMER_NAMES}
                reply={undefined}
                stopping={false}
                onStop={() => {}}
              />
              <PersonLine line={FORMER_LINES.deleted} names={FORMER_NAMES} />
              <PersonLine line={FORMER_LINES.unknown} names={FORMER_NAMES} />
            </View>
          </SharedNewDesign.Provider>
        </Part>

        <Part only={params.only} title="Shared box">
          <Waits
            waits={SHARED_WAITS}
            me="p_me"
            names={SHARED_NAMES}
            onDecide={() => {}}
          />
          <Text variant="caption" tone="muted" className="px-2">
            {typingLine(["Ada Lovelace"])}
          </Text>
          <MentionList
            choices={[
              { kind: "bot", id: "b_plan", name: "Planner" },
              { kind: "person", id: "p_ada", name: "Ada Lovelace" },
              { kind: "person", id: "p_grace", name: "Grace Hopper" },
            ]}
            bots={SHARED_BOTS}
            onPick={() => {}}
          />
          <Faces
            bots={SHARED_BOTS}
            people={[
              { id: "p_ada", name: "Ada Lovelace" },
              { id: "p_grace", name: "Grace Hopper" },
            ]}
            size={56}
          />
        </Part>
        {/* The new design's shell: Home and Account (src/home/shell-gallery.tsx). */}
        <ShellGallery only={params.only} Part={Part} />

        <Part only={params.only} title="Inbox" redesign>
          <InboxGallery />
        </Part>

        {/* Checks across Bots, new design: the screen's own page on a sample (src/checks-gallery.tsx). */}
        <Part only={params.only} title="Checks across Bots">
          <ChecksSample>{(props) => <Overview {...props} />}</ChecksSample>
        </Part>

        <AppearanceHelpGallery only={params.only} Part={Part} />

        {/* Import, from Account in the new design (src/imports/gallery.tsx). */}
        <Part only={params.only} title="Import">
          <ImportGallery />
        </Part>

        {/* Account access, new design (src/account-access/gallery.tsx). */}
        <Part only={params.only} title="Account access">
          <AccountAccessGallery />
        </Part>

        {/* Notifications, new design (src/notification-gallery.tsx). */}
        <Part only={params.only} title="Notifications, new design">
          <NotificationsGallery />
        </Part>
      </ScrollScreen>
      <SearchBar
        value={query}
        onChange={setQuery}
        placeholder="Search chats"
        newLabel="New chat"
        onNew={() => {}}
      />
    </View>
  );
}

/** An app in each state the conversation's card draws, for the gallery's "Conversation cards". */
const GALLERY_APP: AppAccess = {
  key: "composio-gmail",
  displayName: "Gmail",
  logo: null,
  source: "catalogue",
  account: "personal",
  connect: "consent",
  state: "not_connected",
  unavailable: null,
  cannotConnect: null,
  accountHolder: "you",
  asksFirst: false,
  granted: false,
  ownerGrants: "any",
  givenByOwner: false,
  needsConnect: false,
  connectedAt: null,
  requestKind: null,
  request: null,
  restrictedBy: null,
};
const GALLERY_PROMPT = {
  serverId: "composio-gmail",
  title: "Gmail",
  message: "",
  reason: "connect" as const,
};
const GALLERY_SETTING = {
  bot: "Operations",
  edition: "team" as const,
  admin: false,
  admins: [{ name: "Priya Raman", email: "priya@northwind.test" }],
  open: null,
  ownerless: false,
};
const GALLERY_CARDS = [
  {
    key: "connect",
    access: GALLERY_APP,
    prompt: GALLERY_PROMPT,
    setting: GALLERY_SETTING,
  },
  {
    key: "allow",
    access: {
      ...GALLERY_APP,
      state: "owner_grantable" as const,
      needsConnect: true,
    },
    prompt: GALLERY_PROMPT,
    setting: GALLERY_SETTING,
  },
  {
    key: "request",
    access: {
      ...GALLERY_APP,
      key: "notion",
      displayName: "Notion",
      state: "not_granted" as const,
      requestKind: "grant" as const,
      restrictedBy: "app_admins_only",
    },
    prompt: {
      ...GALLERY_PROMPT,
      serverId: "notion",
      title: "Notion",
      reason: "access" as const,
      blocked: true,
    },
    setting: GALLERY_SETTING,
  },
  {
    key: "requested",
    access: {
      ...GALLERY_APP,
      key: "notion",
      displayName: "Notion",
      state: "not_granted" as const,
      requestKind: "grant" as const,
      request: {
        id: "q1",
        kind: "grant" as const,
        createdAt: "2026-12-02T10:00:00.000Z",
      },
      restrictedBy: "app_admins_only",
    },
    prompt: {
      ...GALLERY_PROMPT,
      serverId: "notion",
      title: "Notion",
      reason: "access" as const,
      blocked: true,
    },
    setting: GALLERY_SETTING,
  },
  {
    key: "give",
    access: {
      ...GALLERY_APP,
      key: "notion",
      displayName: "Notion",
      state: "disabled" as const,
      unavailable: "absent" as const,
    },
    prompt: { ...GALLERY_PROMPT, serverId: "notion", title: "Notion" },
    setting: { ...GALLERY_SETTING, admin: true },
  },
  {
    key: "ready",
    access: { ...GALLERY_APP, state: "ready" as const },
    prompt: GALLERY_PROMPT,
    setting: GALLERY_SETTING,
    continues: true,
  },
];
const GALLERY_APPROVAL = {
  botId: "b1",
  toolRef: "mcp__composio-gmail__GMAIL_SEND_EMAIL",
  scope: "mcp__composio-gmail__GMAIL_SEND_EMAIL",
  policy: { source: "rule" },
};
const GALLERY_HAND_OFF = {
  ...GALLERY_APPROVAL,
  policy: { source: "rule", behaviour: "hand_off" },
};

/** A shared conversation's lines, as the person "p_me" reads them, with Ada and Grace and the Bot Planner. */
const SHARED_BOTS = [
  { id: "b_plan", name: "Planner", seed: "planner", finish: null },
];
const SHARED_NAMES = {
  me: "p_me",
  people: new Map([
    ["p_me", "You"],
    ["p_ada", "Ada Lovelace"],
    ["p_grace", "Grace Hopper"],
  ]),
  bots: new Map([["b_plan", "Planner"]]),
};
const sharedLine = (
  line: Partial<ConversationMessage> & { id: string },
): ConversationMessage => ({
  role: "person",
  personId: null,
  botId: null,
  text: "",
  status: "completed",
  createdAt: "2026-12-16T10:00:00Z",
  ...line,
});
const SHARED_ADDED: MembershipEvent[] = [
  {
    action: "added",
    actorId: "p_ada",
    personId: "p_grace",
    text: "Ada Lovelace added Grace Hopper",
  },
  {
    action: "added",
    actorId: "p_ada",
    personId: "p_me",
    text: "Ada Lovelace added you",
  },
];
const SHARED_LINES = {
  ada: sharedLine({
    id: "s1",
    personId: "p_ada",
    text: "@Planner can you pull the launch dates into one list?",
  }),
  planner: sharedLine({
    id: "s2",
    role: "bot",
    botId: "b_plan",
    askedBy: "p_ada",
    text: "Launch is on 12 January; the press briefing is the Friday before.",
    steps: [{ name: "search_openbot_docs" }],
  }),
  mine: sharedLine({
    id: "s3",
    personId: "p_me",
    text: "Thanks. @Planner draft the briefing note for Friday.",
  }),
  running: sharedLine({
    id: "s4",
    role: "bot",
    botId: "b_plan",
    askedBy: "p_me",
    status: "running",
    text: "Drafting the note now",
  }),
  stopped: sharedLine({
    id: "s5",
    role: "bot",
    botId: "b_plan",
    askedBy: "p_grace",
    status: "stopped",
    stoppedBy: "p_grace",
    text: "Here's a first pass at the",
  }),
} as const;
/**
 * A shared conversation as "p_me" reads it after Lin left and Grace took her Bot Archivist out: Lin's and the
 * Archivist's lines keep their names and finish, Grace's Forecaster (not the reader's) is drawn in its own finish, and
 * only a deleted account and someone the server names nowhere get the shared fallbacks.
 */
const FORMER_BOTS = {
  forecaster: {
    id: "b_forecast",
    name: "Forecaster",
    seed: "forecaster",
    finish: "mint",
  },
  archivist: {
    id: "b_archive",
    name: "Archivist",
    seed: "archivist",
    finish: "bronze",
  },
};
const FORMER_NAMES = {
  me: "p_me",
  people: new Map([
    ["p_grace", "Grace Hopper"],
    ["p_lin", "Lin Chen"],
  ]),
  bots: new Map([
    ["b_forecast", "Forecaster"],
    ["b_archive", "Archivist"],
  ]),
};
const FORMER_LEFT: MembershipEvent[] = [
  { action: "left", actorId: "p_lin", text: "Lin Chen left" },
];
const FORMER_LINES = {
  lin: sharedLine({
    id: "f1",
    personId: "p_lin",
    text: "I'm handing the forecast to Grace before I go.",
  }),
  forecaster: sharedLine({
    id: "f2",
    role: "bot",
    botId: "b_forecast",
    askedBy: "p_lin",
    text: "Q1 bookings land near 1.2M if the renewals hold.",
  }),
  archivist: sharedLine({
    id: "f3",
    role: "bot",
    botId: "b_archive",
    askedBy: "p_grace",
    status: "stopped",
    stoppedBy: "p_lin",
    text: "Filed last quarter's notes under",
  }),
  deleted: sharedLine({
    id: "f4",
    personId: null,
    text: "Old numbers are in the shared drive.",
  }),
  unknown: sharedLine({
    id: "f5",
    personId: "p_gone",
    text: "Ping me if you need the raw data.",
  }),
} as const;
const SHARED_WAITS: ConversationWait[] = [
  {
    kind: "approval",
    messageId: "s4",
    botId: "b_plan",
    askedFor: "p_me",
    approval: {
      id: "ap_shared",
      status: "pending",
      decision: null,
      result: null,
      createdAt: "2026-12-16T10:00:00Z",
      decidedAt: null,
      consumedAt: null,
      completedAt: null,
      action: {
        botId: "b_plan",
        toolRef: "gmail/send_email",
        scope: "gmail",
        effect: "write",
        threadId: "t_shared",
        policy: {
          behaviour: "ask",
          source: "conversation",
          reason: "A shared conversation asks every time.",
        },
      },
    },
  },
  {
    kind: "question",
    messageId: "s5",
    botId: "b_plan",
    askedFor: "p_grace",
    question: {
      id: "q_shared",
      botId: "b_plan",
      conversationBotId: "b_plan",
      threadId: "t_shared",
      question: "Which time zone should the dates use?",
      createdAt: "2026-12-16T10:00:00Z",
    },
  },
];
