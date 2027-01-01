import {
  ARTIFACTS_HOST,
  type ArtifactsServer,
  createArtifactsServer,
  DANA,
  ORGANIZATION,
  PEOPLE,
  type Policy,
  seedArtifacts,
  TEAMS,
} from "./artifacts-api";
import {
  MY_ORGANIZATIONS_PATH,
  OrganizationsServed,
} from "./organizations-served";

/**
 * The server, inside the page: for the artifact screens' browser tests to bundle with the app and
 * load in a real browser. The artifacts, sharing and export areas are `artifacts-api.ts`'s
 * spec-checked server; around them, what the app's frame reads to sign a person in and draw its
 * sidebar. Anything else is the API's plain not found, its path kept in `window.unanswered`.
 *
 * How the page is set up comes from its address's query, read once when it loads: `policy=off`
 * (an admin turned public links and outside invitations off), `outside=1` (nobody signed in: a
 * public link or an invitation's code), `mail=off` (no mail server, so an invitation's link is
 * handed over to pass on), `empty=1` (nothing made yet), `themed=1` (the deck and dashboard on a
 * cream theme).
 */
declare global {
  interface Window {
    artifactsServer: ArtifactsServer;
    unanswered: string[];
  }
}

const settings = new URLSearchParams(location.search);
const outside = settings.get("outside") === "1";
const policy: Policy | undefined =
  settings.get("policy") === "off"
    ? { publicLinks: "off", outsideInvites: "off" }
    : undefined;

/**
 * `themed=1`: the deck and the dashboard carry a person's theme, a cream page and a dark green
 * brand with no text colour (the end-to-end test's loose-leaf tea pitch), to see they read in dark.
 */
const CREAM = {
  fontFamily: "Georgia, serif",
  colors: { primary: "#173d2a", background: "#f7f6ef", accent: "#597b61" },
};

function themed(artifacts: ReturnType<typeof seedArtifacts>) {
  return artifacts.map((artifact) =>
    artifact.kind === "slides" || artifact.kind === "dashboard"
      ? {
          ...artifact,
          versions: artifact.versions.map((version) => ({
            ...version,
            content: { ...(version.content as object), theme: CREAM },
          })),
        }
      : artifact,
  );
}

export const server = createArtifactsServer({
  me: DANA,
  // `empty=1`: a person with no artifacts yet.
  artifacts:
    settings.get("empty") === "1"
      ? []
      : settings.get("themed") === "1"
        ? themed(seedArtifacts())
        : seedArtifacts(),
  policy,
  outside,
  emailsSent: settings.get("mail") !== "off",
  codes: { "K7QXM-2RTPB": "q7JvXh2cR0aW9mBkTn4sLe" },
});
window.artifactsServer = server;
window.unanswered = [];

const ORG_PATH = `/api/v2/organizations/${ORGANIZATION}`;

function problem(status: number, code: string): Response {
  return new Response(
    JSON.stringify({ status, code, title: code, detail: code }),
    {
      status,
      headers: { "content-type": "application/problem+json" },
    },
  );
}

/** Dana's one organization, as the server lists it (organizations-served.ts). */
const NORTHWIND = new OrganizationsServed(
  [{ id: ORGANIZATION, slug: "northwind", name: "Northwind", role: "owner" }],
  { canCreate: true },
);

/** What the app's frame reads, answered for Dana in one organization. */
function frame(
  method: string,
  path: string,
  query: URLSearchParams,
): Response | null {
  if (method !== "GET") return null;
  if (path === `${ORG_PATH}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${ORG_PATH}/people/me`)
    return outside
      ? problem(401, "UNAUTHENTICATED")
      : Response.json({
          person: {
            id: DANA.id,
            email: DANA.email,
            name: DANA.name,
            needsName: false,
            image: null,
            role: "admin",
            onboarding: null,
            providers: [],
          },
          openbotVersion: "main-20261130-1",
        });
  if (path === `${ORG_PATH}/bots`)
    return Response.json({ bots: [], nextCursor: null });
  if (path === `${ORG_PATH}/tasks`)
    return Response.json({ tasks: [], nextCursor: null });
  if (path === `${ORG_PATH}/conversations`)
    return Response.json({
      conversations: [
        {
          id: "launch",
          name: "Researcher",
          botIds: ["researcher"],
          threadId: "launch-thread",
          active: true,
          lastMessageAt: "2026-11-30T14:10:00.000Z",
          summary: "Q3 launch plan",
          opening: "Draft the Q3 launch plan",
          lastMessage: "Both are ready.",
          lastMessageBotId: "researcher",
          createdAt: "2026-11-30T09:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-30T14:10:00.000Z",
          canRename: true,
          task: false,
          work: [],
        },
      ],
      nextCursor: null,
    });
  if (path === `${ORG_PATH}/members`) {
    const typed = (query.get("search") ?? "").trim().toLowerCase();
    return Response.json({
      members: PEOPLE.filter(
        (one) =>
          !typed ||
          (one.name ?? "").toLowerCase().includes(typed) ||
          one.email.includes(typed),
      ).map((one) => ({
        id: one.id,
        email: one.email,
        name: one.name,
        image: null,
        role: one.id === DANA.id ? "admin" : "member",
        joinedAt: "2026-11-01T09:00:00.000Z",
        removable: false,
        assignableRoles: [],
      })),
      nextCursor: null,
    });
  }
  if (path === `${ORG_PATH}/teams`)
    return Response.json({
      teams: TEAMS.map((team) => ({
        id: team.id,
        name: team.name,
        description: null,
        parentTeamId: null,
        source: "openbot",
        memberCount: team.memberCount,
        role: null,
        canManage: true,
        canMove: true,
        canDelete: true,
        createdAt: "2026-11-15T09:12:40.000Z",
      })),
      canCreate: true,
      nextCursor: null,
    });
  return null;
}

/** Each artifact's comment threads, newest first, as people leave them (artifact-comments.yaml). */
const threads = new Map<string, unknown[]>();

function comments(
  method: string,
  path: string,
  query: URLSearchParams,
  body: unknown,
): Response | null {
  const found = new RegExp(
    `^${ORG_PATH}/artifacts/([^/]+)/comment-threads$`,
  ).exec(path);
  if (!found) return null;
  const artifactId = decodeURIComponent(found[1] as string);
  const held = threads.get(artifactId) ?? [];
  if (method === "GET") {
    const status = query.get("status") ?? "open";
    return Response.json({
      threads: held.filter(
        (thread) =>
          status === "all" || (thread as { status: string }).status === status,
      ),
      nextCursor: null,
    });
  }
  if (method !== "POST") return null;
  const asked = body as { version: number; body: string; anchor?: unknown };
  const author = {
    kind: "person",
    personId: DANA.id,
    name: DANA.name,
    image: null,
    botId: null,
    botName: null,
  };
  const now = new Date().toISOString();
  const id = `thread_${held.length + 1}`;
  const thread = {
    id,
    artifactId,
    version: asked.version,
    anchor: asked.anchor ?? null,
    status: "open",
    createdBy: author,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    resolvedBy: null,
    botRequest: null,
    comments: [
      {
        id: `${id}_1`,
        threadId: id,
        body: asked.body,
        author,
        createdAt: now,
        canDelete: true,
      },
    ],
    canResolve: true,
  };
  threads.set(artifactId, [thread, ...held]);
  return Response.json(thread, { status: 201 });
}

const realFetch = globalThis.fetch;

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const headers: Record<string, string> = {};
  new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  ).forEach((value, key) => {
    headers[key] = value;
  });
  const text = typeof init?.body === "string" ? init.body : undefined;
  const body = text ? JSON.parse(text) : undefined;
  // A little later than at once, as a server is: the screens wait for what they read.
  await new Promise((done) => setTimeout(done, 15));
  // Somebody outside has no organizations to list.
  if (url.pathname === MY_ORGANIZATIONS_PATH && outside)
    return problem(401, "UNAUTHENTICATED");
  const listed = NORTHWIND.answer(url, { method });
  if (listed) return Response.json(listed);
  try {
    const refusedBefore = server.outsideRefusals.length;
    const artifacts = server.answer(method, url, headers, body);
    // Something the real server refuses somebody outside: a screen that asks it is broken there.
    if (server.outsideRefusals.length > refusedBefore)
      window.unanswered.push(
        `REFUSED ${method} ${url.pathname}: the real server answers 401 to somebody outside`,
      );
    if (artifacts) {
      if (artifacts.text !== undefined)
        return new Response(artifacts.text, {
          status: artifacts.status,
          headers: artifacts.headers,
        });
      return new Response(
        artifacts.json === undefined ? null : JSON.stringify(artifacts.json),
        {
          status: artifacts.status,
          headers: { "content-type": "application/json", ...artifacts.headers },
        },
      );
    }
  } catch (error) {
    // An answer or a request the spec doesn't allow: said loudly, for the test to fail on.
    window.unanswered.push(`SPEC ${method} ${url.pathname}: ${String(error)}`);
    console.error(error);
    return problem(500, "NOT_SPEC_EXACT");
  }
  const framed =
    frame(method, url.pathname, url.searchParams) ??
    (outside ? null : comments(method, url.pathname, url.searchParams, body));
  if (framed) return framed;
  window.unanswered.push(`${method} ${url.pathname}`);
  return problem(404, "NOT_FOUND");
}

globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });

export { ARTIFACTS_HOST };
