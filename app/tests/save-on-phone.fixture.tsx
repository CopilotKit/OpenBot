import { attachmentUrl } from "@openbot/shared/attachments";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { SaveOnPhone } from "@/lib/save-on-phone";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A Bot's answer with files in it, as save-on-phone-browser.test.tsx loads it in a browser: the PDF
 * the Bot sent, as its card draws it with its Download, and the Bot's words with a table (its
 * Download makes a CSV in the page) and a code block (Streamdown's own Download). The app's root
 * listener for downloads is mounted as the app mounts it, with the app's notices.
 *
 *   ?theme=dark   the dark theme
 */
// The conversation's organization, which a file's address names.
setCurrentOrganization("org_1");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const ANSWER = [
  "Here's the quarter by region:",
  "",
  "| Region | Revenue |",
  "| --- | --- |",
  "| North | $1.2M |",
  "| South | $0.9M |",
  "",
  "```python",
  'print("hello")',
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
          <SaveOnPhone />
          <main className="mx-auto flex min-h-svh max-w-2xl flex-col gap-4 bg-background p-4 text-foreground">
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
              <BotMarkdown components={markdownComponents}>
                {ANSWER}
              </BotMarkdown>
            </div>
          </main>
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
