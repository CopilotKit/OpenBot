import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { IconMessageQuestion } from "@/components/icons";
import { AnswerDialog } from "@/components/approvals/waiting";
import { ResearchResults } from "@/components/channels/research-results";
import { BoardRow, MetaTag } from "@/components/needs-you/board-row";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem } from "@/lib/api/generated/model";
import { checkInItemKeys } from "@/lib/check-in-items/queries";
import { NextStepCard } from "@/lib/copilot/next-step-tool";
import { queryClient } from "@/query-client";

/**
 * Every line of small facts joined by "·" outside learned/, at the width of the column it sits in, as
 * a page of its own for meta-line-layout.test.tsx to bundle and load in a real browser: a Needs you
 * board row, a Chief of Staff's next step in a conversation, a web search's sources, and the box for
 * answering a Bot's question. Each has facts long enough to wrap at a phone's width, and one with a
 * fact missing. `?width=<px>` is the column's width.
 */
const width = Number(new URLSearchParams(location.search).get("width") ?? 650);
const now = new Date().toISOString();

const BOTS = [
  {
    id: "bot-pipeline",
    name: "Pipeline Bot for the West Coast enterprise accounts",
    avatarSeed: "pipeline",
  },
  { id: "bot-renewals", name: "Renewals", avatarSeed: "renewals" },
];
queryClient.setQueryData(agentListQueryOptions().queryKey, BOTS as never);

const item: CheckInItem = {
  id: "item-contoso",
  botId: "bot-cos",
  checkInId: "check-in-1",
  title: "Contoso's renewal is in 9 days and nobody owns it",
  detail: "Decision: pick an owner for the Contoso renewal before Friday.",
  sourceApp: "Salesforce Opportunities",
  sourceRef: null,
  sourceLink: "https://contoso-enterprise.lightning.force.com/opportunity/0068",
  status: "open",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: now,
  originBots: [
    { id: "bot-pipeline", name: BOTS[0].name },
    { id: "bot-renewals", name: "Renewals" },
  ] as never,
};
queryClient.setQueryData(checkInItemKeys.detail(item.id), item);

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="flex flex-col gap-4 bg-background p-4" style={{ width }}>
        <div
          className="overflow-hidden rounded-lg border border-border bg-card"
          data-screen="board-row"
        >
          <BoardRow
            icon={<IconMessageQuestion />}
            meta={[
              <MetaTag key="bot">{BOTS[0].name}</MetaTag>,
              "from the Contoso enterprise renewal opportunity",
              null,
              "25 minutes ago",
            ]}
            title="Who should own the Contoso renewal?"
            waiting
          />
        </div>
        <div data-screen="next-step">
          <NextStepCard
            result={JSON.stringify({ suggested: item.id })}
            running={false}
            toolCallId="call-next-step"
          />
        </div>
        <div data-screen="research-results">
          <ResearchResults
            label="Search results"
            sources={[
              {
                url: "https://www.example-enterprise-software-reviews.com/contoso",
                title: "Contoso renewal pricing, explained",
                site: "www.example-enterprise-software-reviews.com",
                published: "2026-12-01",
                excerpt: "What a renewal costs, and when to start talking.",
              },
              {
                url: "https://news.example.com/contoso",
                title: "Contoso's year",
                site: "news.example.com",
              },
            ]}
          />
        </div>
      </div>
    ),
  }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

/** The answer box, opened by the test once the page is styled, as Answer opens it. */
function Answering() {
  return (
    <AnswerDialog
      onOpenChange={() => {}}
      open
      question={{
        id: "question-owner",
        botId: "bot-pipeline",
        threadId: "thread-owner",
        question: "Who should own the Contoso renewal, and by when?",
        createdAt: now,
      }}
    />
  );
}

const answering = new URLSearchParams(location.search).has("answering");

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
      {answering ? <Answering /> : null}
    </QueryClientProvider>,
  );
