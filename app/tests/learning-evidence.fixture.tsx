import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { learningProposalQueryOptions } from "@/lib/learning/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Admin → Automatic learning's proposal dialog, as a page of its own for
 * learning-evidence-browser.test.tsx to bundle and load in a browser: the app's own dialog, read
 * through the app's own query (the one the Learning page opens it with), from the server the test
 * answers. The proposal's id is the page's address.
 */
setCurrentOrganization("default");

const proposalId = location.pathname.split("/").at(-1) ?? "";

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ProposalDialog
          deciding={false}
          load={learningProposalQueryOptions(proposalId)}
          onClose={() => {}}
          onDecide={() => {}}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
