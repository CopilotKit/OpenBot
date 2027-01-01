import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ShareDialog } from "@/components/artifacts/share/share-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Share, the artifact's dialog on the new design's glass desk, open over a page of words, for
 * glass-surfaces.test.ts to read in a browser: the dim behind it and the desk's face. The server
 * answers nothing here; what is drawn over the page is what is under test, not who it is shared with.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const LINES = Array.from(
  { length: 24 },
  (_, line) =>
    `Line ${line + 1}: the new design for every screen, subthreads and the inbox, and who to tell.`,
);

function Page() {
  return (
    <main className="bg-background p-10 text-2xl text-foreground">
      {LINES.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <ShareDialog
        artifactId="launch-note"
        onOpenChange={() => {}}
        open
        title="Launch note"
      />
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Page />
    </TooltipProvider>
  </QueryClientProvider>,
);
