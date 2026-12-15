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
import { withFilters } from "@/components/audit/audit-filters";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import * as outcome from "@/lib/audit/outcome";
import { outcomeOf } from "@/lib/audit/outcome";
import { auditFilterParams } from "@/lib/audit/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { OUTCOME_BOT, OUTCOME_ROWS } from "./change-outcome-audit-rows";
import { seedAuditPage } from "./seed-audit-page";
import { settleReactWork } from "./settle-react-work";

/*
 * A stop that did not stop read as done. The server records a change that failed with
 * `outcome: "failed"` and why, and a change it started and could not confirm the end of with
 * `outcome: "unknown"`, under the change's own type. Activity drew both by their type, "A person
 * pressed stop" in the colour of a change that went through. Each says what came of it, and why.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const BOT = OUTCOME_BOT;
const ROWS = OUTCOME_ROWS;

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
  queryClient.setQueryData(agentKeys.list(false), [{ id: BOT, name: "Notes" }]);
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

/** Each row's What and its Decision with the lines under it, as drawn. */
function drawn(container: HTMLElement) {
  return [...container.querySelectorAll("tbody tr")].map((tr) => ({
    what: tr.querySelector("[data-column=what]")?.children[0]?.textContent,
    decision: [
      ...(tr.querySelector("[data-column=decision]")?.children ?? []),
    ].map((line) => line.textContent),
  }));
}

test("a change that failed, or whose end nobody could confirm, did not simply happen", () => {
  for (const changed of ROWS.slice(0, 2))
    expect(outcomeOf(changed)).toBe("did-not-happen");
  expect(outcomeOf(ROWS[2] as (typeof ROWS)[number])).toBe("allowed");
});

test("Activity says a stop that did not stop did not happen, and why", async () => {
  const view = await renderAdmin();
  expect(drawn(view.container)).toEqual([
    {
      what: "Stop the computer",
      decision: ["Did not happen", "The computer did not answer."],
    },
    {
      what: "Reset the computer",
      decision: [
        "Outcome unknown",
        "OpenBot started this change and could not record how it ended.",
      ],
    },
    { what: "Stop the computer", decision: ["A person pressed stop"] },
  ]);
});

test("the Did not happen view and chip ask the server for every change that failed, whatever its type", () => {
  // Its own types, and `changeOutcome`, which the server matches either way (a failed stop keeps its type).
  const view = (
    outcome as unknown as { didNotHappenFilter?: () => string }
  ).didNotHappenFilter?.();
  expect(view && auditFilterParams(view).changeOutcome).toBe("failed,unknown");
  expect(view && auditFilterParams(view).eventType).toContain(
    "computer.action_failed",
  );
  const chip = new URLSearchParams(
    withFilters("", { outcome: ["did-not-happen"] }).slice(1),
  );
  expect(chip.get("changeOutcome")).toBe("failed,unknown");
  // Blocked asks for nothing of the kind.
  expect(
    new URLSearchParams(withFilters("", { outcome: ["refused"] }).slice(1)).get(
      "changeOutcome",
    ),
  ).toBeNull();
});
