import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AnotherAccountCard } from "@/components/channels/another-account-card";
import { AppAccessCard } from "@/components/channels/app-access-card";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ConnectAppCard } from "@/components/channels/connect-app-card";
import { transcriptColumn } from "@/components/channels/conversation-columns";
import { ContactsCard } from "@/components/connector-cards/contacts-card";
import { EmailsCard } from "@/components/connector-cards/emails-card";
import { EventsCard } from "@/components/connector-cards/events-card";
import { FilesCard } from "@/components/connector-cards/files-card";
import { MessagesCard } from "@/components/connector-cards/messages-card";
import { PagesCard } from "@/components/connector-cards/pages-card";
import { TasksCard } from "@/components/connector-cards/tasks-card";
import { GeneratedImageCard } from "@/components/channels/generated-image-card";
import { OwnBrowserPageCard } from "@/components/channels/own-browser-page-card";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { VoiceChatCard } from "@/components/channels/voice-chat-card";
import { DecisionCard } from "@/components/decisions/decision-card";
import { RunPausedCard } from "@/components/decisions/run-paused-card";
import { GALLERY as ACTIVITY } from "@/components/gallery/activity";
import { GALLERY as CARDS } from "@/components/gallery/cards";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { GALLERY as DECISIONS } from "@/components/gallery/decisions";
import { GALLERY as FORM } from "@/components/gallery/form";
import { GALLERY as QUOTE } from "@/components/gallery/quote";
import { GALLERY as TABLE } from "@/components/gallery/table";
import { LookCard } from "@/components/tasks-list/look-card";
import { MorningBriefCard } from "@/components/tasks-list/morning-brief-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { GALLERY_FIXTURES } from "./cards-fit-the-chat.data";

/**
 * One card a Bot draws, in a conversation's column, for cards-fit-the-chat.test.tsx to load in a
 * browser and measure: `?card=<name>` names a gallery component (its tool name) or a conversation
 * card (its file under `components/`), `?visible=<px>` how tall the conversation shows. The column is
 * the transcript's own (`transcriptColumn`), in a viewport that scrolls as the transcript's does,
 * under the line the Bot said it with. What the server answers comes from the test's routes.
 *
 * The gallery's files are imported one by one: Bun's bundler has no `import.meta.glob`, which is how
 * the app finds them. The test holds this list to the files on disk, so a new gallery file fails
 * there until it is added here.
 */
setCurrentOrganization("default");

const GALLERY = [
  ...ACTIVITY,
  ...CARDS,
  ...CHARTS,
  ...DECISIONS,
  ...FORM,
  ...QUOTE,
  ...TABLE,
];
(window as { galleryNames?: string[] }).galleryNames = GALLERY.map(
  (component) => component.name,
);

const params = new URLSearchParams(location.search);
const card = params.get("card") ?? "";
const visible = Number(params.get("visible") ?? "600");

const CALENDAR = {
  serverId: "googlecalendar",
  title: "Google Calendar",
  message:
    "Connect Google Calendar so I can read your week and find a time that works for everyone on the invite.",
  agentId: "sales",
};

const POSTER = {
  attachmentId: "poster",
  name: "offsite-poster.png",
  mimeType: "image/png",
  sizeBytes: 1_677_721,
  url: "/api/attachments/poster",
};

const OPTIONS = Array.from({ length: 10 }, (_, index) => ({
  value: `option-${index + 1}`,
  label:
    index === 9
      ? "Last answer: hold it until Monday"
      : `Region ${index + 1}: send it to the customers in that region first`,
  description:
    "Live customers, a tenth of them first and the rest an hour later",
}));

/** Twelve of anything, the last one named, as the large fixtures are. */
const TWELVE = Array.from({ length: 12 }, (_, index) => index);
const LONG =
  "send the Acme renewal to Dana before her Friday board meeting, with the revised seat count";

/** An app's answer, as its card is given it: which app, its records, and that it was a read. */
const APP = (appId: string, appName: string) => ({
  appId,
  appName,
  changed: false,
});

/** Every conversation card, drawn with a large fixture. Keys are the files under `components/`. */
const CONVERSATION: Record<string, () => ReactNode> = {
  "connector-cards/events-card": () => (
    <EventsCard
      {...APP("googlecalendar", "Google Calendar")}
      // Asked from the first day: leave that began the week before is laid on it, all day.
      from="2026-12-11T00:00:00"
      items={[
        ...["Ann", "Bo", "Cy"].map((name) => ({
          title: `${name} PTO`,
          start: "2026-12-07",
          end: "2026-12-15",
          allDay: true,
          calendar: "Employee Leave Calendar",
        })),
        ...TWELVE.map((index) => ({
          title:
            index === 11
              ? "Last thing: book the offsite"
              : `Meeting ${index + 1}: ${LONG}`,
          start: `2026-12-1${1 + (index % 3)}T${String(8 + index).padStart(2, "0")}:00:00.000Z`,
          end: `2026-12-1${1 + (index % 3)}T${String(9 + index).padStart(2, "0")}:30:00.000Z`,
          allDay: false,
          location: "Room 4, second floor, by the kitchen",
          calendar: "Work",
        })),
      ]}
    />
  ),
  "connector-cards/emails-card": () => (
    <EmailsCard
      {...APP("gmail", "Gmail")}
      items={TWELVE.map((index) => ({
        subject:
          index === 11
            ? "Last thing: book the offsite"
            : `Thing ${index + 1}: ${LONG}`,
        // A sender with no name is shown by address: the longest a sender reads.
        from: "dana.whitfield-ramos@acme-industrial-holdings.example",
        at: "2026-12-11T09:00:00.000Z",
        snippet:
          "Hi, the renewal is attached with the seat count we agreed on Tuesday. Can you sign by Friday?",
        unread: index % 3 === 0,
        messages: index % 4 === 0 ? 3 : undefined,
      }))}
    />
  ),
  "connector-cards/messages-card": () => (
    <MessagesCard
      {...APP("slack", "Slack")}
      items={TWELVE.map((index) => ({
        text:
          index === 11
            ? "Last thing: book the offsite"
            : `Thing ${index + 1}: can someone ${LONG}? I'll be out Thursday and Friday, so it has to go today.`,
        author: "Dana Whitfield-Ramos",
        at: "2026-12-11T09:00:00.000Z",
        channel: index % 2 ? "sales-renewals-and-expansions" : "general",
        replies: index % 3 === 0 ? 4 : undefined,
      }))}
    />
  ),
  "connector-cards/files-card": () => (
    <FilesCard
      {...APP("googledrive", "Google Drive")}
      items={TWELVE.map((index) => ({
        name:
          index === 11
            ? "Last thing: book the offsite"
            : `Thing ${index + 1}: ${LONG}.pdf`,
        type:
          index === 11
            ? "application/vnd.google-apps.document"
            : "application/pdf",
        folder: false,
        modified: "2026-12-10T09:00:00.000Z",
        owner: "Dana Whitfield-Ramos",
      }))}
    />
  ),
  "connector-cards/pages-card": () => (
    <PagesCard
      {...APP("notion", "Notion")}
      items={TWELVE.map((index) => ({
        title:
          index === 11
            ? "Last thing: book the offsite"
            : `Thing ${index + 1}: ${LONG}`,
        edited: "2026-12-10T09:00:00.000Z",
      }))}
    />
  ),
  "connector-cards/tasks-card": () => (
    <TasksCard
      {...APP("linear", "Linear")}
      items={TWELVE.map((index) => ({
        title:
          index === 11
            ? "Last thing: book the offsite"
            : `Thing ${index + 1}: ${LONG}`,
        key: `ENG-${140 + index}`,
        status: index % 4 === 0 ? "Done" : "In Progress",
        done: index % 4 === 0,
        assignee: "Dana Whitfield-Ramos",
        due: "2026-12-18",
      }))}
    />
  ),
  "connector-cards/contacts-card": () => (
    <ContactsCard
      {...APP("hubspot", "HubSpot")}
      items={TWELVE.map((index) => ({
        name:
          index === 11
            ? "Last thing: book the offsite"
            : `Dana Whitfield-Ramos the ${index + 1}th`,
        email: "dana.whitfield-ramos@acme-industrial-holdings.example",
        company: "Acme Industrial Holdings",
        role: "Vice President, Procurement and Vendor Relations",
      }))}
    />
  ),
  "tasks-list/morning-brief-card": () => <MorningBriefCard briefId="brief_1" />,
  "tasks-list/look-card": () => (
    <LookCard
      args={{
        lookId: "run_look",
        wake: "event",
        event: { app: "Gmail", name: "A new email arrives in Gmail" },
        at: "2026-12-11T09:40:00.000Z",
        raised: Array.from({ length: 12 }, (_, index) => ({
          entryId: `item:${index + 1}`,
          title:
            index === 11
              ? "Last thing: book the offsite"
              : `Thing ${index + 1}: send the Acme renewal to Dana before her Friday board meeting, with the revised seat count`,
          speed: index === 0 ? "now" : "today",
          bots: [
            {
              id: "cos",
              name: "Chief of Staff",
              avatarSeed: null,
              role: "holder",
            },
            { id: "sales", name: "Sales", avatarSeed: null, role: "origin" },
          ],
        })),
        more: 3,
      }}
    />
  ),
  "decisions/decision-card": () => (
    <DecisionCard
      onSubmit={() => {}}
      options={OPTIONS}
      other={{ placeholder: "Answer something else…" }}
      title="Which region should the release go to first? It has to be one the support team can cover tonight."
    >
      <p className="text-sm">
        The build is green and nothing else is queued. Every region below has
        customers on the new plan.
      </p>
    </DecisionCard>
  ),
  "decisions/run-paused-card": () => (
    <RunPausedCard
      args={{
        reason: "step_limit",
        verdict: "found",
        summary:
          "It read 40 invoices and found the ones that were paid twice. It has more to read.",
        found: Array.from({ length: 12 }, (_, index) =>
          index === 11
            ? "- Last result: the twelfth invoice, paid twice on 3 March"
            : `- Invoice ${2040 + index} from Northwind Traders, $128.40, paid twice: once by card and once by bank transfer`,
        ).join("\n"),
        steps: 60,
      }}
      onAnswer={() => {}}
    />
  ),
  "channels/another-account-card": () => (
    <AnotherAccountCard prompt={{ ...CALENDAR, held: 1 }} />
  ),
  "channels/app-access-card": () => (
    <AppAccessCard prompt={{ ...CALENDAR, reason: "connect", blocked: true }} />
  ),
  "channels/connect-app-card": () => (
    <ConnectAppCard
      message={CALENDAR.message}
      serverId={CALENDAR.serverId}
      title={CALENDAR.title}
    />
  ),
  "channels/generated-image-card": () => (
    <GeneratedImageCard
      prompt="A tall poster for the offsite's evening, teal sky, string lights over a long table"
      result={{
        ok: true,
        image: { ...POSTER, width: 1024, height: 1792 },
        model: { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai" },
        prompt:
          "A tall poster for the offsite's evening, teal sky, string lights over a long table",
      }}
    />
  ),
  "channels/own-browser-page-card": () => (
    <OwnBrowserPageCard
      did="Read a page in your browser"
      page={{
        tabId: 1,
        url: "https://calendar.example.com/week/2026/12/14/team-offsite-planning-and-the-renewal-calls",
        title:
          "Team offsite planning, the renewal calls and everything else on the calendar for the week of 14 December",
        truncated: false,
      }}
    />
  ),
  "channels/sent-file-card": () => <SentFileCard file={POSTER} />,
  "channels/voice-chat-card": () => (
    <VoiceChatCard
      call={{
        id: "call_1",
        channelId: "conv_1",
        anchorMessageId: null,
        startedAt: "2026-12-11T09:00:00.000Z",
        endedAt: "2026-12-11T09:14:00.000Z",
        durationSeconds: 840,
        transcript: Array.from({ length: 12 }, (_, index) => ({
          id: `line_${index + 1}`,
          role: index % 2 ? "assistant" : "user",
          text: "Can you move the renewal call with Dana to Thursday and tell the team in the channel why?",
        })) as never,
        summary:
          "You asked to move the renewal call with Dana to Thursday, and to tell the team why. The Bot found two free slots and drafted the note. Last line of the summary.",
        summaryStatus: "ready",
      }}
    />
  ),
};
(window as { conversationCards?: string[] }).conversationCards =
  Object.keys(CONVERSATION);

function Drawn() {
  const component = GALLERY.find((entry) => entry.name === card);
  if (component) {
    const { Component } = component;
    return <Component {...(GALLERY_FIXTURES[card]?.props ?? {})} />;
  }
  return CONVERSATION[card]?.() ?? <p role="alert">No card named {card}</p>;
}

/**
 * An interface a Bot generated, as the runtime delivers it (a `generative-ui-surface` activity) and
 * the real transcript draws it, in CopilotKit's own frame: a Card holding a list of twelve
 * workstreams, the shape a connected Bot's board or list takes.
 */
const INTERFACE: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "Draw me a board of every workstream for the launch.",
  },
  {
    id: "activity-board",
    role: "activity",
    activityType: "generative-ui-surface",
    content: {
      surfaceId: "board",
      target: "chat",
      catalogId: OPENBOT_UI.id,
      status: "ready",
      rejected: [],
      operations: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "board",
            catalogId: OPENBOT_UI.id,
            dataModel: {},
          },
        },
        {
          version: "1.0",
          updateComponents: {
            surfaceId: "board",
            components: [
              { id: "root", component: "Card", child: "body" },
              {
                id: "body",
                component: "Column",
                children: [
                  "title",
                  ...Array.from({ length: 12 }, (_, index) => `row${index}`),
                ],
              },
              {
                id: "title",
                component: "Text",
                text: "Launch readiness, one row per workstream",
                size: "lg",
                strong: true,
              },
              ...Array.from({ length: 12 }, (_, index) => ({
                id: `row${index}`,
                component: "Text",
                text:
                  index === 11
                    ? "Last row: the twelfth workstream, partnerships"
                    : `Workstream ${index + 1}: owner to confirm, status to confirm, next step to load the launch macros into the help desk`,
              })),
            ],
          },
        },
      ],
    },
  } as Message,
];

function GeneratedInterface() {
  return (
    <CopilotKitProvider
      runtimeUrl="/api/copilotkit"
      {...generativeUiProviderOptions(true)}
    >
      <CopilotChatConfigurationProvider agentId="default" threadId="cards">
        <ChatTranscript messages={INTERFACE} restoring={false} />
      </CopilotChatConfigurationProvider>
    </CopilotKitProvider>
  );
}

function Conversation() {
  if (card === "generated-interface")
    // The real transcript, with its own viewport, as tall as the conversation shows.
    return (
      <div className="flex h-svh flex-col bg-background text-foreground">
        <div
          className="flex min-h-0 shrink-0 flex-col"
          data-card-under-test
          style={{ height: visible }}
        >
          <GeneratedInterface />
        </div>
      </div>
    );
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      {/* The transcript's viewport: as tall as the conversation shows, and the thing that scrolls. */}
      {/* Its scrollbar as the transcript's viewport keeps it (`MessageScroller`): a stable gutter. */}
      <div
        className="min-h-0 shrink-0 overflow-y-auto [scrollbar-gutter:stable]"
        data-chat-viewport
        style={{ height: visible }}
      >
        <div className={`${transcriptColumn} flex flex-col gap-2 py-6`}>
          <p className="text-sm">Here's what I found.</p>
          <div data-card-under-test>
            <Drawn />
          </div>
        </div>
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Conversation });
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
