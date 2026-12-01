/**
 * How a page artifact asks its viewer for a capability, over the bridge between the sandboxed frame
 * and OpenBot's viewer around it.
 *
 * The page runs in `<iframe sandbox="allow-scripts">` under a CSP with `connect-src 'none'`: it can
 * reach nothing but the viewer, and only through the bridge's MessagePort, which the viewer pins to
 * that frame. These messages ride on it. The page side is page-runtime.ts, which a compiled page
 * carries as `window.openbot`; the viewer side is the capability registry in
 * app/src/lib/artifacts/bridge/capabilities/, which asks the person on first use and then calls the
 * API (artifact-pages.yaml) as them.
 *
 * EVERYTHING HERE IS DATA. The viewer never evaluates, injects or renders anything a page sends: it
 * checks each message against these shapes (`readPageMessage`), answers only the capabilities and
 * methods below, and drops the rest.
 */

export const PAGE_PROTOCOL_VERSION = 1;

export const PAGE_CAPABILITIES = ["storage", "model", "apps", "user"] as const;
export type PageCapability = (typeof PAGE_CAPABILITIES)[number];

/** The methods each capability answers. */
export const PAGE_METHODS = {
  storage: ["get", "set", "delete", "list"],
  model: ["stream"],
  apps: ["list", "call"],
  user: ["get"],
} as const satisfies Record<PageCapability, readonly string[]>;

export type PageMethod<C extends PageCapability> =
  (typeof PAGE_METHODS)[C][number];

/** Where a storage call reads and writes: the viewer's own documents, or everybody's. */
export type PageStorageScope = "mine" | "shared";

// ---- Page to viewer ----

/**
 * "May I have this capability?" The viewer answers `granted` true or false: false when the person
 * says no, when they said no before, or when the capability isn't available here (signed out, the
 * organization turned it off, no model). The person is asked at most once per artifact; their answer
 * is kept, and they can change it in the viewer.
 */
export type PageUseRequest = {
  type: "capability.use";
  id: string;
  capability: PageCapability;
};

/** One call of a capability the page was granted. */
export type PageCallRequest = {
  type: "capability.call";
  id: string;
  capability: PageCapability;
  method: string;
  args: unknown;
};

/** The page no longer wants a stream it started (model.stream). */
export type PageCancelRequest = { type: "capability.cancel"; id: string };

export type PageToViewer = PageUseRequest | PageCallRequest | PageCancelRequest;

// ---- Viewer to page ----

export type ViewerResult =
  | { type: "capability.result"; id: string; ok: true; value: unknown }
  | {
      type: "capability.result";
      id: string;
      ok: false;
      /** Why, in a sentence a page may show. */
      error: string;
      /** A stable code a page may branch on. */
      code:
        | "denied"
        | "unavailable"
        | "conflict"
        | "invalid"
        | "failed"
        | "cancelled";
    };

/** One piece of a stream (model.stream's text), before its result. */
export type ViewerChunk = {
  type: "capability.chunk";
  id: string;
  chunk: unknown;
};

/**
 * Something the page subscribed to changed without the page asking: today, a shared document another
 * viewer wrote (`storage`, event `shared-changed`, data `{ key }`).
 */
export type ViewerEvent = {
  type: "capability.event";
  capability: PageCapability;
  event: string;
  data: unknown;
};

export type ViewerToPage = ViewerResult | ViewerChunk | ViewerEvent;

// ---- Reading what arrives ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A message from a page, when it is one of the shapes above with a capability and method that exist;
 * null for anything else, which the viewer drops unanswered.
 */
export function readPageMessage(data: unknown): PageToViewer | null {
  if (!isRecord(data) || typeof data.id !== "string" || !ID.test(data.id))
    return null;
  if (data.type === "capability.cancel")
    return { type: "capability.cancel", id: data.id };
  if (
    typeof data.capability !== "string" ||
    !(PAGE_CAPABILITIES as readonly string[]).includes(data.capability)
  )
    return null;
  const capability = data.capability as PageCapability;
  if (data.type === "capability.use")
    return { type: "capability.use", id: data.id, capability };
  if (data.type === "capability.call") {
    if (
      typeof data.method !== "string" ||
      !(PAGE_METHODS[capability] as readonly string[]).includes(data.method)
    )
      return null;
    return {
      type: "capability.call",
      id: data.id,
      capability,
      method: data.method,
      args: data.args,
    };
  }
  return null;
}

/** A message from the viewer, on the page's side; null for anything else. */
export function readViewerMessage(data: unknown): ViewerToPage | null {
  if (!isRecord(data)) return null;
  if (data.type === "capability.event") {
    if (typeof data.capability !== "string" || typeof data.event !== "string")
      return null;
    return data as unknown as ViewerEvent;
  }
  if (typeof data.id !== "string") return null;
  if (data.type === "capability.chunk") return data as unknown as ViewerChunk;
  if (data.type === "capability.result" && typeof data.ok === "boolean")
    return data as unknown as ViewerResult;
  return null;
}

// ---- What each method takes and answers (the in-page API's shapes) ----

export type PageDocument = {
  key: string;
  value: unknown;
  version: number;
  updatedAt: string;
  updatedBy: string;
};

export type StorageGetArgs = { scope: PageStorageScope; key: string };
/** Answers the document, or null when there is none. */
export type StorageGetResult = PageDocument | null;

export type StorageSetArgs = {
  scope: PageStorageScope;
  key: string;
  value: unknown;
  /** Write only if the document is at this version; 0 when it must not exist yet. */
  ifVersion?: number;
};
export type StorageSetResult = PageDocument;

export type StorageDeleteArgs = {
  scope: PageStorageScope;
  key: string;
  ifVersion?: number;
};

export type StorageListArgs = { scope: PageStorageScope; prefix?: string };
export type StorageListResult = PageDocument[];

export type ModelMessage = { role: "user" | "assistant"; content: string };
export type ModelStreamArgs = {
  system?: string;
  messages: ModelMessage[];
  maxTokens?: number;
};
/** Each chunk is `{ text }`; the result is `{ text, stopReason }`, the whole answer. */
export type ModelStreamResult = { text: string; stopReason: string };

export type AppAction = {
  action: string;
  app: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  effect: string;
};
export type AppsListResult = AppAction[];
export type AppsCallArgs = { action: string; args?: Record<string, unknown> };
export type AppsCallResult = { refused: boolean; result: string };

export type PageUser = {
  id: string;
  name: string | null;
  image: string | null;
  isOwner: boolean;
};
