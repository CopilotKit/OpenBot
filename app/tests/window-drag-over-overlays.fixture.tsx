import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarInset,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A shell with a Bot's table on its page, and one of the views the app lays over the whole window,
 * for window-drag-over-overlays.test.tsx to bundle and load in a browser. The shell, the table and
 * every view over it are the app's own; nothing here talks to OpenBot's API.
 *
 *   ?over=table    the table full screen (the test presses its View fullscreen)
 *   ?over=dialog   a dialog, open, with its scrim over the window
 *   ?over=sheet    a sheet, open, with its scrim over the window
 *   ?theme=dark    the dark theme
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const over = params.get("over") ?? "table";

const REPLY = [
  "Here are this week's numbers.",
  "",
  "| Region | Deals | Revenue | Owner |",
  "|---|---|---|---|",
  "| North | 12 | $48,200 | Ada Lovelace |",
  "| South | 9 | $31,750 | Grace Hopper |",
  "| East | 15 | $62,900 | Alan Turing |",
  "| West | 7 | $22,400 | Katherine Johnson |",
].join("\n");

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Screen() {
  return (
    <SidebarShell className="h-svh overflow-hidden">
      <Sidebar variant="inset">
        <SidebarHeader>
          <span className="px-2 font-semibold text-sm">OpenBot</span>
        </SidebarHeader>
        <SidebarContent />
      </Sidebar>
      <SidebarInset className="min-h-0 overflow-auto">
        <div className="mx-auto w-full max-w-2xl p-6 text-sm" data-page="">
          <BotMarkdown
            components={markdownComponents}
            plugins={markdownPlugins}
          >
            {REPLY}
          </BotMarkdown>
        </div>
      </SidebarInset>
      {over === "dialog" ? (
        <Dialog open>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Rename this conversation</DialogTitle>
              <DialogDescription>Only you see its name.</DialogDescription>
            </DialogHeader>
          </DialogContent>
        </Dialog>
      ) : null}
      {over === "sheet" ? (
        <Sheet open>
          <SheetContent>
            <SheetTitle>Details</SheetTitle>
          </SheetContent>
        </Sheet>
      ) : null}
    </SidebarShell>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Screen />
      </TooltipProvider>
    </QueryClientProvider>,
  );
