/**
 * The agent reaches the Kubernetes API through one in-process client (@kubernetes/client-node)
 * with its own ServiceAccount: in a pod, the token and CA Kubernetes mounts; elsewhere, the
 * kubeconfig kubectl would use. It starts no process: a heartbeat is a handful of HTTPS requests on
 * one connection, not a kubectl per read. Its Roles are namespaced: its own namespace (Flux objects,
 * its state, its Jobs) and the product's (workloads).
 */
import { Writable } from "node:stream";
import {
  ApiException,
  createConfiguration,
  Exec,
  KubeConfig,
  type KubernetesObject,
  KubernetesObjectApi,
  PatchStrategy,
  type RequestContext,
  ResponseContext,
  ServerConfiguration,
  type V1Status,
  wrapHttpLibrary,
} from "@kubernetes/client-node";

/** An object kind, as the API names it. */
export interface Kind {
  apiVersion: string;
  kind: string;
}

export const CONFIG_MAP: Kind = { apiVersion: "v1", kind: "ConfigMap" };
export const SECRET: Kind = { apiVersion: "v1", kind: "Secret" };
export const POD: Kind = { apiVersion: "v1", kind: "Pod" };
export const JOB: Kind = { apiVersion: "batch/v1", kind: "Job" };
export const CRON_JOB: Kind = { apiVersion: "batch/v1", kind: "CronJob" };
export const DEPLOYMENT: Kind = { apiVersion: "apps/v1", kind: "Deployment" };
export const STATEFUL_SET: Kind = {
  apiVersion: "apps/v1",
  kind: "StatefulSet",
};
export const HELM_RELEASE: Kind = {
  apiVersion: "helm.toolkit.fluxcd.io/v2",
  kind: "HelmRelease",
};
export const OCI_REPOSITORY: Kind = {
  apiVersion: "source.toolkit.fluxcd.io/v1",
  kind: "OCIRepository",
};

/** The field manager the agent writes as (server-side apply and every patch). */
export const FIELD_MANAGER = "openbot-agent";
/** How long one request may take, as kubectl's own default request timeout would allow. */
const REQUEST_TIMEOUT_MS = 60_000;

/** A request the API server refused, with its status and the reason it gave. */
export class KubeApiError extends Error {
  constructor(
    readonly action: string,
    readonly status: number | null,
    readonly reason: string | null,
    readonly detail: string,
  ) {
    super(
      `${action} failed (${status ?? "no answer"}${reason ? ` ${reason}` : ""}): ${detail.trim().slice(0, 600)}`,
    );
  }

  /** The object is not there. Not any 404 or "not found": while the agent's Role is being created
   * beside its pod, the API server answers `Forbidden ... RBAC: role "openbot-agent" not found`,
   * and reading that as "no Secret" made an agent with a certificate ask for an enrollment token
   * again. */
  get notFound() {
    return this.status === 404 && this.reason === "NotFound";
  }
}

function apiError(action: string, error: unknown): Error {
  if (error instanceof KubeApiError) return error;
  if (error instanceof ApiException) {
    let status: { reason?: string; message?: string } = {};
    try {
      status =
        typeof error.body === "string" ? JSON.parse(error.body) : error.body;
    } catch {
      // Not a Kubernetes Status: keep the body as it came.
    }
    return new KubeApiError(
      action,
      error.code,
      status?.reason ?? null,
      status?.message ?? String(error.body ?? error.message),
    );
  }
  return new KubeApiError(
    action,
    null,
    null,
    error instanceof Error ? error.message : String(error),
  );
}

/**
 * The kubeconfig's connection, on Bun's own fetch. The library's default transport hands its TLS
 * settings (the cluster's CA, a client certificate) to undici's dispatcher, which Bun's fetch does
 * not read: the cluster's own CA would not be trusted. Here the same settings go to Bun's `tls`
 * option, and the library still sets the request's headers and credentials itself.
 */
function bunTransport(config: KubeConfig) {
  return wrapHttpLibrary({
    async send(request: RequestContext) {
      const options: {
        ca?: unknown;
        cert?: unknown;
        key?: unknown;
        rejectUnauthorized?: boolean;
        servername?: string;
      } = {};
      await config.applyToHTTPSOptions(options as never);
      const tls: Record<string, unknown> = {};
      if (options.ca !== undefined) tls.ca = options.ca;
      if (options.cert !== undefined) tls.cert = options.cert;
      if (options.key !== undefined) tls.key = options.key;
      if (options.rejectUnauthorized !== undefined)
        tls.rejectUnauthorized = options.rejectUnauthorized;
      if (options.servername !== undefined) tls.serverName = options.servername;
      const response = await fetch(request.getUrl(), {
        method: request.getHttpMethod(),
        headers: request.getHeaders(),
        body: request.getBody() as BodyInit | undefined,
        signal: request.getSignal() ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        tls,
      } as RequestInit);
      const headers: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        headers[name] = value;
      });
      return new ResponseContext(response.status, headers, {
        text: () => response.text(),
        binary: async () => Buffer.from(await response.arrayBuffer()),
        stream: () => response.body as never,
      });
    },
  });
}

/** The agent's connection: in a pod, its ServiceAccount; elsewhere, the kubeconfig kubectl uses. */
export function defaultKubeConfig() {
  const config = new KubeConfig();
  config.loadFromDefault();
  return config;
}

/** A whole object as the agent writes it: kind, name and whatever else it carries. */
export type Manifest = KubernetesObject & Record<string, unknown>;

interface ObjectList<T> {
  items: T[];
  metadata?: { continue?: string };
}

const header = (kind: Kind, namespace: string, name: string) => ({
  apiVersion: kind.apiVersion,
  kind: kind.kind,
  metadata: { name, namespace },
});

export class Kube {
  private readonly objects: KubernetesObjectApi;

  constructor(readonly config: KubeConfig = defaultKubeConfig()) {
    const cluster = config.getCurrentCluster();
    if (!cluster) throw new Error("no Kubernetes cluster is configured");
    this.objects = new KubernetesObjectApi(
      createConfiguration({
        baseServer: new ServerConfiguration(cluster.server, {}),
        authMethods: { default: config },
        httpApi: bunTransport(config),
      }),
    );
  }

  private async call<T>(action: string, request: () => Promise<T>) {
    try {
      return await request();
    } catch (error) {
      throw apiError(action, error);
    }
  }

  /** The object, or null when it is not there. */
  async get<T>(namespace: string, kind: Kind, name: string) {
    try {
      return (await this.call(`get ${kind.kind} ${namespace}/${name}`, () =>
        this.objects.read(header(kind, namespace, name)),
      )) as T;
    } catch (error) {
      if (error instanceof KubeApiError && error.notFound) return null;
      throw error;
    }
  }

  /** Every object of the kind in the namespace (matching `selector`), page by page. */
  async list<T>(namespace: string, kind: Kind, selector?: string) {
    const items: T[] = [];
    let token: string | undefined;
    do {
      const page = (await this.call(`list ${kind.kind} in ${namespace}`, () =>
        this.objects.list(
          kind.apiVersion,
          kind.kind,
          namespace,
          undefined,
          undefined,
          undefined,
          undefined,
          selector,
          500,
          token,
        ),
      )) as unknown as ObjectList<T>;
      items.push(...page.items);
      token = page.metadata?.continue || undefined;
    } while (token);
    return items;
  }

  /** A JSON merge patch (RFC 7386), as `kubectl patch --type=merge` sends it. The object's kind
   * and name ride along in the patch, unchanged, as the library addresses it by them. */
  patch(
    namespace: string,
    kind: Kind,
    name: string,
    patch: { metadata?: object } & Record<string, unknown>,
  ) {
    const addressed = {
      ...patch,
      ...header(kind, namespace, name),
      metadata: { ...patch.metadata, name, namespace },
    };
    return this.call(`patch ${kind.kind} ${namespace}/${name}`, () =>
      this.objects.patch(
        addressed as KubernetesObject,
        undefined,
        undefined,
        FIELD_MANAGER,
        undefined,
        PatchStrategy.MergePatch,
      ),
    );
  }

  /** Creates or replaces an object the agent owns, by server-side apply. */
  apply(manifest: Manifest) {
    return this.call(
      `apply ${manifest.kind} ${manifest.metadata?.namespace}/${manifest.metadata?.name}`,
      () =>
        this.objects.patch(
          manifest,
          undefined,
          undefined,
          FIELD_MANAGER,
          true,
          PatchStrategy.ServerSideApply,
        ),
    );
  }

  create(manifest: Manifest) {
    return this.call(
      `create ${manifest.kind} ${manifest.metadata?.namespace}/${manifest.metadata?.name}`,
      () => this.objects.create(manifest, undefined, undefined, FIELD_MANAGER),
    );
  }

  /** Sets annotations in a single change, as `kubectl annotate --overwrite` does. */
  annotate(
    namespace: string,
    kind: Kind,
    name: string,
    annotations: Record<string, string>,
  ) {
    return this.patch(namespace, kind, name, { metadata: { annotations } });
  }

  /** Deletes the object without waiting for it to go, as `kubectl delete --wait=false` does. */
  delete(namespace: string, kind: Kind, name: string) {
    return this.call(`delete ${kind.kind} ${namespace}/${name}`, () =>
      this.objects.delete(header(kind, namespace, name)),
    );
  }

  /** Runs `command` in a pod's container and resolves with its standard output. */
  async exec(
    namespace: string,
    pod: string,
    container: string,
    command: string[],
    timeoutMs = 15_000,
  ) {
    const action = `exec in ${namespace}/${pod}`;
    let stdout = "";
    let stderr = "";
    const collect = (into: (text: string) => void) =>
      new Writable({
        write(chunk, _encoding, done) {
          into(chunk.toString());
          done();
        },
      });
    let socket: { close(): void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await new Promise<V1Status>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${timeoutMs} ms`)),
          timeoutMs,
        );
        new Exec(this.config)
          .exec(
            namespace,
            pod,
            container,
            command,
            collect((text) => {
              stdout += text;
            }),
            collect((text) => {
              stderr += text;
            }),
            null,
            false,
            resolve,
          )
          .then((opened) => {
            socket = opened;
          }, reject);
      });
      // Output that arrived with the status is written out before it is read.
      await new Promise((resolve) => setImmediate(resolve));
      if (status.status !== "Success")
        throw new KubeApiError(
          action,
          null,
          status.reason ?? null,
          `${status.message ?? "the command failed"} ${stderr}`,
        );
      return stdout;
    } catch (error) {
      throw apiError(action, error);
    } finally {
      clearTimeout(timer);
      socket?.close();
    }
  }
}
