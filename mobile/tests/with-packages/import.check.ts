/**
 * Import on the phone, driven for real: the document picker's file read a part at a time, the generated client, the
 * phone's request path and its one query cache, against a stand-in OpenBot that keeps imports as the API describes them
 * (api/openapi/imports.yaml): parts of `partBytes` in any order, a part of the wrong size refused, an Idempotency-Key
 * that answers again with the import it made, start refused while a part is missing, and a summary counted from the
 * bytes that arrived. Only the picker and the phone's file are stood in for, as expo-document-picker and
 * expo-file-system hand them over.
 *
 *   cd mobile && bun test ./tests/with-packages/import.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

/** Small parts, so a few kilobytes make several. */
const PART_BYTES = 1024;

type Kept = {
  id: string;
  status: string;
  source: string;
  sourceName: string;
  fileName: string;
  sizeBytes: number;
  partBytes: number;
  partCount: number;
  maxFileBytes: number;
  receivedParts: number[];
  createdAt: string;
  error?: string;
  summary?: unknown;
  progress?: unknown;
};

let imports: Kept[] = [];
let bytes = new Map<string, Map<number, Uint8Array>>();
let keys = new Map<string, string>();
let reminder = { enabled: true, everyDays: 30, due: [] as unknown[] };
/** Parts the stand-in answers 503 for, by number, as many times as given: a connection that keeps dropping. */
let dropping = new Map<number, number>();
let refuseReminder = false;
/** What reached the stand-in, as `METHOD path`. */
const seen: string[] = [];

const count = (added: number) => ({
  added,
  updated: 0,
  unchanged: 0,
  skipped: 0,
});

/** The file as it arrived, in part order. */
function assembled(id: string): string {
  const parts = bytes.get(id) ?? new Map();
  const ordered = [...parts.entries()].sort(([a], [b]) => a - b);
  return Buffer.concat(ordered.map(([, part]) => part)).toString("utf8");
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return Response.json({ detail: "Not found." }, { status: 404 });
    const path = inOrg[1] as string;
    seen.push(`${request.method} ${path}`);
    if (path === "/import-reminder") {
      if (request.method === "PATCH") {
        if (refuseReminder)
          return Response.json(
            { detail: "Couldn't change your reminder." },
            { status: 500 },
          );
        const input = (await request.json()) as { enabled?: boolean };
        reminder = { ...reminder, ...input };
      }
      return Response.json(reminder);
    }
    if (path === "/assistant-imports" && request.method === "GET")
      return Response.json({ items: [...imports].reverse(), nextCursor: null });
    if (path === "/assistant-imports" && request.method === "POST") {
      const key = request.headers.get("idempotency-key") ?? "";
      const made = keys.get(key);
      const again = imports.find((one) => one.id === made);
      // The same key answers again with the import it made, as it was then.
      if (again)
        return Response.json(
          { ...again, receivedParts: [], status: "waiting-for-file" },
          { status: 201, headers: { "idempotent-replayed": "true" } },
        );
      const input = (await request.json()) as {
        sizeBytes: number;
        fileName: string;
        source: string;
      };
      const one: Kept = {
        id: `imp_${imports.length + 1}`,
        status: "waiting-for-file",
        source: input.source,
        sourceName: input.source === "chatgpt" ? "ChatGPT" : input.source,
        fileName: input.fileName,
        sizeBytes: input.sizeBytes,
        partBytes: PART_BYTES,
        partCount: Math.ceil(input.sizeBytes / PART_BYTES),
        maxFileBytes: 10 * 1024 * 1024,
        receivedParts: [],
        createdAt: new Date().toISOString(),
      };
      imports.push(one);
      bytes.set(one.id, new Map());
      keys.set(key, one.id);
      return Response.json(one, { status: 201 });
    }
    const match = /^\/assistant-imports\/([^/]+)(\/.*)?$/.exec(path);
    const one = imports.find((each) => each.id === match?.[1]);
    if (!one)
      return Response.json(
        { detail: "Not found.", code: "ASSISTANT_IMPORT_NOT_FOUND" },
        { status: 404 },
      );
    const rest = match?.[2] ?? "";
    const part = Number(/^\/parts\/(\d+)$/.exec(rest)?.[1]);
    if (part && request.method === "PUT") {
      const left = dropping.get(part) ?? 0;
      if (left > 0) {
        dropping.set(part, left - 1);
        return Response.json(
          { detail: "Service unavailable." },
          { status: 503, headers: { "retry-after": "0" } },
        );
      }
      const body = new Uint8Array(await request.arrayBuffer());
      const start = (part - 1) * one.partBytes;
      const expected = Math.min(one.partBytes, one.sizeBytes - start);
      if (body.length !== expected)
        return Response.json(
          { detail: "This part is the wrong size." },
          { status: 400 },
        );
      bytes.get(one.id)?.set(part, body);
      one.receivedParts = [...new Set([...one.receivedParts, part])].sort(
        (a, b) => a - b,
      );
      one.status =
        one.receivedParts.length === one.partCount ? "ready" : "receiving";
      return Response.json(one);
    }
    if (rest === "/start" && request.method === "POST") {
      if (one.receivedParts.length < one.partCount)
        return Response.json(
          { detail: "A part is missing.", code: "ASSISTANT_IMPORT_INCOMPLETE" },
          { status: 409 },
        );
      one.status = "importing";
      one.progress = { stage: "conversations", conversations: 0 };
      return Response.json(one);
    }
    if (rest === "" && request.method === "GET") {
      // Brought in once it is read after starting: counted from the bytes that arrived, one conversation a line.
      if (one.status === "importing") {
        const lines = assembled(one.id).split("\n").filter(Boolean);
        one.status = "imported";
        one.progress = undefined;
        one.summary = {
          conversations: count(lines.length),
          bots: count(0),
          routines: count(0),
          skills: count(0),
          memories: count(0),
          apps: count(0),
          instructions: "none",
          reconnect: [],
          notes: [],
        };
      }
      return Response.json(one);
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** The export on the phone: what the picker hands over, read through expo-file-system's FileHandle. */
let onPhone = { name: "", bytes: new Uint8Array() };
let pickerClosed = false;

mock.module("expo-document-picker", () => ({
  getDocumentAsync: async (options: { type?: string[] }) => {
    expect(options.type).toContain("application/zip");
    if (pickerClosed) return { canceled: true, assets: null };
    return {
      canceled: false,
      assets: [
        {
          uri: `file:///cache/DocumentPicker/${onPhone.name}`,
          name: onPhone.name,
          size: onPhone.bytes.length,
          mimeType: "application/zip",
          lastModified: Date.now(),
        },
      ],
    };
  },
}));
mock.module("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    get size() {
      return onPhone.bytes.length;
    }
    open() {
      let closed = false;
      return {
        offset: 0 as number | null,
        async readBytes(length: number) {
          if (closed) throw new Error("closed");
          const start = this.offset ?? 0;
          const read = onPhone.bytes.slice(start, start + length);
          this.offset = start + read.length;
          return read;
        },
        close() {
          closed = true;
        },
      };
    }
  },
}));
mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { pickExport } = await import("../../src/imports/picked-file");
const { uploadExport } = await import("../../src/imports/upload");
const {
  importKeys,
  readImport,
  readImportReminder,
  readImports,
  setImportReminder,
} = await import("../../src/imports/queries");
const { countSaid, summaryKinds, importTitle } = await import(
  "../../src/imports/words"
);
const { importOffered } = await import("../../src/imports/offered");
const { redesignOffer } = await import("../../src/redesign");

/** An export of `conversations` conversations, one a line, a few parts long. */
function exportOf(conversations: number): Uint8Array {
  return new TextEncoder().encode(
    Array.from(
      { length: conversations },
      (_, index) =>
        `{"id":"c${index}","title":"Conversation ${index}","padding":"${"x".repeat(40)}"}`,
    ).join("\n"),
  );
}

beforeEach(() => {
  imports = [];
  bytes = new Map();
  keys = new Map();
  dropping = new Map();
  reminder = { enabled: true, everyDays: 30, due: [] };
  refuseReminder = false;
  pickerClosed = false;
  seen.length = 0;
  queryClient.clear();
  setSignedInPerson("ada");
});
afterAll(() => {
  server.stop(true);
});

test("a whole import, from picking the zip to the counts of what came in", async () => {
  onPhone = { name: "chatgpt-export.zip", bytes: exportOf(60) };
  const file = await pickExport();
  if (!file) throw new Error("nothing picked");
  // What the screen shows before anything goes up: the file, its size, and where it is from.
  expect(file.name).toBe("chatgpt-export.zip");
  expect(file.size).toBe(onPhone.bytes.length);
  expect(seen).toEqual([]);

  const told: number[] = [];
  const started = await uploadExport({
    file,
    source: "chatgpt",
    earlier: await readImports(),
    onProgress: (done) => told.push(done),
  });
  expect(started.status).toBe("importing");
  const parts = Math.ceil(onPhone.bytes.length / PART_BYTES);
  expect(parts).toBeGreaterThan(2);
  // Every part went once, and the file arrived whole and in order.
  expect(seen.filter((line) => line.includes("/parts/")).length).toBe(parts);
  expect(assembled(started.id)).toBe(new TextDecoder().decode(onPhone.bytes));
  expect(told.at(-1)).toBe(onPhone.bytes.length);

  // The import's own screen reads it until it is in, and shows the server's counts.
  const done = await readImport(started.id);
  expect(done.status).toBe("imported");
  expect(importTitle(done)).toBe("From ChatGPT");
  if (!done.summary) throw new Error("no summary");
  expect(summaryKinds(done.summary).map((kind) => kind.key)).toEqual([
    "conversations",
  ]);
  expect(countSaid(done.summary.conversations)).toBe("60 new");
});

test("an upload that stops carries on from the parts that arrived, and never makes a second import", async () => {
  onPhone = { name: "chatgpt-export.zip", bytes: exportOf(60) };
  const file = await pickExport();
  if (!file) throw new Error("nothing picked");
  // Part 2's connection drops every time it is tried.
  dropping.set(2, 4);
  const failed = await uploadExport({
    file,
    source: "chatgpt",
    earlier: await readImports(),
  }).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(Error);
  expect(imports).toHaveLength(1);
  const first = imports[0] as Kept;
  expect(first.receivedParts).toContain(1);
  expect(first.receivedParts).not.toContain(2);
  const arrived = [...first.receivedParts];

  // Try again: the screen reads the imports again and sends the same file; only what is missing goes.
  seen.length = 0;
  const started = await uploadExport({
    file,
    source: "chatgpt",
    earlier: await readImports(),
  });
  expect(started.id).toBe(first.id);
  expect(imports).toHaveLength(1);
  const sent = seen
    .filter((line) => line.startsWith("PUT ") && line.includes("/parts/"))
    .map((line) => Number(line.split("/parts/")[1]));
  for (const part of arrived) expect(sent).not.toContain(part);
  expect(sent).toContain(2);
  expect(seen).not.toContain("POST /assistant-imports");
  expect(assembled(first.id)).toBe(new TextDecoder().decode(onPhone.bytes));
  expect((await readImport(first.id)).status).toBe("imported");
});

test("pressed again with nothing listed, the same file's key finds its import and sends only what is missing", async () => {
  onPhone = { name: "grok-export.zip", bytes: exportOf(40) };
  const file = await pickExport();
  if (!file) throw new Error("nothing picked");
  dropping.set(2, 4);
  await uploadExport({ file, source: "grok", earlier: [] }).catch(() => {});
  const arrived = [...(imports[0] as Kept).receivedParts];
  seen.length = 0;
  const started = await uploadExport({ file, source: "grok", earlier: [] });
  expect(imports).toHaveLength(1);
  expect(started.id).toBe((imports[0] as Kept).id);
  const sent = seen
    .filter((line) => line.includes("/parts/"))
    .map((line) => Number(line.split("/parts/")[1]));
  for (const part of arrived) expect(sent).not.toContain(part);
});

test("closing the picker sends nothing", async () => {
  pickerClosed = true;
  expect(await pickExport()).toBeNull();
  expect(seen).toEqual([]);
});

test("the reminder turns off and on through the server, and a refusal puts the switch back", async () => {
  queryClient.setQueryData(importKeys.reminder(), await readImportReminder());
  await setImportReminder(false);
  expect(reminder.enabled).toBe(false);
  expect(queryClient.getQueryData(importKeys.reminder())).toMatchObject({
    enabled: false,
  });
  expect(seen).toContain("PATCH /import-reminder");

  refuseReminder = true;
  await expect(setImportReminder(true)).rejects.toThrow();
  expect(queryClient.getQueryData(importKeys.reminder())).toMatchObject({
    enabled: false,
  });
});

test("Account offers Import only with the new design on", () => {
  // An older server, one that has the switch off, and nobody signed in: today's Account, no Import.
  expect(importOffered(redesignOffer(undefined))).toBe(false);
  expect(importOffered(redesignOffer({ redesign: false } as never))).toBe(
    false,
  );
  expect(importOffered(redesignOffer({} as never))).toBe(false);
  expect(importOffered(redesignOffer({ redesign: true } as never))).toBe(true);
});
