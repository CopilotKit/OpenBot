import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A group conversation's People button and its dialog, the app's own component, for
 * group-people-at-once-browser.test.tsx to bundle and load in a browser. What the server answers,
 * and when, comes from the test.
 */
setCurrentOrganization("default");

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <div className="flex h-svh bg-background p-4 text-foreground">
          <GroupPeopleButton channelId="group-1" />
        </div>
      </TooltipProvider>
    </QueryClientProvider>,
  );
