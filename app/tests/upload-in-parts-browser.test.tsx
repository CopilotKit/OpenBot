import { afterAll, beforeAll, describe, expect } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import {
  CancelAttachmentUploadHeader,
  CancelAttachmentUploadParams,
  CompleteAttachmentUploadHeader,
  CompleteAttachmentUploadParams,
  CompleteAttachmentUploadResponse,
  CreateAttachmentUploadBody,
  CreateAttachmentUploadHeader,
  CreateAttachmentUploadParams,
  CreateAttachmentUploadResponse,
  UploadAttachmentPartHeader,
  UploadAttachmentPartParams,
  UploadAttachmentPartResponse,
  UploadConversationAttachmentHeader,
  UploadConversationAttachmentParams,
  UploadConversationAttachmentResponse,
} from "@/lib/api/generated/conversations/conversations.zod";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A large file attaches over a connection too slow to send it in one request, in a real browser.
 *
 * Reported from OpenBot Cloud: on an upload link of 15 to 35 KB/s, no file over about 4.5MB could
 * be attached, however often it was tried. Cloudflare closes any request whose body takes more than
 * 125 seconds to arrive, and the attachment went up in one request. Now, where the deployment
 * offers it (`attachmentUploadsInParts`), a file over 1MB goes in parts, one at a time, each tried
 * again by itself, and its tile shows how far it has got.
 *
 * The real message box, bundled from the fixture beside this file, uploads to a server here that
 * answers every operation as api/openapi.yaml says, checked against the spec's own schemas, and
 * stands in for the edge as well: any request whose body took longer than {@link EDGE_LIMIT_MS} to
 * arrive is answered 524, as Cloudflare answers it. The connection is made slow in Chromium with its
 * own network throttling, so the edge's limit is scaled down with it: the whole file takes several
 * times the limit, one part well inside it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/upload-in-parts-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit (the throttled test runs in
 * Chromium only: WebKit has no network throttling). With OPENBOT_APP_SHOTS=<dir> the tiles are saved
 * mid-upload and done, light and dark, wide and on a phone.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";

/** The part size this server chooses, scaled down with the connection. */
const PART_BYTES = 256 * 1024;
/** The edge's limit on how long a request's body may take to arrive, scaled down with the connection. */
const EDGE_LIMIT_MS = 6_000;
/** The slow connection: 128 KB/s, so a 256KB part takes 2 seconds and the whole file about 17. */
const UPLOAD_BYTES_PER_SECOND = 128 * 1024;

/** A PDF of a little over 2MB: nine parts, the last one short. */
const DOCUMENT = {
  name: "site-survey.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.concat([
    Buffer.from("%PDF-1.7\n"),
    randomBytes(2 * 1024 * 1024 + 4321),
  ]),
};

/** A picture of a little over 1MB, so it too goes in parts. */
function picture(): Buffer {
  const side = 620;
  const row = side * 3 + 1;
  const raw = Buffer.alloc(row * side);
  const noise = randomBytes(row * side);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const at = y * row + 1 + x * 3;
      const sky = y < side * 0.6;
      raw[at] = (sky ? 80 : 50) + (noise[at] % 40);
      raw[at + 1] = (sky ? 150 : 120) + (noise[at + 1] % 40);
      raw[at + 2] = (sky ? 225 : 70) + (noise[at + 2] % 30);
    }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
    let crc = 0xffffffff;
    for (const byte of typed) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, typed, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PICTURE = {
  name: "roof-photo.png",
  mimeType: "image/png",
  buffer: picture(),
};

/** A text file well under one part: always one request. */
const NOTES = {
  name: "notes.txt",
  mimeType: "text/plain",
  buffer: Buffer.from(
    "Gutters on the north side need replacing.\n".repeat(800),
  ),
};

type Upload = {
  id: string;
  name: string;
  sizeBytes: number;
  partCount: number;
  parts: Map<number, Uint8Array>;
  cancelled: boolean;
  completed?: { id: string; name: string; mimeType: string; sizeBytes: number };
};

/** What the server was asked and what it did, per test. */
type Server = {
  inParts: boolean;
  uploads: Map<string, Upload>;
  /** Every file stored, by its attachment id. */
  stored: Map<string, { name: string; bytes: Buffer }>;
  /** Each request, as `METHOD what`, with the key it carried. */
  log: { what: string; key: string | null; status: number }[];
  /** Requests the spec's schemas refused: the app sent something the API doesn't take. */
  refused: string[];
  /** A part to answer 503 the first time it arrives, as a broken server does. */
  failPartOnce?: number;
  /** A part answered 503 every time, as a server that stays broken. */
  failPartAlways?: number;
  /** A part answered as taken the first time and then lost, so finishing finds it missing. */
  losePartOnce?: number;
  /** A part whose answer waits until the test lets it go, so a tile can be seen mid-upload. */
  hold?: { part: number; until: Promise<void> };
  /** Holds the one-request upload too, for the photographs of the tile before this change. */
  holdWhole?: Promise<void>;
  /** A one-request upload has arrived and is being held. */
  wholeHeld?: boolean;
  /** Holds the deployment answer, as a slow connection does on a page that has just opened. */
  holdDeployment?: Promise<void>;
  /** How long each part's body took to arrive, in milliseconds. */
  bodyTimes: number[];
};

let server: Server;

/** What the test is waiting for the server to have been asked. */
let waiters: { check: () => boolean; resolve: () => void }[] = [];

/** Ask every waiter again: the server's state just changed. */
function wake() {
  waiters = waiters.filter((waiter) => {
    if (!waiter.check()) return true;
    waiter.resolve();
    return false;
  });
}

/** Once the server's log says `check`: woken by each request it answers, never by a clock. */
function serverSaw(check: () => boolean): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise((resolve) => waiters.push({ check, resolve }));
}

function freshServer(inParts: boolean): Server {
  return {
    inParts,
    uploads: new Map(),
    stored: new Map(),
    log: [],
    refused: [],
    bodyTimes: [],
  };
}

let port = 0;
let http: ReturnType<typeof Bun.serve> | undefined;
const origin = () => `http://127.0.0.1:${port}`;

/**
 * The edge in front of the server: a body that took too long to arrive is answered 524. How long
 * each took is kept, so a test can say the connection really was slow.
 */
async function bodyOf(request: Request): Promise<Buffer | null> {
  const started = performance.now();
  const bytes = Buffer.from(await request.arrayBuffer());
  const took = performance.now() - started;
  server.bodyTimes.push(took);
  return took > EDGE_LIMIT_MS ? null : bytes;
}

const timedOut = () =>
  new Response("<html><body>A timeout occurred</body></html>", {
    status: 524,
    headers: { "content-type": "text/html" },
  });

function checked<T>(what: string, parse: () => T): T | undefined {
  try {
    return parse();
  } catch (error) {
    server.refused.push(`${what}: ${String(error)}`);
    return undefined;
  }
}

const badRequest = () =>
  Response.json(
    {
      type: "about:blank",
      title: "Bad request.",
      status: 400,
      detail: "Bad request.",
    },
    { status: 400, headers: { "content-type": "application/problem+json" } },
  );

async function answer(request: Request, path: string): Promise<Response> {
  const key = request.headers.get("Idempotency-Key");
  const logged = (what: string, response: Response) => {
    server.log.push({
      what: `${request.method} ${what}`,
      key,
      status: response.status,
    });
    wake();
    return response;
  };
  const json = (
    schema: { parse: (value: unknown) => unknown },
    body: unknown,
    status: number,
  ) => Response.json(schema.parse(body), { status });

  if (path === `${ORGANIZATION}/deployment`) {
    await server.holdDeployment;
    const body = GetDeploymentResponse.parse({
      ...getGetDeploymentResponseMock(),
      edition: "team",
      generativeUi: true,
      transcription: false,
      voice: false,
      attachmentLimits: {
        imageBytes: 100 * 1024 * 1024,
        documentBytes: 100 * 1024 * 1024,
        fileBytes: 100 * 1024 * 1024,
      },
      attachmentsReadWhole: true,
      attachmentUploadsInParts: server.inParts,
    });
    return Response.json(body);
  }

  // The one-request upload, as every OpenBot takes it.
  const whole = path.match(
    /^\/api\/v2\/organizations\/([^/]+)\/conversations\/([^/]+)\/attachments$/,
  );
  if (whole && request.method === "POST") {
    const ok =
      checked("uploadConversationAttachment params", () =>
        UploadConversationAttachmentParams.parse({
          organizationId: whole[1],
          conversationId: whole[2],
        }),
      ) &&
      checked("uploadConversationAttachment header", () =>
        UploadConversationAttachmentHeader.parse({ "Idempotency-Key": key }),
      );
    const form = await (async () => {
      const started = performance.now();
      const data = await request.formData();
      const took = performance.now() - started;
      server.bodyTimes.push(took);
      return took > EDGE_LIMIT_MS ? null : data;
    })();
    if (!form) return logged("attachments", timedOut());
    if (!ok) return logged("attachments", badRequest());
    if (server.holdWhole) {
      server.wholeHeld = true;
      wake();
      await server.holdWhole;
    }
    const file = form.get("file") as File;
    const id = `stored-${server.stored.size + 1}`;
    server.stored.set(id, {
      name: file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
    });
    return logged(
      "attachments",
      json(
        UploadConversationAttachmentResponse,
        {
          id,
          name: file.name,
          mimeType: file.type || "application/octet-stream",
          sizeBytes: file.size,
        },
        201,
      ),
    );
  }

  const create = path.match(
    /^\/api\/v2\/organizations\/([^/]+)\/conversations\/([^/]+)\/attachment-uploads$/,
  );
  if (create && request.method === "POST") {
    const started = (await request.json()) as unknown;
    const input =
      checked("createAttachmentUpload params", () =>
        CreateAttachmentUploadParams.parse({
          organizationId: create[1],
          conversationId: create[2],
        }),
      ) &&
      checked("createAttachmentUpload header", () =>
        CreateAttachmentUploadHeader.parse({ "Idempotency-Key": key }),
      ) &&
      checked("createAttachmentUpload body", () =>
        CreateAttachmentUploadBody.parse(started),
      );
    if (!input) return logged("attachment-uploads", badRequest());
    const id = `upload-${server.uploads.size + 1}`;
    const partCount = Math.ceil(input.sizeBytes / PART_BYTES);
    server.uploads.set(id, {
      id,
      name: input.name,
      sizeBytes: input.sizeBytes,
      partCount,
      parts: new Map(),
      cancelled: false,
    });
    return logged(
      "attachment-uploads",
      json(
        CreateAttachmentUploadResponse,
        {
          id,
          partBytes: PART_BYTES,
          partCount,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
        201,
      ),
    );
  }

  const part = path.match(
    /^\/api\/v2\/organizations\/([^/]+)\/attachment-uploads\/([^/]+)\/parts\/(\d+)$/,
  );
  if (part && request.method === "PUT") {
    const partNumber = Number(part[3]);
    const what = `parts/${partNumber}`;
    const ok =
      checked("uploadAttachmentPart params", () =>
        UploadAttachmentPartParams.parse({
          organizationId: part[1],
          uploadId: part[2],
          partNumber,
        }),
      ) &&
      checked("uploadAttachmentPart header", () =>
        UploadAttachmentPartHeader.parse({ "Idempotency-Key": key }),
      ) &&
      request.headers.get("content-type") === "application/octet-stream";
    const bytes = await bodyOf(request);
    if (!bytes) return logged(what, timedOut());
    const upload = server.uploads.get(part[2]);
    if (!ok || !upload) return logged(what, badRequest());
    const expected =
      partNumber < upload.partCount
        ? PART_BYTES
        : upload.sizeBytes - PART_BYTES * (upload.partCount - 1);
    if (bytes.length !== expected) {
      server.refused.push(
        `part ${partNumber} was ${bytes.length} bytes, not ${expected}`,
      );
      return logged(what, badRequest());
    }
    if (
      server.failPartOnce === partNumber ||
      server.failPartAlways === partNumber
    ) {
      server.failPartOnce = undefined;
      return logged(
        what,
        Response.json(
          {
            type: "about:blank",
            title: "Unavailable.",
            status: 503,
            detail: "OpenBot is busy.",
          },
          {
            status: 503,
            headers: { "content-type": "application/problem+json" },
          },
        ),
      );
    }
    // Answered as taken but lost, as a part can be when storage fails behind the answer.
    if (server.losePartOnce === partNumber) server.losePartOnce = undefined;
    else upload.parts.set(partNumber, bytes);
    if (server.hold?.part === partNumber) await server.hold.until;
    return logged(
      what,
      json(
        UploadAttachmentPartResponse,
        { partNumber, sizeBytes: bytes.length },
        200,
      ),
    );
  }

  const complete = path.match(
    /^\/api\/v2\/organizations\/([^/]+)\/attachment-uploads\/([^/]+)\/complete$/,
  );
  if (complete && request.method === "POST") {
    const ok =
      checked("completeAttachmentUpload params", () =>
        CompleteAttachmentUploadParams.parse({
          organizationId: complete[1],
          uploadId: complete[2],
        }),
      ) &&
      checked("completeAttachmentUpload header", () =>
        CompleteAttachmentUploadHeader.parse({ "Idempotency-Key": key }),
      );
    const upload = server.uploads.get(complete[2]);
    if (!ok || !upload) return logged("complete", badRequest());
    const missing = Array.from(
      { length: upload.partCount },
      (_, index) => index + 1,
    ).filter((partNumber) => !upload.parts.has(partNumber));
    if (!upload.completed && missing.length > 0)
      return logged(
        "complete",
        Response.json(
          {
            type: "https://open.bot/errors/conflict",
            title: "The request conflicts with the current state.",
            status: 409,
            detail: `Part ${missing[0]} of '${upload.name}' hasn't arrived yet. Send it, then finish the upload.`,
            code: "ATTACHMENT_PARTS_MISSING",
            problems: missing.map((partNumber) => ({
              partNumber,
              detail: `Part ${partNumber} hasn't arrived yet.`,
            })),
          },
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        ),
      );
    if (!upload.completed) {
      const bytes = Buffer.concat(
        Array.from(
          { length: upload.partCount },
          (_, index) => upload.parts.get(index + 1) ?? Buffer.alloc(0),
        ),
      );
      const id = `stored-${server.stored.size + 1}`;
      server.stored.set(id, { name: upload.name, bytes });
      upload.completed = {
        id,
        name: upload.name,
        mimeType: upload.name.endsWith(".png")
          ? "image/png"
          : "application/pdf",
        sizeBytes: bytes.length,
      };
    }
    return logged(
      "complete",
      json(CompleteAttachmentUploadResponse, upload.completed, 201),
    );
  }

  const cancel = path.match(
    /^\/api\/v2\/organizations\/([^/]+)\/attachment-uploads\/([^/]+)$/,
  );
  if (cancel && request.method === "DELETE") {
    const ok =
      checked("cancelAttachmentUpload params", () =>
        CancelAttachmentUploadParams.parse({
          organizationId: cancel[1],
          uploadId: cancel[2],
        }),
      ) &&
      checked("cancelAttachmentUpload header", () =>
        CancelAttachmentUploadHeader.parse({ "Idempotency-Key": key }),
      );
    if (!ok) return logged("cancel", badRequest());
    const upload = server.uploads.get(cancel[2]);
    if (upload) upload.cancelled = true;
    return logged("cancel", new Response(null, { status: 204 }));
  }

  return Response.json(
    {
      type: "about:blank",
      title: "Not found.",
      status: 404,
      detail: "Not found.",
    },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(entry: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, entry)],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const output = built.outputs.find((one) => one.kind === "entry-point");
  if (!output) throw new Error("bundle has no entry point");
  return output.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script = "";

async function reply(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/composer.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (url.pathname.startsWith("/files/")) {
    const font = join(
      packageDir("@fontsource-variable/inter"),
      "files",
      url.pathname.split("/").pop() ?? "",
    );
    if (existsSync(font)) return new Response(Bun.file(font));
  }
  if (url.pathname.startsWith("/api/")) return answer(request, url.pathname);
  const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
  return new Response(
    `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/composer.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = freshServer(true);
  // No idle timeout: a held part waits on the test, and a slow body is the edge's to time out.
  http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: reply,
  });
  port = http.port ?? 0;
  script = await bundle("upload-in-parts.fixture.tsx");
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    // The CI job installs full Chromium without the headless shell.
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  http?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** The message box, once it has read how this OpenBot takes files. */
async function open(
  engine: string,
  options: {
    theme?: "light" | "dark";
    viewport?: { width: number; height: number };
    /** The page's timers run only when the test runs them (Playwright's clock). */
    clock?: boolean;
    /** `false`: don't wait for the page to have read the deployment answer. */
    deploymentRead?: boolean;
  } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const theme = options.theme ?? "light";
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1000, height: 640 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  if (options.clock) await context.clock.install();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${origin()}/?theme=${theme}`);
  if (options.deploymentRead !== false)
    await page
      .locator('[data-deployment-read="yes"]')
      .waitFor({ timeout: 15_000 });
  else await page.locator('input[type="file"]').waitFor({ state: "attached" });
  /*
   * Every percentage a progress bar reaches, kept on the page as it changes, so the test can say a
   * tile showed how far it had got mid-upload however quickly the upload then finished.
   */
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { progressSeen: number[] }).progressSeen = seen;
    const note = () => {
      for (const bar of document.querySelectorAll(
        '[role="progressbar"][aria-valuenow]',
      ))
        seen.push(Number(bar.getAttribute("aria-valuenow")));
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-valuenow"],
    });
  });
  return page;
}

async function attach(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  await page.locator('input[type="file"]').setInputFiles(files);
}

/**
 * Until each of these files is on the strip or refused, and then no tile says it is uploading or an
 * upload is refused: whichever happens first. Waiting for the files first is what keeps an empty
 * strip, read before a pick has been drawn, from passing for one that has finished.
 */
async function settled(page: Page, files: { name: string }[]) {
  await page.waitForFunction(
    (names) => {
      const text = document.body.innerText;
      const shown = (name: string) =>
        document.querySelector(`[aria-label="Remove ${name}"]`) !== null ||
        text.split("\n").some((line) => line.startsWith(`${name}:`));
      return (
        names.every(shown) &&
        (text.includes("couldn't be uploaded") || !text.includes("Uploading"))
      );
    },
    files.map((file) => file.name),
    { timeout: 110_000 },
  );
}

/** The line on the page that refuses a file, if one does: by default, an upload that failed. */
async function refusalShown(
  page: Page,
  saying = "couldn't be uploaded",
): Promise<string | null> {
  const text = await page.evaluate(() => document.body.innerText);
  return text.split("\n").find((line) => line.includes(saying)) ?? null;
}

/** The percentages a progress bar showed, from its first to its last. */
const progressSeen = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { progressSeen: number[] }).progressSeen,
  );

/** A part held at the server until `release` is called. */
function holdPart(part: number): () => void {
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.hold = { part, until };
  return () => {
    server.hold = undefined;
    release();
  };
}

const storedBytes = (name: string) =>
  [...server.stored.values()].find((file) => file.name === name)?.bytes;

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  await page.screenshot({ path: join(shots, `upload-in-parts-${name}.png`) });
}

describe.skipIf(!asked)("a large file attaches over a slow connection", () => {
  /*
   * THE REPORT ITSELF. The connection is slow enough that the whole file takes several times the
   * edge's limit to send, and one part well inside it. Sent in one request (OpenBot before this
   * change) the edge answers 524 and the file is refused; sent in parts it arrives whole.
   */
  if (engines.includes("chromium"))
    test("a file too large to send in one request arrives in parts, showing its progress, in chromium", async () => {
      server = freshServer(true);
      const page = await open("chromium");
      try {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: UPLOAD_BYTES_PER_SECOND,
        });
        await attach(page, [DOCUMENT]);
        await settled(page, [DOCUMENT]);

        // The edge never had to give up on a request: every one arrived inside its limit.
        expect(server.log.filter((entry) => entry.status === 524)).toEqual([]);
        expect(await refusalShown(page)).toBeNull();
        expect(server.refused).toEqual([]);
        // One part at a time, each once, then put together.
        expect(server.log.map((entry) => entry.what)).toEqual([
          "POST attachment-uploads",
          ...Array.from({ length: 9 }, (_, index) => `PUT parts/${index + 1}`),
          "POST complete",
        ]);
        expect(storedBytes(DOCUMENT.name)?.equals(DOCUMENT.buffer)).toBe(true);
        // The connection really was slow: a whole part took a good part of the edge's limit.
        expect(Math.max(...server.bodyTimes)).toBeGreaterThan(
          EDGE_LIMIT_MS / 6,
        );
        // The tile showed how far it had got on the way, and is now the file, ready to send.
        const seen = await progressSeen(page);
        expect(seen.some((percent) => percent > 0 && percent < 100)).toBe(true);
        await page.getByText("2.0MB").waitFor();
      } finally {
        await page.context().close();
      }
    }, 120_000);

  for (const engine of engines) {
    test(`a tile shows the percentage that has gone while a file goes up in parts, in ${engine}`, async () => {
      server = freshServer(true);
      const page = await open(engine);
      // The fifth part waits at the server until the tile has been seen part way.
      const release = holdPart(5);
      try {
        await attach(page, [DOCUMENT]);
        const bar = page.getByRole("progressbar", {
          name: `Uploading ${DOCUMENT.name}`,
        });
        // Part way, and the line says so in words with the number a person reads, the bar's own.
        await page.waitForFunction(() => {
          const shown = document.querySelector('[role="progressbar"]');
          const now = Number(shown?.getAttribute("aria-valuenow") ?? 0);
          return (
            now >= 40 &&
            (shown?.textContent ?? "").includes("Uploading…") &&
            (shown?.textContent ?? "").includes(`${now}%`)
          );
        });
        const percent = Number(await bar.getAttribute("aria-valuenow"));
        expect(percent).toBeGreaterThanOrEqual(40);
        expect(percent).toBeLessThan(100);
        release();
        await settled(page, [DOCUMENT]);
        expect(await refusalShown(page)).toBeNull();
        await expectSettled(() => bar.count()).toBe(0);
        expect(storedBytes(DOCUMENT.name)?.equals(DOCUMENT.buffer)).toBe(true);
        expect(server.refused).toEqual([]);
      } finally {
        release();
        await page.context().close();
      }
    }, 120_000);

    /*
     * Found on the real stack, on a phone: a file picked the moment the box appeared, before the
     * page had read the deployment answer, went in one request for good, and every try of it was
     * cut off. How a file goes is decided when it is sent, from the deployment answer itself.
     */
    test(`a file picked before the page has read how OpenBot takes files still goes in parts, in ${engine}`, async () => {
      server = freshServer(true);
      let answerDeployment = () => {};
      server.holdDeployment = new Promise<void>((resolve) => {
        answerDeployment = resolve;
      });
      const page = await open(engine, { deploymentRead: false });
      try {
        await attach(page, [DOCUMENT]);
        answerDeployment();
        // Sent, one way or the other, and its tile done.
        await serverSaw(() =>
          server.log.some(
            (entry) =>
              entry.what === "POST complete" ||
              entry.what === "POST attachments",
          ),
        );
        await page.getByText("2.0MB").waitFor();
        expect(server.log.map((entry) => entry.what)).toEqual([
          "POST attachment-uploads",
          ...Array.from({ length: 9 }, (_, index) => `PUT parts/${index + 1}`),
          "POST complete",
        ]);
        expect(await refusalShown(page)).toBeNull();
        expect(storedBytes(DOCUMENT.name)?.equals(DOCUMENT.buffer)).toBe(true);
        expect(server.refused).toEqual([]);
      } finally {
        answerDeployment();
        await page.context().close();
      }
    }, 60_000);

    /*
     * The same race at the pick itself: a 10MB PDF picked before the deployment answer arrived was
     * refused against the 8MB the box assumes until then, on an OpenBot that takes 100MB.
     */
    test(`a file over 8MB picked before the page has read the limits is screened against the server's, in ${engine}`, async () => {
      server = freshServer(true);
      let answerDeployment = () => {};
      server.holdDeployment = new Promise<void>((resolve) => {
        answerDeployment = resolve;
      });
      const page = await open(engine, { deploymentRead: false });
      const REPORT = {
        name: "quarterly-report.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.concat([
          Buffer.from("%PDF-1.7\n"),
          randomBytes(10 * 1024 * 1024),
        ]),
      };
      try {
        await attach(page, [REPORT]);
        answerDeployment();
        // Refused at the pick, or on the strip and sent: whichever the box does.
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("too large") ||
            document.body.innerText.includes("10.0MB"),
          undefined,
          { timeout: 30_000 },
        );
        expect(await refusalShown(page, "too large")).toBeNull();
        expect(await refusalShown(page)).toBeNull();
        expect(storedBytes(REPORT.name)?.equals(REPORT.buffer)).toBe(true);
      } finally {
        answerDeployment();
        await page.context().close();
      }
    }, 60_000);

    /*
     * Screening a pick waited a microtask once the box learned to wait for the server's limits, so
     * in WebKit the tile was drawn a task after the pick, and a strip read straight after the pick
     * was empty: CI read it as an upload already finished. A pick that has nothing to wait for is
     * drawn in the event that brought it, as before.
     */
    test(`a picked file's tile is on the strip as soon as it is picked, in ${engine}`, async () => {
      server = freshServer(true);
      const page = await open(engine);
      try {
        await attach(page, [DOCUMENT]);
        // Read at once, with no waiting: the pick's own event drew it.
        expect(
          await page.evaluate(
            (name) =>
              document.querySelector(`[aria-label="Remove ${name}"]`) !== null,
            DOCUMENT.name,
          ),
        ).toBe(true);
        await settled(page, [DOCUMENT]);
      } finally {
        await page.context().close();
      }
    }, 120_000);

    test(`a part the server failed is sent again by itself, and the file arrives, in ${engine}`, async () => {
      server = freshServer(true);
      server.failPartOnce = 3;
      const page = await open(engine);
      try {
        await attach(page, [DOCUMENT]);
        await settled(page, [DOCUMENT]);
        expect(await refusalShown(page)).toBeNull();
        const third = server.log.filter(
          (entry) => entry.what === "PUT parts/3",
        );
        // Refused once, sent again with the same key, taken.
        expect(third.map((entry) => entry.status)).toEqual([503, 200]);
        expect(third[0]?.key).toBe(third[1]?.key ?? "");
        expect(storedBytes(DOCUMENT.name)?.equals(DOCUMENT.buffer)).toBe(true);
        expect(server.refused).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 120_000);
  }

  if (engines.includes("chromium")) {
    test("a part the server lost is sent again when finishing finds it missing, in chromium", async () => {
      server = freshServer(true);
      server.losePartOnce = 4;
      const page = await open("chromium");
      try {
        await attach(page, [DOCUMENT]);
        await settled(page, [DOCUMENT]);
        expect(await refusalShown(page)).toBeNull();
        const finishes = server.log.filter(
          (entry) => entry.what === "POST complete",
        );
        expect(finishes.map((entry) => entry.status)).toEqual([409, 201]);
        // Asked again with a new key: the refusal is kept under the first.
        expect(finishes[0]?.key).not.toBe(finishes[1]?.key ?? "");
        expect(
          server.log.filter((entry) => entry.what === "PUT parts/4").length,
        ).toBe(2);
        expect(storedBytes(DOCUMENT.name)?.equals(DOCUMENT.buffer)).toBe(true);
        expect(server.refused).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 120_000);

    test("a file of 1MB or less still goes in one request, in chromium", async () => {
      server = freshServer(true);
      const page = await open("chromium");
      try {
        await attach(page, [NOTES]);
        await settled(page, [NOTES]);
        expect(await refusalShown(page)).toBeNull();
        expect(server.log.map((entry) => entry.what)).toEqual([
          "POST attachments",
        ]);
        expect(storedBytes(NOTES.name)?.equals(NOTES.buffer)).toBe(true);
        expect(server.refused).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 120_000);

    test("an OpenBot that doesn't offer parts gets every file in one request, in chromium", async () => {
      server = freshServer(false);
      const page = await open("chromium");
      try {
        await attach(page, [DOCUMENT]);
        await settled(page, [DOCUMENT]);
        expect(await refusalShown(page)).toBeNull();
        expect(server.log.map((entry) => entry.what)).toEqual([
          "POST attachments",
        ]);
        expect(storedBytes(DOCUMENT.name)?.equals(DOCUMENT.buffer)).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 120_000);

    /*
     * A part that never gets through: tried 8 times, about 1 second doubling to 30 apart, then the
     * upload is stopped on the server and the file refused in words that don't ask to try again.
     * The page's clock is the test's, so the waits between tries take no time.
     */
    test("a part that never gets through stops the upload and says so, in chromium", async () => {
      server = freshServer(true);
      server.failPartAlways = 2;
      const page = await open("chromium", { clock: true });
      const triesOfPart2 = () =>
        server.log.filter((entry) => entry.what === "PUT parts/2").length;
      /*
       * The page's clock, a second at a time, until the server has had the next try: the wait
       * before it is drawn at random, at most 60 seconds, and the try then arrives in real time.
       */
      const nextTry = async (tries: number) => {
        for (let second = 0; second < 61 && triesOfPart2() < tries; second++)
          await page.clock.runFor(1_000);
        await serverSaw(() => triesOfPart2() >= tries);
      };
      try {
        await attach(page, [DOCUMENT]);
        await serverSaw(() => triesOfPart2() === 1);
        for (let tries = 2; tries <= 8; tries++) await nextTry(tries);
        // Shown after the file's name, as every refusal on the composer is.
        await page
          .getByRole("alert")
          .getByText(
            `${DOCUMENT.name}: couldn't be uploaded. Check your connection, then attach it again.`,
          )
          .waitFor();
        await serverSaw(() =>
          server.log.some((entry) => entry.what === "DELETE cancel"),
        );
        // No ninth try, however long it is left.
        await page.clock.runFor(120_000);
        expect(triesOfPart2()).toBe(8);
        expect(server.log.some((entry) => entry.what === "PUT parts/3")).toBe(
          false,
        );
        expect(server.refused).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("a file removed while it goes up in parts stops, and nothing is said about it, in chromium", async () => {
      server = freshServer(true);
      const page = await open("chromium");
      const release = holdPart(2);
      try {
        await attach(page, [DOCUMENT]);
        await page
          .getByRole("progressbar", { name: `Uploading ${DOCUMENT.name}` })
          .waitFor();
        await page.waitForFunction(() => document.body.innerText.includes("%"));
        await page
          .getByRole("button", { name: `Remove ${DOCUMENT.name}` })
          .click();
        release();
        // The upload is stopped on the server, and no more parts go.
        await serverSaw(() =>
          server.log.some((entry) => entry.what === "DELETE cancel"),
        );
        expect(server.log.some((entry) => entry.what === "PUT parts/3")).toBe(
          false,
        );
        expect(server.log.some((entry) => entry.what === "POST complete")).toBe(
          false,
        );
        expect(await refusalShown(page)).toBeNull();
      } finally {
        release();
        await page.context().close();
      }
    }, 60_000);
  }

  /*
   * The tiles photographed mid-upload (a document and a picture, both in parts) and done, light
   * and dark, wide and on a phone.
   */
  for (const engine of engines)
    test.skipIf(!shots)(
      `the tiles mid-upload and done, in ${engine}`,
      async () => {
        for (const theme of ["light", "dark"] as const)
          for (const [shape, viewport] of [
            ["wide", { width: 1000, height: 640 }],
            ["phone", { width: 390, height: 844 }],
          ] as const) {
            server = freshServer(true);
            let release = holdPart(5);
            let releaseWhole = () => {};
            server.holdWhole = new Promise<void>((resolve) => {
              releaseWhole = resolve;
            });
            const page = await open(engine, { theme, viewport });
            try {
              await attach(page, [DOCUMENT, PICTURE]);
              /*
               * Mid-upload: the document part way, the picture waiting its turn in the line. A file
               * sent in one request (an OpenBot before parts, photographed for comparison) has no bar,
               * only its "Uploading…", and is held at the server instead.
               */
              await serverSaw(
                () =>
                  server.wholeHeld === true ||
                  server.log.some((entry) => entry.what === "PUT parts/4"),
              );
              const inParts = server.wholeHeld !== true;
              if (inParts)
                await page.waitForFunction(() =>
                  [...document.querySelectorAll('[role="progressbar"]')].some(
                    (bar) => Number(bar.getAttribute("aria-valuenow")) >= 40,
                  ),
                );
              else await page.getByText("Uploading…").first().waitFor();
              await shoot(page, `mid-${engine}-${theme}-${shape}`);
              release();
              if (inParts) {
                // Then the picture, part way, with the document done beside it.
                release = holdPart(3);
                // Attached, not visible: its classes reach the page's stylesheet only at the next photograph.
                await page
                  .getByRole("progressbar", {
                    name: `Uploading ${PICTURE.name}`,
                  })
                  .waitFor({ state: "attached" });
                await page.waitForFunction(
                  (name) =>
                    Number(
                      document
                        .querySelector(
                          `[role="progressbar"][aria-label="Uploading ${name}"]`,
                        )
                        ?.getAttribute("aria-valuenow") ?? 0,
                    ) >= 40,
                  PICTURE.name,
                );
                await shoot(page, `picture-${engine}-${theme}-${shape}`);
                release();
              }
              releaseWhole();
              await settled(page, [DOCUMENT, PICTURE]);
              await page
                .getByRole("button", { name: `Remove ${PICTURE.name}` })
                .waitFor();
              await shoot(page, `done-${engine}-${theme}-${shape}`);
            } finally {
              release();
              releaseWhole();
              await page.context().close();
            }
          }
      },
      240_000,
    );
});
