import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import {
  dropRepeatedAppCards,
  groupToolSteps,
  type StepDetails,
  StepOutput,
  stepDetails,
  summarise,
  ToolActivity,
  type ToolGroup,
  useDrawnTool,
} from "../src/components/channels/tool-activity";
import { forgetOpenedLines } from "../src/components/channels/tool-line";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  // A line a test opened is remembered for the page: the next test's starts folded.
  forgetOpenedLines();
});
afterAll(() => GlobalRegistrator.unregister());

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

function call(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
  result?: string,
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
    ...(result === undefined ? {} : { result }),
  };
}

const search = (id = "search", result = '"Results"') =>
  call(id, "mcp__exa__web_search_exa", { query: "top 5 GDP 2025" }, result);
const fetch = (urls: string[], id = "fetch") =>
  call(id, "mcp__exa__web_fetch_exa", { urls }, '"Page text"');
// The names this app draws itself, as CopilotKit's renderer registry would list them.
const drawn = (name: string) =>
  name === "showBarChart" || name === "computer_request_help";
const text = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "assistant",
  text: "Here is what I found.",
});

test("adjacent connector calls fold into one row named after the first", () => {
  const items = [
    search(),
    fetch(["https://imf.org/a"]),
    call("drive", "mcp__google-drive__search_files", { q: "budget" }, '"x"'),
    text("answer"),
  ];
  const grouped = groupToolSteps(items, drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  expect(grouped[0]).toMatchObject({
    id: "group:search",
    steps: items.slice(0, 3),
  });
});

test("a subtask reads as one of the turn's steps beside the searches, even though the app draws it", () => {
  const subtask = call(
    "subtask",
    "run_subagent",
    { task: "Find five logistics companies." },
    JSON.stringify(
      JSON.stringify({ answer: "Five companies.", threadId: "t", steps: 9 }),
    ),
  );
  const items = [
    subtask,
    search(),
    fetch(["https://a.example/1"]),
    text("answer"),
  ];
  const steps = items.slice(0, 3).map((item) => stepDetails(item as ToolItem));
  expect(steps[0]).toMatchObject({
    kind: "subtask",
    label: "Subtask",
    detail: "Find five logistics companies.",
    output: "Five companies.",
    failed: false,
  });
  expect(summarise(steps)).toBe(
    "Searched the web, read 1 page and ran a subtask",
  );
  expect(
    summarise([steps[0], steps[0]].filter((step) => step !== undefined)),
  ).toBe("Ran 2 subtasks");
});

test("browsing one site names the site; pages on several sites are counted", () => {
  const page = (id: string, href?: string): StepDetails => ({
    id,
    kind: "browser",
    label: "Opened a page",
    ...(href ? { href } : {}),
    pending: false,
    failed: false,
    refused: false,
    pages: 1,
    inputs: [],
  });
  expect(summarise([page("a", "https://www.example.com/")])).toBe(
    "Browsed example.com",
  );
  expect(
    summarise([page("a", "https://gov.uk/a"), page("b", "https://gov.uk/b")]),
  ).toBe("Browsed 2 pages on gov.uk");
  expect(
    summarise([
      page("a", "https://a.example/"),
      page("b", "https://b.example/"),
    ]),
  ).toBe("Browsed 2 pages");
  // A page with no address on record is still counted.
  expect(summarise([page("a")])).toBe("Browsed 1 page");
});

test("one connector call keeps its own line, and anything the app draws stays where it is", () => {
  // Drawn as its own line, inside the one row type a run uses, so a second call does not rebuild it.
  expect(groupToolSteps([search()], drawn)).toEqual([
    { kind: "tools", id: "group:search", steps: [search()] },
  ]);
  const chart = call("chart", "showBarChart");
  const help = call("help", "computer_request_help");
  for (const boundary of [chart, help, text("between")]) {
    const grouped = groupToolSteps([search("a"), boundary, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual([
      "group:a",
      boundary.id,
      "group:b",
    ]);
  }
});

test("a run of tools the app does not draw folds like connector calls do", () => {
  const commands = ["1", "2", "3", "4", "5"].map((n) =>
    call(`cmd${n}`, "run_command", { command: "echo 5" }, '"5"'),
  );
  const grouped = groupToolSteps([...commands, text("answer")], drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  expect(grouped[0]).toMatchObject({ id: "group:cmd1", steps: commands });
  // On its own it keeps its own line, as a lone connector call does.
  expect(groupToolSteps([commands[0] as ToolItem], drawn)).toEqual([
    { kind: "tools", id: "group:cmd1", steps: [commands[0] as ToolItem] },
  ]);
  // And it joins a run of connector calls rather than splitting it.
  const mixed = groupToolSteps([search("a"), commands[0] as ToolItem], drawn);
  expect(mixed.map((item) => item.kind)).toEqual(["tools"]);
});

test("a tool the app draws ends a run, whatever it is called", () => {
  const grouped = groupToolSteps(
    [
      call("a", "run_command", {}, '"x"'),
      call("b", "run_command", {}, '"x"'),
      call("chart", "showBarChart"),
      call("c", "run_command", {}, '"x"'),
    ],
    drawn,
  );
  expect(grouped.map((item) => item.id)).toEqual([
    "group:a",
    "chart",
    "group:c",
  ]);
});

test("a tool step is named in words and counted as tools", () => {
  const steps = ["1", "2", "3", "4", "5"]
    .map((n) => call(n, "run_command", { command: "echo 5" }, '"5"'))
    .map(stepDetails);
  expect(steps[0]).toMatchObject({ kind: "tool", label: "Run command" });
  expect(summarise(steps)).toBe("Used 5 tools");
  expect(
    summarise(
      [
        search(),
        call("t", "runCommand", {}, '"x"'),
        call("u", "read_file", {}, '"x"'),
      ].map(stepDetails),
    ),
  ).toBe("Searched the web and used 2 tools");
});

/*
 * FOUND ON A CHIEF OF STAFF'S FIRST LOOK: its progress row read "Used 2 apps and used 1 tool". Two
 * phrases in a row with the same verb say it once.
 */
test("apps and tools used together say 'used' once", () => {
  const step = (kind: string, connector?: string) =>
    ({ kind, label: kind, ...(connector ? { connector } : {}) }) as never;
  expect(
    summarise([
      step("connector", "Gmail"),
      step("connector", "Slack"),
      step("tool"),
    ]),
  ).toBe("Used 2 connectors and 1 tool");
  expect(summarise([step("connector", "Gmail"), step("tool")])).toBe(
    "Used Gmail and 1 tool",
  );
  // A different verb between them keeps each its own.
  expect(
    summarise([step("connector", "Gmail"), step("subtask"), step("tool")]),
  ).toBe("Used Gmail, ran a subtask and used 1 tool");
});

test("the tools CopilotKit has a renderer for are the ones the app draws", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CopilotKitContext.Provider
      value={
        {
          copilotkit: {
            renderToolCalls: [{ name: "showBarChart" }],
            subscribe: () => ({ unsubscribe() {} }),
          },
        } as never
      }
    >
      {children}
    </CopilotKitContext.Provider>
  );
  const { result } = renderHook(() => useDrawnTool(), { wrapper });
  expect(result.current("showBarChart")).toBe(true);
  expect(result.current("run_command")).toBe(false);
  // Outside a provider nothing is drawn, so nothing is held back from a group.
  const bare = renderHook(() => useDrawnTool());
  expect(bare.result.current("showBarChart")).toBe(false);
});

test("a request to connect the person's own account is never folded away", () => {
  const consent = call(
    "consent",
    "mcp__gmail__send",
    {},
    JSON.stringify(
      'Refused. [team-bot-consent]{"botId":"b","serverId":"gmail"} Use your own Gmail?',
    ),
  );
  const grouped = groupToolSteps([search("a"), consent, search("b")], drawn);
  expect(grouped.map((item) => item.id)).toContain("consent");
});

test("a request to connect an app at all is never folded away either", () => {
  const prompt = call(
    "connect",
    "mcp__notion__search",
    {},
    JSON.stringify(
      'Refused. [connect-app]{"serverId":"srv_notion","title":"Notion"} You have not connected your Notion account. Connect it and ask again.',
    ),
  );
  const grouped = groupToolSteps([search("a"), prompt, search("b")], drawn);
  expect(grouped.map((item) => item.id)).toContain("connect");
});

test("a refusal that needs an administrator, or a lost account, is never folded away either", () => {
  for (const reason of ["shared", "reconnect"]) {
    const prompt = call(
      reason,
      "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
      {},
      JSON.stringify(
        `Refused. [connect-app]{"serverId":"composio-gmail","title":"Gmail","agentId":"expenses","reason":"${reason}"} Gmail needs an account.`,
      ),
    );
    const grouped = groupToolSteps([search("a"), prompt, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toContain(reason);
  }
});

test("the app-access card stays out of a group, even before its answer arrives", () => {
  /*
   * A server tool, so no renderer registers it and the registry cannot say it is drawn. Folded
   * while it ran, the card would land inside "Used N tools" and then jump out once answered.
   */
  for (const result of [
    undefined,
    JSON.stringify(
      '[connect-app]{"serverId":"composio-gmail","title":"Gmail","agentId":"expenses","reason":"access"} Gmail is switched off on this deployment.',
    ),
  ]) {
    const card = call("card", "show_app_access", { app: "gmail" }, result);
    const grouped = groupToolSteps([search("a"), card, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual([
      "group:a",
      "card",
      "group:b",
    ]);
  }
});

test("show_app_access is named in words in a step's details too, and keeps its words to the model out", () => {
  const running = stepDetails(call("card", "show_app_access", { app: "x" }));
  expect(running.label).toBe("Checking connector access");
  const done = stepDetails(
    call(
      "card",
      "show_app_access",
      { app: "x" },
      JSON.stringify(
        "This deployment has no app called x, so there is nothing to show. Say so plainly; do not browse to it instead.",
      ),
    ),
  );
  expect(done.label).toBe("Checked connector access");
  expect(done.output).toBeUndefined();
});

test("the summary says what was done, never which provider searched", () => {
  const steps = [
    search(),
    fetch(["https://imf.org/a", "https://worldbank.org/b"]),
  ].map(stepDetails);
  expect(summarise(steps)).toBe("Searched the web and read 2 pages");
  expect(JSON.stringify(steps.map((step) => step.label))).not.toContain("exa");
  expect(steps[0]?.detail).toBe("top 5 GDP 2025");
  expect(steps[1]?.detail).toBe("imf.org and 1 more");
  expect(
    summarise(
      [
        call("d1", "mcp__google-drive__search_files", {}, '"x"'),
        call("d2", "mcp__google-drive__read_file", {}, '"x"'),
        call("n", "mcp__notion__search", {}, '"x"'),
      ].map(stepDetails),
    ),
  ).toBe("Used 2 connectors");
  expect(
    summarise(
      [call("d", "mcp__google-drive__search_files", {}, '"x"')].map(
        stepDetails,
      ),
    ),
  ).toBe("Used Google Drive");
});

test("a brokered app is summarised as the app, never with its broker's name", () => {
  const steps = [
    call("l", "mcp__composio-airtable__AIRTABLE_LIST_BASES", {}, '"x"'),
    call("s", "mcp__composio-airtable__AIRTABLE_GET_BASE_SCHEMA", {}, '"x"'),
  ].map(stepDetails);
  expect(summarise(steps)).toBe("Used Airtable");
  expect(steps.map((step) => step.label)).toEqual([
    "List bases",
    "Get base schema",
  ]);
  expect(
    summarise(
      [call("a", "mcp__arcade-Gmail__ListEmails", {}, '"x"')].map(stepDetails),
    ),
  ).toBe("Used Gmail");
});

test("a refusal and a failure each count as an issue on the folded line", () => {
  const group: ToolGroup = {
    kind: "tools",
    id: "a",
    steps: [
      search("a", JSON.stringify("Refused. Not allowed here.")),
      search("b", JSON.stringify("That tool could not be called: timeout")),
    ],
  };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={group} active={false} />
    </QueryClientProvider>,
  );
  expect(view.getByText("2 issues")).toBeDefined();
  // Opened, each step says what became of it.
  fireEvent.click(view.getByText("2 issues"));
  expect(view.getByText("Blocked")).toBeDefined();
  expect(view.getByText("Didn't work")).toBeDefined();
});

test("a drawing that drew nothing says what was tried, beside Didn't work", () => {
  const nothing = JSON.stringify({
    status: "error",
    applied: 0,
    calls: 0,
    rejected: [],
    reason:
      "operations must be a JSON array of A2UI operation objects; nothing was rendered",
  });
  const drew = JSON.stringify({
    status: "rendered",
    applied: 2,
    calls: 0,
    rejected: [],
  });
  const steps = [
    call("a", "render_ui", { operations: [], target: "chat" }, nothing),
    call("b", "render_ui", { operations: [{}], target: "chat" }, drew),
  ].map(stepDetails);
  expect(steps.map((step) => [step.label, step.failed])).toEqual([
    ["Draw an interface", true],
    ["Drew an interface", false],
  ]);
});

test("the computer asking the Bot to look again after a handback never reaches the transcript", () => {
  // The turn as it ran: the first page it opened was turned away, it looked, and opened it again.
  const refusal = JSON.stringify({
    ok: false,
    reason: "Take a fresh browser snapshot after handback before acting.",
    staleRefs: true,
    snapshotRequired: true,
  });
  const url = "https://the-internet.herokuapp.com/login";
  const items = [
    call("open", "computer_navigate", { url }, refusal),
    call("look", "computer_snapshot", {}, JSON.stringify({ elements: [] })),
    call(
      "again",
      "computer_navigate",
      { url },
      JSON.stringify({ ok: true, url, title: "The Internet" }),
    ),
  ];
  const grouped = groupToolSteps(items, drawn);
  expect(grouped).toHaveLength(1);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={grouped[0] as ToolGroup} active={false} />
    </QueryClientProvider>,
  );
  // Read with the line opened, where its steps are.
  fireEvent.click(view.container.querySelector("summary") as HTMLElement);
  expect(view.queryByText(/fresh browser snapshot/)).toBeNull();
  expect(view.queryByText("Didn't work")).toBeNull();
  expect(view.queryByText(/issue/)).toBeNull();
  expect(view.getAllByText("Opened page")).toHaveLength(1);
  expect(view.getByText("The Internet")).toBeDefined();

  // A handback whose closing snapshot failed says so too, and is a failure the person sees.
  const failed = call(
    "back",
    "computer_navigate",
    { url },
    JSON.stringify({
      ok: false,
      reason: "The assistant's computer could not be reached.",
      handoffStatus: "completed",
      snapshotRequired: true,
    }),
  );
  expect(groupToolSteps([failed], drawn)).toHaveLength(1);
});

test("while running, the line names the step in progress; opened, a step shows its inputs", () => {
  const group: ToolGroup = {
    kind: "tools",
    id: "a",
    steps: [
      search(),
      call("f", "mcp__exa__web_fetch_exa", { urls: ["https://imf.org"] }),
    ],
  };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={group} active />
    </QueryClientProvider>,
  );
  expect(view.getByText("Read web pages…")).toBeDefined();
  // The line, then the step in it.
  fireEvent.click(view.getByText("Read web pages…"));
  fireEvent.click(view.getAllByText("Search the web")[0] as HTMLElement);
  expect(view.getByText("query")).toBeDefined();
  expect(view.getAllByText("top 5 GDP 2025").length).toBeGreaterThan(0);
});

test("an app's card is drawn once a turn, even when the Bot also asks to show it", () => {
  const refusal = JSON.stringify(
    'Refused. [connect-app]{"serverId":"composio-airtable","title":"Airtable","agentId":"scout"} Connect Airtable and ask again.',
  );
  const shown = JSON.stringify(
    '[connect-app]{"serverId":"composio-airtable","title":"Airtable","agentId":"scout"} Connect Airtable.',
  );
  const items: VisibleChatItem[] = [
    { kind: "text", id: "q1", role: "user", text: "List my bases" },
    call("list", "mcp__composio-airtable__AIRTABLE_LIST_BASES", {}, refusal),
    call("show", "show_app_access", { app: "airtable" }, shown),
    text("a1"),
    { kind: "text", id: "q2", role: "user", text: "Try again" },
    call("show2", "show_app_access", { app: "airtable" }, shown),
  ];
  // The refused call keeps its card in its turn and the second card there is dropped. A later turn
  // that draws Airtable's card again keeps that one, and the earlier one goes.
  expect(dropRepeatedAppCards(items).map((item) => item.id)).toEqual([
    "q1",
    "a1",
    "q2",
    "show2",
  ]);
  expect(
    dropRepeatedAppCards(items.slice(0, 4)).map((item) => item.id),
  ).toEqual(["q1", "list", "a1"]);
});

/** A call to `app` refused for a person who hasn't connected it, as the server words it. */
function refusedCall(
  id: string,
  app: string,
  title: string,
  agentId = "scout",
) {
  return call(
    id,
    `mcp__${app}__ACTION_${id}`,
    {},
    JSON.stringify(
      `Refused. [connect-app]{"serverId":"${app}","title":"${title}","agentId":"${agentId}"} You have not connected your ${title} account. Connect it and ask again.`,
    ),
  );
}

test("two refused calls to the same app in one reply draw its card once, whatever app it is", () => {
  // A Composio app, an Arcade app and a server added by its address: the rule reads the card, not
  // where the app came from.
  for (const app of ["composio-googleads", "arcade-gmail", "srv_figma"]) {
    const items: VisibleChatItem[] = [
      { kind: "text", id: "q1", role: "user", text: "Find her email" },
      refusedCall("one", app, "The app"),
      refusedCall("two", app, "The app"),
      refusedCall("other", "composio-posthog", "PostHog"),
      text("a1"),
    ];
    expect(dropRepeatedAppCards(items).map((item) => item.id)).toEqual([
      "q1",
      "one",
      "other",
      "a1",
    ]);
  }
});

test("show_app_access before a refused call to the same app keeps only the first card", () => {
  const shown = JSON.stringify(
    '[connect-app]{"serverId":"composio-googleads","title":"Google Ads","agentId":"scout"} Google Ads is granted to you.',
  );
  const items: VisibleChatItem[] = [
    { kind: "text", id: "q1", role: "user", text: "Find her email" },
    call("show", "show_app_access", { app: "Google Ads" }, shown),
    refusedCall("one", "composio-googleads", "Google Ads"),
  ];
  expect(dropRepeatedAppCards(items).map((item) => item.id)).toEqual([
    "q1",
    "show",
  ]);
});

test("the same app's card for two different Bots in one conversation is two cards", () => {
  const items: VisibleChatItem[] = [
    { kind: "text", id: "q1", role: "user", text: "Both of you, check Gmail" },
    refusedCall("scout", "composio-gmail", "Gmail", "scout"),
    refusedCall("writer", "composio-gmail", "Gmail", "writer"),
  ];
  expect(dropRepeatedAppCards(items).map((item) => item.id)).toEqual([
    "q1",
    "scout",
    "writer",
  ]);
});

test("Show all follows output that grows after the first render", () => {
  const prototypes = [Element.prototype, HTMLElement.prototype];
  const saved = prototypes.map((prototype) => ({
    prototype,
    scroll: Object.getOwnPropertyDescriptor(prototype, "scrollHeight"),
    client: Object.getOwnPropertyDescriptor(prototype, "clientHeight"),
  }));
  let tall = false;
  for (const prototype of prototypes) {
    Object.defineProperty(prototype, "scrollHeight", {
      configurable: true,
      get: () => (tall ? 400 : 100),
    });
    Object.defineProperty(prototype, "clientHeight", {
      configurable: true,
      get: () => 160,
    });
  }
  try {
    const view = render(<StepOutput output="short" verbatim />);
    expect(view.queryByRole("button", { name: "Show all" })).toBeNull();
    tall = true;
    view.rerender(
      <StepOutput output="an answer that grew much longer" verbatim />,
    );
    expect(view.getByRole("button", { name: "Show all" })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Show all" })!);
    expect(view.getByRole("button", { name: "Show less" })).toBeTruthy();
  } finally {
    for (const { prototype, scroll, client } of saved) {
      if (scroll) Object.defineProperty(prototype, "scrollHeight", scroll);
      else delete (prototype as { scrollHeight?: number }).scrollHeight;
      if (client) Object.defineProperty(prototype, "clientHeight", client);
      else delete (prototype as { clientHeight?: number }).clientHeight;
    }
  }
});
