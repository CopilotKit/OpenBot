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
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import type { OrganizationMember } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  MEMBERS_PATH,
  MEMBERS_READ_PATH,
  membersReadBeforeResponse,
  membersReadResponse,
  membersResponse,
  organizationMember,
} from "./organizations-api";
import { seedAuditPage } from "./seed-audit-page";
import { settleReactWork } from "./settle-react-work";

/**
 * WHO STARTED EACH ROW on Admin, Audit, in an organization of thousands.
 *
 * The page names the person behind each row by the address the People page shows. It read every
 * member of the organization to do it, a hundred at a time: in an organization of 3,000 that is 30
 * requests before a row has a name, and 500 in one of 50,000. Now it reads the people the rows shown
 * name, by their ids (readOrganizationMembers), one request for a page of rows. An OpenBot from
 * before that operation is read the old way, until everybody asked for is found.
 *
 * Drawn as the page draws it, the API answered at its own addresses in its own shapes.
 */

beforeAll(() => GlobalRegistrator.register());
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const BOT = "expenses";

/** Kiln: 3,000 people, Ada at 1,200, Bo at 2,950 and Cy near the start. */
const filler = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) =>
    organizationMember(
      `Member ${from + index}`,
      `member${from + index}@kiln.test`,
      "member",
    ),
  );
const ADA = organizationMember("Ada Lovelace", "ada@kiln.test", "admin");
const BO = organizationMember("Bo Diddley", "bo@kiln.test", "member");
const CY = organizationMember("Cy Twombly", "cy@kiln.test", "member");
const KILN: OrganizationMember[] = [
  ...filler(1, 10),
  CY,
  ...filler(11, 1_189),
  ADA,
  ...filler(1_200, 1_749),
  BO,
  ...filler(2_949, 49),
];

function row(id: string, minute: number, actorUserId: string) {
  return {
    id,
    actorUserId,
    initiatorId: null,
    initiatorKind: "person",
    eventType: "mcp.call_succeeded",
    targetType: "mcp_server",
    targetId: "composio-gmail",
    payload: { server: "composio-gmail", tool: "GMAIL_SEND_EMAIL", bot: BOT },
    createdAt: `2026-11-08T17:${String(minute).padStart(2, "0")}:00Z`,
  };
}

/** Newest first: Ada twice, Bo, Cy, and somebody no longer a member. */
const ROWS = [
  row("one", 59, ADA.id),
  row("two", 58, BO.id),
  row("three", 57, ADA.id),
  row("four", 56, CY.id),
  row("five", 55, "usr_gone"),
];

type Sent = { method: string; path: string; body?: string };

function serving({ older = false }: { older?: boolean } = {}): Sent[] {
  const sent: Sent[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const path = url.split("?")[0] ?? url;
    sent.push({
      method,
      path,
      ...(typeof init?.body === "string" ? { body: init.body } : {}),
    });
    if (path === ME_PATH)
      return meResponse({
        user: { id: "usr_reader", role: "admin", name: "Reader" },
      });
    if (method === "POST" && path === MEMBERS_READ_PATH)
      return older
        ? membersReadBeforeResponse()
        : membersReadResponse(init, KILN);
    if (method === "GET" && path === MEMBERS_PATH)
      return membersResponse(url, KILN);
    return Response.json({});
  }) as unknown as typeof fetch;
  return sent;
}

async function drawn() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  seedAuditPage(queryClient, "", { events: ROWS });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: BOT, name: "Expenses" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText("Decision");
  return view;
}

/** Who started each row, as drawn. */
const startedBy = (container: HTMLElement) =>
  [...container.querySelectorAll("tbody tr")].map(
    (tr) =>
      [...(tr.querySelector("[data-column=bot]")?.children ?? [])][1]
        ?.textContent ?? "",
  );

test("each row names who started it, read by the ids on the page: one request, never the whole organization", async () => {
  const sent = serving();
  const view = await drawn();
  await waitFor(() =>
    expect(startedBy(view.container)).toEqual([
      expect.stringContaining(ADA.email),
      expect.stringContaining(BO.email),
      expect.stringContaining(ADA.email),
      expect.stringContaining(CY.email),
      // No longer a member: the page has no name to give.
      expect.not.stringContaining("@"),
    ]),
  );
  const asked = sent.filter((each) => each.path.startsWith(MEMBERS_PATH));
  expect(asked.map((each) => each.method)).toEqual(["POST"]);
  expect((JSON.parse(asked[0]?.body ?? "{}") as { ids: string[] }).ids).toEqual(
    [ADA.id, BO.id, CY.id, "usr_gone"].sort(),
  );
});

test("an OpenBot from before readOrganizationMembers is read a page at a time, only until everybody on the rows is found", async () => {
  const sent = serving({ older: true });
  const view = await drawn();
  await waitFor(() =>
    expect(startedBy(view.container).slice(0, 4)).toEqual([
      expect.stringContaining(ADA.email),
      expect.stringContaining(BO.email),
      expect.stringContaining(ADA.email),
      expect.stringContaining(CY.email),
    ]),
  );
  const pages = sent.filter(
    (each) => each.method === "GET" && each.path === MEMBERS_PATH,
  );
  // Somebody on the rows isn't a member, so it reads to the end: all 30 pages, as it always did.
  expect(pages).toHaveLength(30);
});
