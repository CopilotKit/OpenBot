/**
 * A stand-in for the artifact-pages API (api/openapi/artifact-pages.yaml) and the comments and
 * presence API beside it (artifact-comments.yaml), answering at the spec's addresses in the spec's
 * shapes, with the server's rules that a viewer can see: storage, model, apps and user each refused
 * (403 ARTIFACT_PAGE_PERMISSION_REQUIRED) until allowed, compare-and-set on documents (409
 * ARTIFACT_PAGE_DOCUMENT_CHANGED), apps unavailable while the organization turns them off, and the
 * model's answer as server-sent events.
 *
 * Plain web APIs only, so a DOM test under bun and a page in a real browser use the same one.
 */

export type Decision = "allow" | "deny" | null;

type Capability = "storage" | "model" | "apps" | "user";

type Doc = {
  key: string;
  scope: "mine" | "shared";
  value: unknown;
  version: number;
  updatedAt: string;
  updatedBy: string;
};

export type Person = { id: string; name: string; image: string | null };

export type ActivityFrame = {
  artifactId: string;
  organizationId: string;
  artifactChanged: string[];
  documentKey?: string;
  viewers?: {
    personId: string;
    name: string;
    image: string | null;
    since: string;
  }[];
};

export type FakeArtifactServer = {
  /** A request, made as `who` (the first person when left out). */
  fetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
    who?: Person,
  ) => Promise<Response>;
  /** Told what changed and who for, as the conversation events socket would say it. */
  onActivity?: (frame: ActivityFrame, to: string[]) => void;
  decisions: Record<Capability, Decision>;
  botIds: Record<Capability, string | null>;
  available: Record<Capability, boolean>;
  documents: Map<string, Doc>;
  /** Every request, as `METHOD path`. */
  requests: string[];
  /** The model's answer, in the pieces it streams in. */
  modelPieces: string[];
  /** Hold the model's answer open after its first piece until the request is stopped. */
  modelHangs: boolean;
  threads: unknown[];
  viewers: unknown[];
  collaboration: { presence: boolean; appsInPages: boolean };
  /** The artifacts the viewer can open, by id: a title, a kind, its content and a page's address. */
  artifacts: Record<
    string,
    { title: string; kind: string; content: unknown; contentUrl?: string }
  >;
};

const ORG = "/api/v2/organizations/default";

function problem(status: number, code: string, detail: string): Response {
  return new Response(
    JSON.stringify({
      type: `https://open.bot/errors/${code.toLowerCase()}`,
      title: code,
      status,
      detail,
      code,
      category: "validation",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
    }),
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const DENIED: Record<Capability, string> = {
  storage: "You haven't allowed this page to save data.",
  model: "You haven't allowed this page to ask the model.",
  apps: "You haven't allowed this page to use your apps.",
  user: "You haven't allowed this page to know who you are.",
};

export function fakeArtifactServer(
  artifactId = "art_1",
  me: Person = { id: "user_ana", name: "Ana Ruiz", image: null },
): FakeArtifactServer {
  const others = new Map<
    string,
    Pick<FakeArtifactServer, "decisions" | "botIds">
  >();
  /** Who has the artifact open, by person, with when they opened it. */
  const open = new Map<string, { person: Person; since: string }>();
  const viewersNow = () =>
    [...open.values()].map(({ person, since }) => ({
      personId: person.id,
      name: person.name,
      image: person.image,
      since,
    }));
  const announce = (
    frame: Omit<ActivityFrame, "artifactId" | "organizationId">,
  ) =>
    server.onActivity?.({ artifactId, organizationId: "default", ...frame }, [
      ...open.keys(),
    ]);
  const server: FakeArtifactServer = {
    decisions: { storage: null, model: null, apps: null, user: null },
    botIds: { storage: null, model: null, apps: null, user: null },
    available: { storage: true, model: true, apps: true, user: true },
    documents: new Map(),
    requests: [],
    modelPieces: ["Thursday won", ", 6 votes to 4."],
    modelHangs: false,
    threads: [],
    viewers: [],
    collaboration: { presence: true, appsInPages: true },
    artifacts: {},
    fetch: async (input, init, who = me) => {
      // Each person's own answers; the first person's are the server's own fields.
      const theirs =
        who.id === me.id
          ? server
          : (others.get(who.id) ??
            others
              .set(who.id, {
                decisions: {
                  storage: null,
                  model: null,
                  apps: null,
                  user: null,
                },
                botIds: { storage: null, model: null, apps: null, user: null },
              })
              .get(who.id) ??
            server);
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://openbot.test",
      );
      const method = (init?.method ?? "GET").toUpperCase();
      const path = url.pathname;
      server.requests.push(`${method} ${path}`);
      const page = `${ORG}/artifacts/${artifactId}/page`;
      const permissions = () =>
        json({
          ...Object.fromEntries(
            (["storage", "model", "apps", "user"] as const).map((one) => [
              one,
              {
                available:
                  server.available[one] &&
                  (one !== "apps" || server.collaboration.appsInPages),
                decision: theirs.decisions[one],
                botId: theirs.botIds[one],
                botName: theirs.botIds[one] ? "Atlas" : null,
              },
            ]),
          ),
          defaultBotId: "atlas",
        });
      const allowed = (one: Capability) => theirs.decisions[one] === "allow";

      if (path === `${page}/permissions` && method === "GET")
        return permissions();
      const permission = path.match(
        new RegExp(`^${page}/permissions/(storage|model|apps|user)$`),
      );
      if (permission) {
        const one = permission[1] as Capability;
        if (method === "DELETE") {
          theirs.decisions[one] = null;
          theirs.botIds[one] = null;
          return new Response(null, { status: 204 });
        }
        const body = JSON.parse(String(init?.body)) as {
          decision: "allow" | "deny";
          botId?: string;
        };
        if (!server.available[one])
          return problem(
            409,
            "ARTIFACT_PAGE_CAPABILITY_UNAVAILABLE",
            "Not available here.",
          );
        theirs.decisions[one] = body.decision;
        theirs.botIds[one] = body.botId ?? null;
        return permissions();
      }

      const data = path.match(
        new RegExp(`^${page}/data/(mine|shared)(?:/([^/]+))?$`),
      );
      if (data) {
        if (!allowed("storage"))
          return problem(
            403,
            "ARTIFACT_PAGE_PERMISSION_REQUIRED",
            DENIED.storage,
          );
        const scope = data[1] as "mine" | "shared";
        const key = data[2] ? decodeURIComponent(data[2]) : undefined;
        // A person's own documents are theirs alone; shared ones are everybody's.
        const owner = scope === "mine" ? `${who.id}/` : "";
        const id = `${scope}/${owner}${key}`;
        if (!key) {
          const prefix = url.searchParams.get("prefix") ?? "";
          return json({
            documents: [...server.documents.entries()]
              .filter(
                ([held, doc]) =>
                  held.startsWith(`${scope}/${owner}`) &&
                  doc.key.startsWith(prefix),
              )
              .map(([, doc]) => doc)
              .sort((a, b) => a.key.localeCompare(b.key)),
            nextCursor: null,
          });
        }
        const held = server.documents.get(id);
        if (method === "GET")
          return held
            ? json(held)
            : problem(404, "ARTIFACT_PAGE_NOT_FOUND", "Couldn't find that.");
        const ifVersion =
          method === "PUT"
            ? (JSON.parse(String(init?.body)) as { ifVersion?: number })
                .ifVersion
            : url.searchParams.has("ifVersion")
              ? Number(url.searchParams.get("ifVersion"))
              : undefined;
        if (ifVersion !== undefined && (held?.version ?? 0) !== ifVersion)
          return problem(
            409,
            "ARTIFACT_PAGE_DOCUMENT_CHANGED",
            "Somebody changed this since you read it. Read it again, then save.",
          );
        if (method === "DELETE") {
          server.documents.delete(id);
          if (scope === "shared")
            announce({ artifactChanged: ["pageData"], documentKey: key });
          return new Response(null, { status: 204 });
        }
        const body = JSON.parse(String(init?.body)) as { value: unknown };
        const doc: Doc = {
          key,
          scope,
          value: body.value,
          version: (held?.version ?? 0) + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: who.id,
        };
        server.documents.set(id, doc);
        if (scope === "shared")
          announce({ artifactChanged: ["pageData"], documentKey: key });
        return json(doc);
      }

      if (path === `${page}/model` && method === "POST") {
        if (!allowed("model"))
          return problem(
            403,
            "ARTIFACT_PAGE_PERMISSION_REQUIRED",
            DENIED.model,
          );
        const encoder = new TextEncoder();
        const signal = init?.signal ?? undefined;
        const pieces = [...server.modelPieces];
        const hangs = server.modelHangs;
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            const say = (event: string, data: unknown) =>
              controller.enqueue(
                encoder.encode(
                  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
                ),
              );
            for (const [index, piece] of pieces.entries()) {
              say("delta", { text: piece });
              await new Promise((done) => setTimeout(done, 15));
              if (hangs && index === 0) {
                await new Promise<void>((done) => {
                  if (signal?.aborted) done();
                  signal?.addEventListener("abort", () => done(), {
                    once: true,
                  });
                });
                controller.error(new DOMException("Stopped.", "AbortError"));
                return;
              }
            }
            say("done", { stopReason: "end" });
            controller.close();
          },
        });
        return new Response(body, {
          headers: { "content-type": "text/event-stream" },
        });
      }

      if (path === `${page}/apps` || path === `${page}/apps/call`) {
        if (!server.collaboration.appsInPages)
          return problem(
            409,
            "ARTIFACT_PAGE_CAPABILITY_UNAVAILABLE",
            "Your organization doesn't let pages use connected apps.",
          );
        if (!allowed("apps"))
          return problem(403, "ARTIFACT_PAGE_PERMISSION_REQUIRED", DENIED.apps);
        if (method === "GET")
          return json({
            actions: [
              {
                action: "google-drive/search_files",
                app: "Google Drive",
                title: "Search files",
                description: "Search the files in your Google Drive.",
                inputSchema: { type: "object" },
                effect: "read",
              },
            ],
            nextCursor: null,
          });
        const body = JSON.parse(String(init?.body)) as {
          action: string;
          args: { query?: string };
        };
        return json({
          refused: false,
          result: JSON.stringify([
            { name: `Roadmap (${body.args.query ?? ""})` },
          ]),
        });
      }

      if (path === `${page}/user` && method === "GET") {
        if (!allowed("user"))
          return problem(403, "ARTIFACT_PAGE_PERMISSION_REQUIRED", DENIED.user);
        return json({ ...who, isOwner: false });
      }

      // The artifacts themselves, as the viewer reads them (artifacts.yaml), and the policy.
      const record = path.match(
        new RegExp(`^${ORG}/artifacts/([^/]+)(/versions(?:/(\\d+))?)?$`),
      );
      const held = record ? server.artifacts[record[1] as string] : undefined;
      if (record && held && method === "GET") {
        const id = record[1] as string;
        const version = {
          number: 1,
          author: { kind: "bot", id: "atlas", name: "Atlas" },
          note: null,
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          bytes: 512,
          current: true,
        };
        if (!record[2])
          return json({
            artifact: {
              id,
              title: held.title,
              kind: held.kind,
              visibility: "organization",
              owner: { id: me.id, name: me.name },
              source: { conversationId: "conv_1", turnId: null },
              pinned: false,
              canEdit: true,
              canDelete: true,
              canShare: true,
              createdAt: version.createdAt,
              updatedAt: version.createdAt,
              currentVersion: 1,
              contentUrl: held.contentUrl ?? null,
            },
          });
        if (!record[3]) return json({ versions: [version], nextCursor: null });
        return json({
          artifactId: id,
          kind: held.kind,
          version,
          content: held.content,
          contentUrl: held.contentUrl ?? null,
        });
      }
      if (path === `${ORG}/settings/artifacts`)
        return json({
          publicLinks: true,
          outsideInvites: true,
          connectedApps: server.collaboration.appsInPages,
          retentionDays: null,
          publicLinksAvailable: true,
        });

      // Comments, presence and the admin's switches (artifact-comments.yaml).
      if (path === `${ORG}/artifacts/${artifactId}/comment-threads`) {
        if (method === "POST") {
          const body = JSON.parse(String(init?.body)) as {
            version: number;
            body: string;
            anchor?: unknown;
          };
          const author = {
            kind: "person",
            personId: who.id,
            name: who.name,
            image: who.image,
            botId: null,
            botName: null,
          };
          const now = new Date().toISOString();
          const id = `thread_${server.threads.length + 1}`;
          const thread = {
            id,
            artifactId,
            version: body.version,
            anchor: body.anchor ?? null,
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
                body: body.body,
                author,
                createdAt: now,
                canDelete: true,
              },
            ],
            canResolve: true,
          };
          server.threads = [thread, ...server.threads];
          announce({ artifactChanged: ["comments"] });
          return json(thread, 201);
        }
        if (method === "GET") {
          const status = url.searchParams.get("status") ?? "open";
          return json({
            threads: server.threads.filter(
              (thread) =>
                status === "all" ||
                (thread as { status: string }).status === status,
            ),
            nextCursor: null,
          });
        }
      }
      if (path === `${ORG}/artifacts/${artifactId}/presence`) {
        if (!server.collaboration.presence)
          return method === "DELETE"
            ? new Response(null, { status: 204 })
            : json({ viewers: [], nextCursor: null });
        const before = open.size;
        if (method === "DELETE") open.delete(who.id);
        if (method === "PUT" && !open.has(who.id))
          open.set(who.id, { person: who, since: new Date().toISOString() });
        if (open.size !== before)
          announce({ artifactChanged: ["presence"], viewers: viewersNow() });
        if (method === "DELETE") return new Response(null, { status: 204 });
        // Seeded viewers (for a picture of several) and whoever said they have it open.
        const seeded = server.viewers as { personId: string }[];
        return json({
          viewers: [
            ...seeded,
            ...viewersNow().filter(
              (viewer) =>
                !seeded.some((one) => one.personId === viewer.personId),
            ),
          ].map((viewer) => ({ ...viewer, isMe: viewer.personId === who.id })),
          nextCursor: null,
        });
      }
      if (path === `${ORG}/settings/artifact-collaboration`) {
        if (method === "PATCH")
          Object.assign(
            server.collaboration,
            JSON.parse(String(init?.body)) as object,
          );
        return json(server.collaboration);
      }
      if (path === `${ORG}/bots`)
        return json({
          bots: [
            {
              id: "atlas",
              name: "Atlas",
              avatarSeed: "atlas",
            },
            {
              id: "scout",
              name: "Scout",
              avatarSeed: "scout",
            },
          ],
          nextCursor: null,
        });
      if (path === `${ORG}/people/me`)
        return json({
          person: {
            id: who.id,
            email: `${who.id}@example.com`,
            name: who.name,
            image: who.image,
            role: "member",
            needsName: false,
            onboarding: null,
          },
          openbotVersion: null,
        });
      return problem(404, "NOT_FOUND", `Not served: ${method} ${path}`);
    },
  };
  return server;
}
