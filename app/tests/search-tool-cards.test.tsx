import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { ArtifactListCard } from "@/components/artifacts/artifact-tool-cards";
import { ListConversationFilesCard } from "@/components/settings-tools/list-conversation-files-card";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The chat cards for what a Bot found with search's narrowings (the server's list filters):
 *
 * - `list_conversation_files` with `name` says the words, how many it found across the person's
 *   conversations, and each file or artifact with the conversation it is in; Show in chat goes there;
 * - `artifact_list` with `bot` and `kind` says the Bot by its name, even when the call gave its id,
 *   and the kind as the list's filter.
 *
 * Drawn from the tool's answer alone, as after a reload.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The card in the app's router, at a conversation, with a route for every other conversation. */
function draw(card: () => ReactNode) {
  const root = createRootRoute();
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: card,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/channel/conv-here"] }),
    routeTree: root.addChildren([channel]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const found = (
  id: string,
  kind: "file" | "artifact",
  conversationId: string,
  conversationTitle: string,
) => ({
  id,
  kind,
  title: kind === "file" ? "budget-2027.xlsx" : "Budget plan",
  createdAt: "2026-12-30T10:00:00.000Z",
  messageId: `msg-${id}`,
  botId: "bot-ledger",
  conversationId,
  conversationTitle,
  ...(kind === "file"
    ? {
        file: {
          attachmentId: `att-${id}`,
          name: "budget-2027.xlsx",
          mimeType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 18_000,
          producer: "person",
          url: `/attachments/att-${id}`,
        },
      }
    : {
        artifact: {
          artifactId: `art-${id}`,
          kind: "document",
          title: "Budget plan",
        },
      }),
});

test("files found by name say how many, each with the conversation it is in, and Show in chat goes there", async () => {
  const { view, router } = draw(() => (
    <ListConversationFilesCard
      args={{ name: "budget" }}
      output={{
        items: [
          found("f1", "file", "conv-finance", "Finance weekly"),
          found("a1", "artifact", "conv-board", "Board prep"),
        ],
        nextCursor: null,
      }}
      state="done"
      tool="list_conversation_files"
    />
  ));
  const list = await view.findByText("2 found in your conversations.");
  const card = list.closest<HTMLElement>("[data-settings-card]");
  if (!card) throw new Error("no card");
  const rows = [
    ...card.querySelectorAll<HTMLElement>(
      "[data-slot=files-found] [data-slot=files-row]",
    ),
  ];
  // The person's own file is found too, not only what Bots made, in the server's order.
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("Finance weekly");
  expect(rows[1]?.textContent).toContain("Board prep");
  fireEvent.click(
    within(rows[1] as HTMLElement).getByRole("button", {
      name: "Show Budget plan in chat",
    }),
  );
  await view.findByText("2 found in your conversations.");
  expect(router.state.location.pathname).toBe("/channel/conv-board");
});

test("artifacts listed for a Bot name it, even by its id, with the kind asked for", async () => {
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "bot-ledger", name: "Ledger" },
  ] as never);
  const { view } = draw(() => (
    <ArtifactListCard
      artifacts={[
        {
          id: "art-1",
          title: "Budget plan",
          kind: "document",
          version: 3,
          visibility: "private",
          url: "/artifacts/art-1",
        } as never,
      ]}
      bot="bot-ledger"
      kind="document"
    />
  ));
  const card = await view.findByRole("region", { name: "Artifacts found" });
  expect(within(card).getByText("Artifacts made with Ledger")).toBeTruthy();
  expect(
    [...card.querySelectorAll<HTMLElement>("[data-filters] [data-filter]")].map(
      (chip) => `${chip.dataset.filter}:${chip.dataset.value}`,
    ),
  ).toEqual(["kind:document"]);
});
