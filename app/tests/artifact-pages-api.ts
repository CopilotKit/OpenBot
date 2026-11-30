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

export type FakeArtifactServer = {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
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
  me = { id: "user_ana", name: "Ana Ruiz", image: null as string | null },
): FakeArtifactServer {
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
    fetch: async (input, init) => {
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
                decision: server.decisions[one],
                botId: server.botIds[one],
                botName: server.botIds[one] ? "Atlas" : null,
              },
            ]),
          ),
          defaultBotId: "atlas",
        });
      const allowed = (one: Capability) => server.decisions[one] === "allow";

      if (path === `${page}/permissions` && method === "GET")
        return permissions();
      const permission = path.match(
        new RegExp(`^${page}/permissions/(storage|model|apps|user)$`),
      );
      if (permission) {
        const one = permission[1] as Capability;
        if (method === "DELETE") {
          server.decisions[one] = null;
          server.botIds[one] = null;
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
        server.decisions[one] = body.decision;
        server.botIds[one] = body.botId ?? null;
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
        const id = `${scope}/${key}`;
        if (!key) {
          const prefix = url.searchParams.get("prefix") ?? "";
          return json({
            documents: [...server.documents.values()]
              .filter(
                (doc) => doc.scope === scope && doc.key.startsWith(prefix),
              )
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
          return new Response(null, { status: 204 });
        }
        const body = JSON.parse(String(init?.body)) as { value: unknown };
        const doc: Doc = {
          key,
          scope,
          value: body.value,
          version: (held?.version ?? 0) + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: me.id,
        };
        server.documents.set(id, doc);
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
        return json({ ...me, isOwner: false });
      }

      // Comments, presence and the admin's switches (artifact-comments.yaml).
      if (path === `${ORG}/artifacts/${artifactId}/comment-threads`) {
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
        if (method === "DELETE") return new Response(null, { status: 204 });
        return json({
          viewers: server.collaboration.presence ? server.viewers : [],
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
            id: me.id,
            email: "ana@example.com",
            name: me.name,
            image: me.image,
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
