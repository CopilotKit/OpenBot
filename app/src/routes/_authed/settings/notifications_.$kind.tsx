import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import {
  APP_REQUESTS_ROW,
  AppRequestChannels,
  CONNECTOR_REQUESTS,
  KIND_LABEL,
  UPDATE_KINDS,
  UpdateKindChannels,
} from "@/components/settings/update-routing";
import type { UpdateKind } from "@/lib/bot-lifecycle/queries";
import { useRedesignRefused } from "@/lib/deployment/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";

export const Route = createFileRoute("/_authed/settings/notifications_/$kind")({
  component: UpdateKindPage,
});

/**
 * ONE KIND OF UPDATE'S CHANNELS, in the new design: Notifications lists each kind with where it goes,
 * and opens this page to choose. An admin's connector requests have one too. Today's design keeps
 * every switch on Notifications itself, so this address goes back there.
 */
function UpdateKindPage() {
  const { kind } = Route.useParams();
  const drawn = useRedesignDrawn();
  const notOffered = useRedesignRefused();
  // Opened afresh, the page waits for the frame to draw rather than leaving (useRedesignRefused).
  if (notOffered) return <Navigate replace to="/settings/notifications" />;
  if (!drawn) return null;
  if (kind === CONNECTOR_REQUESTS)
    return (
      <PageShell
        description={APP_REQUESTS_ROW.description}
        title="Connector requests"
      >
        <AppRequestChannels />
      </PageShell>
    );
  if (!(UPDATE_KINDS as string[]).includes(kind))
    return <Navigate replace to="/settings/notifications" />;
  const known = kind as UpdateKind;
  return (
    <PageShell
      description={KIND_LABEL[known].description}
      title={KIND_LABEL[known].title}
    >
      <UpdateKindChannels kind={known} />
    </PageShell>
  );
}
