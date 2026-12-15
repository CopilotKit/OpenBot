/**
 * `window.openbot` inside a page artifact: what the page's own code calls to use a capability of the
 * person viewing it (page-protocol.ts has the messages, page-api-guide.ts the reference a Bot reads).
 *
 *   const storage = await openbot.use("storage");   // null when unavailable or refused
 *   if (storage) await storage.shared.set("votes:" + me, { choice: "Thursday" });
 *
 * Every `use` asks the viewer, which asks the person the first time and keeps their answer. A
 * capability the page can't have answers null, never throws, so a page always has a way to work
 * without it. A call that fails rejects with a PageCapabilityError carrying a stable `code`.
 *
 * Runs inside the sandboxed frame, with no network of its own: everything goes through the port the
 * bridge hands it. Plain TypeScript with no imports beyond page-protocol.ts, so the server's page
 * compile can bundle it into the page's one file.
 */
import {
  type AppAction,
  type AppsCallResult,
  type ModelStreamArgs,
  type ModelStreamResult,
  type PageCapability,
  type PageDocument,
  type PageStorageScope,
  type PageToViewer,
  type PageUser,
  readViewerMessage,
  type ViewerResult,
} from "./page-protocol";

/** The port the bridge gives the page: post to the viewer, and hear what it sends back. */
export type PagePort = {
  postMessage(message: PageToViewer): void;
  /** Hear every message from the viewer. Returns the way to stop. */
  listen(handler: (data: unknown) => void): () => void;
};

/** A capability call that failed. `code` is one of ViewerResult's codes. */
export class PageCapabilityError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "PageCapabilityError";
    this.code = code;
  }
}

export type StorageArea = {
  /** The document's value, or null when there is none. */
  get(key: string): Promise<unknown>;
  /** The whole document (value, version, who wrote it and when), or null. */
  read(key: string): Promise<PageDocument | null>;
  /**
   * Write a document whole. With ifVersion, only if it is still at that version (0: it must not
   * exist yet); otherwise rejects with code "conflict" and nothing is written.
   */
  set(
    key: string,
    value: unknown,
    options?: { ifVersion?: number },
  ): Promise<PageDocument>;
  delete(key: string, options?: { ifVersion?: number }): Promise<void>;
  /** Every document, by key; with prefix, the keys that start with it. */
  list(options?: { prefix?: string }): Promise<PageDocument[]>;
};

export type PageStorage = {
  /** The viewer's own documents. Nobody else reads them. */
  mine: StorageArea;
  /** Everybody's documents: every viewer of the artifact reads and writes them. */
  shared: StorageArea & {
    /** Hear when another viewer writes or deletes a shared document. Returns the way to stop. */
    subscribe(listener: (change: { key: string }) => void): () => void;
  };
};

export type PageModel = {
  /** The answer as it arrives, piece by piece. */
  stream(
    args: ModelStreamArgs,
    options?: { signal?: AbortSignal },
  ): AsyncIterable<string>;
  /** The whole answer. */
  complete(
    args: ModelStreamArgs,
    options?: { signal?: AbortSignal },
  ): Promise<string>;
};

export type PageApps = {
  /** The app actions the page may run for the viewer. */
  list(): Promise<AppAction[]>;
  /** Run one as the viewer. A refusal is an answer: refused true, and result says why. */
  call(action: string, args?: Record<string, unknown>): Promise<AppsCallResult>;
};

export type OpenBotPage = {
  use(capability: "storage"): Promise<PageStorage | null>;
  use(capability: "model"): Promise<PageModel | null>;
  use(capability: "apps"): Promise<PageApps | null>;
  use(capability: "user"): Promise<PageUser | null>;
  use(
    capability: PageCapability,
  ): Promise<PageStorage | PageModel | PageApps | PageUser | null>;
};

type Waiting = {
  resolve: (value: unknown) => void;
  reject: (error: PageCapabilityError) => void;
  onChunk?: (chunk: unknown) => void;
};

let counter = 0;
function nextId(): string {
  counter += 1;
  return `p${Date.now().toString(36)}${counter.toString(36)}`;
}

export function createOpenBotPage(port: PagePort): OpenBotPage {
  const waiting = new Map<string, Waiting>();
  const sharedListeners = new Set<(change: { key: string }) => void>();
  const granted = new Map<PageCapability, Promise<boolean>>();

  port.listen((data) => {
    const message = readViewerMessage(data);
    if (!message) return;
    if (message.type === "capability.event") {
      if (
        message.capability === "storage" &&
        message.event === "shared-changed"
      ) {
        const key = (message.data as { key?: unknown } | null)?.key;
        if (typeof key === "string")
          for (const listener of sharedListeners) {
            try {
              listener({ key });
            } catch {
              // A page's own listener failing is the page's to see; the others still hear it.
            }
          }
      }
      return;
    }
    const entry = waiting.get(message.id);
    if (!entry) return;
    if (message.type === "capability.chunk") {
      entry.onChunk?.(message.chunk);
      return;
    }
    waiting.delete(message.id);
    const result = message as ViewerResult;
    if (result.ok) entry.resolve(result.value);
    else entry.reject(new PageCapabilityError(result.error, result.code));
  });

  function request(
    message: PageToViewer,
    onChunk?: (chunk: unknown) => void,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      waiting.set(message.id, { resolve, reject, onChunk });
      port.postMessage(message);
    });
  }

  function call(
    capability: PageCapability,
    method: string,
    args: unknown,
    onChunk?: (chunk: unknown) => void,
  ): Promise<unknown> {
    return request(
      { type: "capability.call", id: nextId(), capability, method, args },
      onChunk,
    );
  }

  function ask(capability: PageCapability): Promise<boolean> {
    let answer = granted.get(capability);
    if (!answer) {
      answer = request({ type: "capability.use", id: nextId(), capability })
        .then((value) => (value as { granted?: unknown })?.granted === true)
        .catch(() => false);
      // A no is asked again on the next use: the person may have changed their answer in the viewer.
      answer.then((yes) => {
        if (!yes) granted.delete(capability);
      });
      granted.set(capability, answer);
    }
    return answer;
  }

  function area(scope: PageStorageScope): StorageArea {
    return {
      async get(key) {
        const found = (await call("storage", "get", {
          scope,
          key,
        })) as PageDocument | null;
        return found ? found.value : null;
      },
      async read(key) {
        return (await call("storage", "get", {
          scope,
          key,
        })) as PageDocument | null;
      },
      async set(key, value, options) {
        return (await call("storage", "set", {
          scope,
          key,
          value,
          ...(options?.ifVersion === undefined
            ? {}
            : { ifVersion: options.ifVersion }),
        })) as PageDocument;
      },
      async delete(key, options) {
        await call("storage", "delete", {
          scope,
          key,
          ...(options?.ifVersion === undefined
            ? {}
            : { ifVersion: options.ifVersion }),
        });
      },
      async list(options) {
        return (await call("storage", "list", {
          scope,
          ...(options?.prefix ? { prefix: options.prefix } : {}),
        })) as PageDocument[];
      },
    };
  }

  const storage: PageStorage = {
    mine: area("mine"),
    shared: {
      ...area("shared"),
      subscribe(listener) {
        sharedListeners.add(listener);
        return () => {
          sharedListeners.delete(listener);
        };
      },
    },
  };

  const model: PageModel = {
    stream(args, options) {
      return {
        [Symbol.asyncIterator]() {
          const pieces: string[] = [];
          let done = false;
          let failure: PageCapabilityError | null = null;
          let wake: (() => void) | null = null;
          const id = nextId();
          const settle = () => {
            const resume = wake;
            wake = null;
            resume?.();
          };
          request(
            {
              type: "capability.call",
              id,
              capability: "model",
              method: "stream",
              args,
            },
            (chunk) => {
              const text = (chunk as { text?: unknown } | null)?.text;
              if (typeof text === "string" && text !== "") {
                pieces.push(text);
                settle();
              }
            },
          ).then(
            () => {
              done = true;
              settle();
            },
            (error: PageCapabilityError) => {
              failure = error;
              done = true;
              settle();
            },
          );
          const cancel = () =>
            port.postMessage({ type: "capability.cancel", id });
          options?.signal?.addEventListener("abort", cancel, { once: true });
          return {
            async next(): Promise<IteratorResult<string>> {
              for (;;) {
                const piece = pieces.shift();
                if (piece !== undefined) return { value: piece, done: false };
                if (done) {
                  options?.signal?.removeEventListener("abort", cancel);
                  if (failure) throw failure;
                  return { value: undefined, done: true };
                }
                await new Promise<void>((resolve) => {
                  wake = resolve;
                });
              }
            },
            async return(): Promise<IteratorResult<string>> {
              if (!done) cancel();
              return { value: undefined, done: true };
            },
          };
        },
      };
    },
    async complete(args, options) {
      let text = "";
      for await (const piece of model.stream(args, options)) text += piece;
      return text;
    },
  };

  const apps: PageApps = {
    async list() {
      return (await call("apps", "list", {})) as AppAction[];
    },
    async call(action, args) {
      return (await call("apps", "call", {
        action,
        args: args ?? {},
      })) as AppsCallResult;
    },
  };

  async function use(
    capability: PageCapability,
  ): Promise<PageStorage | PageModel | PageApps | PageUser | null> {
    if (!(await ask(capability))) return null;
    if (capability === "storage") return storage;
    if (capability === "model") return model;
    if (capability === "apps") return apps;
    if (capability === "user") {
      try {
        return (await call("user", "get", {})) as PageUser;
      } catch {
        return null;
      }
    }
    return null;
  }

  return { use } as OpenBotPage;
}

export type { ModelStreamResult };
