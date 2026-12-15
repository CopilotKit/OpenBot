/**
 * window.openbot, the page side of the capability bridge, driven over a real MessageChannel by a viewer
 * that answers the way page-protocol.ts says one does. Proves what a page's code sees: null for a
 * capability it can't have, the person asked once, storage round trips and conflicts as errors with
 * codes, the model's answer streamed piece by piece and cancellable, shared changes heard, and the
 * viewer's stray or malformed messages ignored.
 */
import { afterEach, expect, test } from "bun:test";
import { PAGE_API_GUIDE } from "./page-api-guide";
import {
  type PageToViewer,
  readPageMessage,
  type ViewerToPage,
} from "./page-protocol";
import { createOpenBotPage, type PagePort } from "./page-runtime";

type Viewer = {
  port: MessagePort;
  seen: PageToViewer[];
  send: (message: ViewerToPage | Record<string, unknown>) => void;
};

const channels: MessageChannel[] = [];
afterEach(() => {
  for (const channel of channels.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
});

/** A page wired to a viewer whose answers `answer` decides. */
function wire(answer: (message: PageToViewer, viewer: Viewer) => void): {
  page: ReturnType<typeof createOpenBotPage>;
  viewer: Viewer;
} {
  const channel = new MessageChannel();
  channels.push(channel);
  const viewer: Viewer = {
    port: channel.port1,
    seen: [],
    send: (message) => channel.port1.postMessage(message),
  };
  channel.port1.onmessage = (event) => {
    const message = readPageMessage(event.data);
    if (!message) return;
    viewer.seen.push(message);
    answer(message, viewer);
  };
  const port: PagePort = {
    postMessage: (message) => channel.port2.postMessage(message),
    listen(handler) {
      const listener = (event: MessageEvent) => handler(event.data);
      channel.port2.addEventListener("message", listener);
      channel.port2.start();
      return () => channel.port2.removeEventListener("message", listener);
    },
  };
  return { page: createOpenBotPage(port), viewer };
}

const ok = (id: string, value: unknown): ViewerToPage => ({
  type: "capability.result",
  id,
  ok: true,
  value,
});

test("a capability the person refuses is null, and the page is asked about again next time", async () => {
  let uses = 0;
  const { page } = wire((message, viewer) => {
    if (message.type === "capability.use") {
      uses += 1;
      viewer.send(ok(message.id, { granted: false }));
    }
  });
  expect(await page.use("storage")).toBeNull();
  expect(await page.use("storage")).toBeNull();
  expect(uses).toBe(2);
});

test("a granted capability is asked for once, and storage round-trips through the viewer", async () => {
  const documents = new Map<string, { value: unknown; version: number }>();
  let uses = 0;
  const { page, viewer } = wire((message, viewer) => {
    if (message.type === "capability.use") {
      uses += 1;
      viewer.send(ok(message.id, { granted: true }));
      return;
    }
    if (message.type !== "capability.call") return;
    const args = message.args as {
      scope: string;
      key: string;
      value?: unknown;
      ifVersion?: number;
    };
    const name = `${args.scope}/${args.key}`;
    const found = documents.get(name);
    if (message.method === "get")
      viewer.send(
        ok(
          message.id,
          found
            ? {
                key: args.key,
                value: found.value,
                version: found.version,
                updatedAt: "2026-11-30T10:00:00.000Z",
                updatedBy: "user_ana",
              }
            : null,
        ),
      );
    if (message.method === "set") {
      if (
        args.ifVersion !== undefined &&
        args.ifVersion !== (found?.version ?? 0)
      ) {
        viewer.send({
          type: "capability.result",
          id: message.id,
          ok: false,
          error: "Somebody changed this since you read it.",
          code: "conflict",
        });
        return;
      }
      const version = (found?.version ?? 0) + 1;
      documents.set(name, { value: args.value, version });
      viewer.send(
        ok(message.id, {
          key: args.key,
          value: args.value,
          version,
          updatedAt: "2026-11-30T10:00:00.000Z",
          updatedBy: "user_ana",
        }),
      );
    }
  });

  const storage = await page.use("storage");
  const again = await page.use("storage");
  expect(storage).not.toBeNull();
  expect(again).toBe(storage);
  expect(uses).toBe(1);
  if (!storage) throw new Error("unreachable");

  expect(await storage.shared.get("votes:ana")).toBeNull();
  const saved = await storage.shared.set(
    "votes:ana",
    { choice: "Thu" },
    { ifVersion: 0 },
  );
  expect(saved.version).toBe(1);
  expect(await storage.shared.get("votes:ana")).toEqual({ choice: "Thu" });
  expect(await storage.mine.get("votes:ana")).toBeNull();

  const lost = await storage.shared
    .set("votes:ana", { choice: "Fri" }, { ifVersion: 0 })
    .then(
      () => "written",
      (error: { code?: string }) => error.code,
    );
  expect(lost).toBe("conflict");
  expect(await storage.shared.get("votes:ana")).toEqual({ choice: "Thu" });

  const calls = viewer.seen.filter((m) => m.type === "capability.call");
  expect(
    calls.every(
      (m) => m.type === "capability.call" && m.capability === "storage",
    ),
  ).toBe(true);
});

test("the model's answer arrives piece by piece, and stopping a stream tells the viewer", async () => {
  const cancelled: string[] = [];
  const { page } = wire((message, viewer) => {
    if (message.type === "capability.use") {
      viewer.send(ok(message.id, { granted: true }));
      return;
    }
    if (message.type === "capability.cancel") {
      cancelled.push(message.id);
      viewer.send({
        type: "capability.result",
        id: message.id,
        ok: false,
        error: "Stopped.",
        code: "cancelled",
      });
      return;
    }
    if (message.type === "capability.call" && message.method === "stream") {
      const { messages } = message.args as { messages: { content: string }[] };
      if (messages[0]?.content === "long") {
        viewer.send({
          type: "capability.chunk",
          id: message.id,
          chunk: { text: "Once" },
        });
        return;
      }
      viewer.send({
        type: "capability.chunk",
        id: message.id,
        chunk: { text: "Thursday" },
      });
      viewer.send({
        type: "capability.chunk",
        id: message.id,
        chunk: { text: " won." },
      });
      viewer.send(ok(message.id, { text: "Thursday won.", stopReason: "end" }));
    }
  });
  const model = await page.use("model");
  if (!model) throw new Error("model should be granted");

  const pieces: string[] = [];
  for await (const piece of model.stream({
    messages: [{ role: "user", content: "who won?" }],
  }))
    pieces.push(piece);
  expect(pieces).toEqual(["Thursday", " won."]);
  expect(
    await model.complete({ messages: [{ role: "user", content: "again" }] }),
  ).toBe("Thursday won.");

  const stop = new AbortController();
  const heard: string[] = [];
  const reading = (async () => {
    try {
      for await (const piece of model.stream(
        { messages: [{ role: "user", content: "long" }] },
        { signal: stop.signal },
      )) {
        heard.push(piece);
        stop.abort();
      }
    } catch (error) {
      return (error as { code?: string }).code;
    }
    return "ended";
  })();
  expect(await reading).toBe("cancelled");
  expect(heard).toEqual(["Once"]);
  expect(cancelled).toHaveLength(1);
});

test("apps and user answer what the viewer answers, and an unavailable user is null", async () => {
  const { page } = wire((message, viewer) => {
    if (message.type === "capability.use") {
      viewer.send(ok(message.id, { granted: message.capability !== "user" }));
      return;
    }
    if (message.type !== "capability.call") return;
    if (message.method === "list")
      viewer.send(
        ok(message.id, [
          {
            action: "google-drive/search_files",
            app: "Google Drive",
            title: "Search files",
            description: "Search your files.",
            inputSchema: { type: "object" },
            effect: "read",
          },
        ]),
      );
    if (message.method === "call")
      viewer.send(
        ok(message.id, { refused: false, result: '[{"name":"Roadmap"}]' }),
      );
  });
  const apps = await page.use("apps");
  if (!apps) throw new Error("apps should be granted");
  expect((await apps.list()).map((a) => a.action)).toEqual([
    "google-drive/search_files",
  ]);
  expect(
    await apps.call("google-drive/search_files", { query: "roadmap" }),
  ).toEqual({
    refused: false,
    result: '[{"name":"Roadmap"}]',
  });
  expect(await page.use("user")).toBeNull();
});

test("another viewer's shared change is heard, and stray or malformed viewer messages change nothing", async () => {
  const { page, viewer } = wire((message, viewer) => {
    if (message.type === "capability.use")
      viewer.send(ok(message.id, { granted: true }));
  });
  const storage = await page.use("storage");
  if (!storage) throw new Error("storage should be granted");
  const heard: string[] = [];
  const stop = storage.shared.subscribe(({ key }) => heard.push(key));
  viewer.send({
    type: "capability.result",
    id: "nobody-asked",
    ok: true,
    value: 1,
  });
  viewer.send({ type: "something-else", id: "x" });
  viewer.send({
    type: "capability.event",
    capability: "storage",
    event: "shared-changed",
    data: { key: 42 },
  });
  viewer.send({
    type: "capability.event",
    capability: "storage",
    event: "shared-changed",
    data: { key: "votes:ben" },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  stop();
  viewer.send({
    type: "capability.event",
    capability: "storage",
    event: "shared-changed",
    data: { key: "votes:cy" },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(heard).toEqual(["votes:ben"]);
});

test("the viewer reads only well-formed messages for capabilities and methods that exist", () => {
  expect(
    readPageMessage({
      type: "capability.use",
      id: "a1",
      capability: "storage",
    }),
  ).not.toBeNull();
  expect(
    readPageMessage({ type: "capability.use", id: "a1", capability: "camera" }),
  ).toBeNull();
  expect(
    readPageMessage({
      type: "capability.call",
      id: "a1",
      capability: "storage",
      method: "drop",
      args: {},
    }),
  ).toBeNull();
  expect(
    readPageMessage({
      type: "capability.call",
      id: "../x",
      capability: "user",
      method: "get",
    }),
  ).toBeNull();
  expect(readPageMessage("capability.use")).toBeNull();
  expect(readPageMessage({ type: "capability.cancel", id: "a1" })).toEqual({
    type: "capability.cancel",
    id: "a1",
  });
});

test("the reference a Bot reads names every part of the in-page API", () => {
  for (const part of [
    'openbot.use("storage")',
    "storage.mine.set",
    "storage.mine.get",
    "storage.shared.list",
    "storage.shared.read",
    "ifVersion",
    "storage.shared.subscribe",
    "storage.shared.delete",
    'openbot.use("model")',
    "model.stream",
    "model.complete",
    'openbot.use("apps")',
    "apps.list()",
    "apps.call",
    'openbot.use("user")',
    "conflict",
  ])
    expect(PAGE_API_GUIDE).toContain(part);
});
