import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { CommandMenu } from "@/components/navigation/command-menu";
import { KeyboardShortcutRows } from "@/components/settings/keyboard-shortcuts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Toaster, toast } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { useDesktopLinkNotOpened } from "@/lib/desktop/link-not-opened";
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import { KEYBOARD_SHORTCUTS_SECTION } from "@/lib/hotkeys/hotkeys";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation, for type-to-focus.test.tsx to bundle and load in a browser: a transcript with
 * what a conversation has in it (words, a button, a menu, a dialog it opens), and under it the real
 * message box, as `conversation-view.tsx` draws it (`takesPageTyping`). Around it, what `_authed`
 * mounts for the whole signed-in app: the app-wide shortcuts and the command palette (⌘K), and the
 * app's toasts, with OpenBot Desktop's word on a link it couldn't open. Settings' real list of
 * keyboard shortcuts is at /settings.
 */
setCurrentOrganization("default");

queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: false,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u-1",
  name: "Dana Reyes",
  email: "dana@example.com",
});

function Page({ title }: { title: string }) {
  return (
    <main className="p-8">
      <h1 className="font-semibold text-2xl" data-page={title}>
        {title}
      </h1>
    </main>
  );
}

function Conversation() {
  return (
    <div className="flex h-svh flex-col bg-background">
      <section
        aria-label="Conversation"
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-6 text-sm"
        data-page="Research"
      >
        <p>What are the three biggest freight lanes this quarter?</p>
        <p>
          Shanghai to Los Angeles, Rotterdam to New York, and Singapore to
          Hamburg carried the most containers.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline">
            Copy
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="sm" variant="outline">
                  More
                </Button>
              }
            />
            <DropdownMenuContent>
              <DropdownMenuItem>Share</DropdownMenuItem>
              <DropdownMenuItem>Export</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog>
            <DialogTrigger
              render={
                <Button size="sm" variant="outline">
                  Rename
                </Button>
              }
            />
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Rename conversation</DialogTitle>
              </DialogHeader>
              <p>Leave it empty to go back to the name OpenBot chose.</p>
              <Input aria-label="Name" />
            </DialogContent>
          </Dialog>
          <Popover>
            <PopoverTrigger render={<Button size="sm" variant="outline" />}>
              Details
            </PopoverTrigger>
            <PopoverContent>
              <p>Compared with last week</p>
            </PopoverContent>
          </Popover>
          <Button
            onClick={() => toast.add({ type: "success", title: "Saved" })}
            size="sm"
            variant="outline"
          >
            Save
          </Button>
          <Button
            onClick={() =>
              toast.add({
                type: "error",
                priority: "high",
                title: "Your sign-in needs renewing before you can do that.",
              })
            }
            size="sm"
            variant="outline"
          >
            Renew
          </Button>
        </div>
      </section>
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
        <Composer
          className="relative mt-auto w-full"
          compact
          onSubmit={async () => {}}
          takesPageTyping
        />
      </div>
    </div>
  );
}

function Root() {
  useDesktopLinkNotOpened();
  return (
    <>
      <AppHotkeys />
      <CommandMenu />
      <Outlet />
      <Toaster />
    </>
  );
}

const rootRoute = createRootRoute({ component: Root });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/c-1",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/new",
      component: () => <Page title="New conversation" />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings",
      component: () => (
        <PageShell title="General">
          <PageSection
            id={KEYBOARD_SHORTCUTS_SECTION}
            title="Keyboard shortcuts"
          >
            <KeyboardShortcutRows />
          </PageSection>
        </PageShell>
      ),
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
