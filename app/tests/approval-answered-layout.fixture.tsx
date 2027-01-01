import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { approvalQueueOptions } from "@/lib/approvals";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * A conversation whose Bot asks the person for approval, as a page of its own for
 * approval-answered-layout.test.tsx to bundle and load in a real browser: the transcript the app
 * draws, through the renderers it registers, from the conversation as the server has it now
 * (`/conversation.json`). The approvals are read from the API, which the test answers and remembers
 * across a reload, as the server does. Other approval suites use the same message-array endpoint.
 * The state review has its own page and endpoint for labeled scenarios.
 */

/**
 * A conversation's screen reads the approvals itself (channel-chat.tsx), so a turn that is over from
 * the start keeps its answered approval out of its fold.
 */
function ReadsInbox() {
  useQuery(approvalQueueOptions());
  return null;
}

type Scenario = { label: string; messages: Message[] };

function Page() {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  useEffect(() => {
    if (location.pathname === "/approval-review") {
      void fetch("/approval-scenarios.json")
        .then((answer) => answer.json())
        .then((loaded: Scenario[]) => setScenarios(loaded));
    } else {
      void fetch("/conversation.json")
        .then((answer) => answer.json())
        .then((messages: Message[]) =>
          setScenarios([{ label: "Conversation", messages }]),
        );
    }
  }, []);
  return (
    <main className="bg-background text-foreground">
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider runtimeUrl="/api/copilotkit">
          <ReadsInbox />
          <ComputerTools />
          {scenarios.map(({ label, messages }) => (
            <section
              key={label}
              aria-label={label}
              className="flex min-w-0 flex-col"
            >
              {scenarios.length > 1 ? <h2>{label}</h2> : null}
              <ChatTranscript
                busy={false}
                messages={messages}
                restoring={false}
              />
            </section>
          ))}
        </CopilotKitProvider>
      </QueryClientProvider>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
