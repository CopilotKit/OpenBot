import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ProactivityPage } from "@/components/suggestions/proactivity-page";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot's Proactivity page as the person sees it once the Bot paused: the notice with Turn back on,
 * two things it raised (one already said to be useful), what it has learned, and its check-ins. A
 * page of its own for proactivity-page-layout.test.tsx to bundle and load in a real browser, with the
 * server's answers held here. `?width=<px>` is the page column's width.
 */
const width = Number(new URLSearchParams(location.search).get("width") ?? 650);
const now = new Date().toISOString();
const ORG = "/api/v2/organizations/default";

const item = (id: string, title: string, detail: string, useful = false) => ({
  id,
  botId: "inbox",
  checkInId: "c1",
  status: "open",
  deliveredAt: now,
  resolvedAt: null,
  title,
  detail,
  sourceApp: "Gmail",
  sourceRef: null,
  sourceLink: "https://mail.google.com/mail/u/0/#inbox/1",
  pingId: null,
  createdAt: now,
  feedback: useful
    ? { verdict: "useful", reasons: [], ownWords: null, at: now }
    : null,
});

const answers: Record<string, unknown> = {
  [`${ORG}/check-in-items`]: {
    checkInItems: [
      item(
        "i1",
        "Acme's renewal quote expires Friday",
        "Dana asked twice whether you'll sign before the price goes up on the 1st.",
      ),
      item(
        "i2",
        "The board pack moved to Thursday",
        "Sam sent the new date and asked for your section by Wednesday noon.",
        true,
      ),
    ],
    nextCursor: null,
  },
  [`${ORG}/bots/inbox/check-in-note`]: {
    checkInNote: {
      botId: "inbox",
      content: [
        '- Worth raising: "The board pack moved to Thursday"',
        '- Not worth raising: "Lunch menu changed" (too small)',
        "Only raise invoices over $1,000.",
      ].join("\n"),
      updatedAt: now,
      writtenAt: now,
    },
  },
  [`${ORG}/bots/inbox/check-in-pause`]: {
    pause: {
      botId: "inbox",
      pausedAt: now,
      why: "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
    },
  },
  [`${ORG}/check-ins`]: { checkIns: [], allowed: true, nextCursor: null },
  [`${ORG}/bots`]: {
    bots: [{ id: "inbox", name: "Inbox Bot", avatarSeed: "inbox" }],
    nextCursor: null,
  },
};

window.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input), location.origin).pathname;
  const body = answers[path];
  return body === undefined
    ? Response.json({ detail: "Not here." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
// The organization the signed-in gate would have read before the page drew.
setCurrentOrganization("default");

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="bg-background p-4" data-page="ready" style={{ width }}>
        <ProactivityPage agentId="inbox" />
      </div>
    ),
  }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
