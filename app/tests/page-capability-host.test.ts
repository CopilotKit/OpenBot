import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  createOpenBotPage,
  type OpenBotPage,
  type PageCapabilityError,
} from "@openbot/shared/artifacts/page-runtime";
import { QueryClient } from "@tanstack/react-query";
import { deliverArtifactActivity } from "@/lib/artifacts/activity";
import {
  type ConsentInfo,
  createPageCapabilityHost,
  type PageCapabilityHost,
} from "@/lib/artifacts/bridge/capabilities/host";
import {
  type FakeArtifactServer,
  fakeArtifactServer,
} from "./artifact-pages-api";

/*
 * A page artifact's capabilities, end to end through the two real halves: the page's own
 * `window.openbot` (shared/artifacts/page-runtime.ts) on one end of a MessageChannel, the viewer's
 * capability host on the other, and the host calling the API at its spec addresses, which a stand-in
 * answers with the server's rules (artifact-pages-api.ts).
 */

const realFetch = global.fetch;
let server: FakeArtifactServer;
let host: PageCapabilityHost;
let page: OpenBotPage;
let asked: ConsentInfo[];
let answers: { allow: boolean; botId?: string }[];
let channel: MessageChannel;

beforeEach(() => {
  server = fakeArtifactServer();
  global.fetch = server.fetch as typeof fetch;
  asked = [];
  answers = [];
  channel = new MessageChannel();
  host = createPageCapabilityHost({
    artifactId: "art_1",
    port: channel.port1,
    queryClient: new QueryClient(),
    askConsent: async (info) => {
      asked.push(info);
      return answers.shift() ?? { allow: false };
    },
  });
  const side = channel.port2;
  page = createOpenBotPage({
    postMessage: (message) => side.postMessage(message),
    listen: (handler) => {
      const listener = (event: MessageEvent) => handler(event.data);
      side.addEventListener("message", listener);
      side.start();
      return () => side.removeEventListener("message", listener);
    },
  });
});

afterEach(() => {
  host.dispose();
  channel.port1.close();
  channel.port2.close();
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

  // Asked again in this page: no second question.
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
  channel.port2.addEventListener("message", (event) => heard.push(event.data));
  channel.port2.start();
  channel.port2.postMessage({
    type: "capability.call",
    id: "raw1",
    capability: "apps",
    method: "list",
    args: {},
  });
  channel.port2.postMessage({
    type: "capability.eval",
    id: "raw2",
    code: "alert(1)",
  });
  channel.port2.postMessage({
    type: "capability.call",
    id: "raw3",
    capability: "files",
    method: "read",
  });
  channel.port2.postMessage("<img src=x onerror=alert(1)>");
  await new Promise((done) => setTimeout(done, 50));
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({
    type: "capability.result",
    id: "raw1",
    ok: false,
    code: "denied",
  });
  expect(
    server.requests.filter((request) => request.includes("/page/apps")),
  ).toEqual([]);
});

test("another viewer's shared write reaches a page that has storage", async () => {
  answers.push({ allow: true });
  const storage = await page.use("storage");
  const changed: string[] = [];
  storage?.shared.subscribe((change) => changed.push(change.key));
  deliverArtifactActivity({
    artifactId: "art_1",
    organizationId: "default",
    artifactChanged: ["pageData"],
    documentKey: "votes:ben",
  });
  // Not for another artifact.
  deliverArtifactActivity({
    artifactId: "art_2",
    organizationId: "default",
    artifactChanged: ["pageData"],
    documentKey: "votes:zed",
  });
  await new Promise((done) => setTimeout(done, 20));
  expect(changed).toEqual(["votes:ben"]);
});
