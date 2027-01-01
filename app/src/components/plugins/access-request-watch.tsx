import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { askedFor, requesterLabel } from "@/components/plugins/access-requests";
import {
  type AppAccessRequest,
  liveAppAccessInboxQueryOptions,
} from "@/lib/app-access/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  appAccessRequestRoutingOf,
  notificationSettingsQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { notificationsAllowed } from "@/lib/notifications/permission";
import { inSight, type Notice, showNotice } from "@/lib/notifications/show";
import {
  JOIN_REQUESTS_HASH,
  JOIN_REQUESTS_PATH,
  joinRequestNotice,
} from "@/lib/organizations/join-requests";
import { useJoinRequests } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/** Where a notice about a request opens: its row on Admin, Apps, which the server links to as well. */
export function requestPath(requestId: string): string {
  return `/admin/plugins?request=${encodeURIComponent(requestId)}`;
}

/**
 * What OpenBot's own notice says about a new request, in the server's words for the same request:
 * who asked and for which app, then what they asked for (the Bot, or the step), urgent first where
 * they said so, and their note. The tag is the server's web push tag, so a browser that gets both
 * shows one.
 */
export function requestNotice(
  request: AppAccessRequest,
): Omit<Notice, "onClick"> {
  const asked = askedFor(request);
  const forBot =
    request.kind === "connect_shared" && request.botName
      ? `, for ${request.botName}`
      : "";
  const note = request.note?.trim();
  return {
    title: `${request.urgent ? "Urgent: " : ""}${requesterLabel(request)} asked for ${request.appTitle}`,
    body: `${asked}${forBot}.${note ? ` “${note}”` : ""}`,
    tag: `openbot-request-${request.id}`,
    path: requestPath(request.id),
  };
}

/**
 * Keeps an admin's waiting requests fresh for as long as OpenBot is open, for the count on Admin's
 * Apps and the list on its page, and raises one notice for each request that arrives while OpenBot
 * is out of sight. Mounted once, around every page, in every skin.
 *
 * A NOTICE ONLY FOR NEWS. The first answer is what was waiting when OpenBot opened, which the badge
 * already says. A request the admin filed themselves is not news to them. A request is announced
 * once at each step it reaches, however often it is read again: one that moves to a different step
 * (the app added, so turning it on for a Bot becomes giving it) is announced again, as the server
 * tells the admin again, under the same tag so the new notice replaces the old. Asking again with
 * only a new note or urgency is the same step, and says nothing.
 *
 * ONLY WHERE THEY ASKED FOR IT. The admin's own choice for requests (Settings, Notifications) has to
 * be every way or include push, read fresh at the moment, since it may have changed in another tab;
 * unknown, there is no notice. And only when notifications are allowed, in this browser or OpenBot
 * Desktop. In the personal edition nobody else can ask, so it only keeps the count.
 */
export function AccessRequestWatch() {
  const user = useQuery(currentUserQueryOptions()).data;
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const admin = isOrganizationAdmin(user?.role);
  const inbox = useQuery(liveAppAccessInboxQueryOptions(admin));
  const router = useRouter();
  // Each request read so far, by its id, at the step it was at.
  const seen = useRef<Map<string, string> | null>(null);
  const announces = admin && edition !== undefined && edition !== "personal";
  const requests = inbox.data?.requests;
  const me = user?.id;
  useEffect(() => {
    if (!requests) return;
    const previous = seen.current;
    seen.current = new Map([
      ...(previous ?? []),
      ...requests.map((r) => [r.id, requestStep(r)] as const),
    ]);
    // The first answer is the state on arrival, not news.
    if (!previous || !announces) return;
    const fresh = requests.filter(
      (request) =>
        previous.get(request.id) !== requestStep(request) &&
        request.requestedBy !== me,
    );
    if (fresh.length === 0) return;
    void announce(
      fresh.map((request) => ({
        ...requestNotice(request),
        onClick: () =>
          void router.navigate({
            to: "/admin/plugins",
            search: { request: request.id },
          }),
      })),
    );
  }, [requests, announces, me, router]);
  return <JoinRequestWatch />;
}

/**
 * The same for requests to join the organization: an owner's or an admin's list of them is kept
 * fresh while OpenBot is open (`useJoinRequests`), which is what the count on the way to
 * Organization settings and its Requests section read, and each request that arrives while OpenBot is
 * out of sight raises one notice, by the same rules as above (the admin's own choice for requests,
 * and notifications allowed). A request asked again keeps its id, so it is never news twice. Pressed,
 * it opens Organization settings at its Requests.
 */
function JoinRequestWatch() {
  // `answered`: until the list has answered, `requests` is an empty list, not the news.
  const { requests, admin, organizationId, answered } = useJoinRequests();
  const router = useRouter();
  const seen = useRef<{ organization: string; ids: Set<string> } | null>(
    null,
  );
  useEffect(() => {
    if (!admin || organizationId === undefined || !answered) return;
    const previous =
      seen.current?.organization === organizationId ? seen.current.ids : null;
    seen.current = {
      organization: organizationId,
      ids: new Set([...(previous ?? []), ...requests.map((one) => one.id)]),
    };
    // The first answer in an organization is the state on arrival, not news.
    if (!previous) return;
    const fresh = requests.filter((request) => !previous.has(request.id));
    if (fresh.length === 0) return;
    void announce(
      fresh.map((request) => {
        const notice = joinRequestNotice(request);
        return {
          ...notice,
          onClick: () =>
            void router.navigate({
              to: JOIN_REQUESTS_PATH,
              hash: JOIN_REQUESTS_HASH,
            }),
        };
      }),
    );
  }, [requests, admin, organizationId, answered, router]);
  return null;
}

/** The step a request is at: what it asks for, for which Bot, and which actions, in any order. */
export function requestStep(request: AppAccessRequest): string {
  return JSON.stringify([
    request.kind,
    request.agentId,
    [...request.actions].sort(),
  ]);
}

/**
 * Raise each notice, if the admin asked for requests by push and notifications are allowed, and only
 * while OpenBot is out of sight. Connector requests and requests to join go through here alike: they
 * are both "requests" in the admin's notification settings (appAccessRequest).
 */
async function announce(notices: Notice[]): Promise<void> {
  if (inSight()) return;
  let push = false;
  try {
    const { route } = appAccessRequestRoutingOf(
      await queryClient.fetchQuery({
        ...notificationSettingsQueryOptions(),
        staleTime: 0,
      }),
    );
    push = route === "all" || route.includes("push");
  } catch {
    // Unknown: no notice, never a guess that they wanted one.
  }
  if (!push) return;
  // Waits for OpenBot Desktop's answer when it is still on its way.
  if (!(await notificationsAllowed())) return;
  // Looked at again: the person may have come back meanwhile.
  if (inSight()) return;
  for (const notice of notices) showNotice(notice);
}
