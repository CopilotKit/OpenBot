/**
 * A Kubernetes API server for the agent's tests, in memory, over HTTPS with a bearer token: the same
 * wire the agent's client speaks to a real one (discovery, get, list with label selectors and pages,
 * create, JSON merge patch, server-side apply, delete, and exec over a WebSocket). Every request is
 * recorded, so a test can count what one heartbeat costs. Errors are Kubernetes `Status` objects with
 * the codes and reasons a real API server gives (404 NotFound, 409 AlreadyExists, 403 Forbidden).
 *
 * Writes follow the API server's rules the agent relies on: a write that changes nothing leaves the
 * object (and its resourceVersion) as it was; a change to `spec` moves `metadata.generation`.
 * Server-side apply is that of a single field manager: the fields it sends replace its own.
 */
import { KubeConfig } from "@kubernetes/client-node";
import type { Server, ServerWebSocket } from "bun";
import type { TestPki } from "./fake-management-service";

interface Resource {
  group: string;
  version: string;
  plural: string;
  kind: string;
}

const RESOURCES: Resource[] = [
  { group: "", version: "v1", plural: "configmaps", kind: "ConfigMap" },
  { group: "", version: "v1", plural: "secrets", kind: "Secret" },
  { group: "", version: "v1", plural: "pods", kind: "Pod" },
  { group: "", version: "v1", plural: "events", kind: "Event" },
  { group: "apps", version: "v1", plural: "deployments", kind: "Deployment" },
  { group: "apps", version: "v1", plural: "statefulsets", kind: "StatefulSet" },
  { group: "apps", version: "v1", plural: "replicasets", kind: "ReplicaSet" },
  { group: "batch", version: "v1", plural: "jobs", kind: "Job" },
  { group: "batch", version: "v1", plural: "cronjobs", kind: "CronJob" },
  {
    group: "helm.toolkit.fluxcd.io",
    version: "v2",
    plural: "helmreleases",
    kind: "HelmRelease",
  },
  {
    group: "source.toolkit.fluxcd.io",
    version: "v1",
    plural: "ocirepositories",
    kind: "OCIRepository",
  },
];
const FLUX_GROUPS = ["helm.toolkit.fluxcd.io", "source.toolkit.fluxcd.io"];

const apiVersionOf = (resource: Resource) =>
  resource.group ? `${resource.group}/${resource.version}` : resource.version;

// biome-ignore lint/suspicious/noExplicitAny: objects are arbitrary JSON, as the API server stores them.
export type KubeObject = Record<string, any> & {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    generation?: number;
    resourceVersion?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
};

export type Verb =
  | "discovery"
  | "get"
  | "list"
  | "create"
  | "patch"
  | "apply"
  | "delete"
  | "exec";

export interface KubeRequest {
  verb: Verb;
  method: string;
  path: string;
  kind?: string;
  namespace?: string;
  name?: string;
  labelSelector?: string;
  contentType?: string;
  fieldManager?: string;
  body?: unknown;
}

export const WRITES: Verb[] = ["create", "patch", "apply", "delete"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A JSON merge patch (RFC 7386). */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isObject(patch)) return structuredClone(patch);
  const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

function status(code: number, reason: string, message: string) {
  return Response.json(
    {
      kind: "Status",
      apiVersion: "v1",
      metadata: {},
      status: "Failure",
      message,
      reason,
      code,
    },
    { status: code },
  );
}

function matches(
  labels: Record<string, string> | undefined,
  selector?: string,
) {
  if (!selector) return true;
  return selector
    .split(",")
    .filter(Boolean)
    .every((term) => {
      const [key, value] = term.split("=");
      return labels?.[key ?? ""] === value;
    });
}

interface ExecData {
  namespace: string;
  pod: string;
  container: string;
  command: string[];
}

export class FakeKubeApi {
  readonly requests: KubeRequest[] = [];
  readonly token = `test-token-${crypto.randomUUID()}`;
  private readonly store = new Map<string, KubeObject>();
  private resourceVersion = 1;
  private server: Server<ExecData> | null = null;
  /** Whether Flux's CRDs are installed (the agent without upgrades runs where they are not). */
  flux = true;
  /** A list's page size, as `limit` asks; the server may also send fewer. */
  pageSize = 500;
  /** Runs after every write that changed an object, as a controller would act on it. */
  onWrite?: (object: KubeObject, request: KubeRequest) => void;
  /** Answers a request before the store does (to refuse it, say); undefined lets it through. */
  intercept?: (request: KubeRequest) => Response | undefined;
  /** What a command run by exec prints and how it ends; refused (403) when not set. */
  exec?: (data: ExecData) => { stdout: string; ok: boolean };

  constructor(private readonly pki: TestPki) {}

  async start() {
    this.server = Bun.serve<ExecData>({
      hostname: "127.0.0.1",
      port: 0,
      tls: { cert: this.pki.server.cert, key: this.pki.server.key },
      fetch: (request, server) => this.handle(request, server),
      websocket: {
        open: (socket) => this.runExec(socket),
        message() {},
      },
    });
    return this.server.port;
  }

  stop() {
    this.server?.stop(true);
  }

  get url() {
    return `https://127.0.0.1:${this.server?.port}`;
  }

  /** A kubeconfig as a pod's ServiceAccount gives: the server, its CA and a token. */
  kubeConfig() {
    const config = new KubeConfig();
    config.loadFromOptions({
      clusters: [
        {
          name: "fake",
          server: this.url,
          caData: Buffer.from(this.pki.ca).toString("base64"),
          skipTLSVerify: false,
        },
      ],
      users: [{ name: "agent", token: this.token }],
      contexts: [{ name: "fake", cluster: "fake", user: "agent" }],
      currentContext: "fake",
    });
    return config;
  }

  private key(resource: Resource, namespace: string, name: string) {
    return `${apiVersionOf(resource)}/${resource.plural}/${namespace}/${name}`;
  }

  private resourceOf(kind: string) {
    const resource = RESOURCES.find((r) => r.kind === kind);
    if (!resource) throw new Error(`no such kind ${kind}`);
    return resource;
  }

  /** Puts an object in place, as if it had been there all along. */
  put(object: KubeObject) {
    const resource = this.resourceOf(object.kind);
    const stored = structuredClone(object);
    stored.metadata.generation ??= 1;
    stored.metadata.resourceVersion = String(this.resourceVersion++);
    this.store.set(
      this.key(resource, stored.metadata.namespace ?? "", stored.metadata.name),
      stored,
    );
    return stored;
  }

  /** Takes an object away, as a controller deleting it would. */
  remove(kind: string, namespace: string, name: string) {
    this.store.delete(this.key(this.resourceOf(kind), namespace, name));
  }

  /** Every stored object of a kind in a namespace. */
  all(kind: string, namespace: string) {
    const resource = this.resourceOf(kind);
    const prefix = `${apiVersionOf(resource)}/${resource.plural}/${namespace}/`;
    return [...this.store.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, object]) => object);
  }

  /** The object as stored, or undefined. Changing it changes the store (a controller's write). */
  object(kind: string, namespace: string, name: string) {
    return this.store.get(this.key(this.resourceOf(kind), namespace, name));
  }

  writes() {
    return this.requests.filter((request) => WRITES.includes(request.verb));
  }

  private served(resource: Resource) {
    return this.flux || !FLUX_GROUPS.includes(resource.group);
  }

  private async handle(request: Request, server: Server<ExecData>) {
    const url = new URL(request.url);
    if (request.headers.get("authorization") !== `Bearer ${this.token}`)
      return status(401, "Unauthorized", "Unauthorized");
    const parts = url.pathname.split("/").filter(Boolean);
    // /api/v1/... or /apis/<group>/<version>/...
    const [group, version, rest] =
      parts[0] === "api"
        ? ["", parts[1] ?? "", parts.slice(2)]
        : [parts[1] ?? "", parts[2] ?? "", parts.slice(3)];
    if (rest.length === 0) {
      const resources = RESOURCES.filter(
        (r) => r.group === group && r.version === version && this.served(r),
      );
      this.requests.push({
        verb: "discovery",
        method: request.method,
        path: url.pathname,
      });
      if (!resources.length)
        return status(
          404,
          "NotFound",
          "the server could not find the requested resource",
        );
      return Response.json({
        kind: "APIResourceList",
        apiVersion: "v1",
        groupVersion: group ? `${group}/${version}` : version,
        resources: resources.map((r) => ({
          name: r.plural,
          singularName: r.kind.toLowerCase(),
          namespaced: true,
          kind: r.kind,
          verbs: [
            "create",
            "delete",
            "get",
            "list",
            "patch",
            "update",
            "watch",
          ],
        })),
      });
    }
    // namespaces/<ns>/<plural>[/<name>[/<subresource>]]
    const [, namespace = "", plural = "", name, subresource] = rest;
    const resource = RESOURCES.find(
      (r) =>
        r.group === group &&
        r.version === version &&
        r.plural === plural &&
        this.served(r),
    );
    const contentType = request.headers.get("content-type") ?? undefined;
    const text = ["POST", "PATCH", "PUT"].includes(request.method)
      ? await request.text()
      : "";
    const body = text ? JSON.parse(text) : undefined;
    const verb: Verb =
      subresource === "exec"
        ? "exec"
        : request.method === "GET"
          ? name
            ? "get"
            : "list"
          : request.method === "POST"
            ? "create"
            : request.method === "DELETE"
              ? "delete"
              : contentType?.startsWith("application/apply-patch")
                ? "apply"
                : "patch";
    const record: KubeRequest = {
      verb,
      method: request.method,
      path: url.pathname,
      kind: resource?.kind,
      namespace,
      name: name ?? body?.metadata?.name,
      labelSelector: url.searchParams.get("labelSelector") ?? undefined,
      contentType,
      fieldManager: url.searchParams.get("fieldManager") ?? undefined,
      body,
    };
    this.requests.push(record);
    const intercepted = this.intercept?.(record);
    if (intercepted) return intercepted;
    if (!resource)
      return status(
        404,
        "NotFound",
        "the server could not find the requested resource",
      );

    if (verb === "exec") {
      if (!this.exec)
        return status(
          403,
          "Forbidden",
          `pods "${name}" is forbidden: cannot create resource "pods/exec"`,
        );
      const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
        .split(",")
        .map((p) => p.trim());
      const chosen = protocols.includes("v4.channel.k8s.io")
        ? "v4.channel.k8s.io"
        : (protocols[0] ?? "");
      const upgraded = server.upgrade(request, {
        headers: { "Sec-WebSocket-Protocol": chosen },
        data: {
          namespace,
          pod: name ?? "",
          container: url.searchParams.get("container") ?? "",
          command: url.searchParams.getAll("command"),
        },
      });
      return upgraded
        ? undefined
        : status(400, "BadRequest", "not a WebSocket");
    }

    if (verb === "list") {
      const prefix = `${apiVersionOf(resource)}/${resource.plural}/${namespace}/`;
      const all = [...this.store.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, object]) => object)
        .filter((object) =>
          matches(object.metadata.labels, record.labelSelector),
        );
      const limit = Math.min(
        Number(url.searchParams.get("limit") ?? all.length) || all.length,
        this.pageSize,
      );
      const start = Number(url.searchParams.get("continue") ?? 0);
      const page = all.slice(start, start + limit);
      const next =
        start + limit < all.length ? String(start + limit) : undefined;
      return Response.json({
        apiVersion: apiVersionOf(resource),
        kind: `${resource.kind}List`,
        metadata: {
          resourceVersion: String(this.resourceVersion),
          ...(next ? { continue: next } : {}),
        },
        items: page.map((object) => ({
          ...object,
          apiVersion: apiVersionOf(resource),
          kind: resource.kind,
        })),
      });
    }

    const key = this.key(resource, namespace, name ?? "");
    const existing = this.store.get(key);
    const notFound = () =>
      status(404, "NotFound", `${resource.plural} "${name}" not found`);

    if (verb === "get") return existing ? Response.json(existing) : notFound();

    if (verb === "delete") {
      if (!existing) return notFound();
      this.store.delete(key);
      this.onWrite?.(existing, record);
      return Response.json({
        kind: "Status",
        apiVersion: "v1",
        status: "Success",
      });
    }

    if (verb === "create") {
      const createdKey = this.key(resource, namespace, body.metadata.name);
      if (this.store.has(createdKey))
        return status(
          409,
          "AlreadyExists",
          `${resource.plural} "${body.metadata.name}" already exists`,
        );
      const created = this.put({
        ...body,
        metadata: { ...body.metadata, namespace, generation: 1 },
      });
      this.onWrite?.(created, record);
      return Response.json(created, { status: 201 });
    }

    // patch or apply
    let next: KubeObject;
    if (verb === "apply") {
      if (!existing) {
        const created = this.put({
          ...body,
          metadata: { ...body.metadata, namespace, generation: 1 },
        });
        this.onWrite?.(created, record);
        return Response.json(created, { status: 201 });
      }
      next = structuredClone(existing);
      for (const [field, value] of Object.entries(body))
        if (field === "metadata") {
          next.metadata.labels = {
            ...next.metadata.labels,
            ...(value as KubeObject["metadata"]).labels,
          };
          if ((value as KubeObject["metadata"]).annotations)
            next.metadata.annotations = {
              ...next.metadata.annotations,
              ...(value as KubeObject["metadata"]).annotations,
            };
        } else next[field] = structuredClone(value);
    } else {
      if (!existing) return notFound();
      if (contentType !== "application/merge-patch+json")
        return status(
          415,
          "UnsupportedMediaType",
          `unsupported ${contentType}`,
        );
      next = mergePatch(existing, body) as KubeObject;
    }
    next.apiVersion = existing.apiVersion;
    next.kind = existing.kind;
    next.metadata.name = existing.metadata.name;
    next.metadata.namespace = existing.metadata.namespace;
    next.metadata.resourceVersion = existing.metadata.resourceVersion;
    next.metadata.generation = existing.metadata.generation;
    // The API server keeps no empty label or annotation map.
    for (const field of ["labels", "annotations"] as const)
      if (
        next.metadata[field] &&
        Object.keys(next.metadata[field] ?? {}).length === 0
      )
        delete next.metadata[field];
    if (JSON.stringify(next) === JSON.stringify(existing))
      return Response.json(existing);
    if (JSON.stringify(next.spec) !== JSON.stringify(existing.spec))
      next.metadata.generation = (existing.metadata.generation ?? 1) + 1;
    next.metadata.resourceVersion = String(this.resourceVersion++);
    this.store.set(key, next);
    this.onWrite?.(next, record);
    return Response.json(next);
  }

  private runExec(socket: ServerWebSocket<ExecData>) {
    const result = this.exec?.(socket.data) ?? { stdout: "", ok: false };
    const frame = (channel: number, text: string) =>
      new Uint8Array([channel, ...new TextEncoder().encode(text)]);
    if (result.stdout) socket.send(frame(1, result.stdout));
    socket.send(
      frame(
        3,
        JSON.stringify(
          result.ok
            ? { metadata: {}, status: "Success" }
            : {
                metadata: {},
                status: "Failure",
                reason: "NonZeroExitCode",
                message: "command terminated with non-zero exit code",
              },
        ),
      ),
    );
    socket.close();
  }
}
