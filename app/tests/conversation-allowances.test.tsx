import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { queryClient } from "@/query-client";
import {
  approvalInboxResponse,
  CONVERSATION_GRANTS_PATH,
  noContentResponse,
} from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * What the person allowed for a conversation is shown in that conversation, with a way to turn it
 * off: "Send message on Slack is allowed in this conversation. Turn off".
 */

const originalFetch = globalThis.fetch;
let grants: { id: string; threadId: string; [key: string]: unknown }[] = [];
const revoked: string[] = [];
/** The query each read of the answers was sent with. */
const asked: string[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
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
      if (url.pathname === CONVERSATION_GRANTS_PATH) asked.push(url.search);
      {
        const approvals = approvalInboxResponse(url.href, {
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          conversationGrants: grants,
          questions: [],
        });
        if (approvals) return approvals;
      }
      if (
        url.pathname.startsWith(`${CONVERSATION_GRANTS_PATH}/`) &&
        init?.method === "DELETE"
      ) {
        const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        revoked.push(id);
        grants = grants.filter((grant) => grant.id !== id);
        return noContentResponse();
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  grants = [];
  revoked.length = 0;
  asked.length = 0;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const draw = (threadId: string) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ConversationAllowances threadId={threadId} />
    </QueryClientProvider>,
  );

const slackSend = {
  id: "grant-1",
  threadId: "thread-1",
  botId: "assistant",
  toolRef: "composio-slack/SLACK_SEND_MESSAGE",
  effect: "write",
  scope: "composio-slack",
  kind: "sending",
  createdAt: "2026-11-09T10:00:00.000Z",
};

test("a conversation shows what it allows, and Turn off turns it off", async () => {
  grants = [slackSend];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(line.textContent).toContain(
    "Send message on Slack is allowed in this conversation.",
  );
  fireEvent.click(
    view.getByRole("button", { name: "Turn off: Send message on Slack" }),
  );
  await waitFor(() => expect(revoked).toEqual(["grant-1"]));
  await waitFor(() =>
    expect(
      view.queryByRole("region", { name: "Allowed in this conversation" }),
    ).toBeNull(),
  );
});

test("another conversation's answer isn't shown here", async () => {
  grants = [{ ...slackSend, threadId: "thread-2" }];
  const view = draw("thread-1");
  await settleReactWork();
  await waitFor(() =>
    expect(
      queryClient.getQueryData(["approvals", "grants", "thread-1"]),
    ).toBeTruthy(),
  );
  expect(
    view.queryByRole("region", { name: "Allowed in this conversation" }),
  ).toBeNull();
});

/*
 * FOUND HERE: the line was drawn from the person's answers in every conversation, which stopped at
 * the newest hundred, so an answer older than a hundred others was in force with no line to see it
 * by or turn it off. Now the conversation asks for its own answers alone, all of them.
 */
test("a conversation asks for its own answers alone, however many others the person has", async () => {
  grants = [
    ...Array.from({ length: 150 }, (_, index) => ({
      ...slackSend,
      id: `elsewhere-${index}`,
      threadId: `thread-other-${index}`,
    })),
    { ...slackSend, id: "here", threadId: "thread-old" },
  ];
  const view = draw("thread-old");
  const line = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(line.textContent).toContain(
    "Send message on Slack is allowed in this conversation.",
  );
  expect(asked).toEqual(["?conversationId=thread-old&limit=100"]);
});

/*
 * FROM DOGFOODING, 2026-12-02: "these notifications should get an x to dismiss button." The lines
 * piled up for the life of a conversation, and the only way to clear one was Turn off, which takes
 * the permission back.
 */
test("the X hides a line and keeps the action allowed", async () => {
  grants = [
    slackSend,
    {
      ...slackSend,
      id: "grant-3",
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
    },
  ];
  const view = draw("thread-1");
  const section = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  fireEvent.click(
    view.getByRole("button", { name: "Hide: Send message on Slack" }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Turn off: Send message on Slack" }),
    ).toBeNull(),
  );
  expect(section.textContent).not.toContain("Send message on Slack");
  // The other line stays, and the hidden one is counted on one quiet line.
  expect(section.textContent).toContain("Send email on Gmail");
  expect(section.textContent).toContain("1 more action is allowed here.");
  await settleReactWork();
  expect(revoked).toEqual([]);
  expect(grants.map((grant) => grant.id)).toEqual(["grant-1", "grant-3"]);
});

test("a hidden line stays hidden after a reload, and Show brings it back to turn off", async () => {
  grants = [slackSend];
  let view = draw("thread-1");
  fireEvent.click(
    await view.findByRole("button", { name: "Hide: Send message on Slack" }),
  );
  await view.findByRole("button", { name: "Show the hidden action" });

  // A reload: nothing held in the page, only what the browser kept.
  cleanup();
  queryClient.clear();
  view = draw("thread-1");
  const section = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(section.textContent).toContain("1 action is allowed here.");
  expect(
    view.queryByRole("button", { name: "Turn off: Send message on Slack" }),
  ).toBeNull();
  expect(revoked).toEqual([]);

  // A new grant in the same conversation shows its own line.
  grants = [
    slackSend,
    {
      ...slackSend,
      id: "grant-4",
      toolRef: "composio-slack/SLACK_ADD_REACTION",
    },
  ];
  await queryClient.invalidateQueries();
  await view.findByRole("button", { name: /^Hide: / });
  expect(
    view.queryByRole("button", { name: "Hide: Send message on Slack" }),
  ).toBeNull();

  // Show brings the hidden line back, with Turn off.
  fireEvent.click(view.getByRole("button", { name: "Show the hidden action" }));
  fireEvent.click(
    await view.findByRole("button", {
      name: "Turn off: Send message on Slack",
    }),
  );
  await waitFor(() => expect(revoked).toEqual(["grant-1"]));
});

test("a step on a website says the kind it allows there, not every click", async () => {
  grants = [
    {
      ...slackSend,
      id: "grant-2",
      toolRef: "computer_click",
      scope: "chat.example.com",
    },
  ];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(line.textContent).toContain(
    "Sending to other people on chat.example.com is allowed in this conversation.",
  );
});

test("a link's website, allowed with Allow all for this website, names that website and no other", async () => {
  const { kind: _none, ...grant } = slackSend;
  grants = [
    {
      ...grant,
      id: "grant-3",
      toolRef: "links/*",
      effect: "*",
      scope: "docs.example.com",
    },
  ];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(line.textContent).toContain(
    "Opening links on docs.example.com is allowed in this conversation.",
  );
});
