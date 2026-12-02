import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  OpenBotPage,
  PageCapabilityError,
} from "@openbot/shared/artifacts/page-runtime";
import { QueryClient } from "@tanstack/react-query";
import {
  type BridgeHost,
  createBridgeHost,
  createCapabilityRegistry,
} from "@/lib/artifacts/bridge";
import {
  type ConsentAnswer,
  type ConsentInfo,
  offerPageCapabilities,
  pageHasCapability,
  registerPageCapabilities,
  setPageCapabilitiesClient,
} from "@/lib/artifacts/bridge/capabilities/page-capabilities";
import {
  capabilityPage,
  type OpenBotPageApi,
} from "@/lib/artifacts/bridge/page-runtime";
import {
  type FakeArtifactServer,
  fakeArtifactServer,
} from "./artifact-pages-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A page artifact's capabilities through the real bridge: the sandbox's host (createBridgeHost) with
 * the four capabilities registered on its registry, and on the page's end of the MessageChannel the
 * page runtime's `use` (capabilityPage) speaking the bridge's protocol (call, chunk, event, cancel).
 * The host calls the API at its spec addresses, which a stand-in answers with the server's rules
 * (artifact-pages-api.ts). The frame itself is a stand-in that hands over its port as a frame's
 * window would; the real frame runs in artifact-collab-browser.test.tsx.
 */

const NativeMessageChannel = globalThis.MessageChannel;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.test/" } as never);
  globalThis.MessageChannel = NativeMessageChannel;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const realFetch = global.fetch;
let server: FakeArtifactServer;
let host: BridgeHost;
let page: OpenBotPage;
let pagePort: MessagePort;
let asked: ConsentInfo[];
let answers: ConsentAnswer[];
let withdraw: () => void;
let unregister: () => void;

/** The page's end of the bridge, as the page runtime speaks it: call, chunk, event, cancel. */
function bridgeClient(port: MessagePort): Pick<OpenBotPageApi, "call" | "on"> {
  type Waiting = {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    onChunk?: (chunk: unknown) => void;
  };
  const pending = new Map<string, Waiting>();
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  let next = 0;
  port.onmessage = (event) => {
    const data = event.data as Record<string, unknown>;
    const id = String(data.id ?? "");
    if (data.type === "chunk") pending.get(id)?.onChunk?.(data.chunk);
    else if (data.type === "event")
      for (const listener of listeners.get(
        `${data.capability}\n${data.event}`,
      ) ?? [])
        listener(data.data);
    else if (data.type === "result") {
      const waiting = pending.get(id);
      pending.delete(id);
      if (data.ok === true) waiting?.resolve(data.value);
      else {
        const error = data.error as { code: string; message: string };
        waiting?.reject(
          Object.assign(new Error(error.message), { code: error.code }),
        );
      }
    }
  };
  return {
    call(capability, method, args, options) {
      next += 1;
      const id = `c${next}`;
      return new Promise((resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => {
            pending.delete(id);
            port.postMessage({ v: 1, type: "cancel", id });
            reject(Object.assign(new Error("Stopped."), { code: "cancelled" }));
          },
          { once: true },
        );
        pending.set(id, { resolve, reject, onChunk: options?.onChunk });
        port.postMessage({
          v: 1,
          type: "call",
          id,
          capability,
          method,
          args: args ?? null,
        });
      });
    },
    on(capability, event, listener) {
      const key = `${capability}\n${event}`;
      const set = listeners.get(key) ?? new Set();
      set.add(listener);
      listeners.set(key, set);
      return () => set.delete(listener);
    },
  };
}

beforeEach(() => {
  server = fakeArtifactServer();
  global.fetch = server.fetch as typeof fetch;
  setPageCapabilitiesClient(new QueryClient());
  asked = [];
  answers = [];
  const registry = createCapabilityRegistry();
  unregister = registerPageCapabilities(registry);
  withdraw = offerPageCapabilities("art_1", async (info) => {
    asked.push(info);
    return answers.shift() ?? { allow: false };
  });
  let load: (() => void) | undefined;
  const frame = {
    addEventListener: (_type: string, handler: () => void) => {
      load = handler;
    },
    removeEventListener: () => {},
    contentWindow: {
      postMessage: (
        _message: unknown,
        _origin: string,
        ports: MessagePort[],
      ) => {
        pagePort = ports[0] as MessagePort;
      },
    },
  } as unknown as HTMLIFrameElement;
  host = createBridgeHost({
    iframe: frame,
    artifactId: "art_1",
    version: 1,
    registry,
    onError: () => {},
    onResize: () => {},
    getTheme: () => ({ mode: "light", tokens: {} }),
  });
  load?.();
  const client = bridgeClient(pagePort);
  page = capabilityPage(client.call, client.on);
});

afterEach(() => {
  host.destroy();
  pagePort.close();
  withdraw();
  unregister();
  global.fetch = realFetch;
});

/** What a promise settled to, never hanging on a rejection (Bun's `rejects` waits on MessagePorts). */
function settled<T>(
  promise: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: PageCapabilityError }> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: PageCapabilityError) => ({ ok: false as const, error }),
  );
}

test("storage asks once, keeps the yes on the server, and then saves and reads as the viewer", async () => {
  answers.push({ allow: true });
  const storage = await page.use("storage");
  expect(storage).not.toBeNull();
  expect(asked.map((info) => info.capability)).toEqual(["storage"]);
  expect(server.decisions.storage).toBe("allow");
  expect(await page.use("storage")).not.toBeNull();
  expect(asked).toHaveLength(1);

  const saved = await storage?.shared.set(
    "votes:ana",
    { choice: "Thursday" },
    { ifVersion: 0 },
  );
  expect(saved?.version).toBe(1);
  expect(await storage?.shared.get("votes:ana")).toEqual({
    choice: "Thursday",
  });
  expect(await storage?.mine.get("missing")).toBeNull();
  await storage?.mine.set("draft", "half a thought");
  expect((await storage?.mine.list())?.map((doc) => doc.key)).toEqual([
    "draft",
  ]);

  // A stale write is refused, and nothing is written.
  const stale = await settled(
    storage?.shared.set("votes:ana", { choice: "Friday" }, { ifVersion: 0 }) ??
      Promise.reject(new Error("no storage")),
  );
  expect(stale.ok).toBe(false);
  if (!stale.ok) expect(stale.error.code).toBe("conflict");
  expect(await storage?.shared.get("votes:ana")).toEqual({
    choice: "Thursday",
  });
  await storage?.shared.delete("votes:ana");
  expect(await storage?.shared.get("votes:ana")).toBeNull();

  // A key the API couldn't take is refused before anything is sent.
  const sent = server.requests.length;
  const bad = await settled(
    storage?.mine.get("no spaces/here") ?? Promise.resolve(null),
  );
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.code).toBe("invalid");
  expect(server.requests.length).toBe(sent);
});

test("a no is kept, the page gets null, and it is not asked again", async () => {
  answers.push({ allow: false });
  expect(await page.use("model")).toBeNull();
  expect(server.decisions.model).toBe("deny");
  expect(await page.use("model")).toBeNull();
  expect(asked).toHaveLength(1);
});

test("a capability that isn't available here is null without asking anybody", async () => {
  server.collaboration.appsInPages = false;
  expect(await page.use("apps")).toBeNull();
  expect(asked).toEqual([]);
});

test("where no viewer offered them (a public link, an outside invitation), every capability is null and nobody is asked", async () => {
  withdraw();
  answers.push({ allow: true });
  expect(await page.use("storage")).toBeNull();
  expect(await page.use("user")).toBeNull();
  expect(asked).toEqual([]);
  expect(
    server.requests.filter((request) => request.includes("/page/")),
  ).toEqual([]);
});

test("apps run through the Bot the person picked, and user says who is viewing", async () => {
  answers.push({ allow: true, botId: "atlas" });
  const apps = await page.use("apps");
  expect(asked[0]).toEqual({ capability: "apps", defaultBotId: "atlas" });
  expect(server.botIds.apps).toBe("atlas");
  expect((await apps?.list())?.map((action) => action.action)).toEqual([
    "google-drive/search_files",
  ]);
  expect(
    await apps?.call("google-drive/search_files", { query: "plan" }),
  ).toEqual({ refused: false, result: '[{"name":"Roadmap (plan)"}]' });

  answers.push({ allow: true });
  expect(await page.use("user")).toEqual({
    id: "user_ana",
    name: "Ana Ruiz",
    image: null,
    isOwner: false,
  });
});

test("the model's answer streams to the page piece by piece", async () => {
  answers.push({ allow: true });
  const model = await page.use("model");
  const pieces: string[] = [];
  for await (const piece of model?.stream({
    messages: [{ role: "user", content: "Who won?" }],
  }) ?? [])
    pieces.push(piece);
  expect(pieces).toEqual(["Thursday won", ", 6 votes to 4."]);
  expect(
    await model?.complete({ messages: [{ role: "user", content: "Again" }] }),
  ).toBe("Thursday won, 6 votes to 4.");
});

test("a page that stops a stream stops the request to the model", async () => {
  answers.push({ allow: true });
  server.modelHangs = true;
  const model = await page.use("model");
  const stop = new AbortController();
  const pieces: string[] = [];
  const outcome = await settled(
    (async () => {
      for await (const piece of model?.stream(
        { messages: [{ role: "user", content: "Go on" }] },
        { signal: stop.signal },
      ) ?? []) {
        pieces.push(piece);
        stop.abort();
      }
    })(),
  );
  expect(pieces).toEqual(["Thursday won"]);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error.code).toBe("cancelled");
});

test("a call before the page asked to use the capability is refused, and messages that aren't the protocol's get no answer", async () => {
  const heard: unknown[] = [];
  const port = pagePort;
  const original = port.onmessage;
  port.onmessage = (event) => {
    heard.push(event.data);
    original?.call(port, event);
  };
  port.postMessage({
    v: 1,
    type: "call",
    id: "raw1",
    capability: "apps",
    method: "list",
    args: null,
  });
  port.postMessage({ v: 1, type: "eval", id: "raw2", code: "alert(1)" });
  port.postMessage({
    v: 1,
    type: "call",
    id: "raw3",
    capability: "files",
    method: "read",
    args: null,
  });
  port.postMessage("<img src=x onerror=alert(1)>");
  await new Promise((done) => setTimeout(done, 50));
  expect(
    heard.filter((data) => (data as { type?: string }).type !== "theme"),
  ).toEqual([
    expect.objectContaining({
      type: "result",
      id: "raw1",
      ok: false,
      error: expect.objectContaining({ code: "denied" }),
    }),
    expect.objectContaining({
      type: "result",
      id: "raw3",
      ok: false,
      error: expect.objectContaining({ code: "unavailable" }),
    }),
  ]);
  expect(host.dropped()).toBe(2);
  expect(
    server.requests.filter((request) => request.includes("/page/apps")),
  ).toEqual([]);
});

test("another viewer's shared write reaches a page that has storage", async () => {
  expect(pageHasCapability("art_1", "storage")).toBe(false);
  answers.push({ allow: true });
  const storage = await page.use("storage");
  expect(pageHasCapability("art_1", "storage")).toBe(true);
  const changed: string[] = [];
  storage?.shared.subscribe((change) => changed.push(change.key));
  host.emit("storage", "shared-changed", { key: "votes:ben" });
  await new Promise((done) => setTimeout(done, 20));
  expect(changed).toEqual(["votes:ben"]);
});
