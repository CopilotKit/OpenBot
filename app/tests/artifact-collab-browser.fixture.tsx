import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactPolicyPage } from "@/components/artifacts/admin/artifact-policy-page";
import {
  ArtifactCommentCard,
  ArtifactCommentsReadCard,
} from "@/components/artifacts/comments/comment-tool-cards";
import { PageConsentDialog } from "@/components/artifacts/page-consent/page-consent-dialog";
import { PagePermissions } from "@/components/artifacts/page-consent/page-permissions";
import { ArtifactViewer } from "@/components/artifacts/viewer/artifact-viewer";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ToolLine } from "@/components/channels/tool-line";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The slice's screens as the app mounts them, for artifact-collab-browser.test.tsx to load in a real
 * browser. The server is whatever the test routes to: one stand-in shared by every browser the test
 * opens, so two people see each other.
 *
 * `?view=viewer` (the default): the app's own artifact viewer (ArtifactViewer) for `?artifact=<id>`,
 * full screen (`?place=page`, the default) or as the panel beside a conversation draws it
 * (`?place=panel`), with `?outside` for somebody on a public link. A page artifact runs in the
 * viewer's real sandboxed frame and bridge; the conversation events socket is the app's own hook, so
 * artifactActivity moves the avatars, the comments and the page's shared data. Close unmounts the
 * viewer, as the detail panel does.
 * `?view=cards`: the comment tools' chat cards, beside a file a Bot sent for comparison.
 * `?view=admin`: Admin, Artifacts. `?view=permissions`: Page permissions.
 * `?view=consent`: the question a page's first ask for apps puts.
 */

const search = new URLSearchParams(location.search);
const ARTIFACT = search.get("artifact") ?? "page_1";

/** The viewer, and the way a person closes it (as the app's DetailPanel unmounts it). */
function Viewer() {
  useChannelEvents();
  const [open, setOpen] = useState(true);
  if (!open) return <p className="p-4 text-sm">Closed.</p>;
  const panel = search.get("place") === "panel";
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <div className="flex items-center justify-end px-3 pt-2">
        <Button onClick={() => setOpen(false)} size="sm" variant="ghost">
          Close
        </Button>
      </div>
      <div
        className={
          panel
            ? "mx-auto flex min-h-0 w-full max-w-[560px] flex-1 flex-col border-border border-x"
            : "flex min-h-0 flex-1 flex-col"
        }
      >
        <ArtifactViewer
          artifactId={ARTIFACT}
          onVersionChange={() => {}}
          outside={search.has("outside")}
          place={panel ? "panel" : "page"}
          version={undefined}
        />
      </div>
    </div>
  );
}

function Cards() {
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-2 bg-background p-4 text-foreground">
      <SentFileCard
        file={{
          attachmentId: "file_1",
          name: "lunch-votes.csv",
          mimeType: "text/csv",
          sizeBytes: 2048,
          url: "/api/attachments/file_1",
        }}
      />
      <ArtifactCommentsReadCard
        outcome={{
          ok: true,
          artifactId: ARTIFACT,
          artifactTitle: "Team lunch",
          threads: [
            {
              id: "t1",
              status: "open",
              version: 3,
              quote: "Which day works for lunch?",
              sentToYou: true,
              comments: [
                { author: "Ana Ruiz", body: "Can we add Wednesday?", at: "" },
              ],
            },
            {
              id: "t2",
              status: "resolved",
              version: 2,
              quote: null,
              sentToYou: false,
              comments: [
                { author: "Ben Okafor", body: "Fixed the typo.", at: "" },
                { author: "Ana Ruiz", body: "Thanks!", at: "" },
              ],
            },
          ],
        }}
      />
      <ArtifactCommentCard
        outcome={{
          ok: true,
          artifactId: ARTIFACT,
          artifactTitle: "Team lunch",
          threadId: "t1",
          status: "resolved",
          quote: "Can we add Wednesday?",
          reply:
            "Added Wednesday as a third choice and kept the two votes already in.",
          botName: "Atlas",
          forPersonName: "Ana Ruiz",
        }}
      />
      <ArtifactCommentCard
        outcome={{
          ok: true,
          artifactId: ARTIFACT,
          artifactTitle: "Team lunch",
          threadId: "t3",
          status: "resolved",
          quote: "The title should say this week.",
          botName: "Atlas",
          forPersonName: "Ana Ruiz",
        }}
      />
      <ToolLine
        attempted="Reply to a comment"
        detail="Only a thread sent to this Bot takes its reply."
        label="Replied to a comment"
        refused
      />
    </div>
  );
}

function Admin() {
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <ArtifactPolicyPage />
    </div>
  );
}

function Permissions() {
  return (
    <div className="mx-auto max-w-md bg-background p-4 text-foreground">
      <PagePermissions artifactId={ARTIFACT} />
    </div>
  );
}

function Consent() {
  return (
    <div className="h-dvh bg-background">
      <PageConsentDialog
        onAnswer={() => {}}
        request={{ capability: "apps", defaultBotId: "atlas" }}
      />
    </div>
  );
}

const VIEWS: Record<string, () => ReactNode> = {
  viewer: Viewer,
  cards: Cards,
  admin: Admin,
  permissions: Permissions,
  consent: Consent,
};

setCurrentOrganization("default");
const View =
  VIEWS[new URLSearchParams(location.search).get("view") ?? "viewer"] ?? Viewer;
const root = createRootRoute();
const shown = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => <View />,
});
const conversation = createRoute({
  getParentRoute: () => root,
  path: "/channel/$channelId",
  component: () => null,
});
const router = createRouter({
  routeTree: root.addChildren([shown, conversation]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
