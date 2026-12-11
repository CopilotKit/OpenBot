import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  RunPausedArriving,
  RunPausedCard,
} from "@/components/decisions/run-paused-card";
import { ApprovalCard } from "@/components/gallery/decisions";
import type { RunPausedArgs } from "@/lib/copilot/run-paused";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A paused run's card in each of its states, beside the app's own approval card in the matching state,
 * as a page of its own for run-paused-card-layout.test.tsx to bundle and load in a browser. Each column
 * is a conversation's column, `?width=<px>` wide.
 */
const params = new URLSearchParams(location.search);
const width = Number(params.get("width") ?? 420);

window.fetch = (async () => Response.json({})) as unknown as typeof fetch;
setCurrentOrganization("default");

const PROGRESSING: RunPausedArgs = {
  reason: "step_limit",
  verdict: "progressing",
  summary: "Read 6 of the 9 dashboard pages and noted each total.",
  steps: 120,
};
const FOUND: RunPausedArgs = {
  reason: "cost_limit",
  verdict: "found",
  summary: "Has this week's revenue and sign-ups; churn is still missing.",
  found:
    "- **Revenue:** $48,200, up 6% on last week\n- **Sign-ups:** 312\n- **Top source:** the pricing page, [see the report](https://example.com/reports/weekly-revenue-and-sign-ups-by-source)",
  steps: 96,
};
const LOOPING: RunPausedArgs = {
  reason: "step_limit",
  verdict: "looping",
  summary: "It kept opening the same page without getting further.",
  repeated:
    "Clicked Next on the dashboard's last page, 40 times, and got the same page each time.",
  steps: 120,
};

const APPROVAL = {
  title: "Refund this order?",
  summary:
    "The customer was charged twice for the same order and the second charge has not settled.",
  details: [
    { label: "Amount", value: "$128.40" },
    { label: "Customer", value: "Northwind Traders" },
  ],
  approveLabel: "Refund",
};

const respond = async () => {};

/** One row: the app's approval card in a state, and the paused run's card in the matching one. */
function Row({
  state,
  approval,
  paused,
}: {
  state: string;
  approval: ReactNode;
  paused: ReactNode;
}) {
  return (
    <div className="flex items-start gap-6" data-row={state}>
      <div data-slot="column" data-side="approval" style={{ width }}>
        {approval}
      </div>
      <div data-slot="column" data-side="paused" style={{ width }}>
        {paused}
      </div>
    </div>
  );
}

function Page() {
  return (
    <div
      className="flex flex-col gap-4 bg-background p-4"
      data-slot="run-paused-cards"
    >
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={respond}
            result={undefined}
            status="executing"
          />
        }
        paused={<RunPausedCard args={PROGRESSING} onAnswer={() => {}} />}
        state="waiting-progressing"
      />
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={respond}
            result={undefined}
            status="executing"
          />
        }
        paused={<RunPausedCard args={FOUND} onAnswer={() => {}} />}
        state="waiting-found"
      />
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={respond}
            result={undefined}
            status="executing"
          />
        }
        paused={<RunPausedCard args={LOOPING} onAnswer={() => {}} />}
        state="waiting-looping"
      />
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={undefined}
            result={JSON.stringify({ decision: "approved" })}
            status="complete"
          />
        }
        paused={<RunPausedCard answered="keep_going" args={PROGRESSING} />}
        state="answered-kept-going"
      />
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={undefined}
            result={JSON.stringify({ decision: "declined" })}
            status="complete"
          />
        }
        paused={<RunPausedCard answered="stop" args={LOOPING} />}
        state="answered-stopped"
      />
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={undefined}
            result={JSON.stringify({ decision: "other", note: "Ask first" })}
            status="complete"
          />
        }
        paused={<RunPausedCard answered="none" args={FOUND} />}
        state="answered-elsewhere-or-not"
      />
      <Row
        approval={
          // Executing with nothing to answer with, as the app draws a decision it can't answer yet.
          <ApprovalCard
            {...({
              args: APPROVAL,
              respond: undefined,
              result: undefined,
              status: "executing",
            } as unknown as Parameters<typeof ApprovalCard>[0])}
          />
        }
        paused={<RunPausedCard args={PROGRESSING} sending />}
        state="sending"
      />
      <Row
        approval={
          <ApprovalCard
            args={APPROVAL}
            respond={respond}
            result={undefined}
            status="executing"
          />
        }
        paused={
          <RunPausedCard
            args={LOOPING}
            conversationId="ch_1"
            onAnswer={() => {}}
          />
        }
        state="outside-conversation"
      />
      <Row
        approval={
          <ApprovalCard
            args={{ title: APPROVAL.title }}
            respond={undefined}
            result={undefined}
            status="inProgress"
          />
        }
        paused={<RunPausedArriving verdict="progressing" />}
        state="arriving"
      />
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const channel = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/$channelId",
  component: Page,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([channel]),
  history: createMemoryHistory({ initialEntries: ["/channel/ch_1"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
