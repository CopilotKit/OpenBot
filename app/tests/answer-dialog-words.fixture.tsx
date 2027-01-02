import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { AnswerDialog } from "@/components/approvals/waiting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The box for answering a Bot's question, open as Answer opens it, for
 * request-dock-words-browser.test.tsx to bundle and load in a browser. The question and its reason
 * are the page's `?question=` and `?why=`, word for word as the Bot wrote them.
 */
setCurrentOrganization("default");
const asked = new URLSearchParams(location.search);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <AnswerDialog
        onOpenChange={() => {}}
        open
        question={{
          id: "question-jobs",
          botId: "general-assistant",
          threadId: "jobs-thread",
          question: asked.get("question") ?? "",
          why: asked.get("why") ?? undefined,
          createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        }}
      />
    </QueryClientProvider>,
  );
