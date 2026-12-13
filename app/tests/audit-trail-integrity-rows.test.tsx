import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { outcomeOf, REFUSED_EVENT_TYPES } from "@/lib/audit/outcome";
import { deploymentKeys } from "@/lib/deployment/queries";
import { seedAuditPage } from "./seed-audit-page";
import { settleReactWork } from "./settle-react-work";

/*
 * What a Bot's computer and OpenBot do by themselves, on Activity: a connection the computer's network
 * rules refused, a command a person typed into the Bot's terminal while in control, a broken computer
 * OpenBot replaced, records the computer could not keep, and old activity the retention policy deleted.
 * Each reads in words, says what came of it, and says why.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const BOT = "agent_research";

function row(
  id: string,
  minute: number,
  eventType: string,
  payload: Record<string, unknown>,
  initiatorKind = "deployment",
) {
  return {
    id,
    actorUserId: null,
    initiatorKind,
    initiatorId: null,
    eventType,
    targetType: eventType.startsWith("audit.") ? "audit_trail" : "computer",
    targetId: eventType.startsWith("audit.") ? "default" : BOT,
    payload,
    createdAt: `2026-12-02T17:${String(minute).padStart(2, "0")}:00Z`,
  };
}

const ROWS = [
  row("refused", 59, "computer.network_refused", {
    computer: "person:ben",
    person: "ben",
    bot: BOT,
    host: "tracker.example.com",
    port: 443,
    via: "shell",
    reason: "This Bot may not connect to tracker.example.com:443.",
    count: 3,
  }),
  row(
    "typed",
    58,
    "computer.terminal_command",
    {
      computer: "person:ben",
      person: "ben",
      bot: BOT,
      actor: "ben",
      command: "export GITHUB_TOKEN=ghp_…[REDACTED]",
    },
    "person",
  ),
  row("replaced", 57, "computer.replaced", {
    computer: "person:ben",
    person: "ben",
    by: "openbot",
    why: "broken",
    failed: ["shell"],
    reason:
      "This computer said it could no longer work, so OpenBot replaced it from its image. Its files and sign-ins are kept.",
  }),
  row("dropped", 56, "computer.reports_dropped", {
    computer: "person:ben",
    person: "ben",
    dropped: 4,
    reason:
      "This computer had more to report than it could keep, so 4 reports were not kept: refused connections or commands typed into its terminal.",
  }),
  row("swept", 55, "audit.retention_swept", {
    by: "retention",
    trail: "organization",
    deleted: 1200,
    retentionDays: 90,
    reason:
      "Activity older than 90 days is deleted, as this deployment's retention policy says. 1200 rows were deleted.",
  }),
];

async function renderAdmin() {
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
    { id: BOT, name: "Research" },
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

/** Each row's What (its words and its subject), and its Decision with the lines under it, as drawn. */
function drawn(container: HTMLElement) {
  return [...container.querySelectorAll("tbody tr")].map((tr) => {
    const what = tr.querySelector("[data-column=what]");
    return {
      what: what?.children[0]?.textContent,
      on: what?.children[1]?.textContent ?? null,
      decision: [
        ...(tr.querySelector("[data-column=decision]")?.children ?? []),
      ].map((line) => line.textContent),
    };
  });
}

test("a connection the computer refused is a refusal, in the Blocked view's list", () => {
  expect(outcomeOf("computer.network_refused")).toBe("refused");
  expect(REFUSED_EVENT_TYPES as readonly string[]).toContain(
    "computer.network_refused",
  );
  // Records the computer could not keep are a gap, not something allowed.
  expect(outcomeOf("computer.reports_dropped")).toBe("did-not-happen");
});

test("Activity draws what the computer and OpenBot did by themselves in words, with what came of it and why", async () => {
  const view = await renderAdmin();
  expect(drawn(view.container)).toEqual([
    {
      what: "Reach a site from the computer",
      on: "tracker.example.com:443 · 3 times",
      decision: [
        "Blocked by the network rules",
        "This Bot may not connect to tracker.example.com:443.",
      ],
    },
    {
      what: "Run a command in the terminal",
      on: "export GITHUB_TOKEN=ghp_…[REDACTED]",
      decision: ["Typed by a person in control"],
    },
    {
      what: "Replace a broken computer",
      on: null,
      decision: [
        "Replaced by OpenBot",
        "This computer said it could no longer work, so OpenBot replaced it from its image. Its files and sign-ins are kept.",
      ],
    },
    {
      what: "Keep a record of the computer",
      on: null,
      decision: [
        "Some of the record was lost",
        "This computer had more to report than it could keep, so 4 reports were not kept: refused connections or commands typed into its terminal.",
      ],
    },
    {
      what: "Delete old activity",
      on: "1200 rows",
      decision: [
        "Deleted by the retention policy",
        "Activity older than 90 days is deleted, as this deployment's retention policy says. 1200 rows were deleted.",
      ],
    },
  ]);
  // No stored name reaches the screen.
  expect(view.container.textContent).not.toContain("network_refused");
  expect(view.container.textContent).not.toContain("retention_swept");
});
