import { attachmentUrl } from "@openbot/shared/attachments";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { PictureFileCard } from "@/components/channels/generated-image-card";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { saveReadyExport } from "@/lib/artifacts/exports";
import { Downloads } from "@/lib/downloads";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A Bot's answer with every kind of Download in it, as desktop-downloads-browser.test.tsx loads it
 * in a browser dressed as an OpenBot Desktop window: a picture the Bot made (its card's Download), a
 * PDF it sent (its card's Download), the Bot's words with a link to a file, a table (its Download
 * makes a CSV in the page), a code block (Streamdown's own Download) and a diff (a file made in the
 * page), and an artifact made into a file (the file the server makes). The app's root listener for
 * downloads is mounted as the app mounts it, with the app's notices.
 */
// The conversation's organization, which a file's address names.
setCurrentOrganization("org_1");

const ANSWER = [
  `Here are [the notes](${attachmentUrl("att_notes")}) and the quarter by region:`,
  "",
  "| Region | Revenue |",
  "| --- | --- |",
  "| North | $1.2M |",
  "| South | $0.9M |",
  "",
  "```python",
  'print("hello")',
  "```",
  "",
  "```diff",
  "--- a/plan.md",
  "+++ b/plan.md",
  "@@ -1,2 +1,2 @@",
  " # Plan",
  "-Ship on Friday",
  "+Ship on Monday",
  "```",
].join("\n");

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster>
          <Downloads />
          <main className="mx-auto flex min-h-svh max-w-2xl flex-col gap-4 bg-background p-4 text-foreground">
            <PictureFileCard
              file={{
                attachmentId: "att_picture",
                name: "a-clean-linkedin-infographic-in.png",
                mimeType: "image/png",
                sizeBytes: 68,
                url: attachmentUrl("att_picture"),
              }}
            />
            <SentFileCard
              file={{
                attachmentId: "att_report",
                name: "Quarterly report.pdf",
                mimeType: "application/pdf",
                sizeBytes: 48_213,
                url: attachmentUrl("att_report"),
              }}
            />
            <div className="typeset typeset-reply">
              <BotMarkdown
                components={markdownComponents}
                plugins={markdownPlugins}
              >
                {ANSWER}
              </BotMarkdown>
            </div>
            {/* The artifact viewer's Download, once the server has made the file. */}
            <Button
              onClick={() =>
                saveReadyExport({
                  fileName: "Launch plan.docx",
                  address: "/api/artifact-exports/exp_1/download",
                })
              }
              variant="outline"
            >
              Download Launch plan.docx
            </Button>
          </main>
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
