import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { EventType } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import {
  FollowRunContext,
  RejoinWaitsContext,
} from "@/components/channels/use-shared-turn-streams";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { groupKeys } from "@/lib/groups";
import type { AgUiFrameEvent } from "@/lib/live/run-reply";
import type { followRun, RunEnd } from "@/lib/live/run-stream";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { GalleryTools } from "@/lib/copilot/gallery-tools";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { ANNOUNCE_COMPONENTS_PATH, announcedResponse } from "./components-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's tool calls draw in a shared conversation, and in a group, exactly as in a conversation of
 * one: a chart is the chart, for the person who asked and for everyone else watching, live and after a
 * reload.
 *
 * FOUND ON OPENBOT DESKTOP 1.2.24, 16 Dec 2026, in a shared conversation of five: asked for "a pretty
 * chart", the Bot's line showed "Used 1 tool" and its words, and no chart. The line kept its tools by
 * name alone and drew them as a folded list of names; a group's line drew none at all. Now each step
 * carries its call's id, arguments and answer, live and saved, and is drawn through the one path a
 * conversation of one draws a call through (`BotTurnSteps`, `ToolRow`), with the app's own renderers.
 */

const CHANNEL = "shared-chart";
const ADA = "ada";
const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const SAM = {
  userId: "sam",
  email: "sam@example.test",
  name: "Sam",
  creator: false,
};
const NativeResponse = globalThis.Response;

const CALL = "call-chart-1";
const CHART_ARGS = JSON.stringify({
  title: "Sales by region",
  basis: "given",
  points: [
    { label: "North", value: 12 },
    { label: "South", value: 7 },
  ],
});
const DRAWN = "The bar chart is now on screen for the person.";

type Line = GroupFixture["messages"][number];
const asked: Line = {
  id: "m1",
  ownerUserId: SAM.userId,
  agentId: null,
  text: "@Ada can you show me a pretty chart",
  status: "completed",
  createdAt: "2026-12-16T10:00:00.000Z",
};
const botLine = (over: Partial<Line>): Line => ({
  id: "m1:ada",
  ownerUserId: SAM.userId,
  askedBy: SAM.userId,
  agentId: ADA,
  text: "Here's a sample chart.",
  status: "completed",
  createdAt: "2026-12-16T10:00:01.000Z",
  ...over,
});
const chartStep = {
  name: "showBarChart",
  id: CALL,
  arguments: CHART_ARGS,
  result: DRAWN,
};

let group: GroupFixture;
const withLines = (lines: Line[]): GroupFixture => ({
  bots: [{ id: ADA, name: "Ada" }],
  people: [PRIYA, SAM],
  messages: [asked, ...lines],
});

type Followed = Parameters<typeof followRun>[0] & {
  left: boolean;
  say: (event: AgUiFrameEvent) => void;
  end: (why: RunEnd) => void;
};
let followed: Followed[] = [];
const fakeFollow: typeof followRun = (input) => {
  const entry: Followed = {
    ...input,
    left: false,
    say: (event) => act(() => input.onEvent(event)),
    end: (why) => act(() => input.onEnd(why)),
  };
  followed.push(entry);
  return () => {
    entry.left = true;
  };
};

let originalFetch: typeof fetch;
beforeAll(() => {
  // `import.meta.glob` is Vite's, so under `bun test` the registry finds no gallery modules.
  GALLERY_COMPONENTS.push(...CHARTS);
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === conversationPath(CHANNEL, "/join-tokens"))
        return NativeResponse.json(
          {
            joinToken: "token",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            threadId: "t-ada",
            runId: null,
            realtime: {
              clientUrl: "/api/intelligence/client",
              topic: "thread:t-ada",
            },
          },
          { status: 201 },
        );
      // Priya is reading: she didn't ask, so she watches what Sam asked for.
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: PRIYA.userId, role: "user", email: PRIYA.email },
        });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {},
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname === ANNOUNCE_COMPONENTS_PATH) return announcedResponse();
      const bots = answerBotsList(url, init, {
        visible: [{ id: ADA, name: "Ada", avatarSeed: ADA }],
      });
      if (bots) return bots;
      const read = answerGroupRead(input, init, CHANNEL, group);
      if (read) return read;
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      return new NativeResponse(null, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  followed = [];
});
afterAll(async () => {
  await settleReactWork();
  for (const component of CHARTS)
    GALLERY_COMPONENTS.splice(GALLERY_COMPONENTS.indexOf(component), 1);
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The signed-in app around the conversation: the app's CopilotKit with its gallery's renderers. */
async function open(shared: boolean) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ActiveBotProvider>
          <GalleryTools />
          <FollowRunContext.Provider value={fakeFollow}>
            <RejoinWaitsContext.Provider value={[20, 20]}>
              <GroupChat channelId={CHANNEL} shared={shared} />
            </RejoinWaitsContext.Provider>
          </FollowRunContext.Provider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.queryByText(asked.text)).not.toBeNull());
  return view;
}

/** The bar chart's own figure, drawn from the call's arguments: its title, and a bar for each point. */
async function chartIn(view: ReturnType<typeof render>) {
  const figure = await view.findByRole("figure", {}, { timeout: 3000 });
  // The Bot's own title, from what it gave the tool: the figure is this call's.
  expect(figure.querySelector("figcaption")?.textContent).toContain(
    "Sales by region",
  );
  await waitFor(() =>
    expect(figure.querySelectorAll("[data-bar]")).toHaveLength(2),
  );
  return figure;
}

/** A step's own line among the line's steps: a disclosure that opens to it, as a server's step is. */
async function stepLineIn(view: ReturnType<typeof render>) {
  await waitFor(() =>
    expect(
      view.container.querySelector("[data-slot='turn-steps'] details"),
    ).not.toBeNull(),
  );
}

test("a shared conversation's saved Bot line draws its chart, for someone who didn't ask", async () => {
  group = withLines([botLine({ steps: [chartStep] })]);
  const view = await open(true);
  const figure = await chartIn(view);
  // Drawn whole: no bar still waiting for its figure.
  expect(figure.querySelector("[aria-busy]")).toBeNull();
  // The chart is the step: no folded line of tool names stands in for it.
  expect(view.queryByRole("list", { name: "Tool steps" })).toBeNull();
});

test("a group's Bot line draws its chart too", async () => {
  group = withLines([
    botLine({
      steps: [chartStep],
      askedBy: undefined,
      ownerUserId: PRIYA.userId,
    }),
  ]);
  const view = await open(false);
  await chartIn(view);
});

test("a step an older server saved by its name alone is still its line, never an empty chart", async () => {
  group = withLines([
    botLine({ steps: [{ name: "showBarChart" }, { name: "lookup_weather" }] }),
  ]);
  const view = await open(true);
  await stepLineIn(view);
  await settleReactWork();
  expect(view.queryByRole("figure")).toBeNull();
});

test("a step cut short is drawn as its line, not as its card", async () => {
  group = withLines([
    botLine({
      steps: [
        {
          ...chartStep,
          arguments: CHART_ARGS.slice(0, 40),
          cut: true,
        },
      ],
    }),
  ]);
  const view = await open(true);
  await stepLineIn(view);
  await settleReactWork();
  expect(view.queryByRole("figure")).toBeNull();
});

const frame = (event: Record<string, unknown>, id: string): AgUiFrameEvent =>
  ({ ...event, metadata: { cpki_event_id: id } }) as AgUiFrameEvent;

test("a chart draws live while the turn streams, for everyone watching, and the saved line takes its place without a redraw", async () => {
  group = withLines([botLine({ text: "", status: "running", runId: "r1" })]);
  const view = await open(true);
  await waitFor(() => expect(followed).toHaveLength(1));
  const run = followed[0] as Followed;
  run.say(
    frame(
      {
        type: "TOOL_CALL_START",
        toolCallId: CALL,
        toolCallName: "showBarChart",
      },
      "e1",
    ),
  );
  // Half of its arguments: the chart is drawing, as in a conversation of one.
  run.say(
    frame(
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: CALL,
        delta: CHART_ARGS.slice(0, CHART_ARGS.indexOf('"value"')),
      },
      "e2",
    ),
  );
  const drawing = await view.findByRole("figure", {}, { timeout: 3000 });
  expect(drawing.querySelector("[aria-busy='true']")).not.toBeNull();
  run.say(
    frame(
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: CALL,
        delta: CHART_ARGS.slice(CHART_ARGS.indexOf('"value"')),
      },
      "e3",
    ),
  );
  run.say(frame({ type: "TOOL_CALL_END", toolCallId: CALL }, "e4"));
  run.say(
    frame({ type: "TOOL_CALL_RESULT", toolCallId: CALL, content: DRAWN }, "e5"),
  );
  const live = await chartIn(view);
  await waitFor(() => expect(live.querySelector("[aria-busy]")).toBeNull());

  // The turn ends and the saved line, with the same call, is read back.
  group = withLines([botLine({ steps: [chartStep] })]);
  await queryClient.refetchQueries({ queryKey: groupKeys.detail(CHANNEL) });
  await waitFor(() => expect(run.left).toBe(true));
  await waitFor(() =>
    expect(view.queryByText("Here's a sample chart.")).not.toBeNull(),
  );
  // The same chart, never drawn again: the node the stream drew is the one on screen.
  expect(await chartIn(view)).toBe(live);
});

/*
 * EVERY BOT GETS IT. A connected Bot is a stock AG-UI agent: its events carry no OpenBot ids, and
 * its tool's answer can be a list of parts. The line keys on the call, so its chart draws the same.
 */
test("a stock AG-UI Bot's chart draws live as a built-in Bot's does", async () => {
  group = withLines([botLine({ text: "", status: "running", runId: "r2" })]);
  const view = await open(true);
  await waitFor(() => expect(followed).toHaveLength(1));
  const run = followed[0] as Followed;
  run.say({
    type: EventType.TOOL_CALL_START,
    toolCallId: "stock-1",
    toolCallName: "showBarChart",
    parentMessageId: "msg-1",
  });
  run.say({
    type: EventType.TOOL_CALL_ARGS,
    toolCallId: "stock-1",
    delta: CHART_ARGS,
  });
  run.say({ type: EventType.TOOL_CALL_END, toolCallId: "stock-1" });
  run.say({
    type: EventType.TOOL_CALL_RESULT,
    messageId: "tool-1",
    toolCallId: "stock-1",
    content: DRAWN,
    role: "tool",
  });
  const figure = await chartIn(view);
  await waitFor(() => expect(figure.querySelector("[aria-busy]")).toBeNull());
});

/*
 * AN APP'S ANSWER IS ITS CARD FOR EVERY BOT. A stock AG-UI Bot that read a calendar through an app's
 * tool sends the call and its answer as any AG-UI agent does, its answer a list of parts, and nothing
 * of OpenBot's: the card keys on the call and its answer, so it is drawn as a built-in Bot's is, live
 * and from the saved line. (Seen in real use: a calendar's events read as words alone.)
 */
test("a stock AG-UI Bot's calendar read is drawn as its card, live and from the saved line", async () => {
  const tool = "mcp__googlecalendar__GOOGLECALENDAR_EVENTS_LIST";
  const events = {
    items: [
      {
        summary: "Dentist",
        start: { dateTime: "2027-01-02T15:00:00Z" },
        end: { dateTime: "2027-01-02T16:00:00Z" },
        htmlLink: "https://www.google.com/calendar/event?eid=d1",
      },
    ],
  };
  group = withLines([botLine({ text: "", status: "running", runId: "r3" })]);
  const view = await open(true);
  await waitFor(() => expect(followed).toHaveLength(1));
  const run = followed[0] as Followed;
  run.say({
    type: EventType.TOOL_CALL_START,
    toolCallId: "stock-cal",
    toolCallName: tool,
    parentMessageId: "msg-2",
  });
  run.say({
    type: EventType.TOOL_CALL_ARGS,
    toolCallId: "stock-cal",
    delta: "{}",
  });
  run.say({ type: EventType.TOOL_CALL_END, toolCallId: "stock-cal" });
  run.say({
    type: EventType.TOOL_CALL_RESULT,
    messageId: "tool-2",
    toolCallId: "stock-cal",
    content: [{ type: "text", text: JSON.stringify(events) }] as never,
    role: "tool",
  });
  const card = async () =>
    waitFor(() => {
      const found = view.container.querySelector(
        '[data-slot="connector-cards"] figure',
      );
      expect(found?.textContent).toContain("Dentist");
      return found;
    });
  expect(await card()).not.toBeNull();

  // The turn ends and its saved line, with the same call, is read back.
  group = withLines([
    botLine({
      text: "You have the dentist at 3.",
      steps: [
        {
          name: tool,
          id: "stock-cal",
          arguments: "{}",
          result: JSON.stringify(events),
        },
      ],
    }),
  ]);
  await queryClient.refetchQueries({ queryKey: groupKeys.detail(CHANNEL) });
  await waitFor(() =>
    expect(view.queryByText("You have the dentist at 3.")).not.toBeNull(),
  );
  expect(await card()).not.toBeNull();
});
