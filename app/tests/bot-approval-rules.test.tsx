import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { MOVE_HOLD_RULE_TEXT } from "@/components/approvals/rules";
import {
  approvalInboxResponse,
  approvalWriteResponse,
  PERSON_APPROVAL_RULES_PATH,
  personApprovalRulePath,
} from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/** A Bot's Approval rules page: the person's rules for this Bot, and the team rules that reach it. */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const rule = (id: string, botId: string, toolRef: string) => ({
  id,
  botId,
  toolRef,
  effect: "*",
  scope: "*",
  behaviour: "ask",
});

const sent: { path: string; method: string; body: unknown }[] = [];
function serving({
  customRulesEnabled = true,
  more = [] as ReturnType<typeof rule>[],
  /** The rules the server marks as the move rule (`moveHold`). */
  moveHold = [] as string[],
} = {}) {
  sent.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") {
      sent.push({
        path: url,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      return approvalWriteResponse(input, init) ?? Response.json({ ok: true });
    }
    const answer = inbox(input);
    if (
      moveHold.length === 0 ||
      url.split("?")[0] !== PERSON_APPROVAL_RULES_PATH
    )
      return answer;
    // The contract-checked answer, with the move rule marked as a server that sends `moveHold` does.
    const body = await answer.json();
    for (const each of body.approvalRules)
      if (moveHold.includes(each.id)) each.moveHold = true;
    return Response.json(body);
  }) as unknown as typeof fetch;
  const inbox = (input: RequestInfo | URL) =>
    approvalInboxResponse(input, {
      enabled: true,
      requests: [],
      questions: [],
      rules: [
        rule("mine", "expenses", "mcp/gmail/*"),
        rule("other", "knowledge", "mcp/drive/*"),
        rule("every", "*", "mcp/slack/*"),
        ...more,
      ],
      teamRules: [
        rule("team-every", "*", "mcp/drive/share"),
        rule("team-expenses", "expenses", "computer_click"),
        rule("team-knowledge", "knowledge", "host/*"),
      ],
      preferences: { enabled: true, autoReview: false, hostCommands: "ask" },
      team: {
        enforceAutoReview: false,
        customRulesEnabled,
        hostCommandsCap: "allow",
      },
      hostCommands: "ask",
    }) as Response;
}

function draw(mayChangeBot = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <BotApprovalRules agentId="expenses" mayChangeBot={mayChangeBot} />
      ),
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("only this Bot's own rules can be changed, and the team rules that reach it are shown locked", async () => {
  serving();
  const view = draw();
  expect(
    await view.findByRole("combobox", {
      name: "Behaviour for Any action on Gmail",
    }),
  ).toBeTruthy();
  expect(
    view.queryByRole("combobox", { name: "Behaviour for Any action on drive" }),
  ).toBeNull();
  expect(
    view.queryByRole("combobox", { name: "Behaviour for Any action on Slack" }),
  ).toBeNull();
  expect(view.getByText("Share on drive")).toBeTruthy();
  expect(view.getByText("Click")).toBeTruthy();
  expect(view.queryByText("Any action in your folders")).toBeNull();
});

test("a rule added here is for this Bot, with no Bot to type", async () => {
  serving();
  const view = draw();
  await view.findByText("Add a rule");
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Add a rule/ }));
  await user.type(
    await view.findByRole("textbox", { name: "Tool or connector" }),
    "mcp/notion/*",
  );
  expect(view.queryByRole("textbox", { name: "Bot" })).toBeNull();
  await user.click(view.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: "/api/v2/organizations/default/people/me/approval-rules",
      method: "POST",
      body: {
        botId: "expenses",
        toolRef: "mcp/notion/*",
        effect: "*",
        scope: "*",
        behaviour: "ask",
      },
    }),
  );
});

const HOLD_ID = "move-held-to-ask:owner-1:expenses";
/** The rule a Bot keeps after a move; marked only where a test serves `moveHold` for it. */
const holdRule = { ...rule(HOLD_ID, "expenses", "*"), effect: "write" };
const second = rule("second", "expenses", "mcp/linear/*");

/** The team rules that reach this Bot, always Locked. */
const TEAM_ROWS = 2;

const behaviours = (view: ReturnType<typeof draw>) =>
  view.getAllByRole("combobox", { name: /^Behaviour for / });

test("with no rule marked as the move rule, every rule reads as before, Locked or not", async () => {
  for (const customRulesEnabled of [false, true]) {
    // Its id is the move rule's, and with no `moveHold` it is a rule like any other.
    serving({ customRulesEnabled, more: [second, holdRule] });
    const view = draw();
    await view.findByRole("combobox", {
      name: "Behaviour for Any action on Gmail",
    });
    const ruleCount = 3;
    expect(view.queryByText(MOVE_HOLD_RULE_TEXT)).toBeNull();
    if (customRulesEnabled) {
      expect(view.getAllByText("Locked").length).toBe(TEAM_ROWS);
      expect(view.getAllByRole("button", { name: "Remove" }).length).toBe(
        ruleCount,
      );
    } else {
      expect(view.getAllByText("Locked").length).toBe(TEAM_ROWS + ruleCount);
      expect(view.queryAllByRole("button", { name: "Remove" })).toEqual([]);
    }
    cleanup();
  }
});

test("a viewer who may not change the Bot sees what the move rule does, and nothing to remove", async () => {
  serving({
    customRulesEnabled: false,
    more: [second, holdRule],
    moveHold: [HOLD_ID],
  });
  const view = draw(false);
  await view.findByRole("combobox", {
    name: "Behaviour for Any action on Gmail",
  });
  expect(view.getByText(MOVE_HOLD_RULE_TEXT)).toBeTruthy();
  expect(view.getAllByText("Locked").length).toBe(TEAM_ROWS + 2);
  expect(view.queryAllByRole("button", { name: "Remove" })).toEqual([]);
  for (const select of behaviours(view))
    expect(
      select.hasAttribute("disabled") ||
        select.hasAttribute("data-disabled") ||
        select.getAttribute("aria-disabled") === "true",
    ).toBe(true);
});

test("with custom rules off, the move rule alone can be removed, and says what it does before Remove", async () => {
  serving({
    customRulesEnabled: false,
    more: [second, holdRule],
    moveHold: [HOLD_ID],
  });
  const view = draw();
  await view.findByRole("combobox", {
    name: "Behaviour for Any action on Gmail",
  });
  // The two ordinary rules stay Locked; the move rule's sentence is on its row in place of Locked.
  expect(view.getAllByText("Locked").length).toBe(TEAM_ROWS + 2);
  expect(view.getByText(MOVE_HOLD_RULE_TEXT)).toBeTruthy();
  const remove = view.getAllByRole("button", { name: "Remove" });
  expect(remove.length).toBe(1);
  const user = userEvent.setup({ document });
  await user.click(remove[0] as HTMLElement);
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: personApprovalRulePath(HOLD_ID),
      method: "DELETE",
      body: undefined,
    }),
  );
});

test("with custom rules on, the move rule's behaviour is fixed and Remove is all it offers; other rules keep theirs", async () => {
  serving({ more: [second, holdRule], moveHold: [HOLD_ID] });
  const view = draw();
  const ordinary = await view.findByRole("combobox", {
    name: "Behaviour for Any action on Gmail",
  });
  const held = view.getByRole("combobox", { name: "Behaviour for Any action" });
  const fixed = (select: HTMLElement) =>
    select.hasAttribute("disabled") ||
    select.hasAttribute("data-disabled") ||
    select.getAttribute("aria-disabled") === "true";
  expect(fixed(held)).toBe(true);
  expect(fixed(ordinary)).toBe(false);
  expect(view.getByText(MOVE_HOLD_RULE_TEXT)).toBeTruthy();
  // Remove on the two ordinary rules and on the move rule.
  expect(view.getAllByRole("button", { name: "Remove" }).length).toBe(3);
});

test("a personal rule whose Bot is a pattern matching this Bot is shown and can be removed here", async () => {
  serving();
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await served(input, init);
    if (
      String(input).split("?")[0] !== PERSON_APPROVAL_RULES_PATH ||
      (init?.method ?? "GET") !== "GET"
    )
      return response;
    const body = await response.json();
    body.approvalRules.push(rule("pattern", "exp*", "mcp/linear/*"));
    return Response.json(body);
  }) as unknown as typeof fetch;
  const view = draw();
  expect(
    await view.findByRole("combobox", {
      name: "Behaviour for Any action on Linear",
    }),
  ).toBeTruthy();
});
