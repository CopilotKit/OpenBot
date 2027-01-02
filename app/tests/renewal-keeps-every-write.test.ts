import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  onRenewalNeedsClick,
  renewalDeps,
  settleRenewal,
  takePendingWrite,
} from "@/lib/auth/renewal";
import { replayPendingWrite } from "@/lib/auth/renewal-replay";
import { ClientError, client, clientRequest } from "@/lib/client";

/**
 * EVERY WRITE A RENEWAL INTERRUPTS IS SENT AGAIN, WHATEVER ITS BODY. A hosted OpenBot refuses an
 * admin's write with 401 `HOSTED_SIGN_IN_RENEWAL_REQUIRED` when the proof from OpenBot by CopilotKit
 * ran out, before doing any of it. Where the page itself goes through the hosted sign-in and back
 * (its window blocked, lib/auth/renewal.ts), it sends the write again, once, exactly as it was: the same address, method and body, and the same
 * Idempotency-Key, so the server answers a second sending as a repeat. A write that had no key is
 * given one before it is kept.
 *
 * Before, only a write that carried an Idempotency-Key and a text body was kept: a form, a file and
 * bytes were lost, and the person was told to do it again.
 *
 * The OpenBot is a real HTTP server on this computer, reading each body as a server does; the
 * writes go through the app's own transport (`clientRequest`, which the generated client uses, and
 * `client`). The browser's navigation and storage are stood in for, as in hosted-renewal.test.tsx.
 */

const RENEWAL = {
  type: "https://open.bot/errors/hosted-sign-in-renewal-required",
  title: "Your sign-in needs renewing.",
  status: 401,
  detail: "Your sign-in needs renewing.",
  code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
};

type Received = {
  method: string;
  key: string | null;
  type: string | null;
  body: string;
};

let openbot: ReturnType<typeof Bun.serve>;
let proofValid: boolean;
let received: Received[];
let kept: Map<string, string>;
const originalDeps = { ...renewalDeps };
const hadWindow = "window" in globalThis;

/** What a server reads of a body: text, a form's fields and files, or bytes, the same each way. */
async function readBody(request: Request): Promise<string> {
  const type = request.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const parts: string[] = [];
    for (const [name, value] of form)
      parts.push(
        typeof value === "string"
          ? `${name}=${value}`
          : `${name}=file:${(value as File).name}:${(value as File).type}:${await (value as File).text()}`,
      );
    return parts.join("&");
  }
  return Buffer.from(await request.arrayBuffer()).toString("hex");
}

beforeAll(() => {
  openbot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      received.push({
        method: request.method,
        key: request.headers.get("idempotency-key"),
        type: request.headers.get("content-type"),
        body: await readBody(request),
      });
      if (!proofValid)
        return Response.json(RENEWAL, {
          status: 401,
          headers: {
            "content-type": "application/problem+json",
            "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
          },
        });
      return Response.json({ ok: true }, { status: 201 });
    },
  });
  // The page's address, which the renewal's way back names. Nothing else of a DOM is needed.
  if (!hadWindow)
    (globalThis as Record<string, unknown>).window = {
      location: { href: `http://127.0.0.1:${openbot.port}/settings` },
    };
});
let stopHearing: () => void = () => undefined;
beforeEach(() => {
  proofValid = false;
  received = [];
  kept = new Map();
  // The offer in place, left for the round trip: the write waiting on it fails, and is kept.
  stopHearing = onRenewalNeedsClick(() => {
    setTimeout(() => settleRenewal(false), 0);
  });
  renewalDeps.navigate = () => undefined;
  renewalDeps.now = () => 1_800_000_000_000;
  renewalDeps.storage = () =>
    ({
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    }) as unknown as Storage;
});
afterEach(() => {
  stopHearing();
  Object.assign(renewalDeps, originalDeps);
});
afterAll(() => {
  openbot.stop(true);
  if (!hadWindow) delete (globalThis as Record<string, unknown>).window;
});

const address = (path: string) => `http://127.0.0.1:${openbot.port}${path}`;

/**
 * A write refused for renewal and then, back from the round trip, sent again: what the server
 * received each time, and how the page said it went.
 */
async function refusedThenSentAgain(init: RequestInit) {
  const refused = await clientRequest(
    address("/api/v2/organizations/org_acme/things"),
    init,
    "Couldn't save.",
  ).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(ClientError);
  expect((refused as ClientError).code).toBe("HOSTED_SIGN_IN_RENEWAL_REQUIRED");

  proofValid = true;
  const write = takePendingWrite();
  expect(write).not.toBeNull();
  const outcome = write
    ? await replayPendingWrite(write, new QueryClient())
    : { done: false };
  return { outcome, first: received[0], again: received[1] };
}

const sentTheSame = (
  first: Received | undefined,
  again: Received | undefined,
) => {
  expect(again?.method).toBe(first?.method as string);
  expect(again?.body).toBe(first?.body as string);
  // Its own key, or one given it when it had none.
  if (first?.key) expect(again?.key).toBe(first.key);
  expect(again?.key).toMatch(/^[0-9a-f]{32}$/);
};

test("JSON, with its own Idempotency-Key, is sent again with that key", async () => {
  const { outcome, first, again } = await refusedThenSentAgain({
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Idempotency-Key": "0123456789abcdef0123456789abcdef",
    },
    body: JSON.stringify({ email: "kit@example.com" }),
  });
  expect(outcome).toEqual({ done: true });
  sentTheSame(first, again);
  expect(again?.key).toBe("0123456789abcdef0123456789abcdef");
});

test("a write with no Idempotency-Key is given one, and sent again with it", async () => {
  const { outcome, first, again } = await refusedThenSentAgain({
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Acme" }),
  });
  expect(outcome).toEqual({ done: true });
  expect(first?.key).toBeNull();
  expect(again?.body).toBe(first?.body as string);
  expect(again?.key).toMatch(/^[0-9a-f]{32}$/);
});

test("a write through `client`, an object it sends as JSON, is kept too", async () => {
  const refused = await client(address("/api/admin/learning/settings"), {
    method: "PUT",
    body: { enabled: true },
    fallback: "Couldn't save.",
  }).catch((error: unknown) => error);
  expect((refused as ClientError).code).toBe("HOSTED_SIGN_IN_RENEWAL_REQUIRED");
  proofValid = true;
  const write = takePendingWrite();
  expect(write).not.toBeNull();
  if (write) await replayPendingWrite(write, new QueryClient());
  expect(received[1]?.body).toBe(received[0]?.body as string);
  expect(received[1]?.type).toBe("application/json");
});

test("a form's fields (URLSearchParams) are sent again as they were", async () => {
  const { outcome, first, again } = await refusedThenSentAgain({
    method: "POST",
    body: new URLSearchParams({ name: "Acme", plan: "team" }),
  });
  expect(outcome).toEqual({ done: true });
  sentTheSame(first, again);
  expect(again?.type).toStartWith("application/x-www-form-urlencoded");
});

test("a form with a file (FormData) is sent again with its fields and its file", async () => {
  const form = new FormData();
  form.append("title", "Quarterly report");
  form.append(
    "file",
    new File(["one,two\n1,2\n"], "report.csv", { type: "text/csv" }),
  );
  const { outcome, first, again } = await refusedThenSentAgain({
    method: "POST",
    body: form,
  });
  expect(outcome).toEqual({ done: true });
  sentTheSame(first, again);
  expect(again?.body).toBe(
    "title=Quarterly report&file=file:report.csv:text/csv:one,two\n1,2\n",
  );
});

test("a file sent as it is (Blob) is sent again with its bytes and type", async () => {
  const { outcome, first, again } = await refusedThenSentAgain({
    method: "PUT",
    body: new Blob([new Uint8Array([0, 1, 2, 250, 255])], {
      type: "application/octet-stream",
    }),
  });
  expect(outcome).toEqual({ done: true });
  sentTheSame(first, again);
  expect(again?.body).toBe("000102faff");
  expect(again?.type).toBe("application/octet-stream");
});

test("bytes (a typed array) are sent again as they were", async () => {
  const { outcome, first, again } = await refusedThenSentAgain({
    method: "PUT",
    body: new Uint8Array([9, 8, 7]),
  });
  expect(outcome).toEqual({ done: true });
  sentTheSame(first, again);
  expect(again?.body).toBe("090807");
});

test("only a body that can't be kept is lost: a stream, or files past what a tab keeps", async () => {
  for (const body of [
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("streamed"));
        controller.close();
      },
    }),
    // Past the most a tab keeps (`MOST_KEPT_BYTES`, 2 MB).
    new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]),
  ]) {
    received = [];
    kept = new Map();
    await clientRequest(address("/api/v2/organizations/org_acme/things"), {
      method: "POST",
      body,
      ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit).catch(() => undefined);
    expect(takePendingWrite()).toBeNull();
  }
});

test("a read is never kept, as it never was", async () => {
  await clientRequest(address("/api/v2/organizations/org_acme/things"), {
    method: "GET",
  }).catch(() => undefined);
  expect(takePendingWrite()).toBeNull();
});
