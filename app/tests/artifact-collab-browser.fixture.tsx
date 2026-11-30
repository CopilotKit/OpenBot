import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactCollaborationSection } from "@/components/admin/controls/artifact-collaboration-section";
import {
  ArtifactCommentCard,
  ArtifactCommentsReadCard,
} from "@/components/artifacts/comments/comment-tool-cards";
import { CommentsPanel } from "@/components/artifacts/comments/comments-panel";
import {
  PageConsentDialog,
  usePageConsent,
} from "@/components/artifacts/page-consent/page-consent-dialog";
import { PagePermissions } from "@/components/artifacts/page-consent/page-permissions";
import { ArtifactPresence } from "@/components/artifacts/presence/presence-avatars";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ToolLine } from "@/components/channels/tool-line";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createPageCapabilityHost } from "@/lib/artifacts/bridge/capabilities/host";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The slice's screens as a viewer would mount them, for artifact-collab-browser.test.tsx to load in a
 * real browser before the artifact viewer itself lands. The server is whatever the test routes to:
 * one stand-in shared by every browser the test opens, so two people see each other.
 *
 * `?view=viewer` (the default): the artifact's header with who has it open, the page artifact in a
 * real `<iframe sandbox="allow-scripts">` wired to the capability host through a MessageChannel, the
 * consent dialog, and the comments panel beside it. The conversation events socket is the app's own
 * hook, so artifactActivity moves the avatars, the comments and the page's shared data.
 * `?view=cards`: the comment tools' chat cards, beside a file a Bot sent for comparison.
 * `?view=admin`: Admin, Artifacts. `?view=permissions`: Page permissions.
 */

const ARTIFACT = "art_1";

function PageFrame() {
  const frame = useRef<HTMLIFrameElement>(null);
  const { askConsent, dialog } = usePageConsent();
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let host: { dispose(): void } | undefined;
    let stopped = false;
    void fetch("/page.js")
      .then((answer) => answer.text())
      .then((script) => {
        if (stopped) return;
        element.addEventListener(
          "load",
          () => {
            const channel = new MessageChannel();
            host = createPageCapabilityHost({
              artifactId: ARTIFACT,
              port: channel.port1,
              askConsent,
            });
            element.contentWindow?.postMessage(
              { type: "openbot.bridge" },
              "*",
              [channel.port2],
            );
          },
          { once: true },
        );
        // As the server serves a page: no network of its own, inline script only.
        element.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'"><style>body{font-family:system-ui,sans-serif;margin:24px;color:#0f172a;background:#fff}h1{font-size:20px;margin:0 0 8px}.row{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}button{font:inherit;padding:6px 12px;border:1px solid #cbd5e1;border-radius:6px;background:#fff}ul{padding-left:20px}</style></head><body><script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
      });
    return () => {
      stopped = true;
      host?.dispose();
    };
  }, [askConsent]);
  return (
    <>
      <iframe
        className="h-full min-h-96 w-full rounded-lg border border-border bg-background"
        ref={frame}
        sandbox="allow-scripts"
        title="Team lunch"
      />
      {dialog}
    </>
  );
}

/** The viewer, and the way a person closes it (as the app's DetailPanel unmounts it). */
function Viewer() {
  useChannelEvents();
  const [open, setOpen] = useState(true);
  if (!open) return <p className="p-4 text-sm">Closed.</p>;
  return <OpenViewer onClose={() => setOpen(false)} />;
}

function OpenViewer({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex items-center gap-3 border-border border-b px-4 py-3">
        <h1 className="min-w-0 flex-1 truncate font-medium text-sm">
          Team lunch
        </h1>
        <ArtifactPresence artifactId={ARTIFACT} />
        <Button onClick={onClose} size="sm" variant="ghost">
          Close
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 lg:flex-row">
        <div className="min-h-96 min-w-0 flex-1">
          <PageFrame />
        </div>
        <aside className="w-full shrink-0 lg:w-96">
          <CommentsPanel
            artifactBotId="atlas"
            artifactId={ARTIFACT}
            currentVersion={4}
            selection={
              new URLSearchParams(location.search).has("selection")
                ? {
                    kind: "text",
                    exact: "Which day works for lunch?",
                  }
                : null
            }
          />
        </aside>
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
      <PageShell
        description="Choose how people work together on artifacts. Each switch applies to everybody, and changes appear in Activity."
        title="Artifacts"
      >
        <ArtifactCollaborationSection />
      </PageShell>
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
