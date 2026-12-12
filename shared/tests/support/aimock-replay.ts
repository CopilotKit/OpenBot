/**
 * A MODEL PROVIDER REPLAYED BY AIMOCK, FOR EVERY TEST THAT CALLS ONE: the one way a test in OpenBot
 * or the server stands a provider up ({@link aimockReplay}), imported as
 * `@openbot/shared/tests/support/aimock-replay`. No test calls a real model provider: aimock replays
 * a fixture file strictly (a request no fixture matches is an error, never a guess), and a recorder
 * in front of it keeps each request exactly as it was sent and each answer's output items, which
 * aimock's own journal normalizes away. Test code, under `tests/`, so the client boundary guard
 * (api/client-boundary.test.ts), which reads clients' code and not tests, leaves its one request to
 * aimock alone.
 *
 * XAI ({@link xaiReplay}): aimock replays `fixtures/aimock/xai-grok-tool-loop.json` on the
 * OpenAI-compatible Responses wire xAI serves. aimock answers a request that asks for the encrypted reasoning
 * (`include: ["reasoning.encrypted_content"]`, or `store: false`) with a reasoning item carrying an
 * opaque blob, as xAI does "on every response" of a Grok reasoning model (docs.grok.com,
 * Troubleshooting reasoning, read 2026-12-11).
 *
 * In front of it, a recorder keeps what each request really carried (aimock's own journal keeps a
 * body normalized to one shape, which drops what only the Responses API carries) and the output
 * items each answer handed back, so a test can hold the request to what xAI's docs ask of it:
 * - every output item of every earlier answer given back, unchanged and in order (xAI: a changed
 *   reasoning item is a 400 "Could not decrypt the provided encrypted_content", a dropped one returns
 *   200 and worse results), which aimock itself does not check ({@link givesBackEveryItem});
 * - only appended to, never edited: xAI caches a conversation's prefix and "a change to an earlier
 *   message breaks the cache from that message onward" (Prompt caching, "What breaks caching"), so
 *   a request that only appends is one xAI reads from cache up to its new items
 *   ({@link onlyAppends}). The share xAI really reads is measured by hand against xAI itself, never
 *   in a test.
 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * aimock's `LLMock`, handed in by the caller from its own install (`@copilotkit/aimock`, a dev
 * dependency of the server and of each engine), so this file loads wherever `shared/` is copied.
 */
export type LLMockClass = new (options: {
  strict: boolean;
}) => {
  loadFixtureFile(path: string): unknown;
  start(): Promise<string>;
  stop(): Promise<void>;
};

/** xAI's fixtures: a Grok tool loop and a second turn, built from xAI's docs. */
export const XAI_FIXTURES = new URL(
  "../../fixtures/aimock/xai-grok-tool-loop.json",
  import.meta.url,
).pathname;

export type Item = Record<string, unknown>;

export type Recorded = {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  status: number;
  /** The answer's output items, as the stream's `response.completed` (or the whole answer) held them. */
  output: Item[];
};

export type Replay = {
  /** Where the provider's `/v1` stands in: `<base>/responses`, `<base>/chat/completions`, ... */
  base: string;
  requests: Recorded[];
  close(): Promise<void>;
};

function read(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** The output items an answer handed back: its `response.completed` event's, or the whole answer's. */
function outputOf(text: string): Item[] {
  try {
    const whole = JSON.parse(text) as { output?: Item[] };
    if (Array.isArray(whole.output)) return whole.output;
  } catch {
    // A stream: read on.
  }
  for (const block of text.split("\n\n")) {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("");
    if (!data || data === "[DONE]") continue;
    try {
      const event = JSON.parse(data) as {
        type?: string;
        response?: { output?: Item[] };
      };
      if (
        (event.type === "response.completed" ||
          event.type === "response.incomplete") &&
        Array.isArray(event.response?.output)
      )
        return event.response.output;
    } catch {
      // Not an event of the Responses API.
    }
  }
  return [];
}

/** aimock, strict, on one fixture file, behind a recorder: every provider's replay. */
export async function aimockReplay(
  LLMock: LLMockClass,
  fixtures: string,
): Promise<Replay> {
  const llm = new LLMock({ strict: true });
  llm.loadFixtureFile(fixtures);
  const upstream = (await llm.start()).replace(/\/+$/, "");
  const requests: Recorded[] = [];
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://replay").pathname;
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [
        name,
        String(value),
      ]),
    );
    const text = await read(request);
    const forward = new Headers();
    for (const name of ["content-type", "accept", "authorization"])
      if (headers[name]) forward.set(name, headers[name] as string);
    const answer = await fetch(`${upstream}${path}`, {
      method: request.method ?? "POST",
      headers: forward,
      ...(text ? { body: text } : {}),
    });
    const answered = await answer.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Recorded as nothing: the test reads the status.
    }
    requests.push({
      path,
      headers,
      body,
      status: answer.status,
      output: outputOf(answered),
    });
    response.writeHead(answer.status, {
      "content-type": answer.headers.get("content-type") ?? "application/json",
    });
    response.end(answered);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/v1`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await llm.stop();
    },
  };
}

/** A request's input as items: a string is one user message. */
export function inputOf(recorded: Recorded): Item[] {
  const input = recorded.body.input;
  if (typeof input === "string") return [{ role: "user", content: input }];
  return Array.isArray(input) ? (input as Item[]) : [];
}

/**
 * Whether every request after the first gave back every output item of the answer before it,
 * reasoning items byte for byte (their `encrypted_content` unchanged), in order. The names of
 * what is missing or changed, or none.
 */
export function givesBackEveryItem(requests: readonly Recorded[]): string[] {
  const problems: string[] = [];
  for (let n = 1; n < requests.length; n++) {
    const before = requests[n - 1] as Recorded;
    const sent = inputOf(requests[n] as Recorded);
    for (const item of before.output) {
      if (item.type === "reasoning") {
        const back = sent.find(
          (given) =>
            given.type === "reasoning" &&
            given.encrypted_content === item.encrypted_content,
        );
        if (!back)
          problems.push(
            `request ${n + 1}: reasoning ${item.id} not given back unchanged`,
          );
      } else if (item.type === "function_call") {
        const back = sent.find(
          (given) =>
            given.type === "function_call" && given.call_id === item.call_id,
        );
        if (!back)
          problems.push(
            `request ${n + 1}: call ${item.call_id} not given back`,
          );
        else if (
          !sent.some(
            (given) =>
              given.type === "function_call_output" &&
              given.call_id === item.call_id,
          )
        )
          problems.push(`request ${n + 1}: call ${item.call_id} has no result`);
      }
    }
  }
  return problems;
}

/** An item as the model reads it: what it says, in whatever field order, ids and statuses aside. */
function said(item: unknown): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Item)
        .filter(
          ([name, field]) =>
            name !== "id" &&
            name !== "status" &&
            field !== null &&
            field !== undefined,
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, field]) => [name, canonical(field)]),
    );
  };
  return JSON.stringify(canonical(item));
}

/**
 * Whether each request's input begins with the request before it, word for word (instructions,
 * then every item it sent): only appended to, so xAI reads it from cache up to the new items. The
 * first request that changed an earlier item, or none.
 */
export function onlyAppends(requests: readonly Recorded[]): string[] {
  const problems: string[] = [];
  for (let n = 1; n < requests.length; n++) {
    const before = requests[n - 1] as Recorded;
    const after = requests[n] as Recorded;
    if (said(before.body.instructions) !== said(after.body.instructions))
      problems.push(`request ${n + 1}: instructions changed`);
    if (said(before.body.tools) !== said(after.body.tools))
      problems.push(`request ${n + 1}: tools changed`);
    const was = inputOf(before);
    const is = inputOf(after);
    for (let i = 0; i < was.length; i++)
      if (said(was[i]) !== said(is[i])) {
        problems.push(`request ${n + 1}: input item ${i + 1} changed`);
        break;
      }
  }
  return problems;
}

/** xAI's Responses API, replayed on its fixtures. */
export function xaiReplay(LLMock: LLMockClass): Promise<Replay> {
  return aimockReplay(LLMock, XAI_FIXTURES);
}
