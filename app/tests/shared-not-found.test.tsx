import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Review Focus 1: a shared conversation's address, read by a request the server answers as not
 * found (an older tab, a pasted link, a person taken out). The group screen draws its own failure,
 * and nothing throws.
 */
const CHANNEL = "shared-1";
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.includes(`/conversations/${CHANNEL}`))
      return problem(
        404,
        "Couldn't find that conversation.",
        "CONVERSATION_NOT_FOUND",
      );
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    const bots = answerBotsList(url, init, { visible: [] });
    if (bots) return bots;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
});
afterAll(async () => {
  // Nothing of this file's screen or reads is left for the next file to find.
  cleanup();
  queryClient.clear();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("a shared conversation the person lost access to says so plainly, with the way back and no Retry", async () => {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <GroupChat channelId={CHANNEL} shared />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(
    () =>
      expect(
        view.container.querySelector("[data-slot=access-lost]"),
      ).toBeTruthy(),
    { timeout: 3000 },
  );
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(
    view
      .getByRole("button", { name: "Go to your conversations" })
      .getAttribute("href"),
  ).toBe("/");
});
