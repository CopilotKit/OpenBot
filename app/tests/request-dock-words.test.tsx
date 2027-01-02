import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { AnswerDialog } from "@/components/approvals/waiting";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import type { BotRequest } from "@/lib/api/generated/model";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { interruptRequest, questionRequest } from "./bot-requests.data";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A BOT'S QUESTION READS IN THE DOCK AS THE CHAT DRAWS IT.
 *
 * SEEN IN REAL USE: a Bot asked "Which venue should I **book** for the offsite?", a blank line, then a
 * "- " line for each venue. The server gives those words whole as the request's subject; the dock drew
 * the subject as plain text in its card's heading, so the list ran into one line with its "-" marks
 * and the `**` showed as typed. The test built its question by hand with the words in the message, a
 * shape the server never sends, and passed.
 *
 * Here the requests come as the server builds them (bot-requests.data.ts, typed as the API's own
 * `BotRequest`), for a Bot of OpenBot's own (`ask_person`) and for a Bot connected over plain AG-UI
 * (its interrupt's prompt), word for word as asked. The card's heading is its first paragraph with
 * its bold, the list is a list under it, the card's name is its plain words in one line, and no
 * markdown mark shows. The box that answers a question outside a conversation draws it the same way.
 *
 * Everything below `fetch` is real: the dock, its hooks, the generated client, the query cache, the
 * chat's markdown. The browser's look of the same cards, light and dark at 1440 and 390, is the
 * end-to-end run's (qbody-3/e2e-steps.md in the build notes).
 */
const NativeResponse = globalThis.Response;
const BOT = "general-assistant";
const CONVERSATION = "conv-offsite";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

/** Word for word as a Bot asked it on a live run. */
const ASKED = [
  "Which venue should I **book** for the offsite?",
  "",
  "- Lisbon: river view, 40 seats",
  "- Porto: old town, 30 seats",
  "- Madrid: near the airport, 50 seats",
].join("\n");
const LEAD = "Which venue should I book for the offsite?";
const ITEMS = [
  "Lisbon: river view, 40 seats",
  "Porto: old town, 30 seats",
  "Madrid: near the airport, 50 seats",
];
const IN_ONE_LINE =
  "Which venue should I book for the offsite? Lisbon: river view, 40 seats; Porto: old town, 30 seats; Madrid: near the airport, 50 seats";

/** What the server lists as waiting on the person. */
let waiting: BotRequest[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setCurrentOrganization("default");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === REQUESTS)
        return NativeResponse.json({
          requests: waiting,
          counts: { open: waiting.length, later: 0 },
          nextCursor: null,
        });
      if (url.pathname === `${CONVERSATIONS_PATH}/${CONVERSATION}`)
        return NativeResponse.json({
          conversation: {
            id: CONVERSATION,
            name: "Offsite",
            botIds: [BOT],
            threadId: "thread-offsite",
            active: true,
            lastMessageAt: null,
            createdAt: "2026-12-30T09:00:00.000Z",
          },
        });
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  waiting = [];
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

function Conversation() {
  const dock = useRequestDock({
    conversationId: CONVERSATION,
    botId: BOT,
    botName: "General Assistant",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return <div>{dock.dock}</div>;
}

function draw() {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    listFilters: true,
  } satisfies DeploymentCapabilities);
  const router = createRouter({
    routeTree: createRootRoute({ component: Conversation }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const HERE = { botId: BOT, conversationId: CONVERSATION, minute: 1 };

for (const [who, asked] of [
  [
    "a Bot of OpenBot's own (ask_person)",
    questionRequest({
      ...HERE,
      id: "venue",
      question: ASKED,
      options: ["Lisbon", "Porto", "Madrid"],
    }),
  ],
  [
    "a Bot connected over plain AG-UI (its interrupt)",
    interruptRequest({
      ...HERE,
      id: "interrupt-venue",
      prompt: ASKED,
      interruptId: "interrupt-1",
      responseSchema: { type: "string" },
    }),
  ],
] as const)
  test(`the dock card draws the question of ${who} as the chat does: its bold in the heading, its list as a list`, async () => {
    waiting = [asked];
    const view = draw();
    const heading = await view.findByRole(
      "heading",
      { level: 3, name: LEAD },
      { timeout: 10_000 },
    );
    // The heading keeps its role and draws the first paragraph's bold as bold.
    expect(
      [...heading.querySelectorAll("strong")].map((one) => one.textContent),
    ).toEqual(["book"]);
    const card = view.getByRole("article");
    // The list under it, as list items.
    await waitFor(() =>
      expect(
        within(card)
          .getAllByRole("listitem")
          .map((one) => one.textContent?.trim()),
      ).toEqual(ITEMS),
    );
    // The card's name, in one line: its plain words.
    expect(card.getAttribute("aria-label")).toBe(IN_ONE_LINE);
    // No markdown mark shows anywhere in the dock.
    expect(card.textContent).not.toContain("**");
    expect(card.textContent).not.toContain("- Lisbon");
  });

test("the box that answers a question outside a conversation heads it with its first paragraph and draws its list", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AnswerDialog
        onOpenChange={() => {}}
        open
        question={{
          id: "question-venue",
          botId: BOT,
          threadId: "thread-venue",
          question: ASKED,
          why: "All three are free that week.\nThe team is 35 people.",
          createdAt: "2026-12-31T10:00:00.000Z",
        }}
      />
    </QueryClientProvider>,
  );
  const dialog = await view.findByRole(
    "dialog",
    { name: LEAD },
    { timeout: 10_000 },
  );
  const heading = within(dialog).getByRole("heading", { level: 2 });
  expect(
    [...heading.querySelectorAll("strong")].map((one) => one.textContent),
  ).toEqual(["book"]);
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((one) => one.textContent?.trim()),
  ).toEqual(ITEMS);
  expect(dialog.textContent).not.toContain("**");
  expect(dialog.textContent).not.toContain("- Lisbon");
});
