import { attachmentUrl } from "@openbot/shared/attachments";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { SaveOnPhone } from "@/lib/save-on-phone";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * Files a Bot sent, as their cards draw them in a conversation, for file-viewer-browser.test.tsx: a
 * PDF, a CSV, a Python file, a Word document and a picture, each with its View and its Download. The
 * app's root listener for downloads is mounted as the app mounts it, so a Download on an iPhone goes
 * to the share sheet.
 */
setCurrentOrganization("org_1");

const FILES = [
  ["att_report", "Quarterly report.pdf", "application/pdf", 2_481],
  ["att_sales", "sales.csv", "text/csv", 96],
  ["att_script", "forecast.py", "text/x-python", 120],
  ["att_notes", "venue-notes.txt", "text/plain", 45],
  [
    "att_brief",
    "Launch brief.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    18_204,
  ],
  ["att_chart", "Revenue chart.svg", "image/svg+xml", 640],
] as const;

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster>
          <SaveOnPhone />
          <main className="mx-auto flex min-h-svh max-w-2xl flex-col gap-1 bg-background p-4 text-foreground">
            {FILES.map(([attachmentId, name, mimeType, sizeBytes]) => (
              <SentFileCard
                file={{
                  attachmentId,
                  name,
                  mimeType,
                  sizeBytes,
                  url: attachmentUrl(attachmentId),
                }}
                key={attachmentId}
              />
            ))}
          </main>
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
