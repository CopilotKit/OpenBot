/**
 * Where each kind of update goes (getNotificationSettings' `routing`), as Notifications reads and changes it: the kinds
 * in the web app's words, whether a kind goes a way, the route after one switch, and the line a kind's row says in the
 * new design ("Push · Slack", or "OpenBot only"). It imports nothing that needs a phone, so it is tested as it runs.
 */
import type {
  AppAccessRequestChannel,
  AppAccessRequestRoute,
  NotificationSettings,
  NotificationTransport,
  UpdateRoute,
} from "./api/generated/model";

/**
 * The kinds of update a person sets for themselves. An admin's connector requests (`appAccessRequest`) have a route of
 * their own, with more ways than these (email), and only an admin hears them.
 */
export type UpdateKind = Exclude<
  keyof NotificationSettings["routing"],
  "appAccessRequest"
>;

/**
 * Each kind of update, in the web app's words and order (Settings, Notifications: `KIND_LABEL` in
 * app/src/components/settings/update-routing.tsx, which both of its designs list in that order). The web's words stay
 * written on its screen, where the screen guide a Bot reads finds them, so the phone keeps this copy, held to the web's
 * word for word and in order by tests/update-routes-parity.test.ts. The phone's copy had put Decisions first and called
 * the last kind "Something needs your input" where the web says "Something needs you".
 */
export const UPDATE_KINDS: {
  kind: UpdateKind;
  title: string;
  description: string;
}[] = [
  {
    kind: "progress",
    title: "Progress",
    description: "Replies and results from work you weren't watching.",
  },
  {
    kind: "decision",
    title: "Decisions",
    description: "Approvals a Bot needs before it acts.",
  },
  {
    kind: "question",
    title: "Questions",
    description: "Things a Bot asked you and is waiting on.",
  },
  {
    kind: "attention",
    title: "Something needs you",
    description: "What your Bots' proactivity found, every Bot in one message.",
  },
];

/** The kinds in the new design's order under Where updates go: the web app's one order, in both designs. */
export const DESIGN_ORDER: UpdateKind[] = UPDATE_KINDS.map((each) => each.kind);

/** The address, among the kinds, of an admin's connector requests: the new design's last row of Where updates go. */
export const CONNECTOR_REQUESTS = "connector-requests";

/** An admin's connector requests, as the web app's row says them. */
export const CONNECTOR_REQUESTS_ROW = {
  title: "Connector requests",
  /** What each switch's name says goes. */
  what: "Someone requests a connector",
  description:
    "Who asked, for which connector and Bot, and whether it's urgent.",
};

/** The kind an address names, or null for one that isn't a kind (nor connector requests). */
export function kindNamed(name: string | undefined) {
  return UPDATE_KINDS.find((each) => each.kind === name) ?? null;
}

/** Every way OpenBot reaches people, so a kind sent every way is saved as "all", as the web app saves it. */
export const EVERY_TRANSPORT: NotificationTransport[] = [
  "push",
  "slack",
  "teams",
  "sms",
];

/** Whether a kind goes by `transport`. */
export const sends = (route: UpdateRoute, transport: NotificationTransport) =>
  route === "all" || route.includes(transport);

/**
 * A kind's route after one switch: every other way keeps its answer, the one switched takes the new one, and every way
 * on is "all" again, which also takes in a way set up later.
 */
export function nextRoute(
  route: UpdateRoute,
  transport: NotificationTransport,
  on: boolean,
): UpdateRoute {
  const next = EVERY_TRANSPORT.filter((each) =>
    each === transport ? on : sends(route, each),
  );
  return next.length === EVERY_TRANSPORT.length ? "all" : next;
}

/**
 * Where a kind goes, as its row says it in the new design: each way this OpenBot can send by that it goes, in the order
 * they are offered ("Push · Slack"), or "OpenBot only". A way that isn't set up here carries nothing, so it isn't said
 * even where the person's choice names it: their choice is kept for when it is set up.
 */
export function routeSummary(
  route: UpdateRoute,
  offered: readonly { id: NotificationTransport; title: string }[],
): string {
  return (
    offered
      .filter((transport) => sends(route, transport.id))
      .map((transport) => transport.title)
      .join(" · ") || "OpenBot only"
  );
}

/** Every way OpenBot knows to tell an admin about a request, in the server's order. */
const REQUEST_CHANNELS: readonly AppAccessRequestChannel[] = [
  "push",
  "email",
  "slack",
  "teams",
  "sms",
];

/** Whether an admin hears about connector requests by `channel`. */
export const requestsGo = (route: AppAccessRequestRoute, channel: string) =>
  route === "all" || (route as readonly string[]).includes(channel);

/** Where an admin's connector requests go, as their row says it: the ways offered that they go by, or "OpenBot only". */
export function requestsSummary(
  route: AppAccessRequestRoute,
  offered: readonly { id: string; title: string }[],
): string {
  return (
    offered
      .filter((channel) => requestsGo(route, channel.id))
      .map((channel) => channel.title)
      .join(" · ") || "OpenBot only"
  );
}

/**
 * The connector requests' route after one switch, as the web app works it out: every way, known here or offered by the
 * server, keeps its answer; the one switched takes the new one. Every way on is "all" again.
 */
export function nextRequestsRoute(
  route: AppAccessRequestRoute,
  offered: readonly string[],
  channel: string,
  on: boolean,
): AppAccessRequestRoute {
  const every = [...new Set<string>([...REQUEST_CHANNELS, ...offered])];
  const next = every.filter((id) =>
    id === channel ? on : requestsGo(route, id),
  );
  return next.length === every.length
    ? "all"
    : (next as AppAccessRequestChannel[]);
}
